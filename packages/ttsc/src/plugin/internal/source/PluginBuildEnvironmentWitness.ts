import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { EnvironmentInputDigests } from "../../../compiler/internal/input/EnvironmentInputDigests";
import { E2ETrace } from "../../../internal/E2ETrace";
import { RuntimeFilesystem } from "../../../launcher/internal/runtime/RuntimeFilesystem";
import { GoToolRuns } from "./GoToolRuns";
import { PluginContentIdentities } from "./PluginContentIdentities";
import { readPosixDirectoryEntries } from "./readPosixDirectoryEntries";
import { windowsGoEnvironment } from "./windowsGoEnvironment";

/**
 * Native path metadata and ambient lookup variables actually observed while
 * reading a plugin build environment.
 *
 * The environment digest reads the Go tool, the file `go env -w` writes, the
 * executables the C toolchain commands name, and GOROOT
 * (`hashPluginBuildEnvironment`). Their metadata, taken before their content is
 * read, is what a later observer compares: a process keeping its reading
 * (`processPluginBuildEnvironment`), and a build proving the toolchain it ran
 * is the one its key read. Change time can reveal a write even when size and
 * modification time are restored.
 *
 * Executables and mutable SDK files without a settled device clock carry a
 * digest that validation reads again (#2197, #3337). A mutable SDK directory
 * needs a proven listing clock and settled stamps to omit its entries (#3371).
 * Other inputs assume the filesystem distinguishes contributing edits in the
 * captured identity and timestamps. A rewrite preserving all metadata on those
 * inputs is outside this proof.
 *
 * Native executable lookup variables are recorded at the lookup, because a
 * shared worker can observe a transient parent value between the request and
 * final snapshots.
 *
 * @evidence contracts/common.md#principled-implementation Pre-read identity and write metadata witness external dependencies not carried by variables under the documented metadata-distinguishability premise; a refused dependency makes the complete reading unusable.
 * @evidence contracts/common.md#clear-and-simple-design Record construction, refusal and validation share one metadata representation; the caller owns the reading and its lifetime.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Validation inspects real paths instead of replacing filesystem behavior or accepting a stable pathname as proof of unchanged contents.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain provenance, replacement detection and both consuming boundaries; member documentation states refusal and validation meaning.
 * @evidence contracts/portability.md#os-neutral-implementation Node bigint stat follows the content reader's targets, while lstat and readlink separately witness link identity and target spelling; no platform name supplies case or identity policy.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms This namespace defines the record and operations; add and holds own observation/validation processing.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Consumers own environment reuse; the namespace itself retains no reading.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each live observation map has one weakly keyed command count. Its caller owns the entries and the lifetime of the map.
 */
export namespace PluginBuildEnvironmentWitness {
  /**
   * Recover the exact native path and kind of a filesystem witness key. Supply
   * its recorded value to carry any required content or listing digest across a
   * native polling boundary (#3382).
   *
   * @evidence contracts/common.md#principled-implementation The namespace's encoding distinguishes followed metadata, links, directory identity, and non-filesystem observations.
   * @evidence contracts/common.md#clear-and-simple-design Consumers use one decoder and retain their own observation policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Returns the original path spelling without resolving parent traversal or decoding raw bytes into a lossy string.
   * @evidence contracts/common.md#meaningful-documentation Identifies the returned native path and its observation kind.
   * @evidence contracts/portability.md#os-neutral-implementation Qualified keys preserve native path strings and opaque byte spellings.
   * @evidence contracts/performance.md#efficient-algorithms Checks fixed prefixes and slices the matched spelling. A listing digest follows the NUL after the metadata.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Decoding retains no result.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Allocates no native resource.
   */
  export function pathOf(
    key: string,
    recorded?: string,
  ):
    | { file: string; kind: "stat" | "link" | "directory"; digest?: string }
    | undefined {
    if (key === TOOLCHAIN_PROBE || key.startsWith(ENVIRONMENT_PREFIX))
      return undefined;
    if (key.startsWith(CONTENT_PREFIX))
      return {
        file: key.slice(CONTENT_PREFIX.length),
        kind: "stat",
        ...(recorded !== undefined && { digest: recorded }),
      };
    if (key.startsWith(LISTING_PREFIX))
      return {
        file: key.slice(LISTING_PREFIX.length),
        kind: "stat",
        ...(recorded !== undefined && {
          digest: recorded.slice(recorded.indexOf("\0") + 1),
        }),
      };
    if (key.startsWith(DIRECTORY_PREFIX))
      return { file: key.slice(DIRECTORY_PREFIX.length), kind: "directory" };
    if (key.startsWith(LINK_PREFIX))
      return { file: key.slice(LINK_PREFIX.length), kind: "link" };
    return { file: key, kind: "stat" };
  }

  /**
   * Group native observations by usable watch spelling. Raw paths retain their
   * exact keys and use their nearest UTF-8 ancestor for notification delivery.
   * A POSIX path with parent traversal must first resolve natively, and keeps
   * polling its original spelling so an alias retarget remains observable.
   *
   * @evidence contracts/common.md#principled-implementation Replays the original metadata keys, including raw path bytes, and assigns a representable watch anchor.
   * @evidence contracts/common.md#clear-and-simple-design The owner of key encoding also translates it to watch registrations.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the registration path is translated; literal raw path keys remain intact.
   * @evidence contracts/common.md#meaningful-documentation Specifies the reason for assigning a raw input an ancestor watch.
   * @evidence contracts/portability.md#os-neutral-implementation Raw POSIX components are shortened before UTF-8 decoding. POSIX parent traversal resolves through the native filesystem before selecting an anchor.
   * @evidence contracts/performance.md#efficient-algorithms Visits each witness entry. Raw decoding can visit its ancestors, and a POSIX parent traversal can require native realpath across its existing ancestry. No payload bytes are read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Groups belong to the current load.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The result borrows witness strings and holds no handle.
   */
  export function watchInputs(
    witnesses: readonly Record[],
    projectRoot: string,
  ): {
    [anchor: string]: {
      entries: [string, string][];
      recursive?: true;
      poll?: true;
    };
  } {
    const groups = new Map<
      string,
      { entries: [string, string][]; recursive?: true; poll?: true }
    >();
    for (const witness of witnesses)
      for (const [key, signature] of witness) {
        if (key === TOOLCHAIN_PROBE) continue;
        const file = pathOf(key)?.file ?? projectRoot;
        const traverses =
          process.platform !== "win32" &&
          path.isAbsolute(file) &&
          /(?:^|\/)\.\.(?:\/|$)/.test(file);
        const location = traverses ? nativeWatchLocation(file) : file;
        let raw = RuntimeFilesystem.rawRealpath(location);
        const recursive = raw !== undefined;
        let anchor = projectRoot;
        if (raw !== undefined) {
          // The root itself always has a spelling.
          while (!Buffer.from(raw.toString()).equals(raw))
            raw = raw.subarray(0, Math.max(raw.lastIndexOf(47), 1));
          anchor = raw.toString();
        } else if (path.isAbsolute(location)) {
          anchor = path.resolve(location);
        }
        const group: {
          entries: [string, string][];
          recursive?: true;
          poll?: true;
        } = groups.get(anchor) ?? { entries: [] };
        group.entries.push([key, signature]);
        if (recursive) group.recursive = true;
        if (traverses) group.poll = true;
        groups.set(anchor, group);
      }
    return Object.fromEntries(groups);
  }

  /** Recover a native anchor while keeping the original lookup in the witness. */
  function nativeWatchLocation(file: string): string {
    for (let location = file; ; location = path.dirname(location)) {
      try {
        return RuntimeFilesystem.realpathWitness(location);
      } catch {
        // Its parent may resolve, and the root always does.
      }
    }
  }

  /**
   * Each witnessed path's metadata when it was first read. Link observations
   * use qualified internal keys so link spelling and followed target state
   * remain separate dependencies.
   *
   * @evidence contracts/common.md#principled-implementation Capture operations preserve first observations in this map, with explicit refusal replacing a value by an unusable sentinel. The mutable Map type itself does not prevent arbitrary caller overwrites or validate provenance.
   * @evidence contracts/common.md#clear-and-simple-design The record carries only dependencies and their signatures; witness operations own interpretation and consumers own retention.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The representation stores observed native state rather than predeclared expected results.
   * @evidence contracts/common.md#meaningful-documentation The native description identifies first-read provenance, which is the nonobvious meaning of this otherwise ordinary map.
   * @evidence contracts/portability.md#os-neutral-implementation Keys preserve readers' native path spellings with disjoint internal link qualifiers; values contain Node metadata and observed target spelling, not a guessed filesystem case policy.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms The map type supplies a representation; capture and validation operations choose their algorithms.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The record does not decide whether consumers may reuse an environment reading.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Record lifetime belongs to the creating consumer; the type does not retain its own instances.
   */
  export type Record = Map<string, string>;

  /**
   * Record `file`'s metadata before reading it, unless already recorded.
   * `observed` reuses a stat the caller just took before the same read, or null
   * when that native stat failed.
   *
   * @evidence contracts/common.md#principled-implementation First-write retention keeps the earliest metadata even when a path contributes more than once; caller-provided metadata is from the same pre-read observation.
   * @evidence contracts/common.md#clear-and-simple-design Optional output makes one reader usable with or without a witness and leaves signature encoding in one helper.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Observation uses native stat state; absent witnessing does not alter the content read or fake validity.
   * @evidence contracts/common.md#meaningful-documentation Native prose states first-observation semantics and the provenance required for the optional stat, with a blank line before tags.
   * @evidence contracts/portability.md#os-neutral-implementation Metadata comes from Node bigint stat for the actual path; callers can reuse precisely that native observation.
   * @evidence contracts/performance.md#efficient-algorithms Map membership/set processes path keys; an unseen dependency without supplied metadata performs native stat/path lookup, then formats bigint fields. Native/key/numeric-text costs remain despite expected constant-time map indexing; supplied stat provenance is a caller premise.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated dependencies reuse the first signature and a caller's pre-read stat avoids repeating the equivalent syscall.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the witness map and its release; this operation adds one dependency without retaining another handle.
   */
  export function add(
    witness: Record | undefined,
    file: string,
    observed?: fs.BigIntStats | null,
  ): void {
    if (witness === undefined || witness.has(file)) return;
    witness.set(file, signature(file, observed));
  }

  /**
   * Read the mutable SDK directory once for the walk and its witness. Without a
   * settled directory stamp on a device that proved membership changes, compare
   * the entry names and kinds again at validation (#3371).
   *
   * @evidence contracts/common.md#principled-implementation The pre-read stat protects the directory identity. A probe must have moved both directory clocks on this device before older stamps can stand for the listing.
   * @evidence contracts/common.md#clear-and-simple-design The walk and the validator use one ordered directory reader and one representation of names and kinds.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing reference or unproven device requires the full listing. A failed read propagates to the walk.
   * @evidence contracts/common.md#meaningful-documentation States the reuse condition and when validation enumerates the directory again.
   * @evidence contracts/portability.md#os-neutral-implementation The store supplies device evidence. Raw POSIX names remain byte strings when Unicode cannot represent them.
   * @evidence contracts/performance.md#efficient-algorithms Sorts one directory for deterministic traversal. Only an ambiguous POSIX listing needs a second byte query. Unsettled directories add one digest. String names containing surrogates require a separate byte sort for that digest.
   * @evidence contracts/performance.md#reuse-equivalent-work The captured proof uses the walk's own listing. Validation shares each current observation within the synchronous batch.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the returned entries. The witness retains a fixed-size digest per unproved listing and no directory handle.
   */
  export function sdkEntries(
    directory: string,
    witness?: Record,
    references?: ReadonlyMap<bigint, bigint>,
    listings?: ReadonlySet<bigint>,
  ): ReturnType<typeof readEntries> {
    if (witness === undefined) return readEntries(directory);
    const stat = directoryStat(directory);
    const entries = readEntries(directory);
    if (
      references !== undefined &&
      listings?.has(stat.dev) &&
      PluginContentIdentities.separable(references, stat)
    )
      add(witness, directory, stat);
    else {
      const key = LISTING_PREFIX + directory;
      if (!witness.has(key)) {
        const observed = signature(directory, stat);
        // A root or link may already have the same ordinary observation.
        // The listing includes that stamp. Keep any earlier disagreement.
        if (witness.get(directory) === observed) witness.delete(directory);
        witness.set(key, listingSignature(observed, entries));
      }
    }
    return entries;
  }

  function directoryStat(directory: string): fs.BigIntStats {
    return fs.statSync(RuntimeFilesystem.rawRealpath(directory) ?? directory, {
      bigint: true,
    });
  }

  // A raw parent or an ambiguous name requires the byte listing. Node can
  // also encounter ENOENT when it tries to classify a lossy string name.
  function readEntries(
    dir: string,
  ): (
    | fs.Dirent<string>
    | ReturnType<typeof readPosixDirectoryEntries>[number]
  )[] {
    const posix = process.platform !== "win32";
    const raw = posix ? RuntimeFilesystem.rawRealpath(dir) : undefined;
    if (raw === undefined) {
      try {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        if (!posix || !entries.some((entry) => entry.name.includes("\ufffd")))
          return entries.sort((a, b) =>
            a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
          );
      } catch (error) {
        if (!posix || (error as NodeJS.ErrnoException).code !== "ENOENT")
          throw error;
      }
    }
    return readPosixDirectoryEntries(raw ?? dir).sort((a, b) =>
      Buffer.compare(a.name, b.name),
    );
  }

  function listingSignature(
    observed: string,
    entries: ReturnType<typeof readEntries>,
  ): string {
    // Go's ReadDir orders by bytes. Keep the SDK walk's existing order and
    // reorder only for the digest when UTF-16 can disagree (#3382).
    if (
      entries.some(
        ({ name }) => typeof name === "string" && /[\ud800-\udfff]/.test(name),
      )
    )
      entries = entries
        .map((entry) => ({
          entry,
          bytes:
            typeof entry.name === "string"
              ? Buffer.from(entry.name)
              : entry.name,
        }))
        .sort((a, b) => Buffer.compare(a.bytes, b.bytes))
        .map(({ entry }) => entry);
    const hash = crypto.createHash("sha256");
    for (const entry of entries) {
      hash.update(
        entry.isDirectory()
          ? "d"
          : entry.isFile()
            ? "f"
            : entry.isSymbolicLink()
              ? "l"
              : "o",
      );
      // Native filenames cannot contain NUL.
      hash.update(entry.name);
      hash.update("\0");
    }
    return observed + "\0" + hash.digest("hex");
  }

  /**
   * Replace verified fallback listings with their now settled stamps. Call only
   * after validating the record under this store's clock.
   *
   * The names are read once more. An entry that arrived between the listing and
   * the reference can share the stamp of the listing, because the clock of a
   * filesystem is coarse (samchon/ttsc#3838). Once the reference is later, no
   * further entry can.
   *
   * @evidence contracts/common.md#principled-implementation The names read after the reference must equal the listing, and the same stamp must hold before and after that read. Any later entry gets a later stamp.
   * @evidence contracts/common.md#clear-and-simple-design The record owner can persist an upgrade without running the Go command again. The return value reports whether any row changed.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing device proof, a changed directory, another set of names or a conflicting ordinary row keeps the listing.
   * @evidence contracts/common.md#meaningful-documentation States the validation precondition and upgrade rule.
   * @evidence contracts/portability.md#os-neutral-implementation Native metadata including raw POSIX paths and the measured device capability decide eligibility.
   * @evidence contracts/performance.md#efficient-algorithms A key scan adds a stat for each retained fallback listing. Only one whose stamp settled is enumerated and asked for its stamp again.
   * @evidence contracts/performance.md#reuse-equivalent-work One last enumeration replaces those of every later use, which compares the stamp alone.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Updates the caller's record in place and owns no resource.
   */
  export function promoteListings(
    witness: Record,
    store: Pick<PluginContentIdentities.Store, "references" | "listings">,
  ): boolean {
    let changed = false;
    for (const key of witness.keys()) {
      if (!key.startsWith(LISTING_PREFIX)) continue;
      const directory = key.slice(LISTING_PREFIX.length);
      try {
        const stat = directoryStat(directory);
        if (
          !store.listings.has(stat.dev) ||
          !PluginContentIdentities.separable(store.references, stat)
        )
          continue;
        const current = signature(directory, stat);
        const listing = witness.get(key)!;
        if (
          !listing.startsWith(current + "\0") ||
          (witness.has(directory) && witness.get(directory) !== current) ||
          // Read after the reference was taken, between two equal stamps.
          listing !== listingSignature(current, readEntries(directory)) ||
          signature(directory, directoryStat(directory)) !== current
        )
          continue;
        witness.set(directory, current);
        witness.delete(key);
        changed = true;
      } catch {
        // The ordinary validation will recheck the listing on the next use.
      }
    }
    return changed;
  }

  /**
   * Record a directory's current target without treating changes to unrelated
   * children as a new working directory.
   *
   * @evidence contracts/common.md#principled-implementation Physical spelling and native device, inode and access-related metadata qualify the directory used for Go lookup.
   * @evidence contracts/common.md#clear-and-simple-design A separate key distinguishes directory identity from a file or link signature.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Directory content changes have their own witnesses. Full directory timestamps would refuse otherwise equivalent lookups.
   * @evidence contracts/common.md#meaningful-documentation The prose states which changes this witness leaves to other inputs.
   * @evidence contracts/portability.md#os-neutral-implementation Native stat and realpath follow directory aliases across supported platforms, with a common unavailable marker.
   * @evidence contracts/performance.md#efficient-algorithms One unseen key needs metadata and physical spelling unless the caller already observed them. No contents are read.
   * @evidence contracts/performance.md#reuse-equivalent-work The first observation for the directory survives repeats in one caller-owned record.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The witness owner retains the serialized identity and no native handles are acquired.
   */
  export function addDirectoryIdentity(
    witness: Record,
    directory: string,
    observed?: fs.BigIntStats,
    physical?: string,
  ): void {
    const key = DIRECTORY_PREFIX + directory;
    if (!witness.has(key))
      witness.set(key, directorySignature(directory, observed, physical));
  }

  /**
   * Witness a link itself before following it, including a missing target.
   * Target metadata remains a separate observation through add.
   *
   * @evidence contracts/common.md#principled-implementation First-observation retention records native link metadata and target spelling separately from followed-target state. A successfully observed changed spelling changes this witness; unavailable lstat/readlink yields the helper's missing marker, which does not distinguish every failure cause.
   * @evidence contracts/common.md#clear-and-simple-design Qualified keys keep link and target observations in the same caller-owned record, and holds dispatches to their respective native observations.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A link's existence does not certify its target; native lstat and readlink preserve missing-target and retargeting distinctions without replacing filesystem operations.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes the link observation from add's target observation and states pre-follow timing.
   * @evidence contracts/portability.md#os-neutral-implementation Node lstat and readlink inspect the native link or junction and its target spelling without an OS-based case or existence assumption.
   * @evidence contracts/performance.md#efficient-algorithms Qualified-key construction/map indexing process path text; an unseen link uses native lstat/readlink and serializes bigint/target spelling. Native component/link lookup and all numeric/path/target bytes contribute work; no file content is read.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated link observations retain their first signature in this record rather than replacing evidence of a race.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the record; the operation retains no native handle.
   */
  export function addLink(witness: Record | undefined, file: string): void {
    const key = LINK_PREFIX + file;
    if (witness === undefined || witness.has(key)) return;
    witness.set(key, linkSignature(file));
  }

  /**
   * Retain an ambient native lookup variable at the exact lookup that used it.
   * A different repeated observation refuses the reading. A captured transient
   * value can reveal an ABA interval hidden by initial/final snapshots; a value
   * never observed here is not detected by this record.
   *
   * The plugin cache stores these records, so the record holds a digest of the
   * value (samchon/ttsc#3916). A stored row that holds a plain value matches no
   * digest, and the answer of the next reading replaces its file.
   *
   * @evidence contracts/common.md#principled-implementation First observed native lookup inputs remain paired with the digest and are compared with current host inputs before publication and reuse. The digest of an unset variable differs from the one of an empty value.
   * @evidence contracts/common.md#clear-and-simple-design Disjoint environment keys share the existing caller-owned witness and validation boundary. `EnvironmentInputDigests` owns the stored form of a value.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Actual observed variables qualify native selection without writing the parent's shared environment or inventing a tool identity.
   * @evidence contracts/common.md#meaningful-documentation The prose distinguishes lookup-time authority from request and final snapshots.
   * @evidence contracts/portability.md#os-neutral-implementation Native executable selection supplies the variable value it observed; holds uses lowercase-name matching on Windows and direct name lookup elsewhere, without writing host variables.
   * @evidence contracts/performance.md#efficient-algorithms Name qualification/map indexing and one hash process supplied name/value bytes on every observation, including repeats. Equal observations keep the first value; a different value sets the refusal sentinel, with no native subprocess or file-content read here.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated equal observations reuse the first signature; a different observation refuses the complete reading.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns and releases the record; this operation retains no process or environment handle.
   */
  export function addEnvironment(
    witness: Record | undefined,
    name: string,
    value: string | undefined,
  ): void {
    if (witness === undefined) return;
    const key = ENVIRONMENT_PREFIX + name;
    const recorded = EnvironmentInputDigests.digest(value ?? null);
    if (witness.has(key) && witness.get(key) !== recorded)
      witness.set(key, UNWITNESSABLE);
    else if (!witness.has(key)) witness.set(key, recorded);
  }

  /**
   * Record `file` as a path whose state could not be witnessed, so the record
   * never holds and nothing kept under it is reused.
   *
   * @evidence contracts/common.md#principled-implementation The refusal sentinel cannot equal a metadata signature, so an incomplete environment never passes holds.
   * @evidence contracts/common.md#clear-and-simple-design One sentinel uses the existing record format rather than adding a parallel error collection.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unreadable dependency refuses reuse rather than substituting an assumed valid reading.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the effect on every consumer of the record, not merely the stored value.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This operation stores a sentinel and performs no native path lookup.
   * @evidence contracts/performance.md#efficient-algorithms An optional supplied-map write processes the key and replaces its value with a fixed sentinel; it performs no native observation, content scan or separate dependency traversal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work It invalidates a witness rather than sharing a computation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Record lifetime belongs to the caller.
   */
  export function refuse(witness: Record | undefined, file: string): void {
    witness?.set(file, UNWITNESSABLE);
  }

  /**
   * Retain the dependencies of a nested reading. If two observations of an
   * input disagree, their combined reading has no proof for that input. A
   * refusal stays in force across subsequent reads.
   *
   * Two states that differ in nothing but the change time keep the older one.
   * It holds no more, so the combination is as unproved as a refused one, but
   * {@link renew} can still settle it by the content. Which one is older is read
   * from the change times, so this assumes a clock that was not set back
   * between the two observations.
   *
   * @evidence contracts/common.md#principled-implementation New observations extend the caller's proof. Conflicting or refused observations leave proof of the combined reading unavailable; a moved change time alone leaves the state a later reading of the content is compared with.
   * @evidence contracts/common.md#clear-and-simple-design The witness owner interprets the refusal sentinel when composing readings.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An earlier positive stat cannot hide a nested refusal, and a later positive stat cannot recover it.
   * @evidence contracts/common.md#meaningful-documentation Describes how repeated observations and explicit refusal affect combined proof.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Map keys retain their supplied spelling without a new lookup.
   * @evidence contracts/performance.md#efficient-algorithms A single pass over the nested rows probes the existing observations without native I/O.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller already owns both observations.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The target keeps one signature per key. No handle or additional collection is retained.
   */
  export function join(target: Record | undefined, source: Record): void {
    if (target === undefined) return;
    for (const [key, observed] of source) {
      const previous = target.get(key);
      if (previous === undefined) target.set(key, observed);
      else if (previous === observed) continue;
      else if (!differsInChangeTime(previous, observed)) refuse(target, key);
      else if (changeTime(observed) < changeTime(previous))
        target.set(key, observed);
    }
  }

  /**
   * Require Go to select the toolchain again before this reading can be reused.
   * The current build can still validate the paths it actually observed.
   *
   * @evidence contracts/common.md#principled-implementation Marks unproved delegated toolchain selection separately from a changed input in the current build.
   * @evidence contracts/common.md#clear-and-simple-design The marker follows the same witness through worker transfer and composed readings.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Does not treat the observed SDK as proof of future Go dispatch.
   * @evidence contracts/common.md#meaningful-documentation Distinguishes observation validation from permission to reuse.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Writes a private map key and performs no native observation.
   * @evidence contracts/performance.md#efficient-algorithms Adds one fixed map entry.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Withdraws historical reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the witness map.
   */
  export function requireToolchainProbe(witness: Record | undefined): void {
    witness?.set(TOOLCHAIN_PROBE, "");
  }

  /**
   * Check dispatch eligibility without repeating native witness validation. The
   * caller still checks whether the recorded inputs hold.
   *
   * @evidence contracts/common.md#principled-implementation A recorded probe requirement excludes dispatch reuse independently of whether the observed paths still hold.
   * @evidence contracts/common.md#clear-and-simple-design The witness owns interpretation of its private dispatch marker.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Absence of the marker does not substitute for the caller's validity check.
   * @evidence contracts/common.md#meaningful-documentation Distinguishes dispatch eligibility from current native validation.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This reads one private map key without native lookup.
   * @evidence contracts/performance.md#efficient-algorithms One map lookup avoids repeating a validation already performed by the caller.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The predicate does not retain a validity verdict.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the witness.
   */
  export function hasToolchainProof(witness: Record): boolean {
    return !witness.has(TOOLCHAIN_PROBE);
  }

  /**
   * Whether a recorded answer can replace a fresh native reading. A store
   * supplies its references to retire temporary byte checks once eligible.
   *
   * @evidence contracts/common.md#principled-implementation Requires proved dispatch as well as unchanged path and environment observations.
   * @evidence contracts/common.md#clear-and-simple-design Stored answers and process-local lookups share the same boundary.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No witness with unproved selection returns a cache hit.
   * @evidence contracts/common.md#meaningful-documentation States when a record can replace a native reading.
   * @evidence contracts/portability.md#os-neutral-implementation Native path and environment observations stay with holds.
   * @evidence contracts/performance.md#efficient-algorithms One map check rejects delegated readings before a validation walk.
   * @evidence contracts/performance.md#reuse-equivalent-work Qualified readings share the caller's synchronous observations through holds.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no witness or results.
   */
  export function reusable(
    witness: Record,
    currentReadings?: Map<string, string>,
    references?: ReadonlyMap<bigint, bigint>,
  ): boolean {
    return (
      hasToolchainProof(witness) &&
      holds(witness, undefined, currentReadings, references)
    );
  }

  /**
   * Check whether a prior reading covers every newly observed launcher input.
   * Callers still validate the rest of the prior evidence at admission.
   *
   * @evidence contracts/common.md#principled-implementation Every current selection observation must exist in the prior reading with the same signature, and an unproved prior dispatch cannot qualify.
   * @evidence contracts/common.md#clear-and-simple-design Captured observations compare directly before composing answers, separately from filesystem validation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing or contradictory observation declines shared authority.
   * @evidence contracts/common.md#meaningful-documentation The contract states the coverage rule and responsibility for later validation.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This compares previously captured strings and does not access the filesystem.
   * @evidence contracts/performance.md#efficient-algorithms Iterates the current selection observations with one lookup each, without restatting the SDK.
   * @evidence contracts/performance.md#reuse-equivalent-work Matching launcher inputs let callers reuse a prior digest after remaining validation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The comparison owns no retained state or handles.
   */
  export function covers(prior: Record, current: Record): boolean {
    if (!hasToolchainProof(prior)) return false;
    for (const [key, signature] of current)
      if (prior.get(key) !== signature) return false;
    return true;
  }

  /**
   * Whether every native path and ambient variable still matches its
   * observation. The existing private opt-in trace retains the first actual
   * mismatch without repeating its lookup or changing the refusal, and for a
   * witness that holds, how many native observations the check took rather than
   * found in `currentReadings`. An optional observation label separates
   * preparation and build epochs in that trace; it does not change validation
   * or authorize publication. A supplied native observation map belongs to one
   * synchronous batch only. A Go command expires its entries even within a
   * loop. Callers must clear it after an await, delivery, environment mutation
   * or publication boundary. `host` carries the ambient variables and the
   * platform whose naming rule finds them, by default those of this process.
   *
   * @evidence contracts/common.md#principled-implementation Universal comparison requires every dependency to match its pre-read signature and immediately rejects a refused or changed path.
   * @evidence contracts/common.md#clear-and-simple-design Validation uses the same signature helper as capture, keeping identity and timestamp policy in one place.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every recorded dependency is inspected. Mutable SDK inputs are recorded individually; the packaged SDK reader explicitly relies on the installed package's versioned contents.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the universal unchanged-metadata condition and tags remain separated from it.
   * @evidence contracts/portability.md#os-neutral-implementation Validation reads actual Node metadata using the same link-following semantics as capture.
   * @evidence contracts/performance.md#efficient-algorithms Validation stops on mismatch. Windows aliases share one lazy name index per validation. Unsettled SDK directories need a sorted listing. Unsettled executables and SDK files require a byte read and digest per distinct path per batch.
   *
   * @evidence contracts/performance.md#reuse-equivalent-work One launch count check per supplied batch map prevents sharing across Go commands. Each witness compares its own expected state with the current observations.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The weak key records one count per live batch. Only the caller retains the map and its observations.
   */
  export function holds(
    witness: Iterable<readonly [string, string]>,
    observation?: string,
    currentReadings?: Map<string, string>,
    references?: ReadonlyMap<bigint, bigint>,
    host: Pick<NodeJS.Process, "env" | "platform"> = process,
  ): boolean {
    // A single selection loop can run Go between two answers (#3242).
    if (currentReadings !== undefined) {
      const runs = GoToolRuns.count();
      if (batchRuns.get(currentReadings) !== runs) {
        if (currentReadings.size !== 0) currentReadings.clear();
        batchRuns.set(currentReadings, runs);
      }
    }
    const read = environmentReader(host);
    let observed = 0;
    for (const [file, recorded] of witness) {
      if (file === TOOLCHAIN_PROBE) continue;
      // Once the change tick has ended, rebuild a persisted byte witness
      // under the ordinary metadata proof instead of hashing on every load.
      if (
        references !== undefined &&
        file.startsWith(CONTENT_PREFIX) &&
        contentObservation(references, file)?.separable
      )
        return false;
      let current = currentReadings?.get(file);
      if (current === undefined) {
        current = currentSignature(file, read);
        currentReadings?.set(file, current);
        ++observed;
        ++nativeObservations;
      }
      if (current !== recorded) {
        E2ETrace.capabilityResolution(
          "plugin-build-environment-witness-mismatch",
          {
            key: file,
            recorded,
            current,
            refused: recorded === UNWITNESSABLE,
            observation,
          },
        );
        return false;
      }
    }
    E2ETrace.capabilityResolution("plugin-build-environment-witness-held", {
      observation,
      observed,
    });
    return true;
  }

  /**
   * How many native observations every {@link holds} of this process has taken.
   * A synchronous batch that shares its readings leaves the count alone, which
   * is how a case proves the sharing without timing it.
   *
   * @evidence contracts/common.md#principled-implementation The check that takes an observation counts it; a shared reading is not counted.
   * @evidence contracts/common.md#clear-and-simple-design One number answers whether a check asked the file system.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The count decides nothing in the product.
   * @evidence contracts/common.md#meaningful-documentation The comment names what is counted and who reads it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation An integer has no platform behavior.
   * @evidence contracts/performance.md#efficient-algorithms One increment beside a native query.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The count authorizes no reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One number per process.
   */
  export function observations(): number {
    return nativeObservations;
  }

  let nativeObservations = 0;
  const batchRuns = new WeakMap<Map<string, string>, number>();

  /**
   * Carry records over files of which nothing but the change time moved.
   *
   * A new hard link moves the change time of a file and leaves its bytes as
   * they are. pnpm links every installation of a package to one file of its
   * store, so an installation elsewhere moves the Go toolchain a build is
   * running with. `reread` takes the reading again, which judges the moved
   * files by their content, and returns its witness when it equals the first
   * one. The records then hold the state that reading saw. Every other
   * difference, a refused row and a moved file the new reading does not cover
   * leave the records as they are.
   *
   * An edit that was taken back, with the modification time restored, looks the
   * same as a link and is accepted too, since the content is again the one the
   * reading had. A caller that has to know of it asks {@link holds}.
   *
   * One equal reading decides. The records state the files as that reading
   * found them, so a link that lands meanwhile does not take it back, and
   * neither does it hide a later edit: the records no longer hold, and the next
   * check compares the content again.
   *
   * @param records The witness of the reading and its projections.
   * @param reread Takes the reading again and returns its witness, or
   *   `undefined` when it differs from the first one.
   * @returns Whether the records now state the new reading.
   * @evidence contracts/common.md#principled-implementation Identity, mode, size and modification time are still the recorded ones and an equal reading of the content covers each moved file, so the recorded reading describes the present files.
   * @evidence contracts/common.md#clear-and-simple-design The witness decides which difference a content comparison may settle; the reader the caller names compares the content.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A moved change time is never ignored: without an equal reading of that file nothing is carried over.
   * @evidence contracts/common.md#meaningful-documentation The prose names the cause, the refusals and the one edit it cannot tell from a link.
   * @evidence contracts/portability.md#os-neutral-implementation The rule compares native metadata fields. It also covers Windows, which moves the change time of a new executable when it first runs.
   * @evidence contracts/performance.md#efficient-algorithms One observation per recorded key, ended by the first difference no reading can settle, and one reading.
   * @evidence contracts/performance.md#reuse-equivalent-work The reading's own records answer for every file that did not move.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the records; a carried row replaces the one it had.
   */
  export function renew(
    records: readonly Record[],
    reread: () => Record | undefined,
  ): boolean {
    const read = environmentReader(process);
    const moved = new Set<string>();
    for (const record of records)
      for (const [key, recorded] of record) {
        if (key === TOOLCHAIN_PROBE || moved.has(key)) continue;
        const current = currentSignature(key, read);
        if (current === recorded) continue;
        if (!differsInChangeTime(recorded, current)) return false;
        moved.add(key);
      }
    if (moved.size === 0) return true;
    const reading = reread();
    if (reading === undefined) return false;
    const carried: [Record, string, string][] = [];
    for (const record of records)
      for (const key of moved) {
        const recorded = record.get(key);
        if (recorded === undefined) continue;
        const signature = reading.get(key);
        if (recorded === signature) continue;
        if (
          signature === undefined ||
          !differsInChangeTime(recorded, signature)
        )
          return false;
        carried.push([record, key, signature]);
        // The clock tick of the new link can still be open.
        const content = reading.get(CONTENT_PREFIX + key);
        if (content !== undefined)
          carried.push([record, CONTENT_PREFIX + key, content]);
      }
    for (const [record, key, signature] of carried) record.set(key, signature);
    return true;
  }

  /**
   * Distinguish a moved native observation from a refused or unproved read. A
   * refusal still cannot authorize reuse.
   *
   * A change time that moved alone is no change here, since a hard link made
   * elsewhere moves it. The witness still does not hold, so {@link holds}
   * refuses its reuse and {@link renew} compares the content.
   *
   * @evidence contracts/common.md#principled-implementation Any other difference from a previously observed signature signals drift. Probe and refusal markers do not claim a native state, and a moved change time alone leaves the question to the content.
   * @evidence contracts/common.md#clear-and-simple-design Reuses the validation owner's current native signatures.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unchanged result here does not qualify a witness for reuse.
   * @evidence contracts/common.md#meaningful-documentation Distinguishes evidence movement from missing authority.
   * @evidence contracts/portability.md#os-neutral-implementation Current signatures use the same native metadata and environment semantics as capture.
   * @evidence contracts/performance.md#efficient-algorithms Reads comparable keys including unsettled executable bytes up to the first mismatch without retaining a second map.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the current native inputs.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no observations or handles.
   */
  export function hasChanged(witness: Record): boolean {
    const read = environmentReader(process);
    for (const [key, recorded] of witness) {
      if (key === TOOLCHAIN_PROBE || recorded === UNWITNESSABLE) continue;
      const current = currentSignature(key, read);
      if (current !== recorded && !differsInChangeTime(recorded, current))
        return true;
    }
    return false;
  }

  /**
   * Observe the exact native keys of a failed workspace for retry comparison.
   *
   * @evidence contracts/common.md#principled-implementation Current signatures are captured with the same key interpretation as validation, even after the original observation moved.
   * @evidence contracts/common.md#clear-and-simple-design This shares native signature decoding with holds.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The result gives only a retry baseline and supplies no proof of the original build or toolchain dispatch.
   * @evidence contracts/common.md#meaningful-documentation The comment identifies the exact keys and the retry owner.
   * @evidence contracts/portability.md#os-neutral-implementation The signature reader preserves raw native paths, link identity and environment naming rules.
   * @evidence contracts/performance.md#efficient-algorithms Each supplied key costs a native metadata observation, executable digest or environment lookup and one retained text pair.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A new terminal verdict requires current observations.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the returned entries. No native handle is retained.
   */
  export function retryBaseline(
    entries: Iterable<readonly [string, string]>,
    changed?: (key: string) => void,
  ): [string, string][] {
    const baseline: [string, string][] = [];
    const read = environmentReader(process);
    for (const [key, previous] of entries) {
      if (key === TOOLCHAIN_PROBE) continue;
      const current = currentSignature(key, read);
      baseline.push([key, current]);
      if (previous !== UNWITNESSABLE && previous !== current) changed?.(key);
    }
    return baseline;
  }

  /**
   * Keep the latest actual native reading for recovery. If only a refusal is
   * available, retain its key for baseline sampling without claiming movement.
   *
   * @evidence contracts/common.md#principled-implementation Native observations replace earlier facts while a later refusal cannot erase the last state observed.
   * @evidence contracts/common.md#clear-and-simple-design Witness encoding and refusal handling stay with their owner.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Recovery acquisition grants neither reusable output nor proof that a refusal means a changed path.
   * @evidence contracts/common.md#meaningful-documentation Describes which state and keys survive into retry comparison.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The operation copies captured witness strings and performs no native I/O.
   * @evidence contracts/performance.md#efficient-algorithms Iterates the incoming keys once, retaining at most one state per native observation key.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Merging observations does not authorize cached answers.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the retained witness map.
   */
  export function retainForRecovery(target: Record, observed: Record): void {
    for (const [key, signature] of observed)
      if (
        pathOf(key) !== undefined &&
        (signature !== UNWITNESSABLE || !target.has(key))
      )
        target.set(key, signature);
  }

  /**
   * Retire temporary byte checks only after matching the captured file and
   * digest under a fresh, settled metadata bracket. A failed probe keeps the
   * original byte requirement for the caller's normal validation. Return
   * whether the caller also needs a clock for directory listings.
   *
   * @evidence contracts/common.md#principled-implementation Both observations match the original signature and an intervening byte read matches the original digest.
   * @evidence contracts/common.md#clear-and-simple-design The process owner shortens file proofs here. The same scan flags fallback directories for promotion after the caller has validated their entries.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither an absent clock nor a mismatch removes a byte requirement.
   * @evidence contracts/common.md#meaningful-documentation The comment distinguishes promotion from validation.
   * @evidence contracts/portability.md#os-neutral-implementation Store references and native device identities govern eligibility.
   * @evidence contracts/performance.md#efficient-algorithms One witness walk, at most one clock acquisition and one content read per eligible executable or SDK file.
   * @evidence contracts/performance.md#reuse-equivalent-work A successful promotion removes all later digest reads for the file from the process witness.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the map and the references are local to this walk.
   */
  export function promoteExecutables(
    witness: Record,
    mint: () => ReadonlyMap<bigint, bigint>,
  ): boolean {
    let references: ReadonlyMap<bigint, bigint> | undefined;
    let listings = false;
    for (const [key, digest] of witness) {
      if (key.startsWith(LISTING_PREFIX)) listings = true;
      if (!key.startsWith(CONTENT_PREFIX)) continue;
      const file = key.slice(CONTENT_PREFIX.length);
      const original = witness.get(file);
      if (original === undefined) continue;
      references ??= mint();
      const before = contentObservation(references, key);
      if (
        before?.separable &&
        before.signature === original &&
        currentSignature(key) === digest &&
        signature(file) === original
      )
        witness.delete(key);
    }
    return listings;
  }

  function contentObservation(
    references: ReadonlyMap<bigint, bigint>,
    key: string,
  ) {
    const file = key.slice(CONTENT_PREFIX.length);
    return PluginContentIdentities.fileObservation(
      references,
      RuntimeFilesystem.rawRealpath(file) ?? file,
    );
  }

  /**
   * Hash an executable or SDK file and optionally require later byte checks.
   * Supply the bytes when the SDK walk has already read them.
   *
   * @evidence contracts/common.md#principled-implementation A distinct witness key binds the physical path to the exact bytes used in the environment digest. Conflicting reads refuse reuse.
   * @evidence contracts/common.md#clear-and-simple-design Capture and validation share this reader. Only capture supplies a witness.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Read failures propagate to the caller. Validation treats them as a mismatch.
   * @evidence contracts/common.md#meaningful-documentation The namespace explains why an open clock tick requires bytes.
   * @evidence contracts/portability.md#os-neutral-implementation Node reads the native path, recovering raw POSIX bytes from its witness spelling.
   * @evidence contracts/performance.md#efficient-algorithms One SHA-256 pass and at most one file read cost linear time and transient bytes.
   * @evidence contracts/performance.md#reuse-equivalent-work The digest supplies the environment key and its witness. Validation batches share current readings.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only path and digest survive the synchronous read.
   */
  export function executableDigest(
    file: string,
    witness?: Record,
    bytes?: Buffer,
  ): string {
    bytes ??= fs.readFileSync(RuntimeFilesystem.rawRealpath(file) ?? file);
    const digest = crypto.createHash("sha256").update(bytes).digest("hex");
    if (witness !== undefined) {
      const key = CONTENT_PREFIX + file;
      const prior = witness.get(key);
      if (prior !== undefined && prior !== digest) refuse(witness, key);
      else witness.set(key, digest);
    }
    return digest;
  }

  function currentSignature(
    file: string,
    read?: (name: string) => string | undefined,
  ): string {
    if (file.startsWith(LISTING_PREFIX)) {
      const dir = file.slice(LISTING_PREFIX.length);
      try {
        return listingSignature(
          signature(dir, directoryStat(dir)),
          readEntries(dir),
        );
      } catch {
        return "missing";
      }
    }
    if (file.startsWith(CONTENT_PREFIX)) {
      try {
        return executableDigest(file.slice(CONTENT_PREFIX.length));
      } catch {
        return "missing";
      }
    }
    if (file.startsWith(ENVIRONMENT_PREFIX)) {
      const name = file.slice(ENVIRONMENT_PREFIX.length);
      const value = (read ?? environmentReader(process))(name);
      return EnvironmentInputDigests.digest(value ?? null);
    }
    if (file.startsWith(LINK_PREFIX))
      return linkSignature(file.slice(LINK_PREFIX.length));
    if (file.startsWith(DIRECTORY_PREFIX))
      return directorySignature(file.slice(DIRECTORY_PREFIX.length));
    return signature(file);
  }

  /** A recorded state no signature equals. */
  const UNWITNESSABLE = "unwitnessable";
  /** NUL cannot occur in a native pathname, so this qualification is disjoint. */
  const CONTENT_PREFIX = "\0executable-content:";
  const LISTING_PREFIX = "\0sdk-listing:";
  const LINK_PREFIX = "\0link:";
  const DIRECTORY_PREFIX = "\0directory:";
  const ENVIRONMENT_PREFIX = "\0environment:";
  const TOOLCHAIN_PROBE = "\0requires-toolchain-probe";

  function environmentReader(
    host: Pick<NodeJS.Process, "env" | "platform">,
  ): (name: string) => string | undefined {
    return host.platform === "win32"
      ? windowsGoEnvironment(host.env)
      : (name) => host.env[name];
  }

  /** Observe the link before its target, under the same metadata premise. */
  function linkSignature(file: string): string {
    try {
      const native = RuntimeFilesystem.rawRealpath(file) ?? file;
      const stat = fs.lstatSync(native, { bigint: true });
      return JSON.stringify([
        stat.dev.toString(),
        stat.ino.toString(),
        stat.size.toString(),
        stat.mtimeNs.toString(),
        stat.ctimeNs.toString(),
        process.platform === "win32"
          ? fs.readlinkSync(native)
          : posixLinkTarget(native),
      ]);
    } catch {
      return "missing";
    }
  }

  /** Preserve native link bytes without changing valid UTF-8 signatures. */
  function posixLinkTarget(file: string | Buffer): string | [string, string] {
    const target = fs.readlinkSync(file, { encoding: "buffer" });
    const spelling = target.toString();
    return Buffer.from(spelling).equals(target)
      ? spelling
      : ["bytes", target.toString("base64url")];
  }

  function directorySignature(
    directory: string,
    observed?: fs.BigIntStats,
    physical?: string,
  ): string {
    try {
      const native = RuntimeFilesystem.rawRealpath(directory) ?? directory;
      const stat = observed ?? fs.statSync(native, { bigint: true });
      if (!stat.isDirectory()) return "missing";
      return JSON.stringify([
        physical ?? RuntimeFilesystem.realpathWitness(native),
        stat.dev.toString(),
        stat.ino.toString(),
        stat.mode.toString(),
        stat.uid.toString(),
        stat.gid.toString(),
      ]);
    } catch {
      return "missing";
    }
  }

  /** Whether two states of a file differ in nothing but the change time. */
  function differsInChangeTime(left: string, right: string): boolean {
    const known = CHANGE_TIME.exec(left);
    return (
      known !== null &&
      left !== right &&
      known[1] === CHANGE_TIME.exec(right)?.[1]
    );
  }

  /** The change time of a state {@link differsInChangeTime} accepted. */
  function changeTime(state: string): bigint {
    return BigInt(CHANGE_TIME.exec(state)![2]!);
  }

  /** A `signature`: everything before its change time, and the change time. */
  const CHANGE_TIME = /^(-?\d+(?::-?\d+){4}):(-?\d+)$/;

  /**
   * The metadata a replacement moves: identity, mode, size, and modification
   * and change times, following links; `missing` when the native stat is
   * unavailable.
   */
  function signature(file: string, observed?: fs.BigIntStats | null): string {
    if (observed === null) return "missing";
    try {
      const stat =
        observed ??
        fs.statSync(RuntimeFilesystem.rawRealpath(file) ?? file, {
          bigint: true,
        });
      return [
        stat.dev,
        stat.ino,
        stat.mode,
        stat.size,
        stat.mtimeNs,
        stat.ctimeNs,
      ].join(":");
    } catch {
      return "missing";
    }
  }
}
