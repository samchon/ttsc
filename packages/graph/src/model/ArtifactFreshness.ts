import fs from "node:fs";
import path from "node:path";
import { nativeRealpath } from "ttsc/path-identity";

import { ArtifactInputs } from "./ArtifactInputs";
import { ArtifactPattern } from "./ArtifactPattern";
import type { IPublishedArtifacts } from "./IPublishedArtifacts";
import type { IPublishedArtifactsResident } from "./IPublishedArtifactsResident";
import type { TtscGraphSessionState } from "./TtscGraphSessionState";

/**
 * Whether a published set still answers for its project.
 *
 * @evidence contracts/common.md#principled-implementation A set stands while its discovery proof holds, its file exists, its inputs are unchanged and no changed source can add to it.
 * @evidence contracts/common.md#clear-and-simple-design The predicates only judge; publication and inputs have their own owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A premise that cannot be proven reads as stale.
 * @evidence contracts/common.md#meaningful-documentation Each predicate states its premises and the direction in which it errs.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The namespace groups its predicates; each answers for the paths it reads.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Each predicate owns its work; the namespace groups them.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each predicate states what its answer lets the caller reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The predicates borrow a publication and retain nothing.
 */
export namespace ArtifactFreshness {
  /**
   * Whether the inputs an answer was derived from have moved since.
   *
   * Published documents are compared by content identity. The owning resolver
   * separately qualifies discovery, including successful absence. Unavailable,
   * incomplete or changed discovery proof requires another lookup.
   *
   * @evidence contracts/common.md#principled-implementation The owning discovery query must still qualify this exact lookup, and exchange-file existence plus declared input identity must also hold before any publication or successful absence is reused.
   * @evidence contracts/common.md#clear-and-simple-design Discovery freshness stays with the resolver and downstream document identity stays with ArtifactInputs.fingerprint; this predicate combines their independent authority.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Equal size and modification time cannot substitute for file-content equivalence, and a partial no-plugin watch list cannot prove discovery stability.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain content-based publication freshness, successful absence and conservative relookup for incomplete discovery proof.
   * @evidence contracts/performance.md#efficient-algorithms Freshness hashes the distinct declared inputs and traverses watch roots once per inventory entry; its cost grows with watched bytes and entries rather than only stat count.
   * @evidence contracts/performance.md#reuse-equivalent-work The resolver's original complete discovery proof authorizes sharing populated or empty results; changed or unproved selection requires relookup, and document fingerprints separately qualify overlay reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This predicate borrows an inventory and returns a boolean; the publication and session own their storage and sidecars.
   * @evidence contracts/portability.md#os-neutral-implementation Existence and fingerprints use Node filesystem APIs and native absolute paths without assumptions about platform shell commands.
   */
  export function isStale(published: IPublishedArtifacts): boolean {
    // Discovery remains the loader's authority, including successful absence.
    // A downstream input list cannot replace an unavailable or incomplete proof.
    if (
      published.discovery?.status !== "resolved" ||
      !published.discovery.isCurrent()
    )
      return true;
    return inputsAreStale(published);
  }

  /**
   * Check the exact resident discovery proof before reusing its overlay.
   * Discovery runs off the request thread; declared artifact bytes remain an
   * independent freshness premise after that authority has answered.
   *
   * @evidence contracts/common.md#principled-implementation The original asynchronous proof must authorize reuse before exchange existence and declared input fingerprints are compared.
   * @evidence contracts/common.md#clear-and-simple-design Resolver proof and artifact-input validation retain their separate owners in one ordered predicate.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unavailable or invalid proof requires relookup; no partial inventory substitutes for SDK authority.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes off-thread discovery from this consumer's independent artifact inputs.
   * @evidence contracts/performance.md#efficient-algorithms The owner validates discovery once and ArtifactInputs.fingerprint hashes each declared file and directory inventory, scaling with declared entries and bytes.
   * @evidence contracts/performance.md#reuse-equivalent-work Only this exact publication's current proof plus unchanged artifact inputs authorizes reuse, including resolved absence.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This predicate borrows the session-owned publication and acquires no lasting proof or process.
   * @evidence contracts/portability.md#os-neutral-implementation SDK process observation remains with its owner and artifact checks use Node native filesystem APIs.
   */
  export async function isStaleResident(
    published: IPublishedArtifactsResident,
    options: { signal?: AbortSignal } = {},
  ): Promise<boolean> {
    options.signal?.throwIfAborted();
    if (published.discovery.status !== "resolved") return true;
    const current = await published.discovery.isCurrent(options);
    options.signal?.throwIfAborted();
    if (!current) return true;
    return inputsAreStale(published);
  }

  /**
   * Whether changed sources can add to a published set.
   *
   * A complete generation names every source without saying which of them
   * moved, so its sources count from the time the set was asked for. The first
   * request of a session therefore asks once, unless a source changed while it
   * ran.
   *
   * A pattern is matched by its fixed ends alone. That can ask once too often,
   * and never misses a source the sidecar would match.
   *
   * @param realpath The native path lookup; the system's own by default.
   * @param platform The system the paths belong to; the running one by default.
   * @evidence contracts/common.md#principled-implementation The sidecar states which sources can add to its set, and the native generation states which changed; both are compared as physical paths, links resolved and a mapped drive kept, the spelling the sidecar publishes.
   * @evidence contracts/common.md#clear-and-simple-design One predicate joins the two statements; the session only acts on its answer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The sidecar's glob dialect is not reimplemented; the comparison is a stated superset of it.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains the complete generation's time bound and the direction in which matching errs.
   * @evidence contracts/performance.md#efficient-algorithms A complete set answers without a file access. Otherwise each changed source costs a path resolution and each source of a complete generation one stat, stopping at the first match.
   * @evidence contracts/performance.md#reuse-equivalent-work A change no pending pattern covers keeps the published set, which spares the sidecar a Program.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This predicate borrows its operands and returns a boolean.
   * @evidence contracts/portability.md#os-neutral-implementation Paths compare with forward slashes and without case, so a case-insensitive file system cannot hide a change.
   */
  export function mayGrow(
    published: Pick<IPublishedArtifactsResident, "pending">,
    changes: readonly TtscGraphSessionState.IChange[],
    realpath: (location: string) => string = fs.realpathSync.native,
    platform: NodeJS.Platform = process.platform,
  ): boolean {
    const pending = published.pending;
    if (pending === undefined) return false;
    const matchers = pending.sources.map(ArtifactPattern.matcher);
    for (const change of changes)
      for (const source of change.sources) {
        const file = path.resolve(change.project, source);
        if (change.complete && !movedSince(file, pending.since)) continue;
        if (matchers.length === 0) return true;
        const physical = ArtifactPattern.comparable(
          physicalPath(file, realpath, platform),
        );
        if (matchers.some((matches) => matches(physical))) return true;
      }
    return false;
  }
}

/** Whether the written set is gone or one of its inputs changed. */
function inputsAreStale(
  published: Omit<IPublishedArtifacts, "discovery">,
): boolean {
  // The written set is one of its own inputs, by existence alone. It lives in
  // the system temp directory, which is swept on a schedule this session has no
  // say in, and the server is handed the path on every request — so once it is
  // gone every later request fails as a broken exchange, and the only cure is
  // restarting the editor. That is the outcome an unpublished answer's watch
  // list exists to avoid, and it would be odd to accept it here.
  //
  // Existence and nothing else. The file is written after this answer's
  // fingerprint was taken, so folding its size or time into that state would
  // report stale forever.
  if (published.file !== null && !fs.existsSync(published.file)) return true;
  return (
    ArtifactInputs.fingerprint(
      published.inputs,
      ArtifactInputs.statesOf(published.inputs),
    ) !== published.fingerprint
  );
}

/** Whether an existing file was written, replaced or renamed since a time. */
function movedSince(file: string, since: number): boolean {
  try {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    return stat !== undefined && Math.max(stat.mtimeMs, stat.ctimeMs) >= since;
  } catch (error) {
    if (ArtifactInputs.isMissing(error)) return false;
    throw error;
  }
}

/** A file's physical path, or its own spelling once it is gone. */
function physicalPath(
  file: string,
  realpath: (location: string) => string,
  platform: NodeJS.Platform,
): string {
  try {
    return nativeRealpath(file, realpath, platform);
  } catch (error) {
    if (!ArtifactInputs.isMissing(error)) throw error;
    return file;
  }
}
