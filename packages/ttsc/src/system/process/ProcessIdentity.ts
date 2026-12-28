import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";

import { probeLocalProcess } from "./probeLocalProcess";

/**
 * Which process an owner record names, and what this process can tell about it.
 *
 * Every lock, run directory and reader token of ttsc names its owner by host
 * name and pid. Those two do not identify a process. Two containers can share a
 * host name, and so do Windows and WSL on one machine, but each has its own
 * process table. A pid is also given to another process later. A record
 * therefore names the process table its pid belongs to and, where the system
 * tells it for free, when the process started. A record without them comes from
 * an earlier version and keeps the host name and pid rule.
 *
 * A pid of another process table is never probed here. What its owner does is
 * the only evidence then: a lock holder's signs of life (`LockHolder`), or for
 * a record that only protects history, its age.
 *
 * @evidence contracts/common.md#principled-implementation A pid is meaningful only within one process table and one start; the kernel's boot id, pid and time namespaces and start ticks name both on Linux, and the host name with the platform names the table elsewhere.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns the identity's writing, reading and probing for all three record formats; the records themselves stay with their owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A record of another process table is reported remote and never probed; a failed identity read leaves the identity out instead of guessing it.
 * @evidence contracts/common.md#meaningful-documentation The prose states why a host name and pid are not enough, what earlier records keep and which evidence remains for another process table.
 * @evidence contracts/portability.md#os-neutral-implementation Linux names its process table through /proc; other platforms have one per host and use the platform and the host name, compared without case.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups the operations; each states its own cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The own identity's reuse is stated where it is computed.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The namespace holds one process's own identity and no handle.
 */
export namespace ProcessIdentity {
  /**
   * The identity part of an owner record.
   *
   * @evidence contracts/common.md#principled-implementation The host name and pid stay what earlier versions read; the optional members add the process table and the start that make them exact.
   * @evidence contracts/common.md#clear-and-simple-design Four plain members serve every owner record.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing members mean an earlier writer or an unavailable fact, never an assumed value.
   * @evidence contracts/common.md#meaningful-documentation Each member states its meaning and when it is missing.
   * @evidence contracts/portability.md#os-neutral-implementation The members are text and one number; their platform-specific origin stays with the writer.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration holds no resource.
   */
  export interface IOwner {
    /** The `os.hostname()` of the machine the process runs on. */
    hostname: string;

    /** The process id. */
    pid: number;

    /** The process table the pid belongs to; earlier versions omit it. */
    scope?: string;

    /** When the process started, where the system tells it. */
    start?: string;
  }

  /**
   * The identity of a process of this host, this one by default.
   *
   * @param pid A process this one can name, such as a child it started.
   * @evidence contracts/common.md#principled-implementation The named process's own start is read, so a record written for a child identifies the child and not its writer.
   * @evidence contracts/common.md#clear-and-simple-design One constructor supplies every record writer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unavailable table or start is left out of the record.
   * @evidence contracts/common.md#meaningful-documentation The parameter states which processes can be named.
   * @evidence contracts/portability.md#os-neutral-implementation The shared probe and table name carry the platform differences.
   * @evidence contracts/performance.md#efficient-algorithms At most one probe and three small /proc reads.
   * @evidence contracts/performance.md#reuse-equivalent-work The table and this process's own start never change while it runs, so both are read once.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Two short strings stay for the process's lifetime.
   */
  export function of(pid: number = process.pid): IOwner {
    const { hostname, scope } = here();
    const start =
      pid === process.pid
        ? (ownStart ??= probeLocalProcess(pid).start ?? "")
        : (probeLocalProcess(pid).start ?? "");
    return {
      hostname,
      pid,
      ...(scope === "" ? {} : { scope }),
      ...(start === "" ? {} : { start }),
    };
  }

  /**
   * The identity members of a parsed record, or `null` without a host name and
   * a positive integer pid.
   *
   * @evidence contracts/common.md#principled-implementation A host name and a positive integer pid are required before any record can feed a liveness decision; the added members count only as nonempty text.
   * @evidence contracts/common.md#clear-and-simple-design One validation serves the three record readers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Malformed identity is null, which every caller keeps as an owner it cannot prove gone.
   * @evidence contracts/common.md#meaningful-documentation The summary states the required members.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Validating parsed values touches no operating system interface.
   * @evidence contracts/performance.md#efficient-algorithms Four member checks.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each record is read anew because its path can change hands.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The result is a plain value.
   */
  export function read(record: unknown): IOwner | null {
    if (typeof record !== "object" || record === null) return null;
    const value = record as Record<string, unknown>;
    if (
      typeof value.hostname !== "string" ||
      value.hostname.length === 0 ||
      typeof value.pid !== "number" ||
      !Number.isSafeInteger(value.pid) ||
      value.pid <= 0
    )
      return null;
    return {
      hostname: value.hostname,
      pid: value.pid,
      ...(typeof value.scope === "string" && value.scope !== ""
        ? { scope: value.scope }
        : {}),
      ...(typeof value.start === "string" && value.start !== ""
        ? { start: value.start }
        : {}),
    };
  }

  /**
   * Observe the recorded process: `remote` when its pid belongs to another
   * process table, otherwise what the kernel says about it. A present process
   * with another start is a later one with the same pid, so the recorded one is
   * absent. Where the system does not tell the start, a reused pid stays
   * `present`.
   *
   * @param owner The recorded owner.
   * @param host Where this process runs: its host name and process table, the
   *   latter empty where it has no name.
   * @param probe What the kernel says about a pid of that table.
   * @evidence contracts/common.md#principled-implementation The table decides whether the pid may be probed at all; within it only the kernel's absence or a different start proves the recorded process ended.
   * @evidence contracts/common.md#clear-and-simple-design One observation with its evidence serves every liveness decision and its diagnostics.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown probes stay unknown, and a start is compared only when both sides have one.
   * @evidence contracts/common.md#meaningful-documentation The prose defines each answer and names the case it cannot decide.
   * @evidence contracts/portability.md#os-neutral-implementation Host names are compared without case; the probe keeps its own platform rules.
   * @evidence contracts/performance.md#efficient-algorithms One comparison and at most one probe.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Liveness is a current observation and is never reused.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The observation keeps no handle.
   */
  export function observe(
    owner: IOwner,
    host: { hostname: string; scope: string } = here(),
    probe: (
      pid: number,
    ) => ReturnType<typeof probeLocalProcess> = probeLocalProcess,
  ): {
    result: "remote" | "present" | "absent" | "unknown";
    errorCode?: string;
    state?: string;
  } {
    if (
      owner.scope === undefined
        ? owner.hostname.toLowerCase() !== host.hostname.toLowerCase()
        : owner.scope !== host.scope
    )
      return { result: "remote" };
    const { start, ...seen } = probe(owner.pid);
    return start !== undefined &&
      owner.start !== undefined &&
      owner.start !== start
      ? { result: "absent", state: "reused" }
      : seen;
  }

  /**
   * Whether the owner of a record that only protects history can be given up:
   * it certainly ended, or it belongs to another process table and its record
   * is {@link outlived}. A killed container's record would otherwise protect its
   * history forever. Never decide a held lock with this.
   *
   * @param owner The recorded owner.
   * @param file The record's file.
   * @evidence contracts/common.md#principled-implementation Certain absence decides within this process table; for another one the age that already ends unused cache entries bounds what no probe can answer.
   * @evidence contracts/common.md#clear-and-simple-design One predicate serves tombstones, observers and reader tokens.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Age never decides for a process that can be probed.
   * @evidence contracts/common.md#meaningful-documentation The prose states the reason and where the predicate must not be used.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The observation and the age it combines own the platform interfaces.
   * @evidence contracts/performance.md#efficient-algorithms One observation and, for a remote owner, one stat.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Both facts change with time and are read for each decision.
   * @evidence contracts/performance.md#bound-retention-and-release-resources History of vanished owners of other process tables ends after the limit instead of growing for good.
   */
  export function expired(owner: IOwner, file: string): boolean {
    const { result } = observe(owner);
    return result === "absent" || (result === "remote" && outlived(file));
  }

  /**
   * Whether `file`, a record of another process table, was last written a month
   * ago, the age after which an unused cache entry goes too
   * (`CachePrunePolicy`). Nothing here can ask about its process. A record its
   * owner renews needs more than one old date (`RenewedClaim`).
   *
   * @evidence contracts/common.md#principled-implementation The last write is the only sign such an owner gives, and the limit is far beyond any clock difference between hosts.
   * @evidence contracts/common.md#clear-and-simple-design One age rule serves history and unfinished files.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unreadable age keeps the record.
   * @evidence contracts/common.md#meaningful-documentation The prose states the limit, its origin and why nothing better exists.
   * @evidence contracts/portability.md#os-neutral-implementation The modification time is read through Node on every platform.
   * @evidence contracts/performance.md#efficient-algorithms One stat.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The age changes with time and is read for each decision.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The observation keeps no handle.
   */
  export function outlived(file: string): boolean {
    try {
      return Date.now() - fs.lstatSync(file).mtimeMs > REMOTE_HISTORY_AGE_MS;
    } catch {
      return false;
    }
  }

  /**
   * A process as text that fits a file name: `<pid>-<table>[-<start>]`. A file
   * or folder that carries it tells its owner without being opened.
   *
   * The table is a short hash. A Linux without a readable `/proc` cannot name
   * its table, and its host name stands in. No table is called `host/…`, so
   * that never equals a named one.
   *
   * @param owner The process, this one by default. All its threads share it.
   * @evidence contracts/common.md#principled-implementation The text holds every member that `gone` compares later.
   * @evidence contracts/common.md#clear-and-simple-design One expression owns the layout for the temporary folders of ttsc and the records of its adapters.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing start is left out and never invented, and a missing table does not read as an earlier record.
   * @evidence contracts/common.md#meaningful-documentation The prose states the layout, its use and what stands in for a table.
   * @evidence contracts/portability.md#os-neutral-implementation The text uses digits, lowercase letters and hyphens only.
   * @evidence contracts/performance.md#efficient-algorithms One short hash.
   * @evidence contracts/performance.md#reuse-equivalent-work The own name never changes while the process runs, so it is kept.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources One short string stays for the process's lifetime.
   */
  export function name(owner?: IOwner): string {
    if (owner === undefined) return (ownName ??= name(of()));
    const start = owner.start === undefined ? "" : `-${owner.start}`;
    return `${owner.pid}-${tableDigest(owner)}${start}`;
  }

  /**
   * Whether the process of a {@link name} has ended, so what carries the name
   * may be taken or removed.
   *
   * A wrong `true` takes the storage of a live process. A text that is no name
   * and an inconclusive answer of the system therefore keep the owner. An
   * earlier version wrote the pid alone, which stands for a process of this
   * table.
   *
   * @param text The recorded name.
   * @param foreign Decides for a process of another table, which nobody here
   *   can ask. By default it is never gone.
   * @param ask What the system says about a process of this table.
   * @param here The process that asks, this one by default.
   * @evidence contracts/common.md#principled-implementation The table decides whether the process can be asked. Within it only its proven absence counts.
   * @evidence contracts/common.md#clear-and-simple-design One predicate serves every owner that reclaims by name. How long a silent process of another table is kept stays with each caller.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No age decides for a process that can be asked, and one of another table is never probed.
   * @evidence contracts/common.md#meaningful-documentation The prose names the harmful error and what an earlier record means.
   * @evidence contracts/portability.md#os-neutral-implementation The observation carries the platform differences.
   * @evidence contracts/performance.md#efficient-algorithms One match, then one probe or one call of `foreign`.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Liveness is a current observation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function gone(
    text: string,
    foreign: () => boolean = () => false,
    ask: (owner: IOwner) => {
      result: ReturnType<typeof observe>["result"];
    } = observe,
    here: IOwner = of(),
  ): boolean {
    const match = NAME.exec(text);
    if (match === null) return false;
    const [, pid, table, start] = match;
    if (table !== undefined && table !== tableDigest(here)) return foreign();
    const { hostname, scope } = here;
    return (
      ask({
        hostname,
        pid: Number(pid),
        ...(table === undefined || scope === undefined ? {} : { scope }),
        ...(start === undefined ? {} : { start }),
      }).result === "absent"
    );
  }

  /**
   * Name the process table this process sees. On Linux it is one boot's pid
   * namespace; the time namespace belongs to it because start times are read
   * through it. A kernel without time namespaces has one time for all. Without
   * `/proc` there is no name.
   *
   * @param platform The operating system.
   * @param hostname The machine's host name, which names the table elsewhere.
   * @param proc The `/proc` reads: a file's text and a link's target.
   * @evidence contracts/common.md#principled-implementation The boot id, the pid namespace and the time namespace are the kernel's own names of what makes a pid and a start time comparable.
   * @evidence contracts/common.md#clear-and-simple-design One function names the table for every platform.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unreadable boot id or pid namespace yields no name instead of a partial one that another table could share.
   * @evidence contracts/common.md#meaningful-documentation The prose states what a table is on each platform and when it has no name.
   * @evidence contracts/portability.md#os-neutral-implementation The platform is a parameter; Windows and macOS have one table per host, and the host name is compared without case.
   * @evidence contracts/performance.md#efficient-algorithms Three small /proc reads on Linux, none elsewhere.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The name never changes while a process runs; the callers in this namespace keep it.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The reads keep no handle.
   */
  export function table(
    platform: NodeJS.Platform = process.platform,
    hostname: string = os.hostname(),
    proc: {
      read: (file: string) => string;
      link: (file: string) => string;
    } = {
      read: (file) => fs.readFileSync(file, "utf8"),
      link: (file) => fs.readlinkSync(file),
    },
  ): string | undefined {
    if (platform !== "linux") return `${platform}/${hostname.toLowerCase()}`;
    let time = "";
    try {
      time = proc.link("/proc/self/ns/time");
    } catch {
      // A kernel without time namespaces.
    }
    try {
      return [
        "linux",
        proc.read("/proc/sys/kernel/random/boot_id").trim(),
        proc.link("/proc/self/ns/pid"),
        time,
      ].join("/");
    } catch {
      return undefined;
    }
  }
}

/** {@link ProcessIdentity.outlived}'s limit. */
const REMOTE_HISTORY_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** What {@link ProcessIdentity.name} gives, or an earlier version's pid. */
const NAME = /^([1-9]\d*)(?:-([0-9a-f]{8})(?:-(\d+))?)?$/;

/** This process's {@link ProcessIdentity.name}. */
let ownName: string | undefined;

/** This process's table, `""` once it proved unavailable. */
let ownScope: string | undefined;

/** This process's start, `""` where the system does not tell it. */
let ownStart: string | undefined;

/** An owner's process table, short enough for a file name. */
function tableDigest(owner: ProcessIdentity.IOwner): string {
  return crypto
    .createHash("sha256")
    .update(owner.scope ?? `host/${owner.hostname.toLowerCase()}`)
    .digest("hex")
    .slice(0, 8);
}

/** This process's host name and process table. */
function here(): { hostname: string; scope: string } {
  const hostname = os.hostname();
  ownScope ??= ProcessIdentity.table(process.platform, hostname) ?? "";
  return { hostname, scope: ownScope };
}
