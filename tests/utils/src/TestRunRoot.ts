import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isProcessRunning } from "./isProcessRunning";

/**
 * Give one test run its own temporary root and reclaim abandoned ones.
 *
 * The first process of a run allocates `ttsc-run-*` under its temporary parent,
 * records its pid there and points TEMP, TMP and TMPDIR at the root, so every
 * allocation and descendant of the run lands inside it. Descendants inherit the
 * root through `TTSC_TEST_RUN_ROOT` and never claim it. At exit the owner
 * removes the root unless some process recorded a retention in it. A retained
 * root, or one whose owner was killed, belongs to the first later run that
 * finds its owner gone.
 *
 * A fixture that must resolve the workspace's packages lies in the checkout
 * instead. The root lists each of those, and whoever removes the root removes
 * them first.
 *
 * @evidence contracts/common.md#principled-implementation The owner's pid file and the actual process table decide abandonment; an on-disk retention record keeps a root that any process of the run retained. A listed fixture is removed only while it is the directory object the run allocated.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns run-root allocation, inheritance, the two records, exit release and the stale sweep; per-allocation cleanup stays with TestProject.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only directories with the run prefix are swept, and only when their recorded owner no longer runs. A live, unreadable or foreign account's owner keeps its root.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs explain ownership, inheritance, exit release, later reclamation and the fixtures outside the root.
 * @evidence contracts/portability.md#os-neutral-implementation Node's tmpdir, mkdtemp, native realpath and the shared process probe behave alike on Windows, macOS and Linux; all three temporary variables are bound.
 * @evidence contracts/performance.md#efficient-algorithms The sweep lists one parent directory and reads one pid file per run root, without walking fixture trees except to remove an abandoned root.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each run allocates a fresh root; nothing is shared between runs.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The owner removes its root at exit; an abandoned root lasts only until the next run binds in the same parent.
 */
export namespace TestRunRoot {
  /** Environment name that hands the run root to descendants. */
  export const ENV = "TTSC_TEST_RUN_ROOT";

  const PREFIX = "ttsc-run-";
  const OWNER = "owner.pid";
  const RETAINED = "retained.log";
  const ALLOCATED = "allocated.jsonl";
  // A pid file is written right after allocation; a root without one is
  // abandoned only once it is clearly older than that window.
  const UNOWNED_GRACE_MS = 3_600_000;
  const THIS_PROCESS = {
    pid: process.pid,
    isRunning: isProcessRunning,
    onExit: (release: () => void): void =>
      void process.once("exit", release),
  };

  /**
   * Bind the run root for this process and its descendants.
   *
   * An inherited root is returned unchanged. Otherwise the stale roots under
   * `parent` are swept, a new root is allocated and owned by this process, and
   * the temporary variables of `env` point at it.
   *
   * @param env Environment to bind; descendants inherit it.
   * @param parent Directory that holds the run roots.
   * @param owner The process that owns the root; this one by default.
   * @returns The run root.
   * @evidence contracts/common.md#principled-implementation An inherited root comes from the environment descendants receive; a new root is a fresh mkdtemp allocation whose pid file names this process as its owner.
   * @evidence contracts/common.md#clear-and-simple-design Binding sweeps, allocates, records the owner, points the temporary variables and registers release in one call per run.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A descendant never claims or releases the root it inherited, so only the first process of a run removes it.
   * @evidence contracts/common.md#meaningful-documentation The comment states the inherited and owning paths and which variables are bound.
   * @evidence contracts/portability.md#os-neutral-implementation os.tmpdir and mkdtempSync choose the native temporary parent, and TEMP, TMP and TMPDIR cover the Windows and POSIX readers.
   * @evidence contracts/performance.md#efficient-algorithms An inherited root costs one lookup; a new one costs one sweep of the parent listing, one directory and one small file.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each run must own a fresh root; descendants reuse it only through inheritance.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The exit listener releases the root unless a retention was recorded; no handle stays open.
   */
  export function bind(
    env: NodeJS.ProcessEnv = process.env,
    parent: string = os.tmpdir(),
    owner: typeof THIS_PROCESS = THIS_PROCESS,
  ): string {
    const inherited = env[ENV];
    if (inherited) return inherited;
    sweep(parent, owner);
    const root = fs.mkdtempSync(path.join(parent, PREFIX));
    fs.writeFileSync(path.join(root, OWNER), String(owner.pid));
    env[ENV] = root;
    env.TEMP = root;
    env.TMP = root;
    env.TMPDIR = root;
    owner.onExit(() => release(root));
    return root;
  }

  /**
   * A directory a run allocated, with what tells it from a later one.
   *
   * @evidence contracts/common.md#principled-implementation Device, inode and birth time identify the directory object that the path named at allocation.
   * @evidence contracts/common.md#clear-and-simple-design Four fields hold one identity without any cleanup state.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The fields are observations of the filesystem; none states that removal is allowed.
   * @evidence contracts/common.md#meaningful-documentation The headline states why more than the path is kept.
   * @evidence contracts/portability.md#os-neutral-implementation Node reports all three numbers on Windows, macOS and Linux, and the path keeps its physical native spelling.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The interface holds data and chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The interface defines no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The interface owns no resource.
   */
  export interface IAllocation {
    /** Physical path. */
    readonly location: string;
    readonly dev: bigint;
    readonly ino: bigint;
    readonly birthtimeNs: bigint;
  }

  /**
   * List a directory allocated outside the run root for removal with it.
   *
   * One inside the root needs no entry, because it goes with the root.
   *
   * @param allocation The directory as it was allocated.
   * @param env Environment that names the run root.
   * @evidence contracts/common.md#principled-implementation The entry is written in the run root, so the owner and any later sweep see it even when the allocating process was killed.
   * @evidence contracts/common.md#clear-and-simple-design One append lists one directory; removal and the identity check belong to reclamation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Without a run root nothing is listed, and TestProject's exit cleanup remains the only owner.
   * @evidence contracts/common.md#meaningful-documentation The comment states which directories are listed and why others are not.
   * @evidence contracts/portability.md#os-neutral-implementation JSON keeps every native path spelling, and decimal strings keep 64-bit identities exact.
   * @evidence contracts/performance.md#efficient-algorithms One realpath, one relative comparison and at most one append per allocation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each allocation is a distinct fact appended once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One line per outside allocation in a file the run root owns; appendFileSync closes its handle.
   */
  export function recordAllocation(
    allocation: IAllocation,
    env: NodeJS.ProcessEnv = process.env,
  ): void {
    const root = env[ENV];
    if (!root || contains(root, allocation.location)) return;
    fs.appendFileSync(
      path.join(root, ALLOCATED),
      JSON.stringify({
        location: allocation.location,
        dev: String(allocation.dev),
        ino: String(allocation.ino),
        birthtimeNs: String(allocation.birthtimeNs),
      }) + "\n",
    );
  }

  /**
   * Keep the run root past its owner's exit for a retained allocation.
   *
   * The allocation lies in the root or is listed there; any other location is
   * not recorded. It may already be gone, so it is compared as given.
   *
   * @param location Physical path of the retained directory.
   * @param reason Why it is retained.
   * @param env Environment that names the run root.
   * @evidence contracts/common.md#principled-implementation The record lives inside the run root, so the owner's release and later sweeps read the same on-disk fact whichever process retained.
   * @evidence contracts/common.md#clear-and-simple-design One append records a retention; release only tests that the record exists.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Locations the run did not allocate are ignored instead of keeping an unrelated run alive.
   * @evidence contracts/common.md#meaningful-documentation The comment states the scope and why the location is compared as given.
   * @evidence contracts/portability.md#os-neutral-implementation Containment and equality compare physical native spellings.
   * @evidence contracts/performance.md#efficient-algorithms One realpath, one relative comparison and one append per retention, and one read of the listed allocations for a location outside the root.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each retention is a distinct fact appended once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One line per retention in a file the run root owns; appendFileSync closes its handle.
   */
  export function recordRetention(
    location: string,
    reason: string,
    env: NodeJS.ProcessEnv = process.env,
  ): void {
    const root = env[ENV];
    if (!root) return;
    if (
      !contains(root, location) &&
      !allocations(root).some((allocation) => allocation.location === location)
    )
      return;
    fs.appendFileSync(
      path.join(root, RETAINED),
      `${location}\t${reason.replace(/\s+/g, " ")}\n`,
    );
  }

  /**
   * Remove the run roots under `parent` whose owner no longer runs, each with
   * the fixtures it lists.
   *
   * A root that cannot be removed, or whose fixture cannot, such as one holding
   * a file another process still has open, is left for a later sweep.
   *
   * @param parent Directory that holds the run roots.
   * @param owner The process that sweeps; this one by default.
   * @evidence contracts/common.md#principled-implementation Abandonment is the recorded owner's absence from the process table, or no pid file well past the allocation window.
   * @evidence contracts/common.md#clear-and-simple-design One pass lists the parent and reclaims each abandoned run root; the abandonment test and the reclamation stay private.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only prefixed directories are considered, and a live, unreadable or current owner keeps its root.
   * @evidence contracts/common.md#meaningful-documentation The comment states the removal condition and what happens to a root that cannot be removed.
   * @evidence contracts/portability.md#os-neutral-implementation readdirSync, rmSync and the shared process probe behave alike on Windows, macOS and Linux, and a busy Windows entry is left for a later sweep.
   * @evidence contracts/performance.md#efficient-algorithms One listing of the parent and one pid read per run root; only abandoned roots are walked for removal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each sweep must observe the current process table and directory.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The sweep retains nothing and releases abandoned roots' disk space.
   */
  export function sweep(
    parent: string,
    owner: typeof THIS_PROCESS = THIS_PROCESS,
  ): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(parent, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith(PREFIX)) continue;
      const root = path.join(parent, entry.name);
      if (abandoned(root, owner)) reclaim(root);
    }
  }

  /** Whether `location`, a physical path, lies below the run root. */
  function contains(root: string, location: string): boolean {
    const relative = path.relative(fs.realpathSync.native(root), location);
    return (
      relative !== "" &&
      !path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(".." + path.sep)
    );
  }

  /** The directories a run root lists, oldest first. */
  function allocations(root: string): IAllocation[] {
    let text: string;
    try {
      text = fs.readFileSync(path.join(root, ALLOCATED), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const lines = text.split("\n").filter(Boolean);
    return lines.map((line) => {
      const { location, dev, ino, birthtimeNs } = JSON.parse(line);
      return {
        location,
        dev: BigInt(dev),
        ino: BigInt(ino),
        birthtimeNs: BigInt(birthtimeNs),
      };
    });
  }

  /** Remove what a run root lists and then the root, which keeps the list. */
  function reclaim(root: string): void {
    try {
      for (const allocation of allocations(root)) {
        const stat = fs.lstatSync(allocation.location, {
          bigint: true,
          throwIfNoEntry: false,
        });
        // Something else may use the path by now.
        if (
          stat?.isDirectory() &&
          stat.dev === allocation.dev &&
          stat.ino === allocation.ino &&
          stat.birthtimeNs === allocation.birthtimeNs
        )
          fs.rmSync(allocation.location, { recursive: true, force: true });
      }
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // A busy entry keeps the root for a later sweep.
    }
  }

  function abandoned(root: string, owner: typeof THIS_PROCESS): boolean {
    let text: string;
    try {
      // On a shared temporary folder, another account's root could name any
      // directory of this one.
      const account = process.getuid?.();
      if (account !== undefined && fs.lstatSync(root).uid !== account)
        return false;
      text = fs.readFileSync(path.join(root, OWNER), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
      try {
        return Date.now() - fs.statSync(root).mtimeMs > UNOWNED_GRACE_MS;
      } catch {
        // Another sweep already removed it.
        return false;
      }
    }
    const pid = Number(text);
    return (
      Number.isSafeInteger(pid) &&
      pid > 0 &&
      pid !== owner.pid &&
      !owner.isRunning(pid)
    );
  }

  function release(root: string): void {
    if (!fs.existsSync(path.join(root, RETAINED))) reclaim(root);
  }
}
