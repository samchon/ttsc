import type { ITtscLintDaemonAnswer } from "./ITtscLintDaemonAnswer";
import { TtscGraphLinePeer } from "./TtscGraphLinePeer";

/**
 * FIFO reply correlation and direct-command fallback for one lint daemon.
 *
 * Replies have no request id, so admission is serialized. Null means the
 * resident protocol cannot answer and its process is retired; callers retain
 * their direct verb fallback. A sidecar that had answered before it ended is
 * replaced at the next question; one that never did, or that declined, is not.
 *
 * @evidence contracts/common.md#principled-implementation Serialized requests and FIFO replies preserve the sidecar protocol; an unsupported answer retires this owner for good, and the end of a working sidecar only that sidecar.
 * @evidence contracts/common.md#clear-and-simple-design Line parsing and queue/failure transitions are local; the declared opener owns actual process transport.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Null requests a real direct fallback, never an invented empty result or fake success.
 * @evidence contracts/common.md#meaningful-documentation Prose explains no-id serialization and the null fallback contract; ask and close document acquisition and retirement.
 * @evidenceExclude contracts/performance.md#efficient-algorithms ask/close own admission, frame processing and retirement; this declaration groups their retained state.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work ask/close establish continued peer/model reuse, not the class descriptor independently.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources ask/close control acquisition and release; the class declaration adds no separate lifecycle transition.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation queues requests and parses reply lines in memory; the process is reached only through the injected opener's Connection.
 */
export class TtscLintDaemonState {
  private child: TtscGraphLinePeer.Connection | undefined;
  private readonly pending: ((reply: IReply | null) => void)[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  /** No sidecar is started any more. */
  private failed = false;
  /** Whether the current sidecar has answered a request. */
  private answered = false;
  /** Settles once no earlier sidecar runs. It never rejects. */
  private ended: Promise<void> = Promise.resolve();
  private closing: Promise<void> | undefined;

  public constructor(
    private readonly open: (
      events: TtscGraphLinePeer.Events,
    ) => TtscGraphLinePeer.Connection,
  ) {}

  /**
   * Ask one verb and return its answer, or `null` when this daemon cannot
   * answer it.
   *
   * `null` is always "ask the sidecar directly instead", never "the project has
   * none". The two are indistinguishable downstream — an empty artifact set is
   * the correct answer for most projects — so a daemon that cannot answer must
   * never be allowed to look like one that answered nothing.
   *
   * Requests are serialized. The daemon answers one line per request in order,
   * with nothing in the reply to address it by, so a second request in flight
   * would be matched against the first one's answer.
   *
   * @evidence contracts/common.md#principled-implementation A promise queue admits one request at a time because the protocol orders responses without request ids; result text preserves arbitrary JSON values.
   * @evidence contracts/common.md#clear-and-simple-design ask owns queue admission while send/start/onLine own transport and reply decoding.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Null explicitly requests a direct fallback; it cannot silently masquerade as no published artifacts.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain null meaning and why requests must be serialized.
   * @evidence contracts/performance.md#efficient-algorithms Each request writes and decodes one JSON frame; queue work is linear in serialized frame bytes with one active reply.
   * @evidence contracts/performance.md#reuse-equivalent-work The same target/project sidecar retains process, plugin load and configuration across verbs; invalidate explicitly retires warm Program facts when input generations change.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The daemon owns one child and reader; close settles pending replies and delegates joined EOF shutdown to the actual adapter, while queued promises remain proportional to submitted caller demand.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation queues one request and parses one reply line; the process is reached only through the injected Connection.
   */
  public ask(
    verb: string,
    invalidate: boolean,
  ): Promise<ITtscLintDaemonAnswer | null> {
    const run = this.queue.then(() => this.send(verb, invalidate));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Have the sidecar drop its Program, once every earlier request is answered.
   *
   * The next publication begins by dropping it anyway, because sources were
   * edited meanwhile, so between two publications it would hold a whole project
   * for nobody (samchon/ttsc#2518). The process, its plugin and its
   * configuration stay. A sidecar that never started is left alone, and one
   * that declines still answers verbs. The promise never rejects.
   *
   * @evidence contracts/common.md#principled-implementation The bare invalidate of the sidecar protocol takes the same queue as every verb, since replies carry no request id.
   * @evidence contracts/common.md#clear-and-simple-design One control request without a verb; ask keeps the rules for answers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A lost or malformed reply ends the sidecar as it does for a verb, and only a stated refusal is passed over.
   * @evidence contracts/common.md#meaningful-documentation Native prose states why the Program serves nobody, what stays and what a refusal means.
   * @evidence contracts/performance.md#efficient-algorithms One line is written and one read; no Program is built.
   * @evidence contracts/performance.md#reuse-equivalent-work Process, plugin load and configuration stay for the next publication, which rebuilds the Program with or without this request.
   * @evidence contracts/performance.md#bound-retention-and-release-resources An idle sidecar holds no Program of the project.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation queues one line; the process is reached only through the injected Connection.
   */
  public release(): Promise<void> {
    const run = this.queue.then(async () => {
      const child = this.child;
      if (child === undefined) return;
      if ((await this.exchange(child, "", true)) === null) this.decline(child);
    });
    this.queue = run.catch(() => undefined);
    return this.queue.then(() => undefined);
  }

  /**
   * Stop the sidecar. Safe to call more than once, and after a failure.
   *
   * Reply callbacks settle null. Their asks switch to the direct command after
   * retirement; a shutdown failure belongs to the caller of this method.
   *
   * @evidence contracts/common.md#principled-implementation Marking failed before settling requests prevents new daemon work while reader and child ownership are cleared.
   * @evidence contracts/common.md#clear-and-simple-design One shutdown operation is shared by explicit disposal and transport failure.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Shutdown does not invent a successful reply to unblock a request.
   * @evidence contracts/common.md#meaningful-documentation Native prose states idempotence, failure safety and the meaning of settled null replies.
   * @evidence contracts/performance.md#efficient-algorithms Closing visits outstanding reply callbacks once and clears the reader/child references.
   * @evidence contracts/performance.md#reuse-equivalent-work Closure retires this target's reusable process permanently; later calls return the supported direct-fallback indication.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Both normal and failed shutdown settle pending callbacks, close readline and end/kill the owned process; the returned completion still joins stdio after process exit and rejects unknown or forced termination.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation settles pending replies and closes the injected Connection; the process work lives there.
   */
  public close(): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    this.failed = true;
    // One that is gone already has no failure left to report.
    this.closing = this.child === undefined ? this.ended : this.end();
    return this.closing;
  }

  private async send(
    verb: string,
    invalidate: boolean,
  ): Promise<ITtscLintDaemonAnswer | null> {
    await this.ended;
    const child = this.start();
    if (child === undefined) return null;
    const reply = await this.exchange(child, verb, invalidate);
    if (reply !== null && reply.code === 0) return reply.answer;
    // A nonzero code is the sidecar declining, and this client cannot tell
    // "unknown verb" from "the rule failed". Retiring it for good rather than
    // retrying through the daemon is what makes the caller fall back to the
    // direct command, where a real failure surfaces the same way it always did.
    this.decline(child);
    await this.ended;
    return null;
  }

  /** Write one request line and take its reply; null when none can be read. */
  private exchange(
    child: TtscGraphLinePeer.Connection,
    verb: string,
    invalidate: boolean,
  ): Promise<IReply | null> {
    return new Promise((resolve) => {
      this.pending.push(resolve);
      child.write(`${JSON.stringify({ invalidate, verb })}\n`, (error) => {
        if (error === null || error === undefined) return;
        this.lose(child);
      });
    });
  }

  /**
   * End the current sidecar and hand its open question to the direct command.
   * How it ended does not matter to that command, nor to a later shutdown: only
   * the returned promise carries it.
   */
  private end(): Promise<void> {
    for (const settle of this.pending.splice(0)) settle(null);
    const child = this.child;
    this.child = undefined;
    this.answered = false;
    const ending = Promise.resolve(child?.close(true));
    this.ended = ending.catch(() => undefined);
    return ending;
  }

  /** Retire a sidecar that does not speak the protocol, for good. */
  private decline(child: TtscGraphLinePeer.Connection): void {
    if (this.child !== child) return;
    this.failed = true;
    void this.end();
  }

  /**
   * Take the end of a sidecar. One that had answered ended for a reason of its
   * own, so the next question starts another (samchon/ttsc#2605). One that had
   * not would end again.
   */
  private lose(child: TtscGraphLinePeer.Connection): void {
    if (this.child !== child) return;
    this.failed = !this.answered;
    void this.end();
  }

  private start(): TtscGraphLinePeer.Connection | undefined {
    if (this.child !== undefined) return this.child;
    if (this.failed) return undefined;
    try {
      const child = this.open({
        line: (line) => {
          if (this.child === child) this.onLine(line);
        },
        error: () => this.lose(child),
        exit: () => this.lose(child),
      });
      this.child = child;
      return child;
    } catch {
      this.failed = true;
      return undefined;
    }
  }

  private onLine(line: string): void {
    const settle = this.pending.shift();
    if (settle === undefined) return;
    let envelope: IEnvelope | null;
    try {
      envelope = JSON.parse(line) as IEnvelope | null;
    } catch {
      settle(null);
      return;
    }
    // Here rather than after the wait, since the end can follow at once.
    if (envelope?.code === 0) this.answered = true;
    settle(
      typeof envelope?.code === "number"
        ? { code: envelope.code, answer: answerOf(envelope) }
        : null,
    );
  }
}

/** One `lsp-serve` reply: a verb's answer and the code that qualifies it. */
interface IReply {
  code: number;
  answer: ITtscLintDaemonAnswer;
}

/** The members of a reply line this client reads. */
interface IEnvelope {
  code?: unknown;
  result?: unknown;
  pendingSources?: string[] | null;
}

/**
 * The answer in one reply, its result as the JSON text the callers parse.
 *
 * A verb's result is arbitrary JSON that the caller decodes itself, so it is
 * handed back as text rather than as a value — which is what the direct command
 * hands over, and what keeps the two paths interchangeable. The text is
 * re-serialized rather than sliced out of the line: the bytes are not identical
 * to the sidecar's own, but the value they decode to is, and no caller here
 * reads anything else.
 *
 * A reply with no `result` is `"null"`, so a caller parses a value either way
 * instead of being handed the empty string.
 */
function answerOf(envelope: IEnvelope): ITtscLintDaemonAnswer {
  const result =
    envelope.result === undefined ? "null" : JSON.stringify(envelope.result);
  const { pendingSources } = envelope;
  return pendingSources === null || Array.isArray(pendingSources)
    ? { result, pendingSources }
    : { result };
}
