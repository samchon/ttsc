import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../internal/LockHolder";
import { LockRecord } from "../../internal/LockRecord";
import { createLockPause } from "../../internal/createLockPause";
import { isContendedCandidateRename } from "../../internal/isContendedCandidateRename";
import { removeLockLeftovers } from "../../internal/removeLockLeftovers";
import { retireLockDirectory } from "../../internal/retireLockDirectory";
import { isMissingPathError } from "../path/isMissingPathError";
import { ProcessIdentity } from "../process/ProcessIdentity";
import type { LockFiles } from "./LockFiles";

/**
 * A lock between processes, kept as a directory.
 *
 * ```text
 * <directory>/protocol-v3            the kind of the directory (not `unmarked`)
 * <directory>/current/               the held generation: generation, owner.json
 * <directory>/current/observers/     who is about to take it from its holder
 * <directory>/holder-<generation>    the signs of life of the holder
 * <directory>/retired/<generation>   a generation somebody may still act on
 * ```
 *
 * A contender writes its generation completely into a private directory and
 * renames that to `current`. A directory with contents is never replaced by a
 * rename, so one contender wins, and nobody ever sees a holder without a name.
 *
 * A generation is freed by one rename as well, to `retired/<generation>`. Two
 * processes can be late with that rename: a holder that lost its lock, and
 * another one inside {@link reclaim}. As long as the old generation stands in
 * the history, their rename finds its place taken and cannot free the lock of a
 * successor. It therefore stays until both are done, and no longer: `release`
 * tells that the holder is, and whoever reclaims is recorded inside the
 * generation for the length of that call. A process that stops there stays
 * recorded, and one that ended is found out by its identity.
 *
 * No call waits for the holder. With the default `contention` a call may wait
 * for another process that reads a record at that moment.
 *
 * @evidence contracts/common.md#principled-implementation Both changes of ownership are one rename to a place that refuses a second one, and a place in the history is given up only when nobody is left who could rename to it.
 * @evidence contracts/common.md#clear-and-simple-design One owner of layout, admission, recovery and history serves every lock of the toolchain. What differs is stated by the use, and waiting stays with the caller.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing frees the held place by a removal, and no age ends a holder that can be asked, unless the use declares that a wrong takeover costs repeated work alone.
 * @evidence contracts/common.md#meaningful-documentation The prose shows the layout, both renames, who may be late and what may wait.
 * @evidence contracts/portability.md#os-neutral-implementation A rename of a directory is atomic on every supported system. Windows refuses it while a file inside is open, which the shared retirement recognizes.
 * @evidence contracts/performance.md#efficient-algorithms Each call reads a few small files at known places. Only a release or a collection lists the history, which holds what live processes can still act on.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Ownership changes between two calls, so each one looks again.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A lease holds one descriptor and one timer or thread until its release. An instance holds nothing.
 */
export class DirectoryLock {
  private readonly current: string;
  private readonly retired: string;
  private readonly system: DirectoryLock.System;

  /**
   * Nothing is touched before the first call of a method.
   *
   * @param directory The directory of the lock itself.
   * @param use What this lock protects and how it may be taken.
   */
  public constructor(
    public readonly directory: string,
    private readonly use: DirectoryLock.Use,
  ) {
    this.current = path.join(directory, DirectoryLock.CURRENT);
    this.retired = path.join(directory, DirectoryLock.RETIRED);
    this.system = {
      files: fs,
      now: () => performance.now(),
      platform: process.platform,
      ...use.system,
    };
  }

  /**
   * Take the lock if nobody holds it.
   *
   * The directory is created when it is missing. A collection can remove it
   * again before the candidate stands in it. That answers `"removed"`, and the
   * caller asks again (samchon/ttsc#3910).
   *
   * The holder then shows its signs of life from the event loop. Work that may
   * block this thread for minutes and must not lose the lock calls
   * {@link DirectoryLock.Lease.sustain} first.
   *
   * @returns The lease, `"held"` when another one has the lock, or `"removed"`.
   *   A file or a link in the place of the holder is `"held"` too, and
   *   {@link inspect} then names it.
   * @throws When the directory is no ordinary one or refuses the files.
   * @evidence contracts/common.md#principled-implementation The candidate is complete before the rename, and a held place refuses it, so exactly one contender gets a lease.
   * @evidence contracts/common.md#clear-and-simple-design The three answers are the three things a caller can do: work, wait or ask again.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused file is thrown, never answered as a free or a held lock. Only the refusals of a lost rename mean a holder.
   * @evidence contracts/common.md#meaningful-documentation The prose states each answer and what blocking work has to do.
   * @evidence contracts/portability.md#os-neutral-implementation Windows and POSIX refuse the rename with codes of their own, which the shared classifier knows.
   * @evidence contracts/performance.md#efficient-algorithms One private directory with two small files, one stat and one rename.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each acquisition is a generation of its own.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The private directory goes in every case. A failed write removes only that directory, never the lock of another holder (samchon/ttsc#3569).
   */
  public acquire(): DirectoryLock.Lease | "held" | "removed" {
    const { files } = this.system;
    this.prepare();
    const generation = randomId();
    const candidate = path.join(this.directory, `candidate-${generation}`);
    try {
      try {
        files.mkdirSync(candidate);
        files.writeFileSync(
          path.join(candidate, GENERATION),
          `${generation}\n`,
          { flag: "wx" },
        );
        files.writeFileSync(
          path.join(candidate, OWNER),
          `${JSON.stringify({
            generation,
            completionNonce: randomId(),
            ...ProcessIdentity.of(),
            ...LockHolder.RECORD,
            startedAt: new Date().toISOString(),
          })}\n`,
          { flag: "wx" },
        );
      } catch (error) {
        if (isMissingPathError(error)) return "removed";
        throw error;
      }
      // Windows can replace a file by a renamed directory. POSIX refuses that
      // with the code of a missing path.
      if (
        files
          .lstatSync(this.current, { throwIfNoEntry: false })
          ?.isDirectory() === false
      )
        return "held";
      try {
        files.renameSync(candidate, this.current);
      } catch (error) {
        if (isMissingPathError(error)) return "removed";
        if (isContendedCandidateRename(error)) return "held";
        throw error;
      }
      LockHolder.hold(this.directory, generation, {
        beatMs: this.use.silence?.beatMs,
        files,
        repeat: this.system.repeat,
      });
      return {
        generation,
        directory: this.current,
        owns: () => LockRecord.generation(this.current, files) === generation,
        sustain: () => LockHolder.sustain(this.directory, generation),
        abandon: () => LockHolder.stop(generation),
      };
    } finally {
      files.rmSync(candidate, { force: true, recursive: true });
    }
  }

  /**
   * Take the lock now or not at all, also from a holder that ended.
   *
   * @throws What {@link acquire} and {@link reclaim} throw.
   * @evidence contracts/common.md#principled-implementation Only an abandoned observation frees the lock before the second attempt.
   * @evidence contracts/common.md#clear-and-simple-design It serves callers whose work can be left to a later pass, so it has one kind of refusal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A holder that may live keeps the lock.
   * @evidence contracts/common.md#meaningful-documentation The summary states that it does not wait.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The operations it joins own the differences.
   * @evidence contracts/performance.md#efficient-algorithms At most two acquisitions and one recovery.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Taking a lock is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller releases the lease.
   */
  public take(): DirectoryLock.Lease | undefined {
    const first = this.acquire();
    if (typeof first !== "string") return first;
    if (first === "held") {
      const seen = this.inspect();
      if (seen.state === "abandoned") this.reclaim(seen.generation);
      else if (seen.state !== "released") return undefined;
    }
    const second = this.acquire();
    return typeof second === "string" ? undefined : second;
  }

  /**
   * Tell who holds the lock. It writes no record and never throws.
   *
   * A holder that releases closes its file, and may end, after its generation
   * has moved. The end of a holder therefore counts only while its generation
   * still stands after that end was seen.
   *
   * A holder without a usable owner record names nobody who could be asked. It
   * is judged like one of another process table, by its signs of life, unless
   * the use keeps it. A record that a machine crash emptied proves its end.
   *
   * @returns `"invalid"` with its reason when the place is no ordinary
   *   directory or could not be read for another reason than its absence.
   * @evidence contracts/common.md#principled-implementation Every answer about a holder is confirmed by its generation afterwards, so a successor never inherits it.
   * @evidence contracts/common.md#clear-and-simple-design `LockRecord` reads, `LockHolder` judges, and this joins the two into four answers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unreadable record and an inconclusive probe keep the holder.
   * @evidence contracts/common.md#meaningful-documentation The prose states why the generation is read again and how a nameless holder is judged.
   * @evidence contracts/portability.md#os-neutral-implementation Links and junctions are no directories for `lstat` and end as invalid.
   * @evidence contracts/performance.md#efficient-algorithms Two stats, three small reads and one probe.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A holder can change between two looks.
   * @evidence contracts/performance.md#bound-retention-and-release-resources `LockHolder` keeps one small watch for a holder that only its silence can end.
   */
  public inspect(): DirectoryLock.Observation {
    const { files, now } = this.system;
    try {
      for (const place of [this.directory, this.current]) {
        const stats = files.lstatSync(place, { throwIfNoEntry: false });
        if (stats === undefined) return { state: "released" };
        if (!stats.isDirectory())
          return { state: "invalid", error: this.unsafe(place) };
      }
      const generation = this.read();
      if (generation === null) return { state: "released" };
      if (generation === undefined)
        return {
          state: "active",
          owner: `lock generation without a readable ${GENERATION}`,
        };
      const stands = (): boolean =>
        LockRecord.generation(this.current, files) === generation;
      const record = LockRecord.owner(this.current, files);
      const owner = record?.generation === generation ? record : undefined;
      if (owner === undefined && LockRecord.lost(this.current, files))
        return stands()
          ? {
              state: "abandoned",
              generation,
              reason: "a machine crash emptied its record",
            }
          : { state: "released" };
      const label =
        owner === undefined
          ? `lock generation with unconfirmed ${OWNER}`
          : LockRecord.describe(owner);
      // Its watch must begin with signs of this generation, not a successor's.
      if (!stands()) return { state: "released" };
      if (owner === undefined && this.use.keepsUnnamed === true)
        return { state: "active", owner: label, generation };
      const ended = LockHolder.ended({
        files,
        generation,
        lockDir: this.directory,
        now: now(),
        owner,
        silence: this.use.silence,
        traces: this.traces(),
      });
      if (ended === undefined)
        return { state: "active", owner: label, generation };
      return stands()
        ? { state: "abandoned", generation, reason: `${label} ${ended}` }
        : { state: "released" };
    } catch (error) {
      return isMissingPathError(error)
        ? { state: "released" }
        : { state: "invalid", error: toError(error) };
    }
  }

  /**
   * Free the lock of a holder that {@link inspect} found abandoned.
   *
   * @param generation The generation of that observation.
   * @returns `"retired"` when this call freed it, `"changed"` when the
   *   generation no longer holds the lock, or `"busy"` when it could not be
   *   moved now.
   * @throws When the system refuses the move for another reason.
   * @evidence contracts/common.md#principled-implementation This process is recorded inside the generation before it confirms that the generation stands. A generation that another one retires meanwhile takes the record along, and its place in the history then refuses the late rename of this call.
   * @evidence contracts/common.md#clear-and-simple-design Record, move and withdrawal are one call, so no caller has to remember that it may still act.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the given generation is ever moved.
   * @evidence contracts/common.md#meaningful-documentation The answers state what the caller can do next.
   * @evidence contracts/portability.md#os-neutral-implementation The shared retirement knows the refusals of each system.
   * @evidence contracts/performance.md#efficient-algorithms One small record, one rename and its withdrawal, without a look at the history.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Taking a lock from its holder is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The record is withdrawn in every case. One that cannot be removed ends with this process.
   */
  public reclaim(generation: string): "retired" | "changed" | "busy" {
    const held = this.read();
    if (held === undefined) return "busy";
    if (held !== generation) return "changed";
    const token = randomId();
    try {
      return this.register(token, generation)
        ? this.retire(generation)
        : "changed";
    } finally {
      this.withdraw(token, generation);
    }
  }

  /**
   * Give the lock back after the work under it has ended. Call it once.
   *
   * The signs of life end in every case. A generation that could not be moved
   * keeps its file, so that a waiter finds out that its holder is done
   * (samchon/ttsc#3387).
   *
   * @param lease What {@link acquire} returned.
   * @returns Whether this call freed the lock. False when a waiter took it from
   *   this holder, or, with `contention: "report"`, when it could not be
   *   moved.
   * @throws When the lock is still held by this generation, or the system
   *   refuses the move.
   * @evidence contracts/common.md#principled-implementation The holder is done, so its generation leaves the history unless another process is inside its own recovery of it. The completion record tells that to later collections.
   * @evidence contracts/common.md#clear-and-simple-design The move is the one of `reclaim`, and the history is collected by the pass that every collector uses.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The generation of a successor is never touched, and a lock that stays held is reported.
   * @evidence contracts/common.md#meaningful-documentation The prose states what remains after a failure and what false means.
   * @evidence contracts/portability.md#os-neutral-implementation The shared retirement knows the refusals of each system.
   * @evidence contracts/performance.md#efficient-algorithms One rename and one listing of a history that only live processes extend.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A release happens once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The descriptor and the timer or thread end here, and the history goes with the last process that could act on it.
   */
  public release(lease: Pick<DirectoryLock.Lease, "generation">): boolean {
    const { generation } = lease;
    let outcome: "retired" | "changed" | "busy" | undefined;
    try {
      outcome = this.retire(generation);
    } finally {
      if (outcome === undefined || outcome === "busy")
        LockHolder.stop(generation);
    }
    if (outcome === "busy") {
      if (this.use.contention === "report") return false;
      throw new Error(`${this.use.label} remains held: ${this.current}`);
    }
    this.clear(generation);
    this.complete(generation);
    return outcome === "retired";
  }

  /**
   * Take from the lock what ended processes left in it: the generation of a
   * killed holder, the history and files that were never published.
   *
   * Ordinarily the next user recovers a lock. One that is never used again
   * needs this, before its directory can go. It never throws, since a
   * collection must not fail what started it.
   *
   * @returns `"empty"` when no former holder and nobody inside `reclaim` is
   *   left. The lock itself may be held, also by the caller. A history that is
   *   no ordinary directory is `"kept"` and not looked into.
   * @evidence contracts/common.md#principled-implementation It takes what the next user would take, by the same observation. An age counts only where the use allows it.
   * @evidence contracts/common.md#clear-and-simple-design Recovery, leftovers and history are three calls to their owners.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts What cannot be proven to be over is kept and told.
   * @evidence contracts/common.md#meaningful-documentation The prose states why the next user is not enough and what the answer covers.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The operations it joins own the differences.
   * @evidence contracts/performance.md#efficient-algorithms One observation, at most one recovery and one listing for each directory.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A collection is an effect on the present state.
   * @evidence contracts/performance.md#bound-retention-and-release-resources What killed processes leave ends here instead of growing for good.
   */
  public collect(): "kept" | "empty" {
    const { files } = this.system;
    try {
      const seen = this.inspect();
      if (seen.state === "invalid") return "kept";
      const held = seen.state === "released" ? undefined : seen.generation;
      if (
        held !== undefined &&
        (seen.state === "abandoned" ||
          (this.use.forgottenMs !== undefined &&
            LockHolder.forgotten(
              this.directory,
              held,
              this.traces(),
              this.use.forgottenMs,
              files,
            )))
      )
        this.reclaim(held);
      removeLockLeftovers(this.directory, `holder-${held}`);
      // What a link in its place names belongs to somebody else.
      if (!files.lstatSync(this.retired).isDirectory()) return "kept";
      removeLockLeftovers(this.retired);
      this.clear();
      return files.readdirSync(this.retired).length === 0 ? "empty" : "kept";
    } catch (error) {
      return isMissingPathError(error) ? "empty" : "kept";
    }
  }

  /**
   * Remove the directory of a lock that nobody needs any more.
   *
   * The lock is taken as for work and given up by {@link discard}, so a
   * contender meanwhile finds it held.
   *
   * @param unused Whether what the lock protects is gone. It is asked before
   *   the lock is taken, and again after it, since a user can have come and
   *   gone in between.
   * @returns Whether the directory was removed. A refusal of any kind leaves it
   *   to a later pass.
   * @evidence contracts/common.md#principled-implementation The directory goes only while this process holds it and nobody needs its key, so nobody loses a lock.
   * @evidence contracts/common.md#clear-and-simple-design Admission and the end of a held lock are the two operations that it joins with the question of the caller.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Idleness proves nothing here. The caller chooses which locks to ask about.
   * @evidence contracts/common.md#meaningful-documentation The prose states what a contender meets and why the question is asked twice.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The operations it joins own the differences.
   * @evidence contracts/performance.md#efficient-algorithms Two collections, one acquisition, one rename and one removal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Removal is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Bounds the locks of keys that are never requested again.
   */
  public remove(unused: () => boolean = () => true): boolean {
    try {
      if (
        !this.system.files.existsSync(this.directory) ||
        !unused() ||
        this.collect() !== "empty"
      )
        return false;
      const lease = this.take();
      if (lease === undefined) return false;
      let needed = true;
      try {
        needed = !unused();
      } finally {
        if (needed) this.release(lease);
      }
      return !needed && this.discard(lease);
    } catch {
      return false;
    }
  }

  /**
   * Give the lock back and remove its directory with it, for a lock that serves
   * one piece of work alone. Call it instead of {@link release}.
   *
   * The directory is moved aside whole by one rename and deleted there. A
   * contender then finds no directory and creates a new one. What a process
   * killed after the rename leaves has the name of an unpublished candidate and
   * ends as one (`removeLockLeftovers`).
   *
   * The directory stays when somebody can still act on a former generation,
   * when this holder lost the lock, or when the system refuses the move. The
   * lock is then released as usual.
   *
   * The file that proves this holder alive stays open until the directory is
   * aside (samchon/ttsc#2909). Windows moves no directory with an open file in
   * it. There the file is removed first, and its absence proves nothing to a
   * waiter.
   *
   * @param lease What {@link acquire} returned.
   * @returns Whether the directory was removed. The lock is free in both cases.
   * @throws What {@link release} throws, when the lock remains held.
   * @evidence contracts/common.md#principled-implementation The directory moves only while this lease holds it and its history is empty, so nobody loses a lock and no late rename finds a successor.
   * @evidence contracts/common.md#clear-and-simple-design One rename takes the directory away as a whole, so no contender ever sees a part of it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every doubt ends in an ordinary release, and a release that fails is thrown.
   * @evidence contracts/common.md#meaningful-documentation The prose states what a contender meets, when the directory stays and where the order differs.
   * @evidence contracts/portability.md#os-neutral-implementation The open file is closed before the rename only where the system would refuse it otherwise.
   * @evidence contracts/performance.md#efficient-algorithms One collection, one rename and one removal, without a second acquisition.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Removal is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Nothing of the lock stays for a later collection.
   */
  public discard(
    lease: Pick<DirectoryLock.Lease, "generation" | "owns">,
  ): boolean {
    const { files, platform } = this.system;
    const { generation } = lease;
    const aside = `${this.directory}.candidate-${generation}`;
    let moved = false;
    try {
      if (this.collect() === "empty" && lease.owns()) {
        if (platform === "win32")
          LockHolder.drop(this.directory, generation, files);
        files.renameSync(this.directory, aside);
        moved = true;
      }
    } catch {
      // The system refused the move, and the lock is released instead.
    }
    if (!moved) {
      this.release(lease);
      return false;
    }
    if (platform !== "win32") LockHolder.drop(aside, generation, files);
    try {
      files.rmSync(aside, { force: true, recursive: true });
      return true;
    } catch {
      return false;
    }
  }

  /** Make the directory of the lock exist. */
  private prepare(): void {
    for (let removals = 0; ; ++removals)
      try {
        return this.use.unmarked === true ? this.open() : this.openMarked();
      } catch (error) {
        // `ttsc clean` can remove the folder around the lock at any time (#2853).
        if (
          this.use.prepare === undefined ||
          removals === 3 ||
          !isMissingPathError(error)
        )
          throw error;
        this.use.prepare();
      }
  }

  /** Create what is missing, below ordinary directories only. */
  private open(): void {
    const { files } = this.system;
    for (const place of [this.directory, this.retired]) {
      const stats = files.lstatSync(place, { throwIfNoEntry: false });
      if (stats !== undefined && !stats.isDirectory()) throw this.unsafe(place);
    }
    files.mkdirSync(this.retired, { recursive: true });
  }

  /**
   * Publish the directory whole, with the file that names its kind, so that
   * another kind of lock is never taken for this one.
   */
  private openMarked(): void {
    const { files } = this.system;
    const stats = files.lstatSync(this.directory, { throwIfNoEntry: false });
    if (stats !== undefined && !stats.isDirectory())
      throw this.unsafe(this.directory);
    if (stats !== undefined && this.marked()) return;
    const candidate = `${this.directory}.candidate-${randomId()}`;
    try {
      files.mkdirSync(candidate);
      files.mkdirSync(path.join(candidate, DirectoryLock.RETIRED));
      files.writeFileSync(path.join(candidate, MARKER), KIND, { flag: "wx" });
      files.renameSync(candidate, this.directory);
    } catch (error) {
      // Another contender published it first, or something else stands there.
      if (this.marked()) return;
      throw files.existsSync(this.directory)
        ? new Error(`${this.use.label} is of another kind: ${this.directory}`, {
            cause: error,
          })
        : error;
    } finally {
      files.rmSync(candidate, { force: true, recursive: true });
    }
  }

  /**
   * Whether the directory names its kind. A marker that a machine crash emptied
   * counts, because its name tells the version already.
   */
  private marked(): boolean {
    const { files } = this.system;
    const marker = path.join(this.directory, MARKER);
    try {
      return (
        files.readFileSync(marker, "utf8") === KIND ||
        LockRecord.emptied(marker, files)
      );
    } catch {
      return false;
    }
  }

  /**
   * The held generation, null when there is none, or undefined when it cannot
   * be read now. A use that waits gets an error instead of undefined.
   */
  private read(): string | null | undefined {
    const { files } = this.system;
    if (this.use.contention !== "report")
      return LockRecord.current(this.current, this.use.label, files);
    return (
      LockRecord.generation(this.current, files) ??
      (files.existsSync(this.current) ? undefined : null)
    );
  }

  /** The files besides its signs that show what a holder did last. */
  private traces(): string[] {
    return [OWNER, ...(this.use.traces ?? [])].map((name) =>
      path.join(this.current, name),
    );
  }

  /**
   * Record that this process may move `generation`, and tell whether it still
   * stands. A record that went into a successor is harmless and is withdrawn.
   */
  private register(token: string, generation: string): boolean {
    const { files } = this.system;
    const observers = path.join(this.current, DirectoryLock.OBSERVERS);
    const candidate = this.observerCandidate(token, generation);
    try {
      this.ensure(observers);
      files.mkdirSync(candidate);
      files.writeFileSync(
        path.join(candidate, OWNER),
        `${JSON.stringify(ProcessIdentity.of())}\n`,
        { flag: "wx" },
      );
      files.renameSync(candidate, path.join(observers, token));
    } catch (error) {
      if (isMissingPathError(error)) return false;
      throw error;
    }
    return LockRecord.generation(this.current, files) === generation;
  }

  /**
   * Take the record back from wherever the generation went meanwhile. It leaves
   * by a rename first, since a record without its owner would be kept for good
   * if this process ended in between.
   */
  private withdraw(token: string, generation: string): void {
    const { files } = this.system;
    const candidate = this.observerCandidate(token, generation);
    const leave = (place: string): boolean => {
      try {
        files.renameSync(
          path.join(place, DirectoryLock.OBSERVERS, token),
          candidate,
        );
        return true;
      } catch {
        return false;
      }
    };
    try {
      if (
        !leave(path.join(this.retired, generation)) &&
        !leave(this.current) &&
        files.existsSync(this.retired)
      )
        // It went into a successor, which was retired as well meanwhile.
        for (const name of files.readdirSync(this.retired))
          if (leave(path.join(this.retired, name))) break;
      files.rmSync(candidate, { force: true, recursive: true });
    } catch {
      // The record ends with this process, and the candidate by its age.
    }
  }

  private observerCandidate(token: string, generation: string): string {
    return path.join(
      this.directory,
      `observer-candidate-${token}-${generation}`,
    );
  }

  /**
   * Move `generation` into the history if it holds the lock. A collector can
   * remove the emptied history right before the rename, which is tried again.
   */
  private retire(generation: string): "retired" | "changed" | "busy" {
    const { files } = this.system;
    let held = this.read();
    for (let attempt = 0; held === generation && attempt !== 3; ++attempt) {
      if (this.move(generation)) {
        LockHolder.drop(this.directory, generation, files);
        return "retired";
      }
      held = this.read();
      if (files.existsSync(this.retired)) break;
    }
    if (held === generation || held === undefined) return "busy";
    LockHolder.drop(this.directory, generation, files);
    return "changed";
  }

  /** One attempt of {@link retire}. False when another process was faster. */
  private move(generation: string): boolean {
    const { files, now, platform } = this.system;
    const tombstone = path.join(this.retired, generation);
    try {
      this.ensure(this.retired);
      if (this.use.contention !== "report")
        return retireLockDirectory(this.current, tombstone, createLockPause(), {
          existsSync: files.existsSync,
          mkdirSync: (place) => void files.mkdirSync(place),
          now,
          platform,
          renameSync: files.renameSync,
          rmSync: files.rmSync,
        });
      files.renameSync(this.current, tombstone);
      return true;
    } catch (error) {
      if (
        isMissingPathError(error) ||
        (this.use.contention === "report" &&
          (isContendedCandidateRename(error) || codeOf(error) === "EBUSY"))
      )
        return false;
      throw error;
    }
  }

  /** Make an ordinary directory exist below an existing one. */
  private ensure(place: string): void {
    const { files } = this.system;
    try {
      files.mkdirSync(place);
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
      const stats = files.lstatSync(place, { throwIfNoEntry: false });
      if (stats !== undefined && !stats.isDirectory()) throw this.unsafe(place);
    }
  }

  /**
   * Remove the generations of the history that nobody can act on any more. Each
   * leaves its name by a rename first, so it goes in one step, and a removal
   * that fails is finished by a later pass.
   *
   * @param released The generation whose holder is this caller and done.
   */
  private clear(released?: string): void {
    const { files } = this.system;
    let names: string[];
    try {
      if (!files.lstatSync(this.retired).isDirectory()) return;
      names = files.readdirSync(this.retired);
    } catch {
      return;
    }
    for (const name of names)
      try {
        const place = path.join(this.retired, name);
        const given = name.endsWith(COLLECTED);
        const generation = given ? name.slice(0, -COLLECTED.length) : name;
        if (
          !LockRecord.isGeneration(generation) ||
          !files.lstatSync(place).isDirectory()
        )
          continue;
        const collected = given ? place : `${place}${COLLECTED}`;
        if (!given) {
          if (
            (generation !== released && !this.holderDone(place, generation)) ||
            !this.observersDone(place)
          )
            continue;
          files.renameSync(place, collected);
          LockHolder.drop(this.directory, generation, files);
        }
        files.rmSync(collected, { force: true, recursive: true });
      } catch {
        // Kept for a later pass.
      }
  }

  /**
   * Tell later passes that the holder of a retired generation is done, where
   * another process inside its recovery still keeps the generation. A failure
   * only keeps it until this process ends.
   */
  private complete(generation: string): void {
    const { files } = this.system;
    const place = path.join(this.retired, generation);
    const nonce = LockRecord.owner(place, files)?.completionNonce;
    if (nonce === undefined) return;
    try {
      files.writeFileSync(path.join(place, COMPLETED), `${nonce}\n`);
    } catch {
      // Its observer left meanwhile, or the file was refused.
    }
  }

  /** Whether the holder recorded in a retired generation can no longer act. */
  private holderDone(place: string, generation: string): boolean {
    const { files } = this.system;
    const owner = LockRecord.owner(place, files);
    if (
      owner?.generation !== generation ||
      LockRecord.generation(place, files) !== generation
    )
      return LockRecord.lost(place, files);
    return (
      LockRecord.expired(owner, place) ||
      (owner.completionNonce !== undefined &&
        files.existsSync(path.join(place, COMPLETED)) &&
        files.readFileSync(path.join(place, COMPLETED), "utf8").trim() ===
          owner.completionNonce)
    );
  }

  /** Whether everybody recorded in a retired generation can no longer act. */
  private observersDone(place: string): boolean {
    const { files } = this.system;
    const observers = path.join(place, DirectoryLock.OBSERVERS);
    const stats = files.lstatSync(observers, { throwIfNoEntry: false });
    if (stats === undefined) return true;
    if (!stats.isDirectory()) return false;
    return files.readdirSync(observers).every((name) => {
      const observer = path.join(observers, name);
      if (!files.lstatSync(observer).isDirectory()) return false;
      const owner = LockRecord.owner(observer, files);
      return owner === null
        ? LockRecord.lost(observer, files)
        : LockRecord.expired(owner, observer);
    });
  }

  private unsafe(place: string): Error {
    return new Error(`${this.use.label} is no ordinary directory: ${place}`);
  }
}

export namespace DirectoryLock {
  /** Name of the held generation below the directory of a lock. */
  export const CURRENT = "current";

  /** Name of the history below the directory of a lock. */
  export const RETIRED = "retired";

  /** Name of the records of those who take a generation, below it. */
  export const OBSERVERS = "observers";

  /**
   * What one kind of lock protects and how it may be taken.
   *
   * @evidence contracts/common.md#principled-implementation Each member states a fact about the protected work that the lock cannot know.
   * @evidence contracts/common.md#clear-and-simple-design The defaults suit work that must not run twice, and only the label is required.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation Each member states its default and what a use accepts with it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type holds nothing.
   */
  export interface Use {
    /** The kind of lock, as every message begins: `ttsc plugin build lock`. */
    label: string;

    /**
     * Create the parent of the directory again when it was removed. It is
     * called at most three times for one acquisition. Without it that is an
     * error, unless the lock is `unmarked`.
     *
     * @evidence contracts/common.md#principled-implementation Only the caller knows how the folder around the lock is made.
     * @evidence contracts/common.md#clear-and-simple-design It takes and returns nothing.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states when it is called and how often.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The member declares a signature only.
     */
    prepare?(): void;

    /**
     * The directory carries no file that names its kind. Set for the locks of
     * `ttsx`, whose directories never had one, and for the compaction lock of
     * Metro, whose name tells the kind. Such a lock creates missing parents,
     * and it can still be taken after a removal that stopped halfway. A marked
     * directory that lost its file cannot.
     */
    unmarked?: true;

    /** Files of the work inside the generation whose growth shows life. */
    traces?: readonly string[];

    /**
     * How long a holder may show no sign: two minutes with one sign every five
     * seconds by default, and only for a holder that this process cannot ask.
     * `alsoLocal` ends any holder by it, for work that may run twice, also one
     * that could show no signs. Its traces then count as signs.
     */
    silence?: { ms: number; beatMs: number; alsoLocal?: true };

    /**
     * A holder without a usable owner record keeps the lock, however long it is
     * silent. Set for work that must not run twice and whose user would rather
     * remove such a lock by hand.
     */
    keepsUnnamed?: true;

    /**
     * Whether a call may block the thread while another process reads a record.
     * With `"report"` it answers `"busy"` or an active holder instead.
     */
    contention?: "wait" | "report";

    /**
     * Age of the last sign at which `collect` takes a lock in one look, for
     * work that may run twice. No age counts by default.
     */
    forgottenMs?: number;

    /** What the lock does its work with; the running system by default. */
    system?: Partial<System>;
  }

  /**
   * The operating system as the lock uses it.
   *
   * @evidence contracts/common.md#principled-implementation Files, time and platform are everything that decides an answer of the lock from outside.
   * @evidence contracts/common.md#clear-and-simple-design Each part can be given alone.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation Each member states its unit or meaning.
   * @evidence contracts/portability.md#os-neutral-implementation The platform is a value here, so its differences can be followed on any host.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type holds nothing.
   */
  export interface System {
    /** The operations on files. */
    files: LockFiles;

    /**
     * A clock in milliseconds that never steps back. Only differences count.
     *
     * @evidence contracts/common.md#principled-implementation A silence is an elapsed time, so no adjustment of the clock may change it.
     * @evidence contracts/common.md#clear-and-simple-design One reading without a start.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states the unit and the use.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The member declares a signature only.
     */
    now(): number;

    /** Decides how a refused rename is understood. */
    platform: NodeJS.Platform;

    /**
     * Repeat the sign of a holder until the returned function is called. The
     * default is a timer that keeps no process alive.
     *
     * @evidence contracts/common.md#principled-implementation A holder shows signs for as long as it holds, so the start returns the end.
     * @evidence contracts/common.md#clear-and-simple-design One function starts and one ends.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states the default and the end.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The lock calls the end at the release.
     */
    repeat?(beat: () => void, milliseconds: number): () => void;
  }

  /**
   * The lock in the hands of its holder.
   *
   * @evidence contracts/common.md#principled-implementation The generation names this one acquisition, so nothing done with it can concern a successor.
   * @evidence contracts/common.md#clear-and-simple-design It holds what concerns this acquisition alone, and the release stays with the lock.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation Each member states its use.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The holder releases it with `release`.
   */
  export interface Lease {
    /** The name of this acquisition. */
    readonly generation: string;

    /**
     * The held generation itself. What the holder stages inside leaves with the
     * generation when a waiter takes the lock from it (samchon/ttsc#3487).
     */
    readonly directory: string;

    /**
     * Whether this acquisition still holds the lock. The answer can be old at
     * once, so no change may depend on it alone.
     *
     * @evidence contracts/common.md#principled-implementation The generation in the held place decides.
     * @evidence contracts/common.md#clear-and-simple-design One question without an argument.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states the limit of the answer.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidence contracts/performance.md#efficient-algorithms One small read.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work A waiter can take the lock at any time.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The member declares a signature only.
     */
    owns(): boolean;

    /**
     * Show the signs of life from a thread of their own from now on, for work
     * that blocks this one for minutes.
     *
     * @evidence contracts/common.md#principled-implementation Only the holder knows that its work will block the event loop.
     * @evidence contracts/common.md#clear-and-simple-design One call before that work, and a second one does nothing.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states which work needs it.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms `LockHolder` states the cost of the thread.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidence contracts/performance.md#bound-retention-and-release-resources The release ends the thread.
     */
    sustain(): void;

    /**
     * End the signs of life and leave the lock where it stands, for a holder
     * that is done and may no longer change that place. A waiter takes it.
     *
     * @evidence contracts/common.md#principled-implementation Only the holder knows whether its place may still be changed.
     * @evidence contracts/common.md#clear-and-simple-design It stands beside the release for the one case in which that is refused.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states the case and what follows.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidence contracts/performance.md#bound-retention-and-release-resources The descriptor and the timer or thread end.
     */
    abandon(): void;
  }

  /**
   * What one look found.
   *
   * @evidence contracts/common.md#principled-implementation Only an abandoned holder comes with the right to take its lock, and that right names one generation.
   * @evidence contracts/common.md#clear-and-simple-design One of four states, each with what its reader needs.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation Each member states what it proves.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type holds nothing.
   */
  export type Observation =
    | {
        /** Somebody holds the lock or may hold it. */
        state: "active";

        /** Who, for a message. */
        owner: string;

        /** Absent while it cannot be read. */
        generation?: string;
      }
    | {
        /** The holder ended or has to be given up. */
        state: "abandoned";

        /** Why, for a message. */
        reason: string;

        /** What `reclaim` may free. */
        generation: string;
      }
    | {
        /** Nobody held the lock at that moment. */
        state: "released";
      }
    | {
        /** The lock cannot be used. */
        state: "invalid";

        /** Why. */
        error: Error;
      };
}

/** File inside a generation that holds its id. */
const GENERATION = "generation";

/** File inside a generation or an observer that names its process. */
const OWNER = "owner.json";

/** File inside a retired generation whose holder is done. */
const COMPLETED = "task-complete";

/** Suffix of a retired generation that is being deleted. */
const COLLECTED = ".collected";

/** File that names the kind of the directory, and its content. */
const MARKER = "protocol-v3";
const KIND = "ttsc-plugin-build-lock-v3\n";

function randomId(): string {
  return crypto.randomBytes(16).toString("hex");
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
