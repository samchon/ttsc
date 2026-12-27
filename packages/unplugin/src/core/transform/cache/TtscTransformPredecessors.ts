import path from "node:path";
import { type ITtscCompilerTransformReuse, TtscCompiler } from "ttsc";

import type { TtscProjectDirectorySnapshot } from "../project/TtscProjectDirectorySnapshot";
import { TransformOutputSpill } from "./TransformOutputSpill";
import type { TtscCachedProjectTransform } from "./TtscCachedProjectTransform";
import type { TtscTransformCache } from "./TtscTransformCache";

/**
 * The last accepted generation of each project of a persistent cache, kept past
 * its eviction so the next compile of the project can name it to the resident
 * transform host (samchon/ttsc#2162, samchon/ttsc#2164).
 *
 * The host then updates its Program by the files whose content changed and
 * answers with what differs from the named result. The certificate is only a
 * request: the answer is proven against the disk like any other, so a change
 * the certificate missed fails that proof and the retry compiles without one.
 * Each project of the cache also leases the host it reaches
 * (samchon/ttsc#2168), and both the results and the leases end with the cache's
 * session.
 *
 * @evidence contracts/common.md#principled-implementation Only a generation whose project snapshot was proven complete becomes a predecessor, and its recorded hashes are the state its compile was proven against.
 * @evidence contracts/common.md#clear-and-simple-design One record per project key holds the result, its proven state and its spill pin.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A walk that is incomplete, a changed listing, or an added or removed file sends no complete certificate.
 * @evidence contracts/common.md#meaningful-documentation The summary states why the certificate cannot make an answer wrong.
 * @evidence contracts/portability.md#os-neutral-implementation Changed files are sent as native absolute paths resolved from the project root.
 * @evidence contracts/performance.md#efficient-algorithms The certificate compares the walk's hashes once, linear in project files and directories.
 * @evidence contracts/performance.md#reuse-equivalent-work The named result supplies every module the host leaves out; its spilled modules stay in their file.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One result per project key, released when replaced and with every lease when the session ends.
 */
export namespace TtscTransformPredecessors {
  interface IRecord {
    cached: TtscCachedProjectTransform;
    unpin: () => void;
  }

  const RECORDS = new WeakMap<TtscTransformCache, Map<string, IRecord>>();
  const OWNERS = new WeakMap<TtscTransformCache, Map<string, object>>();
  const SESSIONS = new WeakMap<TtscTransformCache, AbortController>();

  /**
   * The end of this session, including for calls that join a pending capture. A
   * reset can reuse the cache and start counting passes from one again. Neither
   * a pass number nor a missing generation identifies that reset.
   *
   * @evidence contracts/common.md#principled-implementation Only release aborts the current signal. A later session receives a different signal even on the same cache.
   * @evidence contracts/common.md#clear-and-simple-design One signal covers all projects and attempts in the session.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Ending a session neither cancels a running compiler nor changes its answer.
   * @evidence contracts/common.md#meaningful-documentation The summary distinguishes a reset from eviction and a pass change.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The signal is local to this worker.
   * @evidence contracts/performance.md#efficient-algorithms One weak lookup per delivery.
   * @evidence contracts/performance.md#reuse-equivalent-work All callers on the same cache share the signal until release.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One controller per live cache. Pending requests check the signal without attaching listeners.
   */
  export function sessionEnd(cache: TtscTransformCache): AbortSignal {
    let controller = SESSIONS.get(cache);
    if (controller === undefined) {
      controller = new AbortController();
      SESSIONS.set(cache, controller);
    }
    return controller.signal;
  }

  /**
   * Keep `cached` as the predecessor of the project `key` names, replacing the
   * one kept before. A generation that cannot be proven whole is not kept.
   *
   * @evidence contracts/common.md#principled-implementation Only a generation proven whole is kept, so a certificate never compares against an unproven state.
   * @evidence contracts/common.md#clear-and-simple-design One map entry per project key.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed or partial generation is skipped rather than kept with a caveat.
   * @evidence contracts/common.md#meaningful-documentation The summary states what is kept and what is skipped.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Keys are the cache's own.
   * @evidence contracts/performance.md#efficient-algorithms Constant work besides the spill pin.
   * @evidence contracts/performance.md#reuse-equivalent-work The kept result is what the next compile names.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The new record is pinned before the old one is unpinned, and one record per key stays.
   */
  export function record(
    cache: TtscTransformCache,
    key: string,
    cached: TtscCachedProjectTransform,
  ): void {
    if (
      cached.result.type !== "success" ||
      cached.projectSnapshotComplete !== true ||
      cached.freshDeliveryOnly === true ||
      cached.snapshotDeliveryOnly === true
    )
      return;
    let records = RECORDS.get(cache);
    if (records === undefined) {
      records = new Map();
      RECORDS.set(cache, records);
    }
    const previous = records.get(key);
    if (previous?.cached === cached) return;
    records.set(key, {
      cached,
      unpin: TransformOutputSpill.pin(cached.result),
    });
    previous?.unpin();
  }

  /**
   * The predecessor kept for `key`, if any.
   *
   * @evidence contracts/common.md#principled-implementation It returns exactly the kept generation.
   * @evidence contracts/common.md#clear-and-simple-design One lookup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent cache or key answers undefined, which sends no request.
   * @evidence contracts/common.md#meaningful-documentation The summary states the answer.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Keys are the cache's own.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Constant map lookup.
   * @evidence contracts/performance.md#reuse-equivalent-work The answer is the predecessor the next compile names.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function get(
    cache: TtscTransformCache | undefined,
    key: string,
  ): TtscCachedProjectTransform | undefined {
    return cache === undefined
      ? undefined
      : RECORDS.get(cache)?.get(key)?.cached;
  }

  /**
   * The lease owner of the project `key` names in `cache`. Each project owns
   * its lease, so the host a project reached last is the one it holds, and a
   * host the project no longer reaches is released when it moves.
   *
   * @evidence contracts/common.md#principled-implementation One owner per project lets a project's new host replace its old one without ending another project's lease.
   * @evidence contracts/common.md#clear-and-simple-design One map entry per project key.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The owner is stable for the session, so a lease is never lost between compiles.
   * @evidence contracts/common.md#meaningful-documentation The summary states why each project owns its lease.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Keys are the cache's own.
   * @evidence contracts/performance.md#efficient-algorithms Constant work.
   * @evidence contracts/performance.md#reuse-equivalent-work The project's held host answers its next compile.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One owner per project key, dropped with the session.
   */
  export function owner(cache: TtscTransformCache, key: string): object {
    let owners = OWNERS.get(cache);
    if (owners === undefined) {
      owners = new Map();
      OWNERS.set(cache, owners);
    }
    let owner = owners.get(key);
    if (owner === undefined) {
      owner = {};
      owners.set(key, owner);
    }
    return owner;
  }

  /**
   * Drop every predecessor and end every lease of the cache's session.
   *
   * @evidence contracts/common.md#principled-implementation The session's records and leases end together, as the session does.
   * @evidence contracts/common.md#clear-and-simple-design One function ends both.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every record is unpinned, not only the latest.
   * @evidence contracts/common.md#meaningful-documentation The summary states what ends.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is involved.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the kept records and project owners.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Release shares no work.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every pin and every lease of the session is released.
   */
  export function release(cache: TtscTransformCache): void {
    const session = SESSIONS.get(cache);
    SESSIONS.delete(cache);
    session?.abort();
    const records = RECORDS.get(cache);
    RECORDS.delete(cache);
    for (const record of records?.values() ?? []) record.unpin();
    const owners = OWNERS.get(cache);
    OWNERS.delete(cache);
    for (const owner of owners?.values() ?? []) TtscCompiler.release(owner);
  }

  /**
   * The reuse request a compile of the project sends: the predecessor's result,
   * and the files whose content changed since, which are every change only when
   * the walk was complete and listed the same directories and files.
   *
   * @param predecessor The project's kept generation.
   * @param walk The walk taken before this compile.
   * @param lease The owner the hosts are leased to, for a persistent session.
   * @evidence contracts/common.md#principled-implementation A change set is complete only when the walk shows the same directories and files, so the host is never told that membership held when it did not.
   * @evidence contracts/common.md#clear-and-simple-design One comparison per file and per relevant directory.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An incomplete walk, a moved root, an added or removed file and a changed listing all invalidate.
   * @evidence contracts/common.md#meaningful-documentation The parameters and the completeness condition are documented.
   * @evidence contracts/portability.md#os-neutral-implementation Changed files are resolved to native absolute paths from the project root.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the walk's files and directories.
   * @evidence contracts/performance.md#reuse-equivalent-work A complete certificate lets the host update its Program instead of loading one.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The request belongs to the call.
   */
  export function certify(
    predecessor: TtscCachedProjectTransform,
    walk: {
      complete: boolean;
      directoryComplete: boolean;
      hashes: Readonly<Record<string, string>>;
      projectDirectories: readonly TtscProjectDirectorySnapshot[];
    },
    projectRoot: string,
    lease: object | undefined,
  ): ITtscCompilerTransformReuse {
    const reuse = {
      previous: predecessor.result,
      ...(predecessor.programGeneration === undefined
        ? {}
        : { programGeneration: predecessor.programGeneration }),
      ...(lease === undefined ? {} : { lease }),
    };
    if (
      !walk.complete ||
      !walk.directoryComplete ||
      predecessor.projectRoot !== projectRoot ||
      !sameDirectories(
        predecessor.projectDirectories ?? [],
        walk.projectDirectories,
      )
    )
      return { ...reuse, invalidate: true };
    const held = predecessor.inputHashes;
    const changed: string[] = [];
    let kept = 0;
    for (const [file, hash] of Object.entries(walk.hashes)) {
      if (!Object.hasOwn(held, file)) return { ...reuse, invalidate: true };
      kept += 1;
      if (held[file] !== hash) changed.push(path.resolve(projectRoot, file));
    }
    if (kept !== Object.keys(held).length)
      return { ...reuse, invalidate: true };
    return { ...reuse, changed, complete: true };
  }

  function sameDirectories(
    left: readonly TtscProjectDirectorySnapshot[],
    right: readonly TtscProjectDirectorySnapshot[],
  ): boolean {
    const relevant = (directories: readonly TtscProjectDirectorySnapshot[]) =>
      new Map(
        directories
          .filter((directory) => directory.relevant)
          .map((directory) => [directory.path, directory.signature]),
      );
    const before = relevant(left);
    const after = relevant(right);
    if (before.size !== after.size) return false;
    for (const [directory, signature] of after)
      if (before.get(directory) !== signature) return false;
    return true;
  }
}
