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
 * @evidence contracts/common.md#principled-implementation The owner's pid file and the actual process table decide abandonment; an on-disk retention record keeps a root that any process of the run retained.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns run-root allocation, inheritance, retention recording, exit release and the stale sweep; per-allocation cleanup stays with TestProject.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only directories with the run prefix are swept, and only when their recorded owner no longer runs. A live or unreadable owner keeps its root.
 * @evidence contracts/common.md#meaningful-documentation The paragraph explains ownership, inheritance, exit release and later reclamation.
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
  // A pid file is written right after allocation; a root without one is
  // abandoned only once it is clearly older than that window.
  const UNOWNED_GRACE_MS = 3_600_000;

  /**
   * Bind the run root for this process and its descendants.
   *
   * An inherited root is returned unchanged. Otherwise the stale roots under
   * `parent` are swept, a new root is allocated and owned by this process, and
   * the temporary variables of `env` point at it.
   *
   * @param env Environment to bind; descendants inherit it.
   * @param parent Directory that holds the run roots.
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
  ): string {
    const inherited = env[ENV];
    if (inherited) return inherited;
    sweep(parent);
    const root = fs.mkdtempSync(path.join(parent, PREFIX));
    fs.writeFileSync(path.join(root, OWNER), String(process.pid));
    env[ENV] = root;
    env.TEMP = root;
    env.TMP = root;
    env.TMPDIR = root;
    process.once("exit", () => release(root));
    return root;
  }

  /**
   * Keep the run root past its owner's exit for a retained allocation.
   *
   * Allocations outside the current run root are not recorded. The location may
   * already be gone, so it is compared as given.
   *
   * @param location Physical path of the retained directory.
   * @param reason Why it is retained.
   * @evidence contracts/common.md#principled-implementation The record lives inside the run root, so the owner's release and later sweeps read the same on-disk fact whichever process retained.
   * @evidence contracts/common.md#clear-and-simple-design One append records a retention; release only tests that the record exists.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Locations outside the current run root are ignored instead of keeping an unrelated run alive.
   * @evidence contracts/common.md#meaningful-documentation The comment states the scope and why the location is compared as given.
   * @evidence contracts/portability.md#os-neutral-implementation path.relative and realpathSync.native compare native spellings, and the containment test uses path.sep.
   * @evidence contracts/performance.md#efficient-algorithms One realpath, one relative comparison and one append per retention.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each retention is a distinct fact appended once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One line per retention in a file the run root owns; appendFileSync closes its handle.
   */
  export function recordRetention(location: string, reason: string): void {
    const root = process.env[ENV];
    if (!root) return;
    const relative = path.relative(fs.realpathSync.native(root), location);
    if (
      !relative ||
      path.isAbsolute(relative) ||
      relative === ".." ||
      relative.startsWith(".." + path.sep)
    )
      return;
    fs.appendFileSync(
      path.join(root, RETAINED),
      `${location}\t${reason.replace(/\s+/g, " ")}\n`,
    );
  }

  /**
   * Remove the run roots under `parent` whose owner no longer runs.
   *
   * A root that cannot be removed, such as one holding a file another process
   * still has open, is left for a later sweep.
   *
   * @param parent Directory that holds the run roots.
   * @evidence contracts/common.md#principled-implementation Abandonment is the recorded owner's absence from the process table, or no pid file well past the allocation window.
   * @evidence contracts/common.md#clear-and-simple-design One pass lists the parent and removes each abandoned run root; the abandonment test stays private.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only prefixed directories are considered, and a live, unreadable or current owner keeps its root.
   * @evidence contracts/common.md#meaningful-documentation The comment states the removal condition and what happens to a root that cannot be removed.
   * @evidence contracts/portability.md#os-neutral-implementation readdirSync, rmSync and the shared process probe behave alike on Windows, macOS and Linux, and a busy Windows entry is left for a later sweep.
   * @evidence contracts/performance.md#efficient-algorithms One listing of the parent and one pid read per run root; only abandoned roots are walked for removal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each sweep must observe the current process table and directory.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The sweep retains nothing and releases abandoned roots' disk space.
   */
  export function sweep(parent: string): void {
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
      if (!abandoned(root)) continue;
      try {
        fs.rmSync(root, { recursive: true, force: true });
      } catch {
        // A busy entry keeps the root for a later sweep.
      }
    }
  }

  function abandoned(root: string): boolean {
    let text: string;
    try {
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
      pid !== process.pid &&
      !isProcessRunning(pid)
    );
  }

  function release(root: string): void {
    if (fs.existsSync(path.join(root, RETAINED))) return;
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // The next run's sweep reclaims what a busy entry kept.
    }
  }
}
