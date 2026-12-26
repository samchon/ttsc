import type { ChildProcess } from "node:child_process";
import crypto from "node:crypto";

import type { StartHostProcess } from "./StartHostProcess";
import { StreamSequenceSearch } from "./StreamSequenceSearch";
import { ensureExecutable } from "./ensureExecutable";

/**
 * Client of one resident `transform-serve` process, the resident form of a
 * plugin host's `transform` command.
 *
 * {@link run} sends one generation, the `transform` arguments and the variables
 * its invocation sets differently from the host, and resolves with what a
 * one-shot run would have produced: its status, its standard output (whatever a
 * plugin wrote there, then the envelope) and its standard error. The host
 * frames each answer with a nonce on both streams, so output a plugin writes
 * stays in place instead of breaking the protocol. One generation runs at a
 * time; {@link busy} tells a caller to answer another one elsewhere.
 *
 * A stream that ends without its frame makes an answer impossible. After a
 * framed end or process exit the other bytes may still be in transit. Allow one
 * second for them to drain. An incomplete answer yields to the one-shot
 * command. A retired host never serves another request.
 *
 * @evidence contracts/common.md#principled-implementation Answers are matched by a per-generation nonce on both streams, so the reconstructed status, standard output and standard error are the bytes a one-shot run writes; any failure resolves undefined rather than a guessed answer.
 * @evidence contracts/common.md#clear-and-simple-design One class owns one child, its framing and its death; selecting and retiring hosts belongs to ResidentTransformServeHosts.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No answer is cached and no output is dropped: bytes before a frame belong to its generation, and an unframed stream fails the host.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state the protocol, the reconstructed result, failure handling and lifetime.
 * @evidence contracts/portability.md#os-neutral-implementation The child starts from an argv array without a shell, a script binary runs under process.execPath as spawnNative runs it, and streams are decoded as UTF-8 once per generation.
 * @evidence contracts/performance.md#efficient-algorithms Each stream's chunks are kept as they arrive and searched once from where the previous chunk left off (StreamSequenceSearch), so a generation costs time linear in its output; the streams are joined and decoded once when it settles.
 * @evidence contracts/performance.md#reuse-equivalent-work The process serves every generation sent to it; reuse inside a generation belongs to the host's driver.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only a pending generation holds the pipes and its uncapped output. Retirement releases the buffers and pipes. One timer bounds draining and another attempts forced shutdown if ordinary termination fails. The OS can refuse a signal.
 */
export class ResidentTransformServeHost {
  private readonly child: ChildProcess;
  private pending: Pending | undefined;
  private dead = false;
  private draining: NodeJS.Timeout | undefined;

  public constructor(
    props: {
      /** The plugin host executable, or a script run under Node. */
      binary: string;

      /** Working directory of the host process. */
      cwd: string;

      /** Environment of the host process, without per-invocation variables. */
      env: NodeJS.ProcessEnv;
    },
    start: StartHostProcess,
  ) {
    const viaNode = /\.(?:[cm]?js|ts)$/i.test(props.binary);
    if (!viaNode) ensureExecutable(props.binary);
    this.child = start(
      viaNode ? process.execPath : props.binary,
      viaNode ? [props.binary, "transform-serve"] : ["transform-serve"],
      {
        cwd: props.cwd,
        env: props.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    for (const stream of [
      this.child.stdin,
      this.child.stdout,
      this.child.stderr,
    ]) {
      // A dead host's pipes emit EPIPE or ECONNRESET; unhandled, Node would
      // turn that into an uncaught exception in the consumer.
      stream?.on("error", () => this.fail());
    }
    this.hold(false);
    this.child.on("error", () => this.fail());
    this.child.on("exit", () => this.drain());
    this.child.on("close", () => this.fail());
    this.child.stdin?.on("close", () => this.drain());
    for (const name of ["stdout", "stderr"] as const) {
      const stream = this.child[name];
      const ended = (): void => {
        if (this.pending?.[name].found) this.drain();
        else this.fail();
      };
      stream?.on("end", ended);
      stream?.on("close", ended);
      stream?.on("data", (chunk: Buffer) => {
        if (this.pending === undefined) return;
        this.pending[name].push(chunk);
        this.settle();
      });
    }
    if (
      !this.child.stdin?.writable ||
      !this.child.stdout?.readable ||
      !this.child.stderr?.readable
    )
      this.fail();
  }

  /** Whether a generation is running. */
  public get busy(): boolean {
    return this.pending !== undefined;
  }

  /** Whether the host can still answer. */
  public get alive(): boolean {
    return !this.dead;
  }

  /**
   * Run one generation. Resolves `undefined` when the host is dead or busy, or
   * dies before answering.
   *
   * @param args The `transform` command's arguments after the verb.
   * @param environment The variables this invocation sets for itself, `null`
   *   for one it leaves unset.
   * @evidence contracts/common.md#principled-implementation A fresh nonce frames this generation on both streams. A failed write or an unframed end retires it. A framed end permits the other stream to drain.
   * @evidence contracts/common.md#clear-and-simple-design One request line out, one settlement in.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A busy or dead host resolves undefined instead of queueing or guessing.
   * @evidence contracts/common.md#meaningful-documentation The summary and parameters state both outcomes and the inputs.
   * @evidence contracts/portability.md#os-neutral-implementation The request is one JSON line over a pipe on every platform.
   * @evidence contracts/performance.md#efficient-algorithms One JSON encoding and one pipe write per generation.
   * @evidence contracts/performance.md#reuse-equivalent-work The running host process serves this generation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The event loop is held only until the generation settles.
   */
  public run(
    args: readonly string[],
    environment: Readonly<Record<string, string | null>>,
    reuse: ResidentTransformServeHost.IReuse = {},
  ): Promise<ResidentTransformServeHost.IAnswer | undefined> {
    const stdin = this.child.stdin;
    if (this.dead || this.pending !== undefined)
      return Promise.resolve(undefined);
    if (!stdin?.writable) {
      this.fail();
      return Promise.resolve(undefined);
    }
    const nonce = crypto.randomUUID();
    return new Promise((resolve) => {
      this.pending = {
        stdout: new StreamSequenceSearch([
          Buffer.from(`{"ttscTransformServe":${JSON.stringify(nonce)},`),
          NEWLINE,
        ]),
        stderr: new StreamSequenceSearch([
          Buffer.from(`ttsc-transform-serve:${nonce}\n`),
        ]),
        resolve,
      };
      this.hold(true);
      try {
        const request = JSON.stringify({
          nonce,
          args,
          environment,
          ...(reuse.generation === undefined
            ? {}
            : { generation: reuse.generation }),
          ...(reuse.programGeneration === undefined
            ? {}
            : { programGeneration: reuse.programGeneration }),
          ...(reuse.changed === undefined ? {} : { changed: reuse.changed }),
          ...(reuse.external === undefined ? {} : { external: reuse.external }),
          ...(reuse.invalidate === undefined
            ? {}
            : { invalidate: reuse.invalidate }),
          ...(reuse.complete === undefined ? {} : { complete: reuse.complete }),
          ...(reuse.wholeGraph === undefined
            ? {}
            : { wholeGraph: reuse.wholeGraph }),
          ...(reuse.publishSnapshot === undefined
            ? {}
            : { publishSnapshot: reuse.publishSnapshot }),
        });
        stdin.write(request + "\n", (error) => {
          if (error) this.fail();
        });
      } catch {
        this.fail();
      }
    });
  }

  /**
   * Close the host's input and stop it; a pending generation resolves
   * undefined.
   *
   * @evidence contracts/common.md#principled-implementation Disposal is the same transition as a failure, so a pending generation always settles.
   * @evidence contracts/common.md#clear-and-simple-design One shutdown path serves disposal and failure.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A disposed host never answers again.
   * @evidence contracts/common.md#meaningful-documentation The summary states the effect on a pending generation.
   * @evidence contracts/portability.md#os-neutral-implementation Node's kill maps to each platform's termination.
   * @evidence contracts/performance.md#efficient-algorithms Constant work.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Disposal shares no work.
   * @evidence contracts/performance.md#bound-retention-and-release-resources All pipes close and pending data is released. If the child survives, an unreferenced timer attempts forced termination after one second.
   */
  public dispose(): void {
    this.fail();
  }

  /** Resolve the pending generation once both of its frames arrived. */
  private settle(): void {
    const pending = this.pending;
    if (pending === undefined) return;
    if (!pending.stdout.found || !pending.stderr.found) return;
    const [markerAt, lineEnd] = pending.stdout.positions as [number, number];
    const errorEnd = pending.stderr.positions[0]!;
    const stdout = pending.stdout.bytes();
    let reply: { status?: unknown; stdout?: unknown; generation?: unknown };
    try {
      reply = JSON.parse(stdout.subarray(markerAt, lineEnd).toString("utf8"));
    } catch {
      this.fail();
      return;
    }
    if (
      typeof reply.status !== "number" ||
      (reply.stdout !== undefined && typeof reply.stdout !== "string") ||
      (reply.generation !== undefined && typeof reply.generation !== "string")
    ) {
      this.fail();
      return;
    }
    const answer: ResidentTransformServeHost.IAnswer = {
      status: reply.status,
      // A host may write the envelope before the line, as the command would,
      // or inside it.
      stdout:
        stdout.subarray(0, markerAt).toString("utf8") + (reply.stdout ?? ""),
      ...(reply.generation === undefined || reply.generation === ""
        ? {}
        : { generation: reply.generation as string }),
      stderr: pending.stderr.bytes().subarray(0, errorEnd).toString("utf8"),
    };
    this.pending = undefined;
    if (this.draining !== undefined) this.fail();
    else this.hold(false);
    pending.resolve(answer);
  }

  /** A final frame may reach one pipe before its peer or after exit (#3232). */
  private drain(): void {
    if (this.pending === undefined) return this.fail();
    this.draining ??= setTimeout(() => this.fail(), TERMINATION_GRACE_MS);
  }

  /**
   * Keep the caller's event loop alive while a generation is pending, so an
   * awaited answer always arrives, and release it while the host is idle.
   */
  private hold(pending: boolean): void {
    for (const handle of [
      this.child,
      this.child.stdin,
      this.child.stdout,
      this.child.stderr,
    ] as ({ ref?: () => void; unref?: () => void } | null)[]) {
      if (pending) handle?.ref?.();
      else handle?.unref?.();
    }
  }

  /** Mark the host dead, stop it and resolve its pending generation undefined. */
  private fail(): void {
    if (this.dead) return;
    this.dead = true;
    clearTimeout(this.draining);
    this.draining = undefined;
    const pending = this.pending;
    this.pending = undefined;
    this.hold(false);
    pending?.resolve(undefined);
    this.child.stdin?.destroy();
    this.child.stdout?.destroy();
    this.child.stderr?.destroy();
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    try {
      this.child.kill();
    } catch {
      // Still attempt forced retirement if the host survives.
    }
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const force = setTimeout(() => {
      if (this.child.exitCode !== null || this.child.signalCode !== null)
        return;
      try {
        this.child.kill("SIGKILL");
      } catch {
        // The process may have exited before the signal reached it.
      }
    }, TERMINATION_GRACE_MS);
    force.unref();
    this.child.once("exit", () => clearTimeout(force));
  }
}
export namespace ResidentTransformServeHost {
  /**
   * What one `transform` run produced.
   *
   * @evidence contracts/common.md#principled-implementation The three fields are the parts of a finished one-shot process that the transform lane reads.
   * @evidence contracts/common.md#clear-and-simple-design A plain record crosses the worker boundary by structured clone.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No field is synthesized; each is the host's own output.
   * @evidence contracts/common.md#meaningful-documentation Members state their meaning.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A record performs no operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A record shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the strings.
   */
  export interface IAnswer {
    /** The command's exit status. */
    status: number;

    /** Standard output: a plugin's own writes, then the envelope line. */
    stdout: string;

    /** Standard error as the command wrote it. */
    stderr: string;

    /**
     * The name of this answer, for a later request to name as the one it holds.
     * Absent for a failed generation and a host that names none.
     */
    generation?: string;
  }

  /**
   * Optional reuse fields on one transform-serve request. `generation` names
   * the answer the caller holds, and the host then lists only differences from
   * it. With `complete`, `changed` and `external` list every input that changed
   * since that answer; `invalidate` says the changes are unknown. `wholeGraph`
   * keeps the graph section complete. `publishSnapshot: false` keeps the
   * compilation snapshot in memory.
   *
   * @evidence contracts/common.md#principled-implementation The fields are sent to the host as they are; the host decides from them.
   * @evidence contracts/common.md#clear-and-simple-design One record carries the request's reuse fields.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Absent fields leave the host answering in full.
   * @evidence contracts/common.md#meaningful-documentation The comment states each field's meaning.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A record performs no operation; paths keep the caller's spelling.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record runs no algorithm.
   * @evidence contracts/performance.md#reuse-equivalent-work A named answer lets the host send only what changed.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the values.
   */
  export interface IReuse {
    generation?: string;
    /** Certified Program base when the caller needs all output. */
    programGeneration?: string;
    changed?: readonly string[];
    external?: readonly string[];
    invalidate?: boolean;
    complete?: boolean;
    wholeGraph?: boolean;
    publishSnapshot?: boolean;
  }
}

const NEWLINE = Buffer.from("\n");
/** Match the serial transform client's drain and shutdown grace periods. */
const TERMINATION_GRACE_MS = 1_000;

interface Pending {
  /** This generation's standard output, searched for its response line. */
  stdout: StreamSequenceSearch;

  /** This generation's standard error, searched for the line ending it. */
  stderr: StreamSequenceSearch;

  resolve(answer: ResidentTransformServeHost.IAnswer | undefined): void;
}
