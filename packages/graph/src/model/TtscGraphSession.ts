import { randomUUID } from "node:crypto";
import fs from "node:fs";

import { GraphHost } from "../internal/GraphHost";
import type { IGraphHost } from "../internal/IGraphHost";
import { InstalledGraphBinary } from "../internal/InstalledGraphBinary";
import { ensureExecutable } from "../nativeExecutable";
import { resolveGraphBinary } from "../resolveGraphBinary";
import { ArtifactFreshness } from "./ArtifactFreshness";
import { ArtifactPublication } from "./ArtifactPublication";
import type { IPublishedArtifactsResident } from "./IPublishedArtifactsResident";
import { TtscGraphMemory } from "./TtscGraphMemory";
import { TtscGraphNativeArguments } from "./TtscGraphNativeArguments";
import { TtscGraphPeer } from "./TtscGraphPeer";
import { TtscGraphProtocol } from "./TtscGraphProtocol";
import type { TtscGraphRequestOptions } from "./TtscGraphRequestOptions";
import type { TtscGraphSessionOptions } from "./TtscGraphSessionOptions";
import { TtscGraphSessionState } from "./TtscGraphSessionState";
import { TtscLintDaemon } from "./TtscLintDaemon";

/**
 * Resident bridge to `ttscgraph serve`.
 *
 * Requests admitted before a freshness check starts share that check and its
 * snapshot. Later arrivals require another check. Unchanged requests reuse the
 * existing {@link TtscGraphMemory}; an edited source reuses tsgo's resident
 * Program through `driver.Session`, while config and root-file-set changes
 * force a safe full reload.
 *
 * Cold publisher discovery, proof validation and direct publisher commands run
 * through the SDK's asynchronous owner. Request-group cancellation and session
 * shutdown join those producers before a later admission can publish.
 *
 * @evidence contracts/common.md#principled-implementation Validated versioned responses and atomic shard transactions preserve generation consistency while serialized requests correlate native replies by id.
 * @evidence contracts/common.md#clear-and-simple-design This facade owns project/binary and artifact sidecars; the state owns queue/model/shards, the protocol owns generated decoding and the peer owns the native child.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Compatible full dumps remain an explicit protocol fallback; malformed or mismatched responses retire the child rather than producing partial trusted facts.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain resident reuse, reload boundaries and artifact ownership, while public methods describe request and shutdown behavior.
 * @evidenceExclude contracts/performance.md#efficient-algorithms graph delegates admission and refresh to the state owner; this facade describes project, binary and artifact sidecar identity.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work graph owns coordination of model/producer reuse and its invalidation decisions.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources graph/close own actual acquisition and retirement; the class declaration describes the owner without a separate lifecycle operation.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Native project resolution and process control are reviewed through graph and close, including their private helpers.
 */
export class TtscGraphSession {
  private readonly cwd: string;
  private readonly tsconfig: string;
  private readonly binary: string;
  private readonly runExternalCode: boolean | undefined;
  /**
   * The artifact answer the resident child was last handed, and the state of
   * the inputs it came from.
   *
   * `undefined` only before a child exists. Once one does this is always an
   * answer, including the answer that the project publishes nothing — which
   * still carries inputs, so that adding a publisher is something a running
   * session can notice.
   */
  private artifacts: IPublishedArtifactsResident | undefined;

  /** Names the files only this session writes, and only its server reads. */
  private readonly exchange = randomUUID();
  private exchangeGeneration = 0;
  private readonly resolver: ReturnType<IGraphHost["resolver"]>;

  /**
   * One resident `@ttsc/lint` sidecar per plugin binary, opened lazily.
   *
   * A republish asks two verbs of every configured publisher, and a session
   * republishes whenever a document moves. Held open, those questions cost a
   * request each instead of a process, a plugin load and a configuration
   * evaluation each. Keyed by binary because that is what a daemon is: the same
   * binary answering for the same project.
   */
  private readonly daemons = new Map<string, TtscLintDaemon>();
  private readonly daemonIdentities = new Map<string, string>();
  private readonly state: TtscGraphSessionState;
  private readonly shutdown = new AbortController();
  private readonly retiredDaemons = new Set<Promise<void>>();

  public constructor(
    options: TtscGraphSessionOptions,
    private readonly host: IGraphHost = GraphHost.NATIVE,
  ) {
    TtscGraphNativeArguments.permission(options.runExternalCode);
    this.runExternalCode = options.runExternalCode;
    // The producer belongs to this package's installation, so an MCP server
    // started from any directory spawns a binary of its own release: the one
    // of the graphed project's TypeScript line.
    const binary =
      options.binary ?? resolveGraphBinary(host.env, options.cwd, host);
    if (binary === null)
      throw new Error(InstalledGraphBinary.missingMessage(host));
    ensureExecutable(binary, host.platform);
    this.resolver = host.resolver();
    this.cwd = options.cwd;
    this.tsconfig = options.tsconfig;
    this.binary = binary;
    this.state = new TtscGraphSessionState({
      open: (events) => this.open(events),
      decode: TtscGraphProtocol.decode,
      beforeRequest: (signal) => this.republishArtifacts(signal),
      afterChange: (changes, signal) => this.completeArtifacts(changes, signal),
      artifacts: () =>
        this.artifacts === undefined ? undefined : (this.artifacts.file ?? ""),
      close: async () => {
        for (const daemon of this.daemons.values()) this.retireDaemon(daemon);
        this.daemons.clear();
        this.daemonIdentities.clear();
        const results = await Promise.allSettled([
          ...this.retiredDaemons,
          this.resolver.close(),
        ]);
        const published = this.artifacts;
        this.artifacts = undefined;
        this.removeExchange(published);
        const failures = results
          .filter(
            (result): result is PromiseRejectedResult =>
              result.status === "rejected",
          )
          .map((result) => result.reason);
        if (failures.length > 0)
          throw new AggregateError(
            failures,
            "@ttsc/graph: sidecar shutdown failed",
          );
      },
    });
  }

  /**
   * Return a graph refreshed after this caller's admission.
   *
   * Callers already waiting when a check starts share it. Cancellation rejects
   * only that caller. The last cancellation aborts shared work; an outstanding
   * native request then retires its peer. Closed sessions reject new requests
   * and do not respawn.
   *
   * @evidence contracts/common.md#principled-implementation The state groups only callers admitted before its refresh starts, so every returned snapshot was validated after that caller's admission; independent cancellation cannot settle siblings.
   * @evidence contracts/common.md#clear-and-simple-design The state owner handles admission, cancellation, response semantics and model replacement; facade callbacks synchronize artifacts and open the actual native transport.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A cancelled or closed request cannot be fulfilled from fabricated empty facts or restart a disposed session.
   * @evidence contracts/common.md#meaningful-documentation Native prose states admission-based snapshot sharing, independent cancellation and closed-session behavior.
   * @evidence contracts/portability.md#os-neutral-implementation Native binary resolution, argv spawning and Node termination APIs own host differences; project coordinates are never passed through a shell.
   * @evidence contracts/performance.md#efficient-algorithms An admission group validates artifact inputs and a native frame once, then shares its model among live callers; changed frames additionally validate shards and rebuild indexes.
   * @evidence contracts/performance.md#reuse-equivalent-work Only callers admitted before validation starts share that validation. Later groups check again; unchanged responses reuse current memory, while changed generations replace it and changed artifacts are republished before requesting facts.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The session owns one graph child, current model, shard map and current publisher sidecars; republishing retires removed publishers, while pending/queued demand grows with submitted requests and completion/cancellation remove registrations.
   */
  public graph(
    options: TtscGraphRequestOptions = {},
  ): Promise<TtscGraphMemory> {
    return this.state.graph(options);
  }

  /**
   * Close the native session. Safe to call more than once.
   *
   * Retires artifact sidecars, discovery worker and supervised publisher
   * commands, and rejects pending native requests. Queued requests observe the
   * closed state before they can create another child.
   *
   * @evidence contracts/common.md#principled-implementation The closed flag precedes sidecar disposal and child failure, so every pending or subsequent native operation observes retired ownership.
   * @evidence contracts/common.md#clear-and-simple-design The explicit close path reuses failChild/failPending cleanup instead of a second cancellation implementation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Disposing a session cannot trigger a compensating respawn or pretend outstanding requests succeeded.
   * @evidence contracts/common.md#meaningful-documentation Native prose documents idempotence, pending rejection and queued-request behavior.
   * @evidence contracts/portability.md#os-neutral-implementation Node child termination ends stdin, signals the process and escalates after a grace period without platform shell commands.
   * @evidence contracts/performance.md#efficient-algorithms Shutdown visits sidecars and pending replies once; the peer bounds the wait for the child.
   * @evidence contracts/performance.md#reuse-equivalent-work Closure ends this owner's permission to reuse native Program, model and sidecars; subsequent graph calls reject.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Shutdown aborts discovery and publisher commands, joins the resolver and sidecars, and drops opaque proofs. Reply listeners are removed, model/shards are released with child retirement, and the peer ends its child in bounded steps.
   */
  public close(): Promise<void> {
    this.shutdown.abort(new Error("@ttsc/graph: native session closed"));
    return this.state.close();
  }

  /**
   * Re-derive the artifact set when the documents or configuration behind it
   * moved, before the request that would otherwise answer with the old one.
   *
   * A resident session is invalidated by the compiler's own build universe, and
   * none of this is in it: the documents a rule reads are not Program inputs,
   * which is the property that keeps a Markdown edit from costing a typecheck.
   * The cost of that property is that nothing else notices the edit at all, so
   * this is what notices it.
   *
   * Only the overlay is replaced. The child is not restarted and the Program is
   * not reloaded — the native session compares the file it is handed against
   * the one it applied, and re-projects the resident program when they differ.
   *
   * Asked of sidecars this session keeps open, and awaited rather than blocking
   * the event loop. A republish still costs the rule a Program — the daemon is
   * told to drop its warm one, because the sources a claim activates against
   * have been edited too — but not a process, a plugin load and a configuration
   * evaluation per verb. An already-cancelled request does not start one.
   */
  private async republishArtifacts(signal?: AbortSignal): Promise<void> {
    const active = this.admitPublication(signal);
    if (
      this.artifacts !== undefined &&
      !(await ArtifactFreshness.isStaleResident(this.artifacts, {
        signal: active,
      }))
    )
      return;
    await this.publish(active);
  }

  /**
   * Ask again after a source changed that can add to the published set, and say
   * whether the native session must read the answer.
   *
   * No other change asks: a source edit moves none of the documents, and asking
   * costs the sidecar a Program.
   */
  private async completeArtifacts(
    changes: readonly TtscGraphSessionState.IChange[],
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (
      this.artifacts === undefined ||
      !ArtifactFreshness.mayGrow(this.artifacts, changes)
    )
      return false;
    const partial = this.artifacts.file !== null;
    await this.publish(this.admitPublication(signal));
    // A session closed meanwhile holds none, and its next request says so.
    return partial || this.artifacts?.file !== null;
  }

  /**
   * Bound a publication by the session's life. The one before it has joined
   * every sidecar it retired, so none is waited for here.
   */
  private admitPublication(signal?: AbortSignal): AbortSignal {
    const active =
      signal === undefined
        ? this.shutdown.signal
        : AbortSignal.any([signal, this.shutdown.signal]);
    active.throwIfAborted();
    return active;
  }

  /** Replace the published set, its discovery proof and its sidecars. */
  private async publish(active: AbortSignal): Promise<void> {
    const publishers = new Set<string>();
    let next: IPublishedArtifactsResident | undefined;
    let failure: unknown;
    try {
      next = await ArtifactPublication.publishResident(
        {
          cwd: this.cwd,
          tsconfig: this.tsconfig,
          runExternalCode: this.runExternalCode,
          exchange: `${this.exchange}-${String(++this.exchangeGeneration)}`,
          signal: active,
        },
        (plugin, environment) => {
          publishers.add(plugin.binary);
          return this.daemon(plugin, environment);
        },
        this.resolver,
        this.host,
      );
      for (const [binary, daemon] of this.daemons) {
        // One that could not read its configuration is closed for good. The
        // next publication follows a change of it and opens another.
        if (publishers.has(binary) && !next.broken.includes(binary)) continue;
        this.daemons.delete(binary);
        this.daemonIdentities.delete(binary);
        await Promise.allSettled([this.retireDaemon(daemon)]);
      }
      active.throwIfAborted();
      // Successful absence replaces the old overlay too. Release the old proof
      // before installing the new one. If release() itself rejects, keep the
      // existing live publication intact and discard only `next`; once
      // release() resolves, detach the released publication immediately so an
      // abort during release() never leaves a released proof installed.
      await this.artifacts?.discovery.release();
      const replaced = this.artifacts;
      this.artifacts = undefined;
      try {
        active.throwIfAborted();
        this.artifacts = next;
        next = undefined;
      } finally {
        this.removeExchange(replaced);
      }
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      const closing: Promise<void>[] = [];
      if (next !== undefined) {
        closing.push(next.discovery.release());
        this.removeExchange(next);
      }
      if (active.aborted) {
        for (const binary of publishers) {
          const daemon = this.daemons.get(binary);
          if (daemon !== undefined) closing.push(this.retireDaemon(daemon));
          this.daemons.delete(binary);
          this.daemonIdentities.delete(binary);
        }
      }
      const results = await Promise.allSettled(closing);
      const failures = results
        .filter(
          (result): result is PromiseRejectedResult =>
            result.status === "rejected",
        )
        .map((result) => result.reason);
      if (failures.length > 0)
        throw new AggregateError(
          [...(failure === undefined ? [] : [failure]), ...failures],
          "@ttsc/graph: artifact cleanup failed",
        );
    }
  }

  /** Remove a set's file, unless the current set is in the same one. */
  private removeExchange(
    published: IPublishedArtifactsResident | undefined,
  ): void {
    const file = published?.file ?? null;
    if (file === null || file === this.artifacts?.file) return;
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // A retiring server may still read it; the process removes it at exit.
    }
  }

  /** The open sidecar for one plugin, opened on first use. */
  private async daemon(
    plugin: {
      binary: string;
      manifest: string;
      projectContext?: string;
    },
    environment: NodeJS.ProcessEnv,
  ): Promise<TtscLintDaemon> {
    this.shutdown.signal.throwIfAborted();
    const open = this.daemons.get(plugin.binary);
    const identity = JSON.stringify([
      plugin.manifest,
      plugin.projectContext,
      environment.TTSC_TSGO_ARGS,
      environment.TTSC_TSGO_ARGS_CWD,
    ]);
    if (
      open !== undefined &&
      this.daemonIdentities.get(plugin.binary) === identity
    )
      return open;
    // The successor waits for the end of the old sidecar, however it ends.
    if (open !== undefined) await Promise.allSettled([this.retireDaemon(open)]);
    this.shutdown.signal.throwIfAborted();
    const created = new TtscLintDaemon(
      plugin,
      this.cwd,
      this.tsconfig,
      environment,
      this.host,
    );
    this.daemons.set(plugin.binary, created);
    this.daemonIdentities.set(plugin.binary, identity);
    return created;
  }

  /** Close a sidecar, tracking it for a shutdown that comes meanwhile. */
  private retireDaemon(daemon: TtscLintDaemon): Promise<void> {
    const closing = daemon.close();
    this.retiredDaemons.add(closing);
    const forget = () => void this.retiredDaemons.delete(closing);
    void closing.then(forget, forget);
    return closing;
  }

  private open(events: TtscGraphPeer.Events): TtscGraphPeer {
    this.shutdown.signal.throwIfAborted();
    return TtscGraphPeer.open(
      {
        binary: this.binary,
        args: TtscGraphNativeArguments.serve(
          this.cwd,
          this.tsconfig,
          // Every request publishes before it opens a peer.
          this.artifacts!.file,
          this.runExternalCode,
        ),
        name: "ttscgraph",
        stderr: "tail",
      },
      events,
      this.host,
    );
  }
}
