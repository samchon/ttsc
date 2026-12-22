import { InstalledGraphBinary } from "../internal/InstalledGraphBinary";
import { ITtscGraphSnapshot } from "../structures/ITtscGraphSnapshot";
import { TtscGraphLinePeer } from "./TtscGraphLinePeer";
import { TtscGraphMemory } from "./TtscGraphMemory";
import { TtscGraphShardStore } from "./TtscGraphShardStore";
import { DUMP_SCHEMA_VERSION } from "./loadGraph";

const GRAPH_SNAPSHOT_PROTOCOL_VERSION = 1;

interface Pending {
  child: TtscGraphLinePeer.Connection;
  resolve: (response: ITtscGraphSnapshot) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  abort?: () => void;
}

/**
 * Queue, request correlation and generation ownership for one resident graph.
 *
 * The host supplies artifact synchronization and validated line decoding; this
 * owner accepts typed envelopes, atomically replaces graph generations, and
 * retires a peer when its transport or generation cannot be trusted. It is
 * internal to the graph facade, not an alternate public session API.
 *
 * @evidence contracts/common.md#principled-implementation Serialized admission and identity-checked reply settlement protect one atomic shard generation across abort, close and peer replacement.
 * @evidence contracts/common.md#clear-and-simple-design Artifact discovery and generated schema decoding remain host responsibilities; this owner controls queue, pending replies, memory and shard retirement.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Typed receive requires validated envelopes from the actual decoder; it supplies no schema substitute or fabricated fallback facts.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the validated-input premise and internal ownership; receive and failure events distinguish peer identity and lifecycle effects.
 * @evidenceExclude contracts/performance.md#efficient-algorithms graph/receive/close own admission, frame processing and retirement; this declaration groups their retained state.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work graph/receive/close establish continued peer/model reuse, not the class descriptor independently.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources graph/receive/close control acquisition and release; the class declaration adds no separate lifecycle transition.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation keeps queue and pending-request state in memory and reaches the process only through the Host and Connection operations it is given.
 */
export class TtscGraphSessionState {
  private child: TtscGraphLinePeer.Connection | undefined;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private queue: Promise<void> = Promise.resolve();
  private waiting:
    | {
        controller: AbortController;
        started: boolean;
        consumers: Set<{
          settled: boolean;
          resolve: (graph: TtscGraphMemory) => void;
          reject: (error: Error) => void;
        }>;
      }
    | undefined;
  private current: TtscGraphMemory | undefined;
  private shardStore = new TtscGraphShardStore();
  /**
   * What names the sources of the last accepted generation, whose peer may be
   * gone. It is kept unread, because reading writes the whole list out.
   */
  private provenance: SourceList = { sources: [] };
  /** Changes that arrived and that the host has not been told about. */
  private changes: TtscGraphSessionState.IChange[] = [];
  private closed = false;
  private closing: Promise<void> | undefined;
  private readonly retirements = new Set<Promise<void>>();

  public constructor(private readonly host: TtscGraphSessionState.Host) {}

  /**
   * Whether artifact refresh currently has a peer to update.
   *
   * @evidence contracts/common.md#principled-implementation The presence of owned peer state distinguishes an active publication target from a yet-unopened or retired session.
   * @evidence contracts/common.md#clear-and-simple-design One read-only query lets the artifact facade retain its original live-peer refresh precondition.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Ownership is observed directly rather than guessed from previous artifact values or a clock.
   * @evidence contracts/common.md#meaningful-documentation The headline states why the facade asks this ownership question.
   * @evidence contracts/performance.md#efficient-algorithms This constant-time reference check scans no pending or shard population.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The query returns current ownership and coordinates no completed computation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It acquires or releases nothing; graph and close own the queried peer.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation reads one field.
   */
  public hasPeer(): boolean {
    return this.child !== undefined;
  }

  /**
   * Refresh one graph for callers admitted before its freshness check starts.
   *
   * Later arrivals form another group. Cancellation releases only that caller;
   * the native request is aborted when every caller in its group has left.
   *
   * @evidence contracts/common.md#principled-implementation A group closes before refresh starts, so its one validation is after every member's admission; later arrivals cannot inherit a check already in progress. Each consumer settles once and owns only its cancellation.
   * @evidence contracts/common.md#clear-and-simple-design Admission groups callers, refresh owns artifact synchronization and atomic model replacement, and the group's controller owns the shared producer independently of caller signals.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Sharing is justified by admission before validation, without a clock, cooldown or quiet-watcher assumption. The last active consumer's abort cancels shared work and retires a peer with an outstanding native request rather than returning fabricated facts.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs state the admission boundary and distinguish individual cancellation from producer cancellation; receive separately states its validation premise.
   * @evidence contracts/performance.md#efficient-algorithms Set insertion/removal is expected constant time per consumer and settlement visits each live consumer once. One frame and artifact validation serve each group; changed transactions retain complete validation and reference scans while equivalent immutable projection components and ordered index buckets are reused.
   * @evidence contracts/performance.md#reuse-equivalent-work Callers admitted before a refresh starts share its validation and immutable model. A later group validates again, changed responses replace memory atomically, and retirement clears reusable generation state.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Queued groups and live consumer sets grow with outstanding demand. Settlement removes consumers and abort listeners immediately; completed queue callbacks release their groups, while one current peer/model/store remains session-owned.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation queues a request and calls injected host operations; it opens no file or process itself.
   */
  public graph(
    options: { signal?: AbortSignal } = {},
  ): Promise<TtscGraphMemory> {
    if (this.closed) {
      return Promise.reject(new Error("@ttsc/graph: native session is closed"));
    }
    let resolve!: (graph: TtscGraphMemory) => void;
    let reject!: (error: Error) => void;
    let group = this.waiting;
    const created = group === undefined;
    if (group === undefined) {
      group = {
        controller: new AbortController(),
        started: false,
        consumers: new Set(),
      };
      this.waiting = group;
    }
    const consumer = {
      settled: false,
      resolve: undefined! as (graph: TtscGraphMemory) => void,
      reject: undefined! as (error: Error) => void,
    };
    const result = new Promise<TtscGraphMemory>((res, rej) => {
      resolve = (graph) => {
        if (consumer.settled) return;
        consumer.settled = true;
        group.consumers.delete(consumer);
        options.signal?.removeEventListener("abort", cancelQueued);
        res(graph);
      };
      reject = (error) => {
        if (consumer.settled) return;
        consumer.settled = true;
        group.consumers.delete(consumer);
        options.signal?.removeEventListener("abort", cancelQueued);
        rej(error);
      };
    });
    const cancelQueued = () => {
      reject(cancelledError(options.signal));
      if (group.started && group.consumers.size === 0)
        group.controller.abort(options.signal?.reason);
    };
    consumer.resolve = resolve;
    consumer.reject = reject;
    group.consumers.add(consumer);
    if (options.signal?.aborted) {
      reject(cancelledError(options.signal));
    } else {
      options.signal?.addEventListener("abort", cancelQueued, { once: true });
    }
    if (!created) return result;
    this.queue = this.queue
      .catch(() => undefined)
      .then(async () => {
        group.started = true;
        if (this.waiting === group) this.waiting = undefined;
        if (group.consumers.size === 0) return;
        try {
          const graph = await this.refresh(group.controller.signal);
          for (const item of group.consumers) item.resolve(graph);
        } catch (error) {
          for (const item of group.consumers) item.reject(asError(error));
        }
      });
    return result;
  }

  /**
   * Close the native session. Safe to call more than once.
   *
   * Retires artifact sidecars and rejects pending native requests. Queued
   * requests observe the closed state before they can create another child.
   *
   * @evidence contracts/common.md#principled-implementation The closed flag precedes sidecar disposal and child failure, so every pending or subsequent native operation observes retired ownership.
   * @evidence contracts/common.md#clear-and-simple-design The explicit close path reuses failChild/failPending cleanup instead of a second cancellation implementation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Disposing a session cannot trigger a compensating respawn or pretend outstanding requests succeeded.
   * @evidence contracts/common.md#meaningful-documentation Native prose documents idempotence, pending rejection and queued-request behavior.
   * @evidence contracts/performance.md#efficient-algorithms Shutdown invokes the artifact host once and visits pending owners once; the actual peer adapter owns any native kill timer.
   * @evidence contracts/performance.md#reuse-equivalent-work Closure ends this owner's permission to reuse native Program, model and sidecars; subsequent graph calls reject.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The host retires artifact sidecars, pending listeners are removed, current model/shards are cleared and peer.close transfers reader/process disposal to its actual adapter.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation marks the state closed and calls the injected host and peer close operations; the process work lives there.
   */
  public close(): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    this.closed = true;
    const hostClose = Promise.resolve().then(() => this.host.close());
    void hostClose.catch(() => undefined);
    const error = new Error("@ttsc/graph: native session closed");
    if (this.child !== undefined) this.failChild(this.child, error);
    else this.failPending(error);
    // No peer opens any more, and an ended retirement leaves the set.
    const retirements = [...this.retirements];
    this.closing = (async () => {
      await this.queue;
      const results = await Promise.allSettled([hostClose, ...retirements]);
      const failures = results
        .filter(
          (result): result is PromiseRejectedResult =>
            result.status === "rejected",
        )
        .map((result) => result.reason);
      if (failures.length > 0)
        throw new AggregateError(
          failures,
          "@ttsc/graph: session shutdown failed",
        );
    })();
    void this.closing.catch(() => undefined);
    return this.closing;
  }

  private async refresh(signal?: AbortSignal): Promise<TtscGraphMemory> {
    if (this.closed) throw new Error("@ttsc/graph: native session is closed");
    await this.joinRetired();
    if (this.closed) throw new Error("@ttsc/graph: native session is closed");
    // The protocol version and envelope shape were settled by the host decoder,
    // before this frame was ever routed here.
    await this.host.beforeRequest(signal);
    const graph = await this.advance(signal);
    if (this.changes.length === 0) return graph;
    // The host asks after the native session read the sources, so its answer is
    // of them or newer. A failure leaves the question to the next request.
    const replaced = await this.host.afterChange(this.changes, signal);
    this.changes = [];
    return replaced ? this.advance(signal) : graph;
  }

  /** Ask the native session once and apply what it answers. */
  private async advance(signal?: AbortSignal): Promise<TtscGraphMemory> {
    if (this.closed) throw new Error("@ttsc/graph: native session is closed");
    const response = await this.exchange(signal);
    this.assertResponseSemantics(response);
    if (response.error !== undefined) {
      throw new Error(`@ttsc/graph: ${response.error}`);
    }
    if (response.changed) {
      if (response.snapshot !== undefined) {
        try {
          const project = response.snapshot.project;
          this.current = this.shardStore.applyProjection(
            response.snapshot,
            (dump, delta) => {
              const graph = TtscGraphMemory.fromResident(
                dump,
                this.current,
                delta,
              );
              if (delta === undefined)
                this.replaceSources(project, dump.provenance);
              else {
                this.provenance = dump.provenance;
                this.changes.push({
                  project,
                  complete: false,
                  sources: [...delta.removed, ...delta.added].flatMap(
                    (shard) =>
                      shard.source === undefined ? [] : [shard.source.file],
                  ),
                });
              }
              return graph;
            },
          );
        } catch (error) {
          const failure = asError(error);
          if (this.child !== undefined) this.failChild(this.child, failure);
          throw failure;
        }
      } else {
        // A serve-protocol-v1 binary predating graph shard negotiation ignores
        // the optional request field and retains the complete-dump response.
        const dump = response.dump!;
        this.current = TtscGraphMemory.from(dump);
        this.replaceSources(dump.project, dump.provenance);
      }
    }
    return this.current!;
  }

  /**
   * Record the sources of a complete generation, and apart from them the ones
   * it lost: it names no deleted source, and the peer that would have reported
   * the deletion may be gone.
   */
  private replaceSources(project: string, provenance: SourceList): void {
    const files = provenance.sources.map((source) => source.file);
    this.changes.push({ project, complete: true, sources: files });
    const kept = new Set(files);
    const lost = this.provenance.sources.filter(
      (source) => !kept.has(source.file),
    );
    if (lost.length !== 0)
      this.changes.push({
        project,
        complete: false,
        sources: lost.map((source) => source.file),
      });
    this.provenance = provenance;
  }

  private assertResponseSemantics(response: ITtscGraphSnapshot): void {
    const bodies =
      Number(response.dump !== undefined) +
      Number(response.snapshot !== undefined);
    let problem: string | undefined;
    if (response.error !== undefined) {
      if (response.mode !== "error" || response.changed || bodies !== 0) {
        problem = "an error response carried snapshot state";
      }
    } else if (response.mode === "error") {
      problem = "an error-mode response omitted its error";
    } else if (response.changed) {
      if (response.mode === "unchanged" || bodies !== 1) {
        problem = "a changed response did not carry exactly one snapshot body";
      }
    } else if (response.mode !== "unchanged" || bodies !== 0) {
      problem = "an unchanged response carried changed mode or snapshot state";
    } else if (this.current === undefined) {
      // It would answer every later request the same way.
      problem = "no initial graph snapshot";
    }
    if (problem === undefined) return;
    const error = new Error(`@ttsc/graph: native session returned ${problem}`);
    if (this.child !== undefined) this.failChild(this.child, error);
    throw error;
  }

  /**
   * Ask the peer, and once more a fresh one when a peer that had answered
   * before turns out dead: it may have ended since the last request. A peer
   * that dies on its first request would die again, so that request fails and
   * the next one decides anew.
   */
  private async exchange(signal?: AbortSignal): Promise<ITtscGraphSnapshot> {
    const answered = this.current !== undefined;
    try {
      return await this.request(signal);
    } catch (error) {
      if (!answered || !(error instanceof LostPeerError)) throw error;
    }
    await this.joinRetired();
    return this.request(signal);
  }

  /**
   * Wait until no retired peer runs beside its successor. How one ended was the
   * error of the request it left, and decides nothing for the next request.
   */
  private async joinRetired(): Promise<void> {
    await Promise.allSettled(this.retirements);
  }

  private async request(signal?: AbortSignal): Promise<ITtscGraphSnapshot> {
    if (signal?.aborted) throw cancelledError(signal);
    const child = this.ensureChild();
    const id = ++this.nextId;
    return new Promise<ITtscGraphSnapshot>((resolve, reject) => {
      const pending: Pending = {
        child,
        resolve,
        reject,
        signal,
      };
      if (signal !== undefined) {
        pending.abort = () => this.failChild(child, cancelledError(signal));
        signal.addEventListener("abort", pending.abort, { once: true });
      }
      this.pending.set(id, pending);
      child.write(
        `${JSON.stringify({
          id,
          graphSnapshotVersion: GRAPH_SNAPSHOT_PROTOCOL_VERSION,
          // The store derives what grows with the project instead of reading
          // it. A binary that does not know the field sends all of it.
          compact: true,
          // Empty when the project publishes nothing, which withdraws whatever
          // the server holds: a publisher the user removed must stop being
          // answered with, and omitting the field instead would say only that
          // this client has no opinion. Omitted only before a child exists,
          // which no request reaches.
          artifacts: this.host.artifacts(),
        })}\n`,
        (error) => {
          if (error === null || error === undefined) return;
          if (this.pending.get(id) !== pending) return;
          this.failChild(
            child,
            new LostPeerError(
              `@ttsc/graph: could not request native snapshot: ${error.message}`,
            ),
          );
        },
      );
    });
  }

  private ensureChild(): TtscGraphLinePeer.Connection {
    if (this.closed) throw new Error("@ttsc/graph: native session is closed");
    // A dead peer is retired by its exit or its failed write, never replaced
    // here: its generation would outlive it.
    if (this.child !== undefined) return this.child;
    const child = this.host.open({
      line: (line) => {
        if (this.child !== child) return;
        try {
          this.receive(child, this.host.decode(line));
        } catch (error) {
          this.failChild(child, asError(error));
        }
      },
      error: (error) =>
        this.failChild(
          child,
          new LostPeerError(
            `@ttsc/graph: native session failed: ${error.message}`,
          ),
        ),
      exit: (code, signal) =>
        this.failChild(
          child,
          new LostPeerError(
            `@ttsc/graph: native session exited (code=${String(code)}, signal=${String(signal)})${stderrSuffix(child)}`,
          ),
        ),
    });
    this.child = child;
    return child;
  }

  /**
   * Admit a decoded envelope from the current peer; stale peers cannot publish.
   *
   * Callers must supply the actual decoder's validated envelope. This operation
   * checks body schema agreement and correlation; it does not substitute for
   * full envelope shape validation.
   *
   * @evidence contracts/common.md#principled-implementation Peer identity precedes body compatibility and request-id lookup; only the matching pending owner may receive this typed envelope.
   * @evidence contracts/common.md#clear-and-simple-design Wire shape belongs to the decoder; body version and pending correlation belong to the state that will consume its generation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown request ids cannot settle the live caller, and incompatible body versions retire ownership rather than trusting absent fields.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the validated-input premise and the checks this operation actually performs.
   * @evidence contracts/performance.md#efficient-algorithms Schema checks and pending-map lookup are constant-time before one settlement; body facts are processed by refresh only for the matching request.
   * @evidence contracts/performance.md#reuse-equivalent-work This routes a validated frame; refresh alone permits memory reuse after an unchanged response, and schema failure clears the reusable peer generation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Settlement removes exactly one pending entry and its abort listener; mismatch retirement clears this peer's current model/store and fails its pending owners.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation correlates a decoded envelope with its pending request in memory.
   */
  public receive(
    child: TtscGraphLinePeer.Connection,
    response: ITtscGraphSnapshot,
  ): void {
    if (this.child !== child) return;
    // The envelope's version is not the body's, and only the envelope has been
    // held to one so far. A producer can speak this protocol and still carry a
    // dump from another schema — the two move apart the moment a node field is
    // added without the frame around it changing — and then the facts that field
    // holds are silently absent rather than refused. `literals` is exactly that
    // shape: an older producer resolves no value set, so a union comes back
    // looking like a type with no members. Hold the body to its own number too,
    // once the frame is understood.
    if (
      (response.dump !== undefined &&
        response.dump.provenance.schemaVersion !== DUMP_SCHEMA_VERSION) ||
      (response.snapshot !== undefined &&
        response.snapshot.schemaVersion !== DUMP_SCHEMA_VERSION)
    ) {
      // Session-wide, for the same reason the protocol mismatch above is: it is
      // the wrong binary, not one bad frame.
      this.failChild(
        child,
        new Error(
          `@ttsc/graph: ttscgraph sends dump schema v${String(
            response.dump?.provenance.schemaVersion ??
              response.snapshot?.schemaVersion,
          )}, this client reads v${String(DUMP_SCHEMA_VERSION)}. ` +
            InstalledGraphBinary.MISMATCH_REMEDY,
        ),
      );
      return;
    }

    const pending = this.pending.get(response.id);
    if (pending === undefined || pending.child !== child) return;
    this.settlePending(response.id, pending, response);
  }

  private failChild(child: TtscGraphLinePeer.Connection, error: Error): void {
    if (this.child !== child) return;
    this.child = undefined;
    this.current = undefined;
    this.shardStore = new TtscGraphShardStore();
    child.close(false);
    this.failPending(error, child);
    // Even an exited process must join its stdio before release is known.
    const retirement = Promise.resolve(child.close(true));
    this.retirements.add(retirement);
    const forget = () => void this.retirements.delete(retirement);
    void retirement.then(forget, forget);
  }

  private failPending(
    error: Error,
    child?: TtscGraphLinePeer.Connection,
  ): void {
    for (const [id, pending] of this.pending) {
      if (child === undefined || pending.child === child) {
        this.settlePending(id, pending, error);
      }
    }
  }

  private settlePending(
    id: number,
    pending: Pending,
    result: ITtscGraphSnapshot | Error,
  ): void {
    if (this.pending.get(id) !== pending) return;
    this.pending.delete(id);
    if (pending.signal !== undefined && pending.abort !== undefined) {
      pending.signal.removeEventListener("abort", pending.abort);
    }
    if (result instanceof Error) pending.reject(result);
    else pending.resolve(result);
  }
}

/** Host operations separate compiler/schema production from state transitions. */
export namespace TtscGraphSessionState {
  /**
   * The sources one accepted native generation changed.
   *
   * @evidence contracts/common.md#principled-implementation The sources come from the validated transaction, so they are exactly those whose facts moved.
   * @evidence contracts/common.md#clear-and-simple-design A project root, its files and one qualifier describe either kind of generation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A complete generation says that it names every source instead of claiming that all of them changed.
   * @evidence contracts/common.md#meaningful-documentation Native member prose states the path base and what a complete generation can tell.
   * @evidenceExclude contracts/performance.md#efficient-algorithms data shape only: it contains no loop or algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work data shape only: it computes nothing another request could share.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources data shape only: it holds no handle, task or retained state.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation data shape only: it touches no file, path or process.
   */
  export interface IChange {
    /** Absolute project root the source paths are relative to. */
    project: string;

    /** The changed sources, a removed one included. */
    sources: readonly string[];

    /**
     * Whether these are all sources, which of them moved being unknown. The
     * ones a complete generation lost follow as a change of their own.
     */
    complete: boolean;
  }

  /**
   * Actual session dependencies, provided once by its facade.
   *
   * @evidence contracts/common.md#principled-implementation Host capability identity is fixed for one state owner; artifact synchronization and decoding remain actual facade dependencies.
   * @evidence contracts/common.md#clear-and-simple-design The signature delegates this capability to the facade while state owns request correlation and lifecycle.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The declared operation requires the real capability; no canned response or substitute validator belongs to this contract.
   * @evidence contracts/common.md#meaningful-documentation The native member comment states the capability and its ownership or optional-state premise.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This capability signature declares its result; its actual host implementation and graph operation own processing cost.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature describes a dependency; graph and actual artifact owner establish whether previous work may be reused.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource itself; its actual implementation and state close control lifetime.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation signature only: the implementer owns any path or process work.
   */
  export interface Host {
    /**
     * Open the native peer for the current published artifacts.
     *
     * @evidence contracts/common.md#principled-implementation Opening supplies one owned connection and its event callbacks for the current artifact answer.
     * @evidence contracts/common.md#clear-and-simple-design The signature delegates this capability to the facade while state owns request correlation and lifecycle.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The declared operation requires the real capability; no canned response or substitute validator belongs to this contract.
     * @evidence contracts/common.md#meaningful-documentation The native member comment states the capability and its ownership or optional-state premise.
     * @evidenceExclude contracts/performance.md#efficient-algorithms This capability signature declares its result; its actual host implementation and graph operation own processing cost.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature describes a dependency; graph and actual artifact owner establish whether previous work may be reused.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource itself; its actual implementation and state close control lifetime.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation signature only: the implementer owns any path or process work.
     */
    open(events: TtscGraphLinePeer.Events): TtscGraphLinePeer.Connection;

    /**
     * Decode one complete line with the installed generated envelope validator.
     *
     * @evidence contracts/common.md#principled-implementation The decoder capability requires JSON/protocol/full-envelope validation before returning a typed frame.
     * @evidence contracts/common.md#clear-and-simple-design The signature delegates this capability to the facade while state owns request correlation and lifecycle.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The declared operation requires the real capability; no canned response or substitute validator belongs to this contract.
     * @evidence contracts/common.md#meaningful-documentation The native member comment states the capability and its ownership or optional-state premise.
     * @evidenceExclude contracts/performance.md#efficient-algorithms This capability signature declares its result; its actual host implementation and graph operation own processing cost.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature describes a dependency; graph and actual artifact owner establish whether previous work may be reused.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource itself; its actual implementation and state close control lifetime.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation signature only: the implementer owns any path or process work.
     */
    decode(line: string): ITtscGraphSnapshot;

    /**
     * Synchronize changed artifact inputs before a refresh.
     *
     * @evidence contracts/common.md#principled-implementation The asynchronous precondition completes artifact synchronization before any graph request is written.
     * @evidence contracts/common.md#clear-and-simple-design The signature delegates this capability to the facade while state owns request correlation and lifecycle.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The declared operation requires the real capability; no canned response or substitute validator belongs to this contract.
     * @evidence contracts/common.md#meaningful-documentation The native member comment states the capability and its ownership or optional-state premise.
     * @evidenceExclude contracts/performance.md#efficient-algorithms This capability signature declares its result; its actual host implementation and graph operation own processing cost.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature describes a dependency; graph and actual artifact owner establish whether previous work may be reused.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource itself; its actual implementation and state close control lifetime.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation signature only: the implementer owns any path or process work.
     */
    beforeRequest(signal?: AbortSignal): Promise<void>;

    /**
     * Complete the artifacts after the native session reported changes, and say
     * whether it must be asked again to read them. Changes whose completion
     * failed are given again.
     *
     * @evidence contracts/common.md#principled-implementation The question follows the native generation that saw the change, so the answer cannot describe older sources than that generation.
     * @evidence contracts/common.md#clear-and-simple-design State decides when a change arrived; the facade alone knows whether its artifacts depend on it.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The declared operation requires the real capability; no canned response or substitute validator belongs to this contract.
     * @evidence contracts/common.md#meaningful-documentation The native member comment states when it is asked and what its answer causes.
     * @evidenceExclude contracts/performance.md#efficient-algorithms This capability signature declares its result; its actual host implementation and graph operation own processing cost.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature describes a dependency; the actual artifact owner decides when a published set is asked for again.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource itself; its actual implementation and state close control lifetime.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation signature only: the implementer owns any path or process work.
     */
    afterChange(
      changes: readonly IChange[],
      signal?: AbortSignal,
    ): Promise<boolean>;

    /**
     * Current artifact answer; an empty string explicitly withdraws it.
     *
     * @evidence contracts/common.md#principled-implementation Undefined, empty and file-path artifact answers retain their distinct wire meanings.
     * @evidence contracts/common.md#clear-and-simple-design The signature delegates this capability to the facade while state owns request correlation and lifecycle.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The declared operation requires the real capability; no canned response or substitute validator belongs to this contract.
     * @evidence contracts/common.md#meaningful-documentation The native member comment states the capability and its ownership or optional-state premise.
     * @evidenceExclude contracts/performance.md#efficient-algorithms This capability signature declares its result; its actual host implementation and graph operation own processing cost.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature describes a dependency; graph and actual artifact owner establish whether previous work may be reused.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource itself; its actual implementation and state close control lifetime.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation signature only: the implementer owns any path or process work.
     */
    artifacts(): string | undefined;

    /**
     * Retire sidecars owned by this session.
     *
     * @evidence contracts/common.md#principled-implementation Host closure relinquishes sidecars when terminal state ends their permission to remain live.
     * @evidence contracts/common.md#clear-and-simple-design The signature delegates this capability to the facade while state owns request correlation and lifecycle.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The declared operation requires the real capability; no canned response or substitute validator belongs to this contract.
     * @evidence contracts/common.md#meaningful-documentation The native member comment states the capability and its ownership or optional-state premise.
     * @evidenceExclude contracts/performance.md#efficient-algorithms This capability signature declares its result; its actual host implementation and graph operation own processing cost.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature describes a dependency; graph and actual artifact owner establish whether previous work may be reused.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature acquires no resource itself; its actual implementation and state close control lifetime.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation signature only: the implementer owns any path or process work.
     */
    close(): void | Promise<void>;
  }
}

/** The part of a generation's provenance that names its sources. */
interface SourceList {
  readonly sources: readonly { readonly file: string }[];
}

/** The peer ended or can no longer be written to; nothing it said is wrong. */
class LostPeerError extends Error {}

function cancelledError(signal?: AbortSignal): Error {
  const error = new Error(
    `@ttsc/graph: native snapshot request cancelled${abortDetail(signal)}`,
  );
  error.name = "AbortError";
  return error;
}

function abortDetail(signal?: AbortSignal): string {
  const reason = signal?.reason;
  if (reason === undefined) return "";
  try {
    return `: ${reason instanceof Error ? reason.message : String(reason)}`;
  } catch {
    return "";
  }
}

function stderrSuffix(child: TtscGraphLinePeer.Connection): string {
  const stderr = child.stderr.trim();
  return stderr === "" ? "" : `: ${stderr}`;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
