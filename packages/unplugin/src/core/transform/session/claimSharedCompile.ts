import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isMainThread, threadId } from "node:worker_threads";
import { EnvironmentInputDigests } from "ttsc/internal/compiler-input";

import { normalizeGraphInputObservation } from "../envelope/normalizeGraphInputObservation";
import { compilerEnvironment } from "../tsconfig/compilerEnvironment";
import { ProcessOwner } from "../utils/ProcessOwner";
import { SharedCompilePayloads } from "./SharedCompilePayloads";
import type { TtscSharedCompileClaim } from "./TtscSharedCompileClaim";
import type { TtscSharedCompilePublication } from "./TtscSharedCompilePublication";

/** How often a lock holder proves it is still working. */
const HEARTBEAT_MS = 1_000;

/**
 * How long a waiter must itself see no heartbeat before it takes a lock over. A
 * holder whose process died is detected at once through its name. This bound
 * covers a holder of another process table, which cannot be asked, one that
 * cannot run at all, and a dead one whose pid another process has now. A wrong
 * takeover costs one more compile and never a wrong publication.
 */
const ABANDONED_MS = 15_000;

/** The most one look adds to a silence, so a sleeping waiter adds nothing. */
const MAX_LOOK_GAP_MS = 1_000;

/**
 * How old the last heartbeat of a lock is when a prune removes it. A prune
 * looks once and compares its clock with the holder's, so the age is far beyond
 * any compile and any usual difference between two clocks.
 */
const LEFT_LOCK_MS = 24 * 60 * 60 * 1000;

/** Longest pause between two looks at the store while another worker holds it. */
const MAX_WAIT_MS = 250;

/** Slots per identity. Live states take priority and may exceed this count. */
const KEPT_PUBLICATIONS = 4;

/**
 * Publications kept in the whole store, most recently used first. The store
 * outlives every process (samchon/ttsc#1483), so without a bound it would keep
 * every identity a project ever had, those of an older ttsc among them, which
 * can never be adopted again.
 */
const KEPT_STORE_PUBLICATIONS = 32;

/** Maximum extra manifest and payload bytes retained beyond live states. */
const KEPT_STORE_BYTES = 256 * 1024 * 1024;

/**
 * Store format: a manifest names each module and map by its content key, and
 * keeps a digest for each environment variable. Format 2 kept the values, so a
 * prune removes such a manifest like a damaged one (samchon/ttsc#3916).
 */
const FORMAT = 3;

/**
 * Publishers mark `<publication>.<owner>`. A lazy reader also inserts the
 * manifest fingerprint before the owner and saves the content keys (#3299).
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
  manifests: Map<
    string,
    { witness: string; fingerprint: string; keys: string[] | undefined }
  >;

  /** Byte size per content key, which its content fixes. */
  sizes: Map<string, number>;
}

/** Memos of the stores this process published to. */
const MEMOS = new Map<string, StoreMemo>();

/**
 * Each store has its own payloads even when two manifests are identical.
 * Remember a failed read until repair or retirement in that store (#3488).
 */
const REFUSED = new Map<string, Set<string>>();

/** This module's use marker per store and identity, replaced on each use. */
const MARKERS = new Map<string, string>();

/** One owner for the lifetime of this copy of MARKERS. */
let moduleOwner: string | undefined;

/**
 * The marking in flight per store and identity, so a later marking replaces a
 * marker only after the earlier one has written it.
 */
const MARKING = new Map<string, Promise<boolean>>();

/**
 * Ask the session store for the compile named `identity` and `state`: another
 * worker's publication, or the lock to compile it here (samchon/ttsc#1390).
 *
 * `identity` encodes reported compile configuration and `state` a supplied
 * project-input projection. Neither key alone certifies a publication. A worker
 * takes the lock by creating a directory and opening its owner file for
 * exclusive creation. The others wait without blocking the event loop and adopt
 * the publication the holder leaves behind. When the holder releases the lock
 * without publishing, the next waiter takes the lock instead. A holder whose
 * process has died, or whose heartbeat a waiter missed for 15 seconds of its
 * own watching, can lose the lock to that waiter. No clocks of two hosts are
 * compared, and a waiter that slept has not watched. A changing holder has no
 * deadline. A busy move gets one more look at the holder. If the lock still
 * cannot be reclaimed or inspection fails, the caller compiles locally without
 * publishing (#3388). Native operations can block.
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
 * then throws `TtscSharedPayloadError`. This process refuses that digest in
 * this store until it republishes it or a prune retires it.
 *
 * Neither key names the environment variables the plugins read: only the
 * compile discovers them. A publication is therefore adoptable only while each
 * variable its envelope recorded has the recorded value, or stays unset, in the
 * adopter's `environment`. Where a plugin has not declared that it reports its
 * reads, the whole environment must be equal (samchon/ttsc#2746). An ineligible
 * publication is treated like a rejected one: the worker takes the lock and its
 * compile replaces it.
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
 * @param options.io Filesystem operations on manifests, payloads, owner writes,
 *   lock inspection and retirement, and the inventory of use markers.
 * @param options.pause Waits between two looks at a held lock; a timer by
 *   default.
 * @param options.now A steady clock in milliseconds, which measures how long a
 *   held lock stayed silent.
 * @param options.repeat Beats of a held lock until it is released; a timer that
 *   keeps no process alive by default.
 * @evidence contracts/common.md#principled-implementation
 *   Exclusive owner creation preserves a successor's token even if another
 *   worker resumes after its unnamed directory was reclaimed.
 *   Adoption checks graph, membership, diagnostic and host evidence before any
 *   consumer receives it. Damaged evidence leaves the compile path open.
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
 *   Node's exclusive write flag guards owner creation on each platform.
 *   Native paths and filesystem operations own store publication. The
 *   manifest leaves a private path inside the lock. Reclamation moves that
 *   path away. A refused replacement can move its destination only into a
 *   directory reserved under the same lock. Eviction uses the same move
 *   after rechecking the file identity. Heartbeat and release still
 *   check ownership separately from touching or removing the lock.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   A successful acquisition needs one mkdir and one exclusive owner write.
 *   Each waiting iteration may reread and parse all manifest bytes, inspect
 *   envelope lists, path maps and nested predicates, check both lock and
 *   owner kinds, read the token, probe the process and reclaim a subtree.
 *   A move requires a second inspection. A busy move costs at most one
 *   extra wait and claim attempt per unchanged holder.
 *   Backoff intervals are capped, not iteration count or total time.
 *   Each valid read additionally hashes its serialized UTF-8 manifest in O(bytes)
 *   time for attempt-local refutation identity. This is not an input proof.
 *   A refused manifest rename adds one directory and at most two moves.
 *   Publishing writes the payloads the store lacks, and adoption confirms the
 *   named ones with one directory listing and reads none. An adoption writes
 *   one marker with its module and map keys. Only publishers and legacy
 *   markers need a manifest existence check. Pruning reads a reader's list when
 *   the manifest has gone or changed, or the reader arrived during eviction.
 *   Pruning materializes all N store names, launches concurrent stats for J
 *   JSON entries, sorts J last-use observations and scans names again for
 *   abandoned state. A changed manifest takes one pass to collect distinct
 *   keys. Only history needs the sizes of payloads outside the live set.
 *   Each eviction candidate costs one nonwaiting claim and at most one
 *   additional stat and move, independent of its module count.
 *   A prune remembers each size while it keeps that payload. Encoded bytes,
 *   native IO and removed descendants contribute beyond entry counts.
 *   Transient state includes the parsed publication, its distinct keys
 *   and O(N+J) lists and promises. Independent processes
 *   share the inventory, so a process-local index cannot establish its contents.
 *   Only stores with refused reads hash a write for repair. Pruning those
 *   digests uses the manifest fingerprints already in the inventory.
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
 *   Each loaded store module marks its last state per identity. A lazy reader
 *   keeps its own keys across replacement at the same path. The main thread
 *   retains one owner string per copy. Worker threads also retain one
 *   descriptor per copy. Normal exit removes their markers and closes it.
 *   A prune in the same process checks each sibling's descriptor once.
 *   After forced termination an empty file whose open unlink failed may
 *   stay until process exit. Disabling Node's unmanaged descriptor tracking
 *   can also retain the descriptor and markers until then.
 *   Older pruners can protect only the current manifest. A prune keeps all
 *   live states, then fills vacant slots up to four states per identity.
 *   History adds at most 32 publications and 256 MiB across the store.
 *   Each manifest counts once, as does each distinct payload beyond those
 *   kept live. An incomplete inventory defers eviction so a lazy reader keeps
 *   its backing files. Concurrent writes, failed removals or failed pruning
 *   can leave limits exceeded until a later successful prune. Limits do not
 *   bound live locks, partial-write bytes, waiting claims or concurrent IO.
 *   A compile claim transfers its unref'd heartbeat and lock to the caller,
 *   whose release clears the timer and best-effort removes an owned lock;
 *   publishing alone does not release it. Failed owner writes can leave a
 *   lock with a missing or partial token for the ordinary silence check.
 *   Later prunes reclaim abandoned locks and departed-writer partial files.
 *   A complete prune forgets refused digests outside the surviving inventory.
 *   Until then each distinct failed digest costs one entry.
 *   Owner checks followed by pathname IO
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
    pause?: (milliseconds: number) => Promise<unknown>;
    now?: () => number;
    repeat?: Repeat;
  },
): Promise<TtscSharedCompileClaim | undefined> {
  const io = options.io ?? fs.promises;
  const pause =
    options.pause ??
    ((milliseconds: number) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const repeat = options.repeat ?? repeatInterval;
  const name = `${identity}-${state}`;
  const publication = path.join(store, `${name}.json`);
  const lock = path.join(store, `${name}.lock`);
  const limits: SharedCompileStoreLimits = {
    publications: options.limits?.publications ?? KEPT_STORE_PUBLICATIONS,
    bytes: options.limits?.bytes ?? KEPT_STORE_BYTES,
  };
  const now = options.now ?? (() => performance.now());
  let silent = watchSilence(now);
  let released = false;
  let busyOwner: string | undefined;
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
        const published = await readPublication(
          store,
          publication,
          io,
          options.environment,
        );
        if (
          published !== undefined &&
          published.fingerprint !== options.rejectedPublication &&
          (await markUsed(store, publication, published))
        ) {
          return {
            kind: "adopt",
            publication: published.value,
            fingerprint: published.fingerprint,
          };
        }
      }
      const token = await acquire(lock, io);
      if (token !== undefined) {
        const claim = holdLock(
          store,
          publication,
          lock,
          token,
          limits,
          io,
          repeat,
        );
        if (options.adopt) {
          // A holder may have published and released between the read above
          // and the lock.
          const published = await readPublication(
            store,
            publication,
            io,
            options.environment,
          );
          if (
            published !== undefined &&
            published.fingerprint !== options.rejectedPublication &&
            (await markUsed(store, publication, published))
          ) {
            claim.release();
            return {
              kind: "adopt",
              publication: published.value,
              fingerprint: published.fingerprint,
            };
          }
        }
        return claim;
      }
      const holder = await readHolder(lock, io);
      if (holder === "invalid") return undefined;
      if (holder === undefined) {
        // A release between mkdir and lstat gives the next claim a chance.
        // A second conflict without any visible holder supplies no heartbeat
        // to wait for. Never carry silence across a release (#3388).
        if (released) return undefined;
        released = true;
        silent = watchSilence(now);
        continue;
      }
      released = false;
      if (silent(`${holder.beat}:${holder.token}`) || ended(holder)) {
        const result = await reclaim(lock, holder.token, io);
        if (result === "retired") continue;
        if (result === "refused") return undefined;
        if (result === "busy") {
          // Another waiter can still have the owner file open (#1515).
          // Recheck publication, ownership and silence after the normal
          // pause. A persistent refusal must still end the wait (#3388).
          if (busyOwner === holder.token) return undefined;
          busyOwner = holder.token;
        }
      }
      await pause(wait);
      wait = Math.min(wait * 2, MAX_WAIT_MS);
    }
  } catch {
    return undefined;
  }
}

/**
 * The variables that the plugins of a stored result reported, with the values
 * they have for the adopter. Undefined when the plugins would read something
 * else there: in a reported variable, or in any where one reports none.
 */
function restoreEnvironment(
  published: unknown,
  result: StoredResult,
  current: NodeJS.ProcessEnv,
): { environmentInputs?: Record<string, string | null> } | undefined {
  const { environmentInputs: digests } = result;
  const environmentInputs =
    digests === undefined
      ? undefined
      : EnvironmentInputDigests.restore(digests, current);
  if (digests !== undefined && environmentInputs === undefined)
    return undefined;
  if (
    result.environmentReadsUndeclared === true &&
    published !== compilerEnvironment.whole(current)
  )
    return undefined;
  return environmentInputs === undefined ? {} : { environmentInputs };
}

/**
 * Take the lock and return this claim's owner token, or `undefined` when
 * another worker holds it. A waiter can reclaim the directory before the
 * creator writes its token (#3569). Create the owner exclusively and leave
 * failed writes to abandonment recovery. Deleting by path on failure could
 * remove the successor's lock.
 */
async function acquire(
  lock: string,
  io: SharedCompilePayloads.IO,
): Promise<string | undefined> {
  try {
    await fs.promises.mkdir(lock);
    const token = `${ProcessOwner.name()}:${crypto.randomUUID()}`;
    await io.writeFile(path.join(lock, "owner"), token, { flag: "wx" });
    return token;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return undefined;
    throw error;
  }
}

/** What a held lock shows: its last heartbeat and its owner's token. */
interface LockSign {
  /** Modification time, by the clock of the holder. */
  beat: number;

  /** Empty while the holder has yet to name itself, or stopped before it did. */
  token: string;
}

/** Only a concurrent removal makes a failed inspection an absence. */
function missing(error: unknown): undefined {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

/**
 * A released lock disappears. A dangling link still blocks mkdir (#3388). Only
 * a real directory may be reclaimed. Check the owner before opening it so a
 * link or pipe cannot supply a token or block a waiter.
 */
async function readHolder(
  lock: string,
  io: SharedCompilePayloads.IO,
): Promise<LockSign | "invalid" | undefined> {
  const directory = await io.lstat(lock).catch(missing);
  if (directory === undefined) return undefined;
  if (!directory.isDirectory()) return "invalid";
  const file = path.join(lock, "owner");
  const owner = await io.lstat(file).catch(missing);
  if (owner !== undefined && !owner.isFile()) return "invalid";
  const beat = directory.mtimeMs;
  if (owner === undefined) return { beat, token: "" };
  const token = await io.readFile(file, "utf8").catch(missing);
  return { beat, token: token ?? "" };
}

/** Whether the holder's process is certainly gone. */
function ended(holder: LockSign): boolean {
  return ProcessOwner.gone(holder.token.split(":")[0]!);
}

/**
 * Watch one lock for a waiter. The returned function takes the signs of each
 * look and answers whether they stayed the same for `ABANDONED_MS` while the
 * waiter was looking.
 */
function watchSilence(now: () => number): (sign: string) => boolean {
  let seen: string | undefined;
  let at = 0;
  let silence = 0;
  return (sign) => {
    const time = now();
    silence =
      sign === seen
        ? silence + Math.min(Math.max(0, time - at), MAX_LOOK_GAP_MS)
        : 0;
    seen = sign;
    at = time;
    return silence >= ABANDONED_MS;
  };
}

/**
 * Take an abandoned lock away from its holder, and only that holder's. Retry
 * immediately after retirement. Back off after a competing change. Only a
 * waiter can retry a busy move. A prune leaves the lock for a later pass.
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
async function reclaim(
  lock: string,
  stale: string,
  io: SharedCompilePayloads.IO,
): Promise<"retired" | "changed" | "busy" | "refused"> {
  const aside = `${lock}.${ProcessOwner.name()}.${crypto.randomUUID()}.retired`;
  try {
    await io.rename(lock, aside);
  } catch (error) {
    const current = await readHolder(lock, io);
    if (current === "invalid") return "refused";
    if (current?.token !== stale) return "changed";
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EBUSY" || code === "EPERM" ? "busy" : "refused";
  }
  const moved = await readHolder(aside, io).catch(() => undefined);
  const known = moved !== undefined && moved !== "invalid";
  if (!known || moved.token !== stale) {
    try {
      await io.rename(aside, lock);
      return known ? "changed" : "refused";
    } catch {
      // A later prune can remove the retired path after this process ends.
      return "refused";
    }
  }
  await io.rm(aside, { force: true, recursive: true }).catch(() => undefined);
  return "retired";
}

/** Whether this claim's token still names the holder of `lock`. */
function owns(lock: string, token: string): boolean {
  try {
    return fs.readFileSync(path.join(lock, "owner"), "utf8") === token;
  } catch {
    return false;
  }
}

/** Release the directory and any manifests staged or retired inside it. */
function releaseLock(lock: string, token: string): void {
  if (!owns(lock, token)) return;
  try {
    fs.rmSync(lock, { force: true, recursive: true });
  } catch {
    // A failed removal must not prevent release of independent resources.
  }
}

/**
 * A takeover after the ownership check removes the private destination. A
 * delayed unlink by name could instead remove the successor's manifest.
 */
async function retireManifest(
  file: string,
  lock: string,
  token: string,
  io: SharedCompilePayloads.IO,
): Promise<boolean> {
  const retired = path.join(lock, crypto.randomUUID());
  await io.mkdir(retired);
  if (!owns(lock, token)) return false;
  try {
    await io.rename(file, path.join(retired, "manifest"));
  } catch (error) {
    missing(error);
    // The destination can disappear on takeover, too.
    return owns(lock, token);
  }
  return true;
}

/** Calls `beat` once per period until the returned function stops it. */
type Repeat = (beat: () => Promise<void>, milliseconds: number) => () => void;

/** The timer of a held lock, which keeps no process alive. */
const repeatInterval: Repeat = (beat, milliseconds) => {
  const timer = setInterval(() => void beat(), milliseconds);
  timer.unref();
  return () => clearInterval(timer);
};

/** The claim of a worker that holds the lock. */
function holdLock(
  store: string,
  publication: string,
  lock: string,
  token: string,
  limits: SharedCompileStoreLimits,
  io: SharedCompilePayloads.IO,
  repeat: Repeat,
): Extract<TtscSharedCompileClaim, { kind: "compile" }> {
  // Only while this claim still owns the lock: touching the path after a
  // waiter took it over would keep the successor's lock alive in this holder's
  // name.
  const stop = repeat(async () => {
    if (!owns(lock, token)) return;
    const now = new Date();
    await io.utimes(lock, now, now).catch(() => undefined);
  }, HEARTBEAT_MS);
  let released = false;
  return {
    kind: "compile",
    publish: async (value) => {
      if (released || !owns(lock, token)) return;
      // Reclaiming the directory also takes away this rename's source.
      // A successor never stages a manifest under the same name (#3487).
      const temporary = path.join(lock, `${crypto.randomUUID()}.tmp`);
      try {
        // Each module text and map is stored once under its content key, so
        // consecutive states share what did not change and no publication is
        // too large to share (samchon/ttsc#2143).
        const { manifest, confirm } = await writePayloads(store, value, io);
        const serialized = JSON.stringify(manifest);
        await io.writeFile(temporary, serialized, "utf8");
        // The write itself could have opened in a successor's directory.
        if (!owns(lock, token)) {
          await io.rm(temporary, { force: true });
          return;
        }
        try {
          await io.rename(temporary, publication);
        } catch (error) {
          // Windows refuses to replace a file another worker has open.
          if (!owns(lock, token)) throw error;
          if (!(await retireManifest(publication, lock, token, io)))
            throw error;
          await io.rename(temporary, publication);
        }
        await confirm();
        const refused = REFUSED.get(store);
        if (refused !== undefined) {
          refused.delete(
            crypto.createHash("sha256").update(serialized).digest("hex"),
          );
          if (refused.size === 0) REFUSED.delete(store);
        }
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
      stop();
      releaseLock(lock, token);
    },
  };
}

/** The publication name and fingerprint, absent on a publisher or old marker. */
function readerGeneration(marker: string): string | undefined {
  const end = marker.indexOf("_");
  return end !== -1 &&
    SharedCompilePayloads.isKey(marker.slice(marker.indexOf(".") + 1, end))
    ? marker.slice(0, end)
    : undefined;
}

/**
 * A worker can terminate without running its exit listeners (#3332). Node
 * closes its tracked descriptors even then. While the worker is suspended, the
 * descriptor still names the same private file, however old its markers.
 * Include the file identity because another thread can reuse the number.
 */
function descriptorIdentity(fd: number): string {
  const { dev, ino, birthtimeNs } = fs.fstatSync(fd, { bigint: true });
  return crypto
    .createHash("sha256")
    .update(`${dev}:${ino}:${birthtimeNs}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * CommonJS and ESM loads can select different states in one thread (#3363).
 * Give their independent maps distinct names with the same process suffix. Only
 * workers can end before their process and need a liveness descriptor.
 */
function markerOwner(store: string): string {
  if (moduleOwner !== undefined) return moduleOwner;
  const owner = ProcessOwner.name();
  if (isMainThread) return (moduleOwner = `m${crypto.randomUUID()}_${owner}`);
  const file = path.join(store, `worker.${owner}.${crypto.randomUUID()}.tmp`);
  const fd = fs.openSync(file, "wx+");
  try {
    let named = true;
    try {
      fs.unlinkSync(file);
      named = false;
    } catch {
      // Some filesystems require close before unlink. The ordinary partial
      // file sweep can also reclaim this empty file after process death.
    }
    const identity = descriptorIdentity(fd);
    process.once("exit", () => {
      for (const marker of MARKERS.values()) {
        try {
          fs.unlinkSync(marker);
        } catch {
          // A later prune can still see the closed descriptor.
        }
      }
      try {
        fs.closeSync(fd);
      } catch {
        // Cleanup must not turn a successful worker exit into an error.
      }
      if (named) {
        try {
          fs.unlinkSync(file);
        } catch {
          // Leave cleanup to the partial file sweep.
        }
      }
    });
    return (moduleOwner = `w${threadId}-${fd}-${identity}_${owner}`);
  } catch (error) {
    fs.closeSync(fd);
    fs.rmSync(file, { force: true });
    throw error;
  }
}

/** Only this process shares its worker's descriptor table. */
function markerGone(
  owner: string,
  file: string,
  departed: Map<string, boolean>,
): boolean {
  if (owner === moduleOwner || owner === ProcessOwner.name()) return false;
  const main = /^m[0-9a-f-]{36}_(.+)$/.exec(owner);
  if (main !== null)
    return main[1] !== ProcessOwner.name() && ProcessOwner.gone(main[1]!, file);
  const worker = /^w\d+-(\d+)-([0-9a-f]{32})_(.+)$/.exec(owner);
  if (worker === null) return ProcessOwner.gone(owner, file);
  if (worker[3] !== ProcessOwner.name())
    return ProcessOwner.gone(worker[3]!, file);
  const known = departed.get(owner);
  if (known !== undefined) return known;
  let gone: boolean;
  try {
    gone = descriptorIdentity(Number(worker[1])) !== worker[2];
  } catch (error) {
    // Only a closed descriptor proves departure. Other errors keep the use.
    gone = (error as NodeJS.ErrnoException).code === "EBADF";
  }
  departed.set(owner, gone);
  return gone;
}

/**
 * Keep live publications first, then recent history within the remaining
 * identity slots and both history budgets. Unless another worker is publishing,
 * retire payloads no kept manifest names. Reclaim abandoned locks, partial
 * writes and use markers.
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
  // A concurrent removal leaves nothing to count. Any other inspection
  // failure must stop eviction before a live reader loses its files (#3276).
  // A lazy read can fail during this scan. Only retire refusals that
  // predate the listing, and only after a complete inventory (#3488).
  const refused = REFUSED.get(store);
  const obsolete = refused && new Set(refused);
  const entries = await io.readdir(store);
  const live = new Set<string>();
  const uses = path.join(store, USES);
  const readers = new Map<string, string>();
  const departed = new Map<string, boolean>();
  const markers = await io.readdir(uses).catch(missing);
  for (const marker of markers ?? []) {
    const file = path.join(uses, marker);
    const name = marker.slice(0, marker.indexOf("."));
    const generation = readerGeneration(marker);
    const owner = marker.slice((generation ?? name).length + 1);
    if (!markerGone(owner, file, departed)) {
      if (generation !== undefined) {
        readers.set(marker, generation);
        continue;
      }
      const present = await io
        .access(path.join(store, `${name}.json`))
        .then(() => true, missing);
      if (present) {
        live.add(name);
        continue;
      }
    }
    await fs.promises.rm(file, { force: true }).catch(() => undefined);
  }
  const generations = new Set(readers.values());
  // Finish every reader of the shared memo before the claim can release.
  const inspected = await Promise.allSettled(
    entries
      .filter((entry) => entry.endsWith(".json"))
      .map(async (entry) => {
        const file = path.join(store, entry);
        const name = entry.slice(0, -".json".length);
        const stat = await io.stat(file, { bigint: true });
        const manifest = await manifestKeys(file, stat, memo, io);
        return {
          entry,
          file,
          witness: manifest.witness,
          live:
            generations.delete(`${name}.${manifest.fingerprint}`) ||
            live.has(name),
          size: Number(stat.size),
          used: stat.mtimeNs,
          keys: manifest.keys,
        };
      }),
  );
  const dated = [];
  for (const result of inspected) {
    if (result.status === "fulfilled") dated.push(result.value);
    else missing(result.reason);
  }
  // A different worker may still use the oldest state. Reserve all live
  // slots and payloads before charging anything to history (#3240).
  dated.sort(
    (left, right) =>
      Number(right.live) - Number(left.live) || Number(right.used - left.used),
  );
  const sizeOf = async (key: string): Promise<number> => {
    const known = memo.sizes.get(key);
    if (known !== undefined) return known;
    const size = await io
      .stat(SharedCompilePayloads.locate(store, key))
      .then((stat) => stat.size)
      .catch(missing);
    if (size !== undefined) memo.sizes.set(key, size);
    return size ?? 0;
  };
  const removed = new Map<string, string>();
  const states = new Map<string, number>();
  const kept = new Set<string>();
  // A path can now name another environment's result. Retain only the
  // saved keys of a displaced reader, before charging any history (#3299).
  const keepReader = async (
    marker: string,
    keys: Set<string>,
  ): Promise<void> => {
    const text = await io
      .readFile(path.join(uses, marker), "utf8")
      .catch(missing);
    if (text === undefined) {
      // The same owner can adopt this generation again before retirement.
      // Its name alone cannot stand for keys we never read (#3299).
      readers.delete(marker);
      return;
    }
    for (const key of text.split("\n"))
      if (SharedCompilePayloads.isKey(key)) keys.add(key);
  };
  for (const [marker, generation] of readers)
    if (generations.has(generation)) await keepReader(marker, kept);
  let keptBytes = 0;
  let keptCount = 0;
  for (const manifest of dated) {
    if (manifest.keys === undefined) {
      removed.set(manifest.file, manifest.witness);
      continue;
    }
    const owner = manifest.entry.slice(0, manifest.entry.indexOf("-"));
    const count = states.get(owner) ?? 0;
    if (!manifest.live) {
      if (count >= KEPT_PUBLICATIONS || keptCount >= limits.publications) {
        removed.set(manifest.file, manifest.witness);
        continue;
      }
      const available = limits.bytes - keptBytes;
      let added = manifest.size;
      for (const key of manifest.keys) {
        if (added > available) break;
        if (!kept.has(key)) added += await sizeOf(key);
      }
      if (added > available) {
        removed.set(manifest.file, manifest.witness);
        continue;
      }
      keptBytes += added;
      keptCount++;
    }
    states.set(owner, count + 1);
    for (const key of manifest.keys) kept.add(key);
  }
  let publishing = false;
  for (const [file, witness] of removed)
    if (!(await evictManifest(file, witness, io).catch(() => false))) {
      removed.delete(file);
      // The inventory cannot account for a concurrent publisher's keys.
      publishing = true;
    }
  // The memo keeps only what the surviving manifests name.
  const surviving = new Set(
    dated.map((manifest) => manifest.file).filter((file) => !removed.has(file)),
  );
  for (const file of memo.manifests.keys()) {
    if (!surviving.has(file)) memo.manifests.delete(file);
    else obsolete?.delete(memo.manifests.get(file)!.fingerprint);
  }
  if (!publishing && refused && obsolete && REFUSED.get(store) === refused) {
    for (const digest of obsolete) refused.delete(digest);
    if (refused.size === 0) REFUSED.delete(store);
  }
  for (const key of memo.sizes.keys())
    if (!kept.has(key)) memo.sizes.delete(key);
  for (const entry of entries) {
    const file = path.join(store, entry);
    if (entry.endsWith(".lock")) {
      if (file === ownLock) continue;
      const holder = await readHolder(file, io);
      if (holder === undefined || holder === "invalid") continue;
      if (
        (ended(holder) || Date.now() - holder.beat > LEFT_LOCK_MS) &&
        (await reclaim(file, holder.token, io)) === "retired"
      )
        continue;
      publishing = true;
    } else if (
      entry.endsWith(".tmp") &&
      // A partial write outlives only a writer that died before renaming it,
      // and its name carries the writer's own, before the random part
      // (`<publication>.<owner>.<uuid>.tmp`). A live writer's is left to it,
      // however long it takes to write.
      ProcessOwner.gone(entry.split(".").at(-3) ?? "", file)
    ) {
      await fs.promises.rm(file, { force: true }).catch(() => undefined);
    } else if (
      entry.endsWith(".retired") &&
      // A lock moved aside by a reclaimer that died before removing it; the
      // name carries that reclaimer's own the same way.
      ProcessOwner.gone(entry.split(".").at(-3) ?? "", file)
    ) {
      await fs.promises
        .rm(file, { force: true, recursive: true })
        .catch(() => undefined);
    }
  }
  // Another holder may have written payloads its manifest does not name yet.
  if (publishing) return;
  const named = async (): Promise<Set<string>> => {
    // Recovery may find a displaced reader's key already moved aside by
    // an interrupted prune. Its current manifest no longer names it.
    const keys = new Set(kept);
    for (const entry of await io.readdir(store)) {
      if (!entry.endsWith(".json")) continue;
      const file = path.join(store, entry);
      try {
        const stat = await io.stat(file, { bigint: true });
        for (const key of (await manifestKeys(file, stat, memo, io)).keys ?? [])
          keys.add(key);
      } catch (error) {
        // Removed since the listing: it names nothing any more.
        missing(error);
      }
    }
    // A new reader may have marked an adoption since the first listing.
    for (const marker of (await io.readdir(uses).catch(missing)) ?? [])
      if (!readers.has(marker) && readerGeneration(marker) !== undefined)
        await keepReader(marker, keys);
    return keys;
  };
  await SharedCompilePayloads.retire(store, kept, named, ProcessOwner.gone, io);
}

/** Only evict the file inspected before budgeting. Never wait for a compile. */
async function evictManifest(
  file: string,
  witness: string,
  io: SharedCompilePayloads.IO,
): Promise<boolean> {
  const lock = file.slice(0, -".json".length) + ".lock";
  const token = await acquire(lock, io);
  if (token === undefined) return false;
  try {
    if (manifestWitness(await io.stat(file, { bigint: true })) !== witness)
      return false;
    return await retireManifest(file, lock, token, io);
  } finally {
    releaseLock(lock, token);
  }
}

/**
 * Replacement installs a new file. Marking a use changes only its times.
 *
 * Plain stats round a 64-bit file id, so two files could share a witness.
 */
function manifestWitness(stat: fs.BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${stat.size}`;
}

/** The manifest's fingerprint and keys, with no keys for a malformed file. */
async function manifestKeys(
  file: string,
  stat: fs.BigIntStats,
  memo: StoreMemo,
  io: SharedCompilePayloads.IO,
) {
  const witness = manifestWitness(stat);
  const known = memo.manifests.get(file);
  if (known?.witness === witness) return known;
  const text = await io.readFile(file, "utf8");
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch {
    // A malformed manifest names nothing, and the prune removes it.
  }
  // Keep a compact list between prunes. A module and a map may even name
  // the same bytes, which occupy only one file (#3240).
  const keys = payloadKeys(manifest, true);
  const fingerprint = crypto.createHash("sha256").update(text).digest("hex");
  const record = { witness, keys, fingerprint };
  memo.manifests.set(file, record);
  return record;
}

/**
 * Content keys, or undefined for a bad manifest. Only pruning needs distinct
 * keys. Adoption checks membership against the store's own set.
 */
function payloadKeys(
  manifest: unknown,
  distinct = false,
): string[] | undefined {
  if (
    !isPublicationRecord(manifest) ||
    manifest.format !== FORMAT ||
    !isPublicationRecord(manifest.result)
  )
    return undefined;
  const keys: string[] = [];
  const seen = distinct ? new Set<string>() : undefined;
  for (const field of ["typescript", "sourceMaps"] as const) {
    const section = manifest.result[field];
    if (section === undefined) continue;
    if (!isPublicationRecord(section)) return undefined;
    for (const key of Object.values(section)) {
      if (!SharedCompilePayloads.isKey(key)) return undefined;
      if (seen?.has(key)) continue;
      seen?.add(key);
      keys.push(key);
    }
  }
  return keys;
}

/**
 * Store the module texts and source maps of `value` and return the manifest
 * that names them, with the confirmation to run once the manifest is in place.
 * The manifest holds a digest for the value of each environment variable.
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
  const { confirm, ...sections } = await SharedCompilePayloads.write(
    store,
    result,
    io,
  );
  const reads = result.environmentInputs;
  return {
    manifest: {
      format: FORMAT,
      ...value,
      result: {
        ...result,
        ...(reads === undefined
          ? {}
          : { environmentInputs: EnvironmentInputDigests.of(reads) }),
        ...sections,
      },
    },
    confirm,
  };
}

/**
 * Mark a publication used, so the store keeps the ones its processes still
 * adopt. Its time orders the others. The marker keeps it until this module's
 * thread exits or the module selects another state of its identity. Publish the
 * marker before confirming the lazy payloads. A concurrent prune then sees the
 * marker on its second listing or the reader observes the move (#3299).
 */
async function markUsed(
  store: string,
  file: string,
  reader?: {
    fingerprint: string;
    keys: string[];
    io: SharedCompilePayloads.IO;
  },
): Promise<boolean> {
  const now = new Date();
  await fs.promises.utimes(file, now, now).catch(() => undefined);
  const uses = path.join(store, USES);
  const name = path.basename(file, ".json");
  // Released pruners look up everything before the last dot as the
  // publication name. Keep the fingerprint in the suffix with the owner.
  const generation = reader ? `${reader.fingerprint}_` : "";
  let marker: string;
  try {
    marker = path.join(uses, `${name}.${generation}${markerOwner(store)}`);
  } catch {
    // A worker that cannot mark its own use must compile locally.
    return false;
  }
  // Only this copy's latest state of an identity stays live.
  const owner = `${path.resolve(store)}\0${name.slice(0, name.indexOf("-"))}`;
  // Markings of one identity run in turn: one that removed a marker an earlier
  // one had yet to write would leave that stale marker live.
  const marking = (MARKING.get(owner) ?? Promise.resolve()).then(async () => {
    const previous = MARKERS.get(owner);
    let temporary: string | undefined;
    try {
      const refreshed =
        previous === marker &&
        (await fs.promises.utimes(marker, now, now).then(
          () => true,
          () => false,
        ));
      if (!refreshed) {
        await fs.promises.mkdir(uses, { recursive: true });
        if (reader === undefined) await fs.promises.writeFile(marker, "");
        else {
          // Only complete lists may be visible during a concurrent prune.
          temporary = `${file}.${ProcessOwner.name()}.${crypto.randomUUID()}.tmp`;
          await fs.promises.writeFile(temporary, reader.keys.join("\n"));
          await fs.promises.rename(temporary, marker);
          temporary = undefined;
        }
      }
      if (reader && reader.keys.length !== 0) {
        const stored = await SharedCompilePayloads.list(store, reader.io);
        if (!reader.keys.every((key) => stored.has(key))) {
          if (marker !== previous)
            await fs.promises.rm(marker, { force: true });
          return false;
        }
      }
    } catch {
      if (temporary !== undefined)
        await fs.promises.rm(temporary, { force: true }).catch(() => undefined);
      return false;
    }
    MARKERS.set(owner, marker);
    if (previous !== undefined && previous !== marker)
      await fs.promises.rm(previous, { force: true }).catch(() => undefined);
    return true;
  });
  MARKING.set(owner, marking);
  const admitted = await marking;
  if (MARKING.get(owner) === marking) MARKING.delete(owner);
  return admitted;
}

/**
 * Read a publication, or `undefined` when it is absent or unusable, was refused
 * by this process or does not hold in the adopter's `environment`. Marking
 * confirms payload availability. Its texts and maps stay in the store until
 * they are used.
 */
async function readPublication(
  store: string,
  file: string,
  io: SharedCompilePayloads.IO,
  environment: NodeJS.ProcessEnv,
): Promise<
  | {
      value: TtscSharedCompilePublication;
      fingerprint: string;
      keys: string[];
      io: SharedCompilePayloads.IO;
    }
  | undefined
> {
  let bytes: Buffer;
  try {
    bytes = await io.readFile(file);
  } catch {
    return undefined;
  }
  try {
    const fingerprint = crypto.createHash("sha256").update(bytes).digest("hex");
    if (REFUSED.get(store)?.has(fingerprint)) return undefined;
    const value: unknown = JSON.parse(bytes.toString("utf8"));
    const keys = payloadKeys(value);
    if (keys === undefined || !isPublicationRecord(value)) return undefined;
    // A compile that ended in diagnostics is published like one that
    // succeeded (samchon/ttsc#1458); an exception never is.
    if (
      !isPublicationResult(value.result) ||
      (value.programGeneration !== undefined &&
        typeof value.programGeneration !== "string") ||
      (value.environment !== undefined &&
        typeof value.environment !== "string") ||
      !isPathMap(value.externalInputHashes, isNonemptyText, true) ||
      !isPathMap(value.externalInputRealpaths, isPhysicalIdentity, true) ||
      typeof value.scratchDirectory !== "string" ||
      (value.temporaryTsconfig !== undefined &&
        typeof value.temporaryTsconfig !== "string")
    ) {
      return undefined;
    }
    const result = value.result;
    const reads = restoreEnvironment(value.environment, result, environment);
    if (reads === undefined) return undefined;
    const refuse = () => {
      let refused = REFUSED.get(store);
      if (refused === undefined) {
        refused = new Set();
        REFUSED.set(store, refused);
      }
      refused.add(fingerprint);
    };
    const section = <T>(keys: unknown, decode: (text: string) => T) =>
      SharedCompilePayloads.lazy(
        store,
        keys as Record<string, string>,
        decode,
        refuse,
      );
    return {
      value: {
        ...publicationFields(value, [
          "environment",
          "externalInputHashes",
          "externalInputRealpaths",
          "programGeneration",
          "scratchDirectory",
          "temporaryTsconfig",
        ]),
        result: {
          ...publicationFields(result, [
            "dependencies",
            "dependenciesComplete",
            "diagnostics",
            "discoveryManifestProjections",
            "environmentReadsUndeclared",
            "graph",
            "hostInputs",
            "hostInputHashes",
            "hostInputProofFailures",
            "hostInputRealpaths",
            "pluginSources",
            "type",
            "volatile",
          ]),
          ...reads,
          typescript: section(result.typescript, (text) => text),
          ...(result.sourceMaps === undefined
            ? {}
            : { sourceMaps: section(result.sourceMaps, decodeSourceMap) }),
        },
      } as unknown as TtscSharedCompilePublication,
      fingerprint,
      keys,
      io,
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

/** Keep supported fields and preserve absence of optional sections. */
function publicationFields(
  value: Record<string, unknown>,
  names: readonly string[],
): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const name of names)
    if (Object.hasOwn(value, name)) fields[name] = value[name];
  return fields;
}

/** Empty path names and empty opaque witnesses carry no observation. */
function isNonemptyText(value: unknown): value is string {
  return typeof value === "string" && value.length !== 0;
}

/** Null is the producer's explicit absence of a physical identity. */
function isPhysicalIdentity(value: unknown): boolean {
  return value === null || (isNonemptyText(value) && path.isAbsolute(value));
}

/** Content witnesses and discovery projections use lowercase SHA-256 text. */
function isDigest(value: unknown): boolean {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** Both graph and host observations can report unavailable bytes. */
function isContentWitness(value: unknown): boolean {
  return value === null || isDigest(value);
}

/** Lists may be empty, including the adjacencies of graph leaves. */
function isPathList(value: unknown): boolean {
  return Array.isArray(value) && value.every(isNonemptyText);
}

/** Compiler graph keys are logical names. Native witnesses use absolute keys. */
function isPathMap(
  value: unknown,
  accepts: (entry: unknown) => boolean,
  absolute = false,
): boolean {
  if (!isPublicationRecord(value)) return false;
  for (const file in value)
    if (
      Object.hasOwn(value, file) &&
      (file.length === 0 ||
        (absolute && !path.isAbsolute(file)) ||
        !accepts(value[file]))
    )
      return false;
  return true;
}

/** Require the compiler's full extension and output-directory policy. */
function isPublicationMembership(value: unknown): boolean {
  return (
    isPublicationRecord(value) &&
    Array.isArray(value.inputExtensions) &&
    value.inputExtensions.length !== 0 &&
    value.inputExtensions.every(
      (extension) =>
        typeof extension === "string" &&
        extension.length > 1 &&
        extension.startsWith(".") &&
        !extension.includes("/") &&
        !extension.includes("\\"),
    ) &&
    isPhysicalIdentity(value.outDir) &&
    isPhysicalIdentity(value.declarationDir)
  );
}

/** Check listing filters as well as the predicates tested during replay. */
function isPublicationObservation(value: unknown): boolean {
  return (
    isPublicationRecord(value) &&
    (value.rootExtensions === undefined || isPathList(value.rootExtensions)) &&
    (value.sourceRoot === undefined || typeof value.sourceRoot === "string") &&
    normalizeGraphInputObservation(value) !== undefined
  );
}

/** Require every member of the graph produced by native decoding. */
function isPublicationGraph(graph: unknown): boolean {
  return (
    isPublicationRecord(graph) &&
    isPathMap(graph.edges, isPathList) &&
    isPathList(graph.globals) &&
    isPathList(graph.configs) &&
    (graph.compilationSnapshot === undefined ||
      isNonemptyText(graph.compilationSnapshot)) &&
    (graph.useCaseSensitiveFileNames === undefined ||
      typeof graph.useCaseSensitiveFileNames === "boolean") &&
    (graph.membership === undefined ||
      isPublicationMembership(graph.membership)) &&
    (graph.candidates === undefined ||
      isPathMap(graph.candidates, isPathList)) &&
    (graph.resolutionInputs === undefined ||
      isPathList(graph.resolutionInputs)) &&
    (graph.contentMapperInputs === undefined ||
      isPathList(graph.contentMapperInputs)) &&
    (graph.inputHashes === undefined ||
      isPathMap(graph.inputHashes, isContentWitness)) &&
    (graph.inputRealpaths === undefined ||
      isPathMap(graph.inputRealpaths, isPhysicalIdentity)) &&
    (graph.inputProofFailures === undefined ||
      isPathMap(
        graph.inputProofFailures,
        (reason) =>
          typeof reason === "string" && /^[a-z0-9-]{1,64}$/.test(reason),
      )) &&
    (graph.inputObservations === undefined ||
      isPathMap(graph.inputObservations, isPublicationObservation))
  );
}

/** Global diagnostics have a null file and may omit their coordinates. */
function isPublicationDiagnostic(value: unknown): boolean {
  return (
    isPublicationRecord(value) &&
    typeof value.messageText === "string" &&
    (value.file === null || typeof value.file === "string") &&
    (typeof value.code === "string" || Number.isSafeInteger(value.code)) &&
    (value.category === "error" ||
      value.category === "warning" ||
      value.category === "suggestion" ||
      value.category === "message") &&
    (value.start === undefined || Number.isSafeInteger(value.start)) &&
    (value.length === undefined || Number.isSafeInteger(value.length)) &&
    (value.line === undefined || Number.isSafeInteger(value.line)) &&
    (value.character === undefined || Number.isSafeInteger(value.character))
  );
}

/** A checked result of a manifest, whose environment reads are digests. */
type StoredResult = Record<string, unknown> & {
  environmentInputs?: Readonly<Record<string, string>>;
};

/**
 * Check consumed envelope fields, including the complete environment witness.
 * `payloadKeys` checked the entries of the text and source map sections.
 */
function isPublicationResult(value: unknown): value is StoredResult {
  if (
    !isPublicationRecord(value) ||
    (value.type !== "success" && value.type !== "failure") ||
    !isPublicationRecord(value.typescript) ||
    (value.environmentInputs !== undefined &&
      !EnvironmentInputDigests.is(value.environmentInputs)) ||
    (value.environmentReadsUndeclared !== undefined &&
      value.environmentReadsUndeclared !== true)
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
  return (
    (value.diagnostics === undefined
      ? value.type === "success"
      : Array.isArray(value.diagnostics) &&
        value.diagnostics.every(isPublicationDiagnostic)) &&
    (value.dependencies === undefined ||
      isPathMap(value.dependencies, isPathList)) &&
    (value.dependenciesComplete === undefined ||
      isPathList(value.dependenciesComplete)) &&
    (value.volatile === undefined || isPathList(value.volatile)) &&
    (value.hostInputs === undefined || isPathList(value.hostInputs)) &&
    (value.hostInputHashes === undefined ||
      isPathMap(value.hostInputHashes, isContentWitness, true)) &&
    (value.hostInputRealpaths === undefined ||
      isPathMap(value.hostInputRealpaths, isPhysicalIdentity, true)) &&
    (value.discoveryManifestProjections === undefined ||
      isPathMap(value.discoveryManifestProjections, isDigest, true)) &&
    (value.pluginSources === undefined ||
      isPathMap(value.pluginSources, isNonemptyText, true)) &&
    (value.graph === undefined || isPublicationGraph(value.graph))
  );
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
