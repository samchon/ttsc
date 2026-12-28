import crypto from "node:crypto";
import fs from "node:fs";
import { ProcessIdentity } from "ttsc/internal/process";

/**
 * The process that owns a partial write, a use marker or a probe directory, as
 * text that fits a file name. A lock names its holder itself (`DirectoryLock`
 * of `ttsc`).
 *
 * A pid belongs to one process table. Two containers, or Windows and WSL, can
 * share the volume a record lies on, and a live owner of the other table then
 * reads as an absent process here. The name `<pid>-<table>[-<start>]` therefore
 * holds the owner's {@link ProcessIdentity}, with the process table as a short
 * hash. A Linux without a readable `/proc` cannot name its table, and its host
 * name stands in, as in ttsc's other records. An earlier version wrote the pid
 * alone, which keeps its meaning.
 *
 * @evidence contracts/common.md#principled-implementation Only a process of the same table can be asked whether it lives, and its start tells it from a later process with its pid.
 * @evidence contracts/common.md#clear-and-simple-design One namespace writes and judges the names of the compile store, the session directories and the probes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An owner of another table is never probed, and a host name standing in for a table never equals a named one.
 * @evidence contracts/common.md#meaningful-documentation The prose states why a pid is not enough, the layout and what an earlier record means.
 * @evidence contracts/portability.md#os-neutral-implementation The name uses digits, lowercase letters and hyphens only, and the identity owns the platform differences.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups two operations; each states its own cost.
 * @evidence contracts/performance.md#reuse-equivalent-work The process's own name is computed once.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources One short string stays for the process's lifetime.
 */
export namespace ProcessOwner {
  /**
   * This process's own name. Its worker threads share it.
   *
   * @evidence contracts/common.md#principled-implementation The pid, its table and its start come from the one identity all ttsc records use.
   * @evidence contracts/common.md#clear-and-simple-design One name serves every record.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A table without a name is written as its host instead of being left out, which would read as an earlier version's record.
   * @evidence contracts/common.md#meaningful-documentation The summary states who shares the name.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The identity owns the platform interfaces.
   * @evidence contracts/performance.md#efficient-algorithms One identity read and one short hash.
   * @evidence contracts/performance.md#reuse-equivalent-work The name never changes while the process runs, so it is kept.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources One short string stays.
   */
  export function name(): string {
    return (own ??= format(ProcessIdentity.of()));
  }

  /**
   * The name of an identity.
   *
   * @evidence contracts/common.md#principled-implementation The text holds every member that a later judgment compares.
   * @evidence contracts/common.md#clear-and-simple-design One expression owns the layout.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing start is left out, never invented.
   * @evidence contracts/common.md#meaningful-documentation The namespace documents the layout.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Formatting text touches no operating system interface.
   * @evidence contracts/performance.md#efficient-algorithms One short hash.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work {@link name} keeps the only name asked for repeatedly.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function format(identity: ProcessIdentity.IOwner): string {
    const start = identity.start === undefined ? "" : `-${identity.start}`;
    return `${identity.pid}-${table(identity)}${start}`;
  }

  /**
   * Whether the named owner is gone, so what it left may be taken or removed.
   *
   * A wrong `true` takes a live owner's storage. A text that is no name, an
   * inconclusive probe and an unreadable age therefore keep the owner.
   *
   * @param owner The recorded name.
   * @param left What the owner left. An owner of another process table counts
   *   as gone once this was not written for a day. Work takes seconds, and a
   *   process that only idled that long makes a probe or a marker again when it
   *   goes on. Without it such an owner is never gone; a caller with a sign of
   *   life of its own, such as a heartbeat, leaves it out.
   * @param observe What the system says about an identity of this table.
   * @param here The process that asks, this one by default.
   * @evidence contracts/common.md#principled-implementation The table decides whether the process can be asked; within it only its proven absence counts.
   * @evidence contracts/common.md#clear-and-simple-design One predicate serves every reclaiming owner.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Age never decides for an owner that can be asked.
   * @evidence contracts/common.md#meaningful-documentation The prose names the harmful error and the parameters state when age counts.
   * @evidence contracts/portability.md#os-neutral-implementation The identity's probe and Node's modification time carry the platform differences.
   * @evidence contracts/performance.md#efficient-algorithms One match, then one probe or one stat.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Liveness and age are current observations.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The observation keeps no handle.
   */
  export function gone(
    owner: string,
    left?: string,
    observe: (identity: ProcessIdentity.IOwner) => {
      result: "remote" | "present" | "absent" | "unknown";
    } = ProcessIdentity.observe,
    here: ProcessIdentity.IOwner = ProcessIdentity.of(),
  ): boolean {
    const match = OWNER.exec(owner);
    if (match === null) return false;
    const [, pid, named, start] = match;
    const { hostname, scope } = here;
    if (named === undefined || named === table(here))
      return (
        observe({
          hostname,
          pid: Number(pid),
          ...(named === undefined || scope === undefined ? {} : { scope }),
          ...(start === undefined ? {} : { start }),
        }).result === "absent"
      );
    if (left === undefined) return false;
    try {
      return Date.now() - fs.lstatSync(left).mtimeMs > ELSEWHERE_AGE_MS;
    } catch {
      return false;
    }
  }
}

/** The name {@link ProcessOwner.format} gives, or an earlier version's pid. */
const OWNER = /^([1-9]\d*)(?:-([0-9a-f]{8})(?:-(\d+))?)?$/;

/** How long an owner that cannot be asked keeps what it does not write. */
const ELSEWHERE_AGE_MS = 24 * 60 * 60 * 1000;

let own: string | undefined;

/**
 * The name of an identity's process table, short enough for a file name. No
 * table is called `host/…`, so a host name never equals a named table.
 */
function table(identity: ProcessIdentity.IOwner): string {
  return crypto
    .createHash("sha256")
    .update(identity.scope ?? `host/${identity.hostname.toLowerCase()}`)
    .digest("hex")
    .slice(0, 8);
}
