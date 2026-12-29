import { LineHost, StartedChild } from "ttsc/internal/process";

import { GraphHost } from "../internal/GraphHost";
import type { IGraphHost } from "../internal/IGraphHost";

/**
 * A resident program that a graph session asks in lines: its native server or
 * the lint sidecar of a publisher.
 *
 * `LineHost` cuts the lines, tells the cause of a loss and ends the program.
 * Which end is a failure of the session is decided here. The protocol and the
 * pairing of replies belong to the state owners.
 *
 * @evidence contracts/common.md#principled-implementation The state owners see the exit, the last words, one write and one end, and all of them come from the one LineHost of the program.
 * @evidence contracts/common.md#clear-and-simple-design Only the verdict over an end is added to LineHost, so a state owner can be given any peer with these four members.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
 * @evidence contracts/common.md#meaningful-documentation The prose states what LineHost does, what is decided here and what the owners keep.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation A type runs nothing.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The state owners decide how long a peer is asked again.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The owner of a peer calls its close, which states what is released.
 */
export interface TtscGraphPeer extends Pick<
  LineHost,
  "exit" | "stderr" | "write"
> {
  /**
   * End the program and wait until it and its streams are gone.
   *
   * No event follows. An exit with any status is a joined end, because the
   * status concerns the request that it answered. A signal, a forced end, a
   * broken stream and an end that nothing proves reject. Every call returns the
   * same promise, and nobody has to wait for it.
   *
   * @evidence contracts/common.md#principled-implementation LineHost proves the end, and the verdict reads its final code, signal, force and error.
   * @evidence contracts/common.md#clear-and-simple-design One promise without a value, because an owner needs only to know whether a successor may start.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An end without a proof is never told as a joined one.
   * @evidence contracts/common.md#meaningful-documentation The prose separates the joined end from each failed one.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation LineHost ends the program on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One verdict over one end.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated calls share the promise.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources LineHost bounds each step and releases the timers and streams.
   */
  close(): Promise<void>;
}

export namespace TtscGraphPeer {
  /**
   * What the owner of a peer is told.
   *
   * @evidence contracts/common.md#principled-implementation The two members are those of LineHost, with its order and its single loss.
   * @evidence contracts/common.md#clear-and-simple-design A line and the loss are all that a protocol above lines hears.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation The summary names the receiver, and LineHost documents each member.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A type runs nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources LineHost releases them when it closes.
   */
  export type Events = Pick<LineHost.Options, "failed" | "line">;

  /**
   * The program to start.
   *
   * @evidence contracts/common.md#principled-implementation Executable and arguments stay apart, as the system takes them.
   * @evidence contracts/common.md#clear-and-simple-design The members are the request, and what becomes of the error output.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation Each member states its default or its meaning.
   * @evidence contracts/portability.md#os-neutral-implementation No shell of any system reads the arguments.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type runs nothing.
   */
  export interface Program extends Pick<LineHost.Options, "name" | "stderr"> {
    binary: string;
    args: readonly string[];

    /** Its directory, or that of this process. */
    cwd?: string;

    /** Its environment, or that of this process. */
    env?: NodeJS.ProcessEnv;
  }

  /**
   * Start a program and listen to it.
   *
   * A program that the system refuses to start is a peer as well. It is lost
   * with the error of the system (samchon/ttsc#3626).
   *
   * @evidence contracts/common.md#principled-implementation StartedChild answers for a refused start, so the owner hears it like every other loss.
   * @evidence contracts/common.md#clear-and-simple-design It joins the host's start, LineHost and the verdict, and holds nothing else.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The request reaches the host unchanged, and no wrong argument is hidden.
   * @evidence contracts/common.md#meaningful-documentation The prose states what a refused start becomes.
   * @evidence contracts/portability.md#os-neutral-implementation Node starts the program with an argument list and without a shell or a console window.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One start.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every start is a process of its own.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The peer owns one LineHost until its owner closes it. LineHost bounds the kept error output.
   */
  export function open(
    program: Program,
    events: Events,
    host: Pick<IGraphHost, "spawn"> = GraphHost.NATIVE,
  ): TtscGraphPeer {
    const { args, binary, cwd, env, name, stderr } = program;
    const lines = new LineHost({
      child: StartedChild.start(() =>
        host.spawn(binary, args, {
          ...(cwd === undefined ? {} : { cwd }),
          ...(env === undefined ? {} : { env }),
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        }),
      ),
      failed: events.failed,
      line: events.line,
      name,
      stderr,
    });
    let closing: Promise<void> | undefined;
    return {
      get exit() {
        return lines.exit;
      },
      get stderr() {
        return lines.stderr;
      },
      write: (line) => lines.write(line),
      close: () => {
        if (closing === undefined) {
          closing = join(lines);
          // An owner that does not wait must not lose its process to a failure.
          void closing.catch(() => undefined);
        }
        return closing;
      },
    };
  }
}

/** End a program, and reject unless it ended by itself and whole. */
async function join(lines: LineHost): Promise<void> {
  let end: LineHost.Retired;
  try {
    end = await lines.close();
  } catch (cause) {
    throw new Error("@ttsc/graph: peer shutdown could not be joined", {
      cause,
    });
  }
  const { code, error, forced, signal } = end;
  if (error !== undefined) throw error;
  if (forced || code === null || signal !== null)
    throw new Error(
      `@ttsc/graph: peer shutdown failed (code=${String(code)}, signal=${String(signal)}, forced=${forced})`,
    );
}
