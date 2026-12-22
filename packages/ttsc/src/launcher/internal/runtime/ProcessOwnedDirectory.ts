import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { LockRecord } from "../../../internal/LockRecord";
import { ProcessIdentity } from "../../../internal/ProcessIdentity";
import { RuntimeFilesystem } from "./RuntimeFilesystem";

/**
 * A directory the processes that use it own while they run, identified by one
 * owner record per process inside it, so the directory of a run whose processes
 * were all killed before any could remove it can be told apart from one still
 * in use and reclaimed by another process.
 *
 * A record names its process as `ProcessIdentity` does, and the kernel answers
 * for it. An owner of another process table, such as a container on the same
 * volume, cannot be asked: it renews its own record once a day, and only a
 * record it promised to renew ends, after a month without renewal. A directory
 * that has no record at all ends after a month as well.
 *
 * On Windows and macOS a record has no start time, so a process that received
 * the pid of an ended owner keeps the directory until it ends too.
 *
 * Participants preserve the selected namespace while callers coordinate
 * admission/removal. A realpath spelling alone holds no directory handle
 * against replacement.
 *
 * @evidence contracts/common.md#principled-implementation Per-process records distinguish a directory with any live or uncertain owner from one whose every validated owner ended; age counts only for an owner that cannot be probed and promised to renew its record.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns claim, admission, relinquishment and sweeping over the same record grammar, while process identity and liveness remain with their shared owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown, recently unowned and silent remote directories without a promise are preserved rather than deleted to satisfy a cleanup expectation; generation and runtime locks remain callers' synchronization responsibilities.
 * @evidence contracts/common.md#meaningful-documentation Native purpose and operation comments explain ownership transitions, uncertainty, legacy records and pinned-parent sweeping; documented properties remain free of acknowledgment tags.
 * @evidence contracts/portability.md#os-neutral-implementation Node fs/path and local-host process probes preserve native identity; sweep resolves linked parents before selecting recursive-removal paths and treats links as links.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups lifecycle operations; each concrete operation explains its own record and directory processing cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Ownership effects and observations do not form a reusable result cache at this grouping boundary.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Individual operations define the lifetime of records, their renewal and directories.
 */
export namespace ProcessOwnedDirectory {
  /**
   * One already-performed owner observation. A present numeric PID without a
   * recorded start does not authenticate the original process incarnation;
   * unknown and remote outcomes remain conservative non-absence evidence.
   *
   * @evidence contracts/common.md#principled-implementation Fixed record, validated owner and native-observation fields preserve the reason for a decision without turning a diagnostic into ownership authority.
   * @evidence contracts/common.md#clear-and-simple-design A single record describes either invalid owner evidence or the existing host/process probe result.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Numeric presence is not called original-process liveness, and unknown or remote outcomes are not absence.
   * @evidence contracts/common.md#meaningful-documentation Native prose states incarnation uncertainty and distinguishes diagnostic provenance from policy authority.
   * @evidence contracts/portability.md#os-neutral-implementation Owner coordinates and native errno text retain their actual host/pid boundary without a platform-specific lookup.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This data representation selects no observation algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A record does not cache or share process observations.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The diagnostic carries values only; callers own its sink and lifetime.
   */
  export interface Observation {
    /** Basename of the record actually read in the existing scan. */
    record: string;

    /** Validated record values, absent for malformed or unreadable records. */
    owner?: ProcessIdentity.IOwner;

    /** Result of the existing decoding, identity comparison or native probe. */
    result: "invalid-record" | "remote" | "present" | "absent" | "unknown";

    /** Native code already caught by the operation, if it supplied one. */
    errorCode?: string;

    /**
     * The Linux /proc state that proved an exited owner absent, or `reused`
     * when a later process has its pid.
     */
    state?: string;
  }

  /**
   * How an owned directory relates to its owners. Only abandoned permits
   * reclamation; unknown and unowned preserve the entry. `live` includes a
   * recognized record whose process is not proven gone (including remote-host
   * labels or unavailable native probes), rather than certifying execution. An
   * unowned directory becomes abandoned after a month.
   *
   * @evidence contracts/common.md#principled-implementation Four states separate all-proven-gone recognized records from a record not proven gone, unreadable evidence and absent records; live is conservative non-death classification, while absence cannot authorize reclamation during admission.
   * @evidence contracts/common.md#clear-and-simple-design A literal union carries the cleanup decision without optional diagnostic fields or a second boolean that could contradict it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown or absent evidence remains distinct from deletion authority instead of being collapsed into a false live flag.
   * @evidence contracts/common.md#meaningful-documentation Native prose states which state allows reclamation and why unknown/unowned preserve an entry.
   * @evidence contracts/portability.md#os-neutral-implementation States summarize native directory and local process observations without exposing platform-specific errno as ownership values.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms This literal representation selects no processing algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The state type does not coordinate requests or validate cached ownership.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This value type acquires no owner record, directory or process.
   */
  export type Ownership = "abandoned" | "live" | "unknown" | "unowned";

  /**
   * Create `directory` and record this process as its owner.
   *
   * @param directory The directory this process now owns.
   * @evidence contracts/common.md#principled-implementation Recursive directory creation precedes a host-pid admission record, making a prepared run explicitly attributable to this process before other synchronized callers classify it.
   * @evidence contracts/common.md#clear-and-simple-design Claim reuses admission's record writer instead of maintaining a second owner format.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The current pid and actual hostname establish the claim; no assumed liveness based on a directory name substitutes for its record.
   * @evidence contracts/common.md#meaningful-documentation Native purpose and parameter identify the ownership transition; admission separately documents the persisted claim semantics.
   * @evidence contracts/portability.md#os-neutral-implementation Node's native mkdir and fs record write use the supplied directory spelling; callers pin cleanup authority and serialize shared roots through their runtime lock.
   * @evidence contracts/performance.md#efficient-algorithms Native creation follows path text/missing parent depth and admission constructs host/pid JSON plus its path; record count is one but text/native IO cost is not constant. No sibling runs are scanned.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A claim changes filesystem ownership; a prior claim result cannot replace recording the current process.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the created directory and persisted record; a failed admission can leave a created unowned directory, which the acquiring owner must roll back when it has exclusive authority.
   */
  export function claim(directory: string): void {
    fs.mkdirSync(directory, { recursive: true });
    admit(directory, process.pid);
  }

  /**
   * Record the process `pid` of this host as an owner of `directory`, as one
   * that uses it and may outlive the process that claimed it, such as a program
   * that process spawned. Each pid has its own record name; repeated admission
   * refreshes that pid's claim. An unreadable or malformed owner record leaves
   * the directory's ownership unknown, so cleanup cannot take it as abandoned.
   *
   * The own record also promises renewal: this process touches it once a day
   * until it relinquishes the claim, ends, or finds the record gone.
   *
   * @param directory A directory this process claimed.
   * @param pid The process that owns it too.
   * @param canChange Optional current system-run qualification. A guarded
   *   refresh atomically replaces the leaf without opening the old inode.
   * @evidence contracts/common.md#principled-implementation A pid-named record stores the admitted process's identity, allowing later validation to compare filename identity with its contents and conservatively probe the same native owner; only the process itself can promise to renew it.
   * @evidence contracts/common.md#clear-and-simple-design One writer owns the record grammar shared by initial claim and child admission; callers retain synchronization and process-transfer policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Actual identity values record supported ownership transfer without special-casing a launcher or expected cleanup result.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains child ownership, repeated admission, malformed-record conservatism and renewal; parameters distinguish directory and admitted process.
   * @evidence contracts/portability.md#os-neutral-implementation ProcessIdentity names the process on every platform; record basenames use a numeric pid and path.join rather than platform-specific process-file conventions.
   * @evidence contracts/performance.md#efficient-algorithms Admission obtains the process identity, constructs the pid pathname and serializes/writes one record. Processing/storage follow supplied directory and identity text rather than a fixed byte bound, without listing other owners. The renewal costs one timer and one metadata write a day.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Writing or refreshing ownership is an effect, not a previously computed result that another call can share.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources The renewal timer never keeps the process alive. Records can remain after their process exits until relinquishment or an admitted sweep. Distinct pid/run populations have no historical quota; unknown/live classification and native deletion failures can retain directories indefinitely. Repeated admission overwrites one pid record and restarts its one timer.
   */
  export function admit(
    directory: string,
    pid: number,
    canChange?: (directory: string) => boolean,
  ): void {
    const file = recordPath(directory, pid);
    const own = pid === process.pid;
    const contents = JSON.stringify({
      ...ProcessIdentity.of(pid),
      ...(own ? { renewed: true } : {}),
    });
    if (canChange === undefined) {
      fs.writeFileSync(file, contents, "utf8");
      if (own) renew(file);
      return;
    }
    const requireRun = () => {
      if (!canChange(directory) || !fs.lstatSync(directory).isDirectory())
        throw new Error(`ttsx: unsafe runtime run directory: ${directory}`);
    };
    requireRun();
    const temporary = file + `.${crypto.randomUUID()}.tmp`;
    const descriptor = fs.openSync(temporary, "wx");
    let published = false;
    try {
      try {
        fs.writeFileSync(descriptor, contents, "utf8");
      } finally {
        fs.closeSync(descriptor);
      }
      requireRun();
      fs.renameSync(temporary, file);
      published = true;
      if (own) renew(file);
    } finally {
      if (!published && canChange(directory))
        fs.rmSync(temporary, { force: true });
    }
  }

  /**
   * Own a run beside a process that owns it already, without the runtime
   * directory lock, and answer whether that succeeded.
   *
   * This process publishes its record and only then requires that a process of
   * `beside` still has its record and still runs. That owner existed at every
   * earlier moment, so each removal decided before now found it, and each
   * removal decided from now on finds this record ({@link ownership} lists the
   * records again after its last probe). An owner that ends normally
   * relinquishes its record before it decides, so a record read here precedes
   * that decision too.
   *
   * A false answer proves nothing: the run may be on its way out, and the
   * caller must claim it under the lock. The same question comes before the
   * publication, because a record written into a directory that is being
   * removed would fail that removal. Only an owner that ends between the two
   * questions leaves a record behind with a false answer.
   *
   * Without a recorded start (Windows, macOS) a later process with the pid of
   * an ended owner passes for it. The answer is wrong then only if a cleanup
   * saw the pid free, and the pid was given again while that cleanup still
   * removes the run.
   *
   * @param directory The run directory another process claimed.
   * @param beside The pids that may own it, the likeliest first.
   * @param canChange Optional current system-run qualification.
   * @evidence contracts/common.md#principled-implementation Publishing before observing a running owner orders this record before every removal decision that owner did not already prevent; remote, unknown and absent owners prove no such order and are refused, and without a running owner nothing is written.
   * @evidence contracts/common.md#clear-and-simple-design One publication between two equal questions replaces a lock round for each process of a program; the caller's locked claim remains the only other path.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is retried or assumed: without a proven running owner the answer is false rather than an unprotected claim.
   * @evidence contracts/common.md#meaningful-documentation Prose states the order, why it excludes a removal, why the question comes twice, what a false answer leaves to the caller and the one case a pid cannot decide.
   * @evidence contracts/portability.md#os-neutral-implementation The record files and the shared process identity behave alike on Windows and POSIX; a directory that vanished refuses the record with ENOENT.
   * @evidence contracts/performance.md#efficient-algorithms One record write and at most two record reads and probes for each named pid; the records of a program's earlier processes are never listed.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A running owner is observed anew for every joining process; an earlier observation orders nothing for a later record.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources The record lives as long as one published by a locked claim and leaves with the run directory.
   */
  export function join(
    directory: string,
    beside: readonly number[],
    canChange?: (directory: string) => boolean,
  ): boolean {
    const owned = () =>
      beside.some((pid) => {
        if (pid === process.pid) return false;
        const owner = readRecord(recordPath(directory, pid));
        return (
          owner !== null && ProcessIdentity.observe(owner).result === "present"
        );
      });
    if (!owned()) return false;
    try {
      admit(directory, process.pid, canChange);
    } catch (error) {
      if (RuntimeFilesystem.isMissingPathError(error)) return false;
      throw error;
    }
    return owned();
  }

  /**
   * Relinquish the specified pid's claim while holding the runtime directory
   * lock, and stop renewing it if it is the own one. Other owners and the
   * directory itself remain untouched.
   *
   * @evidence contracts/common.md#principled-implementation Removing only the selected pid record ends that ownership claim without erasing another live process's authority over the same run.
   * @evidence contracts/common.md#clear-and-simple-design One explicit record removal separates relinquishment from whole-directory cleanup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Release does not recursively clear a shared directory or infer that other owners died with the caller.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the required lock, selected-pid behavior and preservation of other owners.
   * @evidence contracts/portability.md#os-neutral-implementation Native fs removal targets the numeric pid record through path.join; force handles an already absent record without relying on shell deletion behavior.
   * @evidence contracts/performance.md#efficient-algorithms One pid-record path is constructed/removed without an owner-directory scan; supplied directory/pid text and native filesystem work still contribute cost.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Relinquishment is an ownership effect that cannot share a previous result as a current release.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources The operation removes one persisted claim; remaining claims and the run directory stay with their other owners and later reclamation policy.
   */
  export function relinquish(directory: string, pid = process.pid): void {
    const file = recordPath(directory, pid);
    if (pid === process.pid) stopRenewal(file);
    fs.rmSync(file, { force: true });
  }

  /**
   * Whether any recognized owner may still run, all ended, or none is recorded
   * at all. An unreadable directory or owner record has unknown ownership. An
   * owner of another process table counts as running until a record it promised
   * to renew is a month old. A recognized running owner takes precedence over
   * malformed evidence; otherwise malformed records yield unknown before an
   * all-gone or unowned result. Only a record without contents that is a month
   * old counts as an ended owner's: a machine crash emptied it. A directory
   * without any record is abandoned too once nothing entered or left it for a
   * month: its owner was killed right before it recorded itself, or released
   * the directory and could not remove it. These are
   * sequential record/probe observations under the namespace and coordination
   * premises stated by the namespace. An answer other than live follows a
   * listing taken after the last probe, which is what lets {@link join} own a
   * run without the caller's lock.
   *
   * @param legacyProcessRoot Also read the former `owner.json` record in a
   *   manifest-less `process-<pid>-<nonce>` dependency cache directory.
   * @evidence contracts/common.md#principled-implementation Validated pid-named records must all prove that their owner ended for abandonment; any other owner wins, malformed evidence stays unknown, and absent records remain unowned until a month has passed, because an owner records itself right after it creates the directory. A month without a promised daily renewal is the only proof another process table can give.
   * @evidence contracts/common.md#clear-and-simple-design One scan aggregates live, uncertain and dead evidence, with record syntax and process liveness delegated to private decoding and the shared predicate.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Directory names alone do not establish ownership; the explicitly supported legacy owner record is checked against its pid-bearing directory grammar.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain unreadable and remote ownership, plus the optional legacy format rather than suggesting every nonlive-looking entry can be removed.
   * @evidence contracts/portability.md#os-neutral-implementation Native directory/record reads and local-host pid probing preserve Windows and POSIX behavior; denied reads remain unknown rather than being classified from error-message text.
   * @evidence contracts/performance.md#efficient-algorithms Each listing examines E names, and each of R owner records is read and probed once with early non-gone exit; one further listing confirms an answer other than live, and only records that joined meanwhile add more. Listing/path text, record-byte read/JSON parsing and native hostname/pid probes contribute cost; names and the current parsed record occupy their actual bytes rather than fixed E/R-only storage.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Owner records and process existence can change; the caller's lock bounds a current decision, not a cached historical result.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The observation opens no retained descriptor and does not acquire or release the directory; its state transfers the decision to cleanup.
   */
  export function ownership(
    directory: string,
    legacyProcessRoot = false,
    observe?: (observation: Observation) => void,
  ): Ownership {
    let owned = false;
    let unknown = false;
    const seen = new Set<string>();
    // A process can join between a listing and the probes that follow it, while
    // the owner it relied on ends before its own probe. The records are listed
    // again until a listing taken after the last probe adds none.
    for (;;) {
      let names: string[];
      try {
        names = fs.readdirSync(directory);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return code === "ENOENT" || code === "ENOTDIR" ? "unowned" : "unknown";
      }
      const records = names.filter(
        (name) =>
          !seen.has(name) &&
          ((name.startsWith(RECORD_PREFIX) && name.endsWith(RECORD_SUFFIX)) ||
            (legacyProcessRoot && name === "owner.json")),
      );
      if (records.length === 0) break;
      for (const name of records) {
        seen.add(name);
        const file = path.join(directory, name);
        const owner = readRecord(file, observe);
        if (owner === null) {
          // Another process writes its record in place, so an empty one is only
          // certain to come from a machine crash once it is old.
          if (LockRecord.emptied(file) && ProcessIdentity.outlived(file))
            owned = true;
          else unknown = true;
          continue;
        }
        const { result, errorCode, state } = ProcessIdentity.observe(owner);
        report(observe, {
          record: name,
          owner,
          result,
          ...(errorCode === undefined ? {} : { errorCode }),
          ...(state === undefined ? {} : { state }),
        });
        if (
          result !== "absent" &&
          !(
            result === "remote" &&
            owner.renewed === true &&
            ProcessIdentity.outlived(file)
          )
        )
          return "live";
        owned = true;
      }
    }
    if (unknown) return "unknown";
    return owned || leftUnowned(directory) ? "abandoned" : "unowned";
  }

  /**
   * Remove the entries of `parent` whose owners are all provably gone. An entry
   * without an owner record is left alone for a month: its process may have
   * created it and not yet recorded itself. Removal takes a link inside an entry as a link,
   * never what it points at, and a failure leaves the entry to a later sweep.
   * There is no retry scheduler or historical quota here. The physical parent
   * spelling is observed before listing, without holding a directory handle;
   * replacement of that physical namespace remains outside this protection.
   *
   * @param parent The directory holding owned entries.
   * @param accepts Which entry names are owned directories.
   * @param legacyProcessRoot Include the prior manifest-less owner format.
   * @param remove How an abandoned entry is removed, given its physical path
   *   and the physical parent; recursive removal by default. The ttsx run index
   *   retires it into its trash instead.
   * @evidence contracts/common.md#principled-implementation A pinned physical parent and all-proven-dead ownership select only abandoned entries; missing, malformed and live claims are preserved, preventing alias retargeting from choosing another same-named removal target.
   * @evidence contracts/common.md#clear-and-simple-design The sweep separates one parent snapshot, caller-defined entry selection and shared ownership classification before best-effort removal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Failed inspection or deletion does not trigger broader cleanup; the operation never treats a caller's accepted name as proof that its owner is dead.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain unowned preservation, link treatment and later retry, with parameters identifying selection and legacy support.
   * @evidence contracts/portability.md#os-neutral-implementation realpathSync.native selects the observed parent spelling before listing/joins, not a namespace-locking handle. Node recursive rm treats links as links, while caller coordination and namespace preservation remain necessary.
   * @evidence contracts/performance.md#efficient-algorithms One sibling listing, each caller predicate and accepted entry's ownership scan pay name/path/record bytes, JSON/native probes and predicate work. Recursive deletion adds reclaimed entry populations and native IO; callback cost/effects and concurrent namespace changes are not bounded by the single listing.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Abandonment and removal are current filesystem effects; a prior sweep cannot stand in for changed records or a newly dead process.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources The sweep attempts abandoned-tree reclamation without broadening the selected parent. Unreadable/non-gone entries and native removal failures can persist indefinitely, unowned ones for a month; only a later caller invocation retries, with no historical quota or scheduled deadline. Predicate throws and parent inspection failures can leave later entries unprocessed.
   */
  export function sweep(
    parent: string,
    accepts: (name: string) => boolean = () => true,
    legacyProcessRoot = false,
    remove: (directory: string, parent: string) => void = (directory) =>
      fs.rmSync(directory, { force: true, recursive: true }),
  ): void {
    let entries: string[];
    let physicalParent: string;
    try {
      // Pin a linked parent before reading any owner. A retarget between the
      // listing and rmSync must not select a different same-named entry.
      physicalParent = fs.realpathSync.native(parent);
      entries = fs.readdirSync(physicalParent);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!accepts(entry)) continue;
      const directory = path.join(physicalParent, entry);
      if (ownership(directory, legacyProcessRoot) !== "abandoned") continue;
      try {
        remove(directory, physicalParent);
      } catch {
        // Held open or concurrently removed: a later sweep retries.
      }
    }
  }

  const RECORD_PREFIX = "owner-";
  const RECORD_SUFFIX = ".json";

  /** A month without renewal, which ends a remote claim, misses 30 of them. */
  const RENEWAL_MS = 24 * 60 * 60 * 1000;

  /** The timers that renew this process's records, by record path. */
  const renewals = new Map<string, NodeJS.Timeout>();

  function renew(file: string): void {
    stopRenewal(file);
    const timer = setInterval(() => {
      try {
        const now = new Date();
        fs.lutimesSync(file, now, now);
      } catch {
        stopRenewal(file);
      }
    }, RENEWAL_MS);
    timer.unref();
    renewals.set(file, timer);
  }

  function stopRenewal(file: string): void {
    clearInterval(renewals.get(file));
    renewals.delete(file);
  }

  /** Whether a real directory without any record was left a month ago. */
  function leftUnowned(directory: string): boolean {
    try {
      return (
        fs.lstatSync(directory).isDirectory() &&
        ProcessIdentity.outlived(directory)
      );
    } catch {
      return false;
    }
  }

  function recordPath(directory: string, pid: number): string {
    return path.join(directory, `${RECORD_PREFIX}${pid}${RECORD_SUFFIX}`);
  }

  function readRecord(
    file: string,
    observe?: (observation: Observation) => void,
  ): (ProcessIdentity.IOwner & { renewed?: boolean }) | null {
    try {
      const name = path.basename(file);
      const bytes = fs.lstatSync(file).isFile()
        ? RuntimeFilesystem.readObservedRegularFile(file)
        : undefined;
      if (bytes === undefined) {
        report(observe, { record: name, result: "invalid-record" });
        return null;
      }
      const parsed = JSON.parse(bytes.toString("utf8")) as {
        renewed?: unknown;
      } | null;
      const owner = ProcessIdentity.read(parsed);
      const pidText =
        name === "owner.json"
          ? /^process-(\d+)-[0-9a-f]+$/.exec(
              path.basename(path.dirname(file)),
            )?.[1]
          : name.slice(
              RECORD_PREFIX.length,
              name.length - RECORD_SUFFIX.length,
            );
      const namedPid =
        pidText !== undefined && /^\d+$/.test(pidText)
          ? Number(pidText)
          : undefined;
      if (owner === null || owner.pid !== namedPid) {
        report(observe, { record: name, result: "invalid-record" });
        return null;
      }
      return parsed?.renewed === true ? { ...owner, renewed: true } : owner;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      report(observe, {
        record: path.basename(file),
        result: "invalid-record",
        ...(typeof code === "string" ? { errorCode: code } : {}),
      });
      return null;
    }
  }

  /** Diagnostics preserve observed values but cannot change classification. */
  function report(
    observe: ((observation: Observation) => void) | undefined,
    observation: Observation,
  ): void {
    try {
      observe?.(observation);
    } catch {
      // Diagnostics own no policy.
    }
  }
}
