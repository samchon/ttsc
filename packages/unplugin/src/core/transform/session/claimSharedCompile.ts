import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { isZombieProcess } from "../utils/isZombieProcess";
import { environmentInputMismatch } from "../validation/environmentInputMismatch";
import { isEnvironmentInputs } from "../validation/isEnvironmentInputs";
import { SharedCompilePayloads } from "./SharedCompilePayloads";
import type { TtscSharedCompileClaim } from "./TtscSharedCompileClaim";
import type { TtscSharedCompilePublication } from "./TtscSharedCompilePublication";

/** How often a lock holder proves it is still working. */
const HEARTBEAT_MS = 1_000;

/**
 * How long a lock may go without a heartbeat before a waiter takes it over. A
 * holder whose process died is detected at once through its pid. This bound
 * covers a pid that was reused, and a holder that cannot run at all.
 */
const ABANDONED_MS = 15_000;

/** Longest pause between two looks at the store while another worker holds it. */
const MAX_WAIT_MS = 250;

/** Publications kept per compile identity, most recently used first. */
const KEPT_PUBLICATIONS = 4;

/**
 * Publications kept in the whole store, most recently used first. The store
 * outlives every process (samchon/ttsc#1483), so without a bound it would keep
 * every identity a project ever had, those of an older ttsc among them, which
 * can never be adopted again.
 */
const KEPT_STORE_PUBLICATIONS = 32;

/**
 * Maximum manifest and payload bytes retained by the shared store after
 * pruning.
 */
const KEPT_STORE_BYTES = 256 * 1024 * 1024;

/** Store format: a manifest names each module and map by its content key. */
const FORMAT = 2;

/**
 * Directory of `<publication>.<pid>` markers: the state of each identity a live
 * process last published or adopted, which it may still request.
 */
const USES = "uses";

/**
 * Retention budgets of the store; tests inject smaller ones.
 *
 * @evidence contracts/common.md#principled-implementation Both budgets apply only to publications no live process last used, so a budget never makes a running session compile again.
 * @evidence contracts/common.md#clear-and-simple-design The two fields name the count and byte budgets the prune enforces, and nothing else.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Injected budgets change only how much the store keeps, never what a publication must prove to be adopted.
 * @evidence contracts/common.md#meaningful-documentation The field comments state which publications each budget counts.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Plain numbers with no path or platform meaning.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   SharedCompileStoreLimits only declares a shape; it has no computation at
 *   runtime.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   SharedCompileStoreLimits only declares a shape; it has no work to reuse at
 *   runtime.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   SharedCompileStoreLimits only declares a shape; the prune that enforces it
 *   documents retention.
 */
export interface SharedCompileStoreLimits {
  /** Publications kept store-wide besides those a live process uses. */
  publications: number;

  /** Manifest and payload bytes kept besides those a live process uses. */
  bytes: number;
}

/** Stores this process pruned on its first claim. */
const PRUNED = new Set<string>();

/**
 * What a publishing process already knows of a store, so a prune asks only
 * about what changed since the last one.
 */
interface StoreMemo {
  /** Named payloads per manifest path, valid for the file `witness` names. */
  manifests: Map<string, { witness: string; keys: string[] | undefined }>;

  /** Byte size per content key, which its content fixes. */
  sizes: Map<string, number>;
}

/** Memos of the stores this process published to. */
const MEMOS = new Map<string, StoreMemo>();

/**
 * Digests of the publications whose payload this process found missing or
 * altered. It adopts none of them again until it published that digest itself,
 * which writes a missing payload again.
 */
const REFUSED = new Set<string>();

/** This process's use marker per store and identity, replaced on each use. */
const MARKERS = new Map<string, string>();

/**
 * The marking in flight per store and identity, so a later marking replaces a
 * marker only after the earlier one has written it.
 */
const MARKING = new Map<string, Promise<void>>();

/**
 * Ask the session store for the compile named `identity` and `state`: another
 * worker's publication, or the lock to compile it here (samchon/ttsc#1390).
 *
 * `identity` encodes reported compile configuration and `state` a supplied
 * project-input projection. Neither key alone certifies a publication. The
 * first worker to need a pair takes its lock by creating a directory, which the
 * filesystem makes atomic. The others wait without blocking the event loop, and
 * adopt the publication the holder leaves behind. When the holder releases the
 * lock without publishing, the next waiter takes the lock instead. A holder
 * whose process has died, or whose heartbeat stopped, can lose the lock to a
 * waiter. Waiting has no total deadline or cancellation; progress still depends
 * on native operations and successful reclamation.
 *
 * The store outlives the processes that use it (samchon/ttsc#1483), so it
 * best-effort prunes itself: an adoption marks its publication used, and each
 * publication keeps the most recently used ones of its identity within the
 * store's count and byte budgets, and removes locks and partial writes whose
 * writer is gone. Module texts and source maps are stored once per content, so
 * publications of nearby states share their bytes, and the budgets drop only
 * publications no live process last used.
 *
 * Sharing is only an optimization. An unreadable or unusable publication is
 * ignored and a worker may claim its own compile. An escaping claim error
 * answers `undefined`; publishing and cleanup failures are suppressed without
 * certifying persistence. The caller retains local compilation. With `adopt:
 * false` the caller has already found a publication wanting and compiles
 * regardless, but still under the lock, so its compile replaces the publication
 * for the waiters. A rejectedPublication excludes only that serialized payload:
 * another worker's replacement under the same projected state remains eligible
 * for independent adoption proof. The digest is computed from the already read
 * UTF-8 publication, without another filesystem query.
 *
 * An adopted publication reads each module text and source map from the store
 * when it is used (samchon/ttsc#2313). A payload that is missing or altered by
 * then throws `TtscSharedPayloadError`, and this process does not adopt that
 * publication again.
 *
 * Neither key names the environment variables the plugins read: only the
 * compile discovers them. A publication is therefore adoptable only while each
 * variable its envelope recorded has the recorded value, or stays unset, in the
 * adopter's `environment`. An ineligible publication is treated like a rejected
 * one: the worker takes the lock and its compile replaces it.
 *
 * Its place in the adapter's invalidation model, and the units beside it, are
 * mapped in the maintainer page
 * `website/src/content/docs/development/reference/unplugin-invalidation.mdx`.
 *
 * @param store The session's shared compile store.
 * @param identity Caller-provided hex configuration digest used in store names.
 * @param state Caller-provided hex project-state digest used in store names.
 * @param options.adopt Whether an existing publication may be adopted.
 * @param options.environment The adopter's compiler environment, which every
 *   recorded environment read of an adopted publication must still match.
 * @param options.rejectedPublication Digest of the exact previously refuted
 *   payload; a replacement still requires the caller's full proof.
 * @param options.io Filesystem operations on manifests and payloads; tests
 *   count and order them.
 * @evidence contracts/common.md#principled-implementation
 *   Filesystem directory creation coordinates independent workers, and owned
 *   tokens distinguish a claim from another holder at the same pathname.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One identity/state claim selects adoption or compile ownership. Private
 *   helpers separate lock coordination, publication, and bounded retention;
 *   filesystem failure leaves the caller's local compile path available.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The optional store preserves a local compile path when sharing is
 *   unavailable rather than changing compile semantics; it uses native APIs
 *   without replacing foreign methods.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   JSDoc explains why the store is optional, what identity and state name,
 *   how waiting and abandonment differ, and why retained publications need
 *   bounds. Purpose and reasons use separate native paragraphs under the
 *   documentation skill; claim and publication interfaces retain their value
 *   documentation.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node native paths and filesystem operations own store publication. The
 *   implementation has a Windows replacement path because an open destination
 *   may refuse rename; this does not make its ownership checks atomic. The
 *   remaining pathname-check and replacement windows are recorded for
 *   investigation rather than asserted OS-safe.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Each waiting iteration may reread and parse all manifest bytes, inspect
 *   envelope fields, probe lock metadata/token/process state and reclaim a
 *   subtree. Backoff intervals are capped, not iteration count or total time.
 *   Each valid read additionally hashes its serialized UTF-8 manifest in O(bytes)
 *   time for attempt-local refutation identity. This is not an input proof.
 *   Publishing writes the payloads the store lacks, and adoption confirms the
 *   named ones with one directory listing and reads none.
 *   Pruning materializes all N store names, launches concurrent stats for J
 *   JSON entries, sorts J last-use observations and scans names again for
 *   abandoned state. It parses only manifests, and measures only payloads, that
 *   this process's last publication did not see. Encoded bytes, native IO and removed
 *   descendants contribute beyond entry counts; transient state includes full
 *   publication text/value and O(N+J) lists/promises. Independent processes
 *   share the inventory, so a process-local index cannot establish its contents.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   The supplied identity/state pair coordinates in-flight ownership and
 *   retained publication lookup. Shape checks reject unusable envelopes but
 *   do not prove inputs; the producer and adopter supply separate stability,
 *   completeness and current-state proofs. Caller adopt=false bypasses lookup
 *   while retaining locking. Repeated claims still reread publication/lock
 *   state; failed persistence leaves later workers compiling. Payloads are
 *   stored once per content, so states sharing module text share its bytes.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Each successful publication best-effort prunes to four publications per
 *   identity, then 32 publications and 256 MiB of manifest and payload bytes
 *   among those that are no live process's latest state of their identity.
 *   Those are kept so a running session's next claim adopts instead of
 *   compiling; each process marks one state per identity. Concurrent writes, failed removals or failed pruning
 *   can leave limits exceeded until a later successful prune. Limits do not
 *   bound live locks, partial-write bytes, waiting claims or concurrent IO.
 *   A compile claim transfers its unref'd heartbeat and lock to the caller,
 *   whose release clears the timer and best-effort removes an owned lock;
 *   publishing alone does not release it. Later prunes reclaim abandoned locks
 *   and departed-writer partial files. Owner checks followed by pathname IO
 *   remain non-atomic, including asynchronous heartbeat touches.
 */
export async function claimSharedCompile(
  store: string,
  identity: string,
  state: string,
  options: (
    | { adopt: false }
    | {
        adopt: true;
        environment: NodeJS.ProcessEnv;
        rejectedPublication?: string;
      }
  ) & {
    limits?: Partial<SharedCompileStoreLimits>;
    io?: SharedCompilePayloads.IO;
  },
): Promise<TtscSharedCompileClaim | undefined> {
  const io = options.io ?? fs.promises;
  const name = `${identity}-${state}`;
  const publication = path.join(store, `${name}.json`);
  const lock = path.join(store, `${name}.lock`);
  const limits: SharedCompileStoreLimits = {
    publications: options.limits?.publications ?? KEPT_STORE_PUBLICATIONS,
    bytes: options.limits?.bytes ?? KEPT_STORE_BYTES,
  };
  let wait = 20;
  try {
    // A process's first claim brings the store within its budgets, so the
    // publications of sessions that ended are released (samchon/ttsc#2143).
    if (!PRUNED.has(store)) {
      PRUNED.add(store);
      // Most processes only adopt, so what this prune learns is not retained.
      const memo: StoreMemo = { manifests: new Map(), sizes: new Map() };
      await prunePublications(store, limits, undefined, memo, io).catch(
        () => undefined,
      );
    }
    for (;;) {
      if (options.adopt) {
        const published = await readPublication(store, publication, io);
        if (
          published !== undefined &&
          published.fingerprint !== options.rejectedPublication &&
          environmentInputMismatch(
            published.value.result.type === "exception"
              ? undefined
              : published.value.result.environmentInputs,
            options.environment,
          ) === undefined
        ) {
          await markUsed(store, publication);
          return {
            kind: "adopt",
            publication: published.value,
            fingerprint: published.fingerprint,
          };
        }
      }
      const token = await acquire(lock);
      if (token !== undefined) {
        const claim = holdLock(store, publication, lock, token, limits, io);
        if (options.adopt) {
          // A holder may have published and released between the read above
          // and the lock.
          const published = await readPublication(store, publication, io);
          if (
            published !== undefined &&
            published.fingerprint !== options.rejectedPublication &&
            environmentInputMismatch(
              published.value.result.type === "exception"
                ? undefined
                : published.value.result.environmentInputs,
              options.environment,
            ) === undefined
          ) {
            claim.release();
            await markUsed(store, publication);
            return {
              kind: "adopt",
              publication: published.value,
              fingerprint: published.fingerprint,
            };
          }
        }
        return claim;
      }
      const stale = await abandoned(lock);
      if (stale !== undefined) {
        await reclaim(lock, stale);
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait = Math.min(wait * 2, MAX_WAIT_MS);
    }
  } catch {
    return undefined;
  }
}

/**
 * Take the lock and return this claim's owner token, or `undefined` when
 * another worker holds it. The token lets a release tell its own lock from one
 * a waiter took over after this holder's heartbeat went stale.
 */
async function acquire(lock: string): Promise<string | undefined> {
  try {
    await fs.promises.mkdir(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return undefined;
    throw error;
  }
  const token = `${process.pid}:${crypto.randomUUID()}`;
  try {
    await fs.promises.writeFile(path.join(lock, "owner"), token);
  } catch (error) {
    fs.rmSync(lock, { force: true, recursive: true });
    throw error;
  }
  return token;
}

/**
 * The owner token of `lock` when its holder is gone or has stopped working, or
 * `undefined` when the lock is live or released. A stale lock whose holder
 * never named itself answers the empty token.
 */
async function abandoned(lock: string): Promise<string | undefined> {
  let modified: number;
  try {
    modified = (await fs.promises.stat(lock)).mtimeMs;
  } catch {
    // Released meanwhile: not abandoned, and the next loop takes it.
    return undefined;
  }
  let token: string;
  try {
    token = await fs.promises.readFile(path.join(lock, "owner"), "utf8");
  } catch {
    // The holder is between creating the lock and naming itself, unless it
    // stopped there.
    return Date.now() - modified > ABANDONED_MS ? "" : undefined;
  }
  if (Date.now() - modified > ABANDONED_MS) return token;
  return processGone(Number.parseInt(token, 10)) ? token : undefined;
}

/**
 * Take an abandoned lock away from its holder, and only that holder's.
 *
 * Removing the path would remove whatever lock is there by then, and two
 * reclaimers that saw the same abandoned holder would each remove the other's
 * fresh lock. The lock is instead moved aside, which one reclaimer alone can
 * do, and the moved lock's owner is compared with the one judged abandoned.
 * When another reclaimer's fresh lock was moved instead, it is put back; if a
 * third worker already locked the path, the moved holder has lost its lock,
 * which its own ownership checks then find, so it neither publishes nor removes
 * the lock that replaced it.
 */
async function reclaim(lock: string, stale: string): Promise<void> {
  const aside = `${lock}.${process.pid}.${crypto.randomUUID()}.retired`;
  try {
    await fs.promises.rename(lock, aside);
  } catch {
    // Released, or reclaimed by another waiter meanwhile.
    return;
  }
  let owner: string | undefined;
  try {
    owner = await fs.promises.readFile(path.join(aside, "owner"), "utf8");
  } catch {
    owner = "";
  }
  if (owner !== stale) {
    try {
      await fs.promises.rename(aside, lock);
      return;
    } catch {
      // The path was locked again meanwhile; the moved lock is lost.
    }
  }
  await fs.promises
    .rm(aside, { force: true, recursive: true })
    .catch(() => undefined);
}

/** Whether this claim's token still names the holder of `lock`. */
function owns(lock: string, token: string): boolean {
  try {
    return fs.readFileSync(path.join(lock, "owner"), "utf8") === token;
  } catch {
    return false;
  }
}

/**
 * Whether no process with this id runs on this machine, which the store's locks
 * and partial writes name their writer by. An id that is not a positive integer
 * names nothing this can tell, and counts as alive. An exited process its
 * parent never collected is gone too.
 */
function processGone(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return isZombieProcess(pid);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** The claim of a worker that holds the lock. */
function holdLock(
  store: string,
  publication: string,
  lock: string,
  token: string,
  limits: SharedCompileStoreLimits,
  io: SharedCompilePayloads.IO,
): Extract<TtscSharedCompileClaim, { kind: "compile" }> {
  // Only while this claim still owns the lock: touching the path after a
  // waiter took it over would keep the successor's lock alive in this holder's
  // name.
  const heartbeat = setInterval(() => {
    if (!owns(lock, token)) return;
    const now = new Date();
    fs.promises.utimes(lock, now, now).catch(() => undefined);
  }, HEARTBEAT_MS);
  heartbeat.unref();
  let released = false;
  return {
    kind: "compile",
    publish: async (value) => {
      const temporary = `${publication}.${process.pid}.${crypto.randomUUID()}.tmp`;
      try {
        // Each module text and map is stored once under its content key, so
        // consecutive states share what did not change and no publication is
        // too large to share (samchon/ttsc#2143).
        const { manifest, confirm } = await writePayloads(store, value, io);
        const serialized = JSON.stringify(manifest);
        await io.writeFile(temporary, serialized, "utf8");
        // A holder that lost the lock while it compiled no longer speaks for
        // the store: its successor may already have published a newer answer,
        // which this one must not replace. Checked after the write, right
        // before the rename, so the window a takeover can still slip into is
        // the rename itself; an adopter proves whatever it adopts regardless.
        if (!owns(lock, token)) {
          await io.rm(temporary, { force: true });
          return;
        }
        try {
          await io.rename(temporary, publication);
        } catch {
          // Windows refuses to replace a file another worker has open.
          await io.rm(publication, { force: true });
          await io.rename(temporary, publication);
        }
        await confirm();
        REFUSED.delete(
          crypto.createHash("sha256").update(serialized).digest("hex"),
        );
        await markUsed(store, publication);
        let memo = MEMOS.get(store);
        if (memo === undefined) {
          memo = { manifests: new Map(), sizes: new Map() };
          MEMOS.set(store, memo);
        }
        await prunePublications(store, limits, lock, memo, io);
      } catch {
        await fs.promises.rm(temporary, { force: true }).catch(() => undefined);
      }
    },
    release: () => {
      if (released) return;
      released = true;
      clearInterval(heartbeat);
      if (owns(lock, token)) {
        try {
          fs.rmSync(lock, { force: true, recursive: true });
        } catch {
          // Cleanup is best effort: a failed removal must not prevent the
          // caller's independent generation resources from being released.
        }
      }
    },
  };
}

/**
 * Keep the four most recently used publications of each identity, and of those
 * the ones a live process uses and the most recently used others within the
 * store's count and byte budgets. Remove the payloads no kept manifest names,
 * unless another worker is publishing, and the locks, partial writes and use
 * markers of processes that are gone or of publications that are.
 *
 * `SharedCompilePayloads.retire` keeps the payloads of a manifest published
 * meanwhile. `memo` spares a repeated prune the manifests and payload sizes the
 * last one read (samchon/ttsc#2313).
 */
async function prunePublications(
  store: string,
  limits: SharedCompileStoreLimits,
  ownLock: string | undefined,
  memo: StoreMemo,
  io: SharedCompilePayloads.IO,
): Promise<void> {
  const entries = await io.readdir(store);
  const live = new Set<string>();
  const uses = path.join(store, USES);
  for (const marker of await fs.promises.readdir(uses).catch(() => [])) {
    const dot = marker.lastIndexOf(".");
    const name = marker.slice(0, dot);
    if (
      processGone(Number(marker.slice(dot + 1))) ||
      !(await fs.promises
        .access(path.join(store, `${name}.json`))
        .then(() => true)
        .catch(() => false))
    )
      await fs.promises
        .rm(path.join(uses, marker), { force: true })
        .catch(() => undefined);
    else live.add(name);
  }
  const dated = await Promise.all(
    entries
      .filter((entry) => entry.endsWith(".json"))
      .map(async (entry) => {
        const file = path.join(store, entry);
        const name = entry.slice(0, -".json".length);
        try {
          const stat = await io.stat(file);
          return {
            entry,
            file,
            live: live.has(name),
            size: stat.size,
            used: stat.mtimeMs,
            keys: await manifestKeys(file, stat, memo, io),
          };
        } catch {
          return {
            entry,
            file,
            live: false,
            size: 0,
            used: -1,
            keys: undefined,
          };
        }
      }),
  );
  // Four states per identity by recency, live or not: a session that moves
  // through many states of one project keeps only its latest ones.
  dated.sort((left, right) => right.used - left.used);
  const removed = new Set<string>();
  const states = new Map<string, number>();
  for (const manifest of dated) {
    const owner = manifest.entry.slice(0, manifest.entry.indexOf("-"));
    const count = states.get(owner) ?? 0;
    states.set(owner, count + 1);
    if (manifest.keys === undefined || count >= KEPT_PUBLICATIONS)
      removed.add(manifest.file);
  }
  // The rest within the store's budgets, after what live processes use.
  dated.sort(
    (left, right) =>
      Number(right.live) - Number(left.live) || right.used - left.used,
  );
  const sizeOf = async (key: string): Promise<number> => {
    const known = memo.sizes.get(key);
    if (known !== undefined) return known;
    const size = await io
      .stat(SharedCompilePayloads.locate(store, key))
      .then((stat) => stat.size)
      .catch(() => undefined);
    if (size !== undefined) memo.sizes.set(key, size);
    return size ?? 0;
  };
  const kept = new Set<string>();
  let keptBytes = 0;
  let keptCount = 0;
  for (const manifest of dated) {
    if (removed.has(manifest.file)) continue;
    let added = manifest.size;
    for (const key of manifest.keys ?? [])
      if (!kept.has(key)) added += await sizeOf(key);
    if (
      !manifest.live &&
      (keptCount >= limits.publications || added > limits.bytes - keptBytes)
    ) {
      removed.add(manifest.file);
      continue;
    }
    for (const key of manifest.keys ?? []) kept.add(key);
    keptBytes += added;
    if (!manifest.live) keptCount++;
  }
  for (const file of removed) {
    await io.rm(file, { force: true }).catch(() => undefined);
  }
  // The memo keeps only what the surviving manifests name.
  const surviving = new Set(
    dated.map((manifest) => manifest.file).filter((file) => !removed.has(file)),
  );
  for (const file of memo.manifests.keys())
    if (!surviving.has(file)) memo.manifests.delete(file);
  for (const key of memo.sizes.keys())
    if (!kept.has(key)) memo.sizes.delete(key);
  let publishing = false;
  for (const entry of entries) {
    const file = path.join(store, entry);
    const stale = entry.endsWith(".lock") ? await abandoned(file) : undefined;
    if (stale !== undefined) {
      await reclaim(file, stale);
    } else if (entry.endsWith(".lock") && file !== ownLock) {
      publishing = true;
    } else if (
      entry.endsWith(".tmp") &&
      // A partial write outlives only a writer that died before renaming it,
      // and its name carries the writer's process id, before the random part
      // (`<publication>.<pid>.<uuid>.tmp`). A live writer's is left to it,
      // however long it takes to write.
      processGone(Number(entry.split(".").at(-3)))
    ) {
      await fs.promises.rm(file, { force: true }).catch(() => undefined);
    } else if (
      entry.endsWith(".retired") &&
      // A lock moved aside by a reclaimer that died before removing it; the
      // name carries that reclaimer's process id the same way.
      processGone(Number(entry.split(".").at(-3)))
    ) {
      await fs.promises
        .rm(file, { force: true, recursive: true })
        .catch(() => undefined);
    }
  }
  // Another holder may have written payloads its manifest does not name yet.
  if (publishing) return;
  const named = async (): Promise<Set<string>> => {
    const keys = new Set<string>();
    for (const entry of await io.readdir(store)) {
      if (!entry.endsWith(".json")) continue;
      const file = path.join(store, entry);
      try {
        const stat = await io.stat(file);
        for (const key of (await manifestKeys(file, stat, memo, io)) ?? [])
          keys.add(key);
      } catch (error) {
        // Removed since the listing: it names nothing any more.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return keys;
  };
  await SharedCompilePayloads.retire(store, kept, named, processGone, io);
}

/**
 * The content keys the manifest at `file` names, or undefined when it is not
 * one. A publication replaces a manifest by renaming a new file over it, so its
 * file identity, creation time and size name its content. A marked use changes
 * none of them.
 */
async function manifestKeys(
  file: string,
  stat: fs.Stats,
  memo: StoreMemo,
  io: SharedCompilePayloads.IO,
): Promise<string[] | undefined> {
  const witness = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}:${stat.size}`;
  const known = memo.manifests.get(file);
  if (known?.witness === witness) return known.keys;
  const text = await io.readFile(file, "utf8");
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch {
    // A malformed manifest names nothing, and the prune removes it.
  }
  const keys = payloadKeys(manifest);
  memo.manifests.set(file, { witness, keys });
  return keys;
}

/** The content keys a manifest names, or undefined when it is not one. */
function payloadKeys(manifest: unknown): string[] | undefined {
  if (
    !isPublicationRecord(manifest) ||
    manifest.format !== FORMAT ||
    !isPublicationRecord(manifest.result)
  )
    return undefined;
  const keys: string[] = [];
  for (const field of ["typescript", "sourceMaps"] as const) {
    const section = manifest.result[field];
    if (section === undefined) continue;
    if (!isPublicationRecord(section)) return undefined;
    for (const key of Object.values(section)) {
      if (!SharedCompilePayloads.isKey(key)) return undefined;
      keys.push(key);
    }
  }
  return keys;
}

/**
 * Store the module texts and source maps of `value` and return the manifest
 * that names them, with the confirmation to run once the manifest is in place.
 */
async function writePayloads(
  store: string,
  value: TtscSharedCompilePublication,
  io: SharedCompilePayloads.IO,
): Promise<{
  manifest: Record<string, unknown>;
  confirm: () => Promise<void>;
}> {
  const result = value.result;
  if (result.type === "exception")
    return { manifest: { format: FORMAT, ...value }, confirm: async () => {} };
  const { confirm, ...sections } = await SharedCompilePayloads.write(
    store,
    result,
    io,
  );
  return {
    manifest: {
      format: FORMAT,
      ...value,
      result: { ...result, ...sections },
    },
    confirm,
  };
}

/**
 * Mark a publication used, so the store keeps the ones its processes still
 * adopt: its time orders the others, and this process's marker keeps it while
 * the process lives and uses no other state of its identity. Best effort: an
 * unmarked publication is only pruned sooner.
 */
async function markUsed(store: string, file: string): Promise<void> {
  const now = new Date();
  await fs.promises.utimes(file, now, now).catch(() => undefined);
  const uses = path.join(store, USES);
  const name = path.basename(file, ".json");
  const marker = path.join(uses, `${name}.${process.pid}`);
  // Only this process's latest state of an identity stays live.
  const owner = `${path.resolve(store)}\0${name.slice(0, name.indexOf("-"))}`;
  // Markings of one identity run in turn: one that removed a marker an earlier
  // one had yet to write would leave that stale marker live.
  const marking = (MARKING.get(owner) ?? Promise.resolve()).then(async () => {
    const previous = MARKERS.get(owner);
    MARKERS.set(owner, marker);
    if (previous !== undefined && previous !== marker)
      await fs.promises.rm(previous, { force: true }).catch(() => undefined);
    await fs.promises
      .mkdir(uses, { recursive: true })
      .then(() => fs.promises.writeFile(marker, ""))
      .catch(() => undefined);
  });
  MARKING.set(owner, marking);
  await marking;
  if (MARKING.get(owner) === marking) MARKING.delete(owner);
}

/**
 * Read a publication, or `undefined` when it is absent or unusable, names a
 * payload the store does not hold, or was refused by this process. Its texts
 * and maps stay in the store until they are used.
 */
async function readPublication(
  store: string,
  file: string,
  io: SharedCompilePayloads.IO,
): Promise<
  { value: TtscSharedCompilePublication; fingerprint: string } | undefined
> {
  let bytes: Buffer;
  try {
    bytes = await io.readFile(file);
  } catch {
    return undefined;
  }
  try {
    const fingerprint = crypto.createHash("sha256").update(bytes).digest("hex");
    if (REFUSED.has(fingerprint)) return undefined;
    const manifest: unknown = JSON.parse(bytes.toString("utf8"));
    const keys = payloadKeys(manifest);
    if (keys === undefined) return undefined;
    if (keys.length !== 0) {
      const stored = await SharedCompilePayloads.list(store, io);
      if (!keys.every((key) => stored.has(key))) return undefined;
    }
    const { format: _format, ...value } = manifest as Record<string, unknown>;
    // A compile that ended in diagnostics is published like one that
    // succeeded (samchon/ttsc#1458); an exception never is.
    if (
      !isPublicationResult(value.result) ||
      (value.programGeneration !== undefined &&
        typeof value.programGeneration !== "string") ||
      !isPublicationRecord(value.externalInputHashes) ||
      !Object.values(value.externalInputHashes).every(
        (hash) => typeof hash === "string",
      ) ||
      !isPublicationRecord(value.externalInputRealpaths) ||
      !Object.values(value.externalInputRealpaths).every(
        (realpath) => realpath === null || typeof realpath === "string",
      ) ||
      typeof value.scratchDirectory !== "string" ||
      (value.temporaryTsconfig !== undefined &&
        typeof value.temporaryTsconfig !== "string")
    ) {
      return undefined;
    }
    const result = value.result as Record<string, unknown>;
    const refuse = () => void REFUSED.add(fingerprint);
    const section = <T>(keys: unknown, decode: (text: string) => T) =>
      SharedCompilePayloads.lazy(
        store,
        keys as Record<string, string>,
        decode,
        refuse,
      );
    return {
      value: {
        ...value,
        result: {
          ...result,
          typescript: section(result.typescript, (text) => text),
          ...(result.sourceMaps === undefined
            ? {}
            : { sourceMaps: section(result.sourceMaps, decodeSourceMap) }),
        },
      } as unknown as TtscSharedCompilePublication,
      fingerprint,
    };
  } catch {
    return undefined;
  }
}

/** Decode a stored source map, or throw when it cannot support provenance. */
function decodeSourceMap(text: string): unknown {
  const map: unknown = JSON.parse(text);
  if (!isPublicationSourceMap(map)) throw new Error("not a source map");
  return map;
}

/** Persisted dictionary values must not be arrays or null. */
function isPublicationRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Check consumed envelope fields, including the complete environment witness.
 * `payloadKeys` checked the entries of the text and source map sections.
 */
function isPublicationResult(value: unknown): boolean {
  if (
    !isPublicationRecord(value) ||
    (value.type !== "success" && value.type !== "failure") ||
    !isPublicationRecord(value.typescript) ||
    (value.environmentInputs !== undefined &&
      !isEnvironmentInputs(value.environmentInputs))
  )
    return false;
  // Neither an explicit incomplete observer nor failed per-input authority can
  // certify cross-worker reuse. Unsupported marker shapes are not ignored.
  if (
    value.observationsComplete !== undefined ||
    value.workspaceReplayRequired !== undefined ||
    value.workspaceInputs !== undefined ||
    (value.hostInputProofFailures !== undefined &&
      (!isPublicationRecord(value.hostInputProofFailures) ||
        Object.keys(value.hostInputProofFailures).length !== 0))
  )
    return false;
  if (value.diagnostics !== undefined) {
    if (
      !Array.isArray(value.diagnostics) ||
      !value.diagnostics.every(
        (diagnostic) =>
          isPublicationRecord(diagnostic) &&
          typeof diagnostic.messageText === "string" &&
          (diagnostic.file === undefined ||
            typeof diagnostic.file === "string") &&
          (diagnostic.line === undefined ||
            typeof diagnostic.line === "number") &&
          (diagnostic.character === undefined ||
            typeof diagnostic.character === "number"),
      )
    )
      return false;
  } else if (value.type === "failure") return false;
  return value.graph === undefined || isPublicationRecord(value.graph);
}

/** Source maps must support the native source/provenance projection safely. */
function isPublicationSourceMap(value: unknown): boolean {
  if (
    !isPublicationRecord(value) ||
    value.version !== 3 ||
    typeof value.mappings !== "string" ||
    !Array.isArray(value.sources) ||
    !value.sources.every((source) => typeof source === "string") ||
    !Array.isArray(value.names) ||
    !value.names.every((name) => typeof name === "string") ||
    (value.sourceRoot !== undefined && typeof value.sourceRoot !== "string")
  )
    return false;
  return (
    value.sourcesContent === undefined ||
    (Array.isArray(value.sourcesContent) &&
      value.sourcesContent.every(
        (source) => source === null || typeof source === "string",
      ))
  );
}
