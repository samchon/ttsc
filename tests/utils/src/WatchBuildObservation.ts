import assert from "node:assert/strict";
import type { Readable } from "node:stream";

import { waitFor } from "./internal/waitFor";

/**
 * Observe the original watch session's build markers and finite idle windows.
 *
 * The process owner forwards both output streams, actual errors and actual
 * close. The containing native E2E owner supplies operator cancellation and
 * joins the process tree separately.
 *
 * An idle watch never ends by itself, so an awaited build that no edit started
 * would hold its whole run. Such a wait fails with the transcript after
 * `silence` inspections in a row in which no build started or ended. Other
 * output does not count, because a watch can print forever without building.
 * Each inspection follows a turn of this process, so a stalled runner uses none
 * up. The default is about ten minutes.
 *
 * `record` receives each chunk as it arrives and the state of each wait: at its
 * begin, at its end and after every tenth of `silence`, which is about once a
 * minute. The transcript here dies with its process, so an owner that must
 * explain a killed run writes the records down.
 *
 * @evidence contracts/common.md#principled-implementation Complete and failed markers both retire a started cycle; starts remain separate. Actual error or close rejects unmet observations, while a finite quiet window asserts only absence during that interval.
 * @evidence contracts/common.md#clear-and-simple-design One concrete transcript owner serves the real WatchSession and direct units. The existing waitFor owns positive polling; listeners own finite quiet assertions.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Original stream chunks and terminal callbacks supply every result, without synthetic markers or replaced process methods. A record repeats a chunk or the counters and decides nothing. Silence only ends a wait as failed; it never stands for a build.
 * @evidence contracts/common.md#meaningful-documentation Explains stream and terminal handoff, what silence counts, when a record is made, finite quiet meaning and the separate native cancellation/join owner; public members describe their observations.
 * @evidence contracts/portability.md#os-neutral-implementation The class reads Node streams as UTF-8 text, whatever the size of their chunks. WatchSession owns native process arguments.
 * @evidence contracts/performance.md#efficient-algorithms Each chunk is scanned with the unfinished line before it, whatever the transcript already holds, and visits the active quiet observers.
 * @evidence contracts/performance.md#reuse-equivalent-work All observations share one original session transcript and current counters; unrelated sessions have independent instances.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Positive observations release waitFor timers on completion or terminal failure. Quiet observers clear their timer and listener on every outcome. Transcript bytes remain unbounded for the session lifetime, and native process retirement remains the containing owner's responsibility.
 */
export class WatchBuildObservation {
  private output = "";
  /** The unfinished last line of each stream, whose markers are counted. */
  private readonly rest = { stdout: "", stderr: "" };
  private bytes = 0;
  private builds = 0;
  private starts = 0;
  private closed = false;
  private failure: Error | undefined;
  private readonly listeners = new Set<() => void>();

  public constructor(
    private readonly label: string,
    private readonly silence: number = 6_000,
    private readonly record: (entry: object) => void = () => {},
  ) {}

  /**
   * Observe one output stream of the session until it ends or fails.
   *
   * The stream decodes its bytes as one text. A character whose bytes lie in two
   * chunks therefore arrives whole with the second one, and output of the other
   * stream may stand between the two.
   *
   * @evidence contracts/common.md#principled-implementation Node keeps the bytes of an unfinished character in the decoder of its own stream, so neither a chunk border nor the other stream changes a character. A stream error keeps its identity.
   * @evidence contracts/common.md#clear-and-simple-design One operation connects text and failure of a stream to the two existing entries.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses the decoder of the stream itself, without a decoder or a repair of broken characters of its own.
   * @evidence contracts/common.md#meaningful-documentation States when a divided character arrives and what may stand between its bytes.
   * @evidence contracts/portability.md#os-neutral-implementation UTF-8 is what the launcher writes on every system; the size of a chunk, which differs between them, no longer matters.
   * @evidence contracts/performance.md#efficient-algorithms Every byte is decoded once.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each stream is read once, by this one observation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The decoder holds at most three bytes, and both listeners go with the stream.
   */
  public follow(source: Readable, stream: "stdout" | "stderr"): void {
    source.setEncoding("utf8");
    source.on("data", (text: string) => this.append(text, stream));
    source.on("error", (error) => this.fail(error));
  }

  /**
   * Append text decoded from either original output stream, in arrival order.
   *
   * @evidence contracts/common.md#principled-implementation A chunk joins the unfinished line of its own stream before marker matching, so a split marker counts once it is whole and fragments from different streams cannot manufacture a cycle.
   * @evidence contracts/common.md#clear-and-simple-design One append operation updates the arrival transcript and the two marker counts, records the chunk and notifies finite quiet observers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Counts come from actual supplied stream chunks and the launcher marker grammar, without expected-count substitutions.
   * @evidence contracts/common.md#meaningful-documentation The member identifies the original-stream handoff and arrival-order transcript meaning.
   * @evidence contracts/performance.md#efficient-algorithms A chunk costs its own bytes and those of the unfinished line before it, plus active observer callbacks. No finished line is read again.
   * @evidence contracts/performance.md#reuse-equivalent-work Every observation reads these same counters instead of independently reparsing the transcript.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Transcript bytes remain for this session lifetime without a byte cap, and each stream keeps only its unfinished line; notification borrows the currently active quiet listeners.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This operation observes JavaScript state; the caller owns native process and stream boundaries.
   */
  public append(chunk: string, stream: "stdout" | "stderr"): void {
    this.output += chunk;
    this.bytes += Buffer.byteLength(chunk);
    const counted = this.rest[stream];
    const text = counted + chunk;
    this.builds += markers(text, BUILD_ENDS) - markers(counted, BUILD_ENDS);
    this.starts += markers(text, BUILD_STARTS) - markers(counted, BUILD_STARTS);
    this.rest[stream] = text.slice(text.lastIndexOf("\n") + 1);
    this.record({ stream, text: chunk });
    this.notify();
  }

  /**
   * Preserve the actual process or stream failure for unmet observations.
   *
   * @evidence contracts/common.md#principled-implementation The first actual Error remains terminal authority for unmet observations; notification does not imply process retirement.
   * @evidence contracts/common.md#clear-and-simple-design One sticky field records failure and the shared notification path wakes finite quiet assertions.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The original Error is preserved rather than converted to a successful or elapsed-time result.
   * @evidence contracts/common.md#meaningful-documentation The headline identifies actual process or stream failure and its observation scope.
   * @evidence contracts/performance.md#efficient-algorithms Recording failure is constant work plus the active quiet listener population.
   * @evidence contracts/performance.md#reuse-equivalent-work All current and later observations use the same first terminal cause.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The first error is retained for this observation owner lifetime; notified quiet observers remove their own handles, while the process owner still joins native work.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This operation observes JavaScript state; the caller owns native process and stream boundaries.
   */
  public fail(error: Error): void {
    this.failure ??= error;
    this.notify();
  }

  /**
   * Record actual launcher/stdio close; this is not descendant join proof.
   *
   * @evidence contracts/common.md#principled-implementation Actual launcher/stdio close makes unmet observations terminal without asserting descendant retirement.
   * @evidence contracts/common.md#clear-and-simple-design One closed flag and shared notification path expose original process closure.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No timer, signal delivery or numeric PID lookup supplies this transition.
   * @evidence contracts/common.md#meaningful-documentation The headline explicitly distinguishes actual launcher close from descendant join proof.
   * @evidence contracts/performance.md#efficient-algorithms Recording close is constant work plus active quiet listeners.
   * @evidence contracts/performance.md#reuse-equivalent-work One sticky terminal state serves every observation of this original process.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Quiet listeners release their timers on this notification; positive polls stop at their next inspection. Native resources remain owned by WatchSession and its containing carrier.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This operation observes JavaScript state; the caller owns native process and stream boundaries.
   */
  public close(): void {
    this.closed = true;
    this.notify();
  }

  /**
   * Return all completed cycles, including cycles that reported diagnostics.
   *
   * @evidence contracts/common.md#principled-implementation Returns the counter computed from actual complete and failed markers, both of which terminate a cycle.
   * @evidence contracts/common.md#clear-and-simple-design The read exposes the count needed to validate the owning shutdown receipt.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A started cycle or expected fixture outcome cannot increase this counter.
   * @evidence contracts/common.md#meaningful-documentation The headline explains that diagnostic-failing cycles are completed cycles too.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This operation observes JavaScript state; the caller owns native process and stream boundaries.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This direct field read chooses no processing strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This read coordinates no computation or cache.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This read acquires or releases no resource; the enclosing instance owns its retained state.
   */
  public completed(): number {
    return this.builds;
  }

  /**
   * Return the combined output transcript observed so far.
   *
   * @evidence contracts/common.md#principled-implementation Returns observed stdout/stderr chunks in their arrival order without deriving a success result from their text.
   * @evidence contracts/common.md#clear-and-simple-design One read exposes the session diagnostic transcript.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Observed bytes are not replaced by a predicted transcript.
   * @evidence contracts/common.md#meaningful-documentation The headline identifies the combined observed transcript.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This operation observes JavaScript state; the caller owns native process and stream boundaries.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This direct field read chooses no processing strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This read coordinates no computation or cache.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This read acquires or releases no resource; the enclosing instance owns its retained state.
   */
  public transcript(): string {
    return this.output;
  }

  /**
   * Whether an observed start still lacks its completion marker.
   *
   * @evidence contracts/common.md#principled-implementation The original per-stream marker counters distinguish outstanding starts from completed cycles without inferring native process state.
   * @evidence contracts/common.md#clear-and-simple-design The observation owner exposes its existing counters rather than making each protocol adapter parse a second transcript.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only delivered markers determine the result; elapsed silence does not certify completion.
   * @evidence contracts/common.md#meaningful-documentation The headline defines the observation and its missing-marker meaning.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This query reads JavaScript counters; the containing session owns native streams and processes.
   * @evidence contracts/performance.md#efficient-algorithms One comparison reads the already maintained counters in constant time and space.
   * @evidence contracts/performance.md#reuse-equivalent-work The query reuses the original per-stream parse without another transcript scan.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This query acquires no handle, task or retained state.
   */
  public hasPendingBuild(): boolean {
    return this.starts > this.builds;
  }

  /**
   * Await a real completion marker or an actual terminal failure.
   *
   * @evidence contracts/common.md#principled-implementation A qualified actual completion count wins; an unmet count remains pending until actual owner error, close or a long silence.
   * @evidence contracts/common.md#clear-and-simple-design The shared `observe` owns the wait; this operation supplies only the concrete marker predicate.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Silence rejects the wait and manufactures no marker; no synthetic cycle satisfies the predicate.
   * @evidence contracts/common.md#meaningful-documentation The headline names real markers and actual terminal failure as the observation authority.
   * @evidence contracts/performance.md#efficient-algorithms Each poll reads one counter; the shared waitFor retains one scheduled inspection per active caller.
   * @evidence contracts/performance.md#reuse-equivalent-work Every waiter reads the same session counters; different count goals retain independent observations.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The existing waitFor clears its timer on publication or terminal failure. Operator interruption and native process join remain with the containing native E2E owner.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This operation observes JavaScript state; the caller owns native process and stream boundaries.
   */
  public waitForBuilds(count: number): Promise<void> {
    return this.observe(
      count,
      `${this.label} did not reach ${count} builds`,
      () => this.builds >= count,
    );
  }

  /**
   * Await a condition of this session while it runs and builds.
   *
   * Every unmet inspection in which no build started or ended is a silent one,
   * and a start or an end begins their count again. The wait fails with
   * `failure`, and its cause is the original error, the close or the silence.
   *
   * @param awaited What the records call the condition: a count of builds, or
   *   the name of another state.
   * @param failure Message of a failed wait.
   * @param met Whether the condition holds, asked once per inspection.
   * @evidence contracts/common.md#principled-implementation Only a started or ended build proves progress toward a build. Consecutive inspections without either reject the wait even if the watch keeps printing.
   * @evidence contracts/common.md#clear-and-simple-design Every wait on the session shares this one operation, its limit and its records. The existing waitFor owns polling and terminal failure routing.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The rejection carries the original transcript and turns no missing build into a result.
   * @evidence contracts/common.md#meaningful-documentation States what a silent inspection is, what begins their count again and what a failed wait holds.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation It compares JavaScript counters; the containing session owns native streams and processes.
   * @evidence contracts/performance.md#efficient-algorithms Each inspection compares one sum in constant time, and only every tenth of the silence makes a record.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every wait counts its own inspections, so two waits have nothing to share.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The closure holds three numbers and goes with its wait, whose timer waitFor clears on every outcome.
   */
  public async observe(
    awaited: number | string,
    failure: string,
    met: () => boolean,
  ): Promise<void> {
    let seen = this.builds + this.starts;
    let inspections = 0;
    let silent = 0;
    const tell = (wait: "begun" | "unmet" | "met" | "failed"): void =>
      this.record({
        wait,
        awaited,
        builds: this.builds,
        starts: this.starts,
        silent,
        bytes: this.bytes,
      });
    const check = (): void => {
      this.assertRunning();
      const now = this.builds + this.starts;
      silent = now === seen ? silent + 1 : 0;
      seen = now;
      if (++inspections % Math.ceil(this.silence / 10) === 0) tell("unmet");
      if (silent >= this.silence)
        throw new Error(
          `${this.label} started and ended no build in ${silent} inspections:\n${this.output}`,
        );
    };
    tell("begun");
    try {
      await waitFor(met, failure, { check });
    } catch (error) {
      tell("failed");
      throw error;
    }
    tell("met");
  }

  /**
   * Assert no start or completion arrives during the specified idle interval.
   *
   * @evidence contracts/common.md#principled-implementation Snapshot counts fix the absence assertion; any new start/completion or actual terminal event rejects before the finite idle timer succeeds.
   * @evidence contracts/common.md#clear-and-simple-design One timer and listener share one finish path that removes both observation handles.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The timer proves only no observed activity during its explicit interval, never positive progress or process retirement.
   * @evidence contracts/common.md#meaningful-documentation The headline identifies starts, completions and the finite idle interval.
   * @evidence contracts/performance.md#efficient-algorithms Each notification compares two counters; storage and callbacks scale with concurrent quiet observations.
   * @evidence contracts/performance.md#reuse-equivalent-work The underlying session counts remain shared, while each caller owns its own interval and initial state.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every success, event, error and already-closed path clears its timer and removes its callback; none of these paths releases native process inputs.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This operation observes JavaScript state; the caller owns native process and stream boundaries.
   */
  public waitForQuiet(duration = 900): Promise<void> {
    const starts = this.starts;
    const builds = this.builds;
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown): void => {
        clearTimeout(timer);
        this.listeners.delete(check);
        if (error === undefined) resolve();
        else reject(error);
      };
      const check = (): void => {
        try {
          this.assertRunning();
          assert.ok(
            this.starts === starts && this.builds === builds,
            `${this.label} rebuilt during an idle period:\n${this.output}`,
          );
        } catch (error) {
          finish(error);
        }
      };
      const timer = setTimeout(() => {
        try {
          this.assertRunning();
          finish();
        } catch (error) {
          finish(error);
        }
      }, duration);
      this.listeners.add(check);
      check();
    });
  }

  /**
   * Reject an unmet observation when its original session has failed or closed.
   *
   * @evidence contracts/common.md#principled-implementation Only the sticky original error or actual close rejects this terminal check; running age has no authority.
   * @evidence contracts/common.md#clear-and-simple-design The shared check serves build, quiet and actual consumer predicates without another observer loop.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves the original error and checks actual closure without process lookup or synthetic progress.
   * @evidence contracts/common.md#meaningful-documentation Names the unmet-observation scope and original session authority.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This check reads JavaScript state; the session owns native events.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This direct terminal-state check chooses no processing strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This check coordinates no computation or cache.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This check acquires no resource; callers retain their original observation and process owners.
   */
  public assertRunning(): void {
    if (this.failure !== undefined) throw this.failure;
    assert.equal(
      this.closed,
      false,
      `${this.label} exited during observation:\n${this.output}`,
    );
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

const BUILD_ENDS = /\[ttsc\] watch build (?:complete|failed)/g;
const BUILD_STARTS = /\[ttsc\] rebuilding at /g;

function markers(text: string, marker: RegExp): number {
  return text.match(marker)?.length ?? 0;
}
