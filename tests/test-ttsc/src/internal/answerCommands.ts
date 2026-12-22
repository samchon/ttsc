import fs from "node:fs";

import { OwnedSynchronousProcess } from "../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { answerDirectoryCaseQuery } from "../../../utils/src/internal/answerDirectoryCaseQuery";

/**
 * Run a synchronous task whose commands are answered here, not started.
 *
 * The product hands every synchronous command to the launch owner of its task
 * (`OwnedSynchronousProcess`). A case installs this owner to prove what the
 * product passes to a compiler, Go or a plugin host and what it makes of the
 * answer. The Windows question for a directory's case policy is no command of
 * the case: it gets the answer every unit thread gets.
 *
 * @param answer What each command does; omitted fields mean success. It may
 *   also write the files the command would write.
 * @param task The work to run.
 * @param node Answers the probe of a Node executable. By default, the running
 *   Node is what it is, and `answer` receives the probe of any other one.
 */
export function answerCommands<T>(
  answer: (command: answerCommands.ICommand) => answerCommands.IReply,
  task: () => T,
  node?: (command: answerCommands.ICommand) => answerCommands.IReply,
): T {
  return OwnedSynchronousProcess.run(
    {
      cancel: new SharedArrayBuffer(4),
      launch: (binary, args, options) => {
        const policy = answerDirectoryCaseQuery(binary, args);
        if (policy !== undefined) return policy;
        const command: answerCommands.ICommand = {
          args,
          binary,
          cwd: String(options.cwd),
          env: options.env ?? {},
          options,
        };
        const probe = args[0] === "-e";
        const reply =
          probe && node !== undefined
            ? node(command)
            : probe && binary === process.execPath
              ? {
                  stdout: JSON.stringify({
                    bun: false,
                    executable: process.execPath,
                    registerHooks: true,
                  }),
                }
              : answer(command);
        // Output goes where the caller asked for it: its files or a pipe.
        const deliver = (
          index: 1 | 2,
          value: string | Buffer = "",
        ): string | Buffer => {
          let bytes = Buffer.from(value as string);
          const target = Array.isArray(options.stdio)
            ? options.stdio[index]
            : "pipe";
          if (typeof target === "number") {
            for (let offset = 0; offset < bytes.length; )
              offset += fs.writeSync(target, bytes, offset);
            bytes = Buffer.alloc(0);
          }
          return options.encoding === undefined || options.encoding === "buffer"
            ? bytes
            : bytes.toString(options.encoding!);
        };
        const stdout = deliver(1, reply.stdout);
        const stderr = deliver(2, reply.stderr);
        const ended = reply.error === undefined && reply.signal === undefined;
        return {
          ...(reply.error === undefined ? {} : { error: reply.error }),
          output: [null, stdout, stderr],
          pid: 1,
          signal: reply.signal ?? null,
          status: ended ? (reply.status ?? 0) : null,
          stderr,
          stdout,
        } as ReturnType<NonNullable<OwnedSynchronousProcess.Scope["launch"]>>;
      },
    },
    task,
  );
}

export namespace answerCommands {
  /** One command as the product would have started it. */
  export interface ICommand {
    args: readonly string[];
    binary: string;
    cwd: string;
    env: NodeJS.ProcessEnv;

    /** Every option of the launch, for a rule of the native launch itself. */
    options: OwnedSynchronousProcess.CommandOptions;
  }

  /** What the command prints and how it ends. */
  export interface IReply {
    /** Why the program could not start or was stopped; it then has no status. */
    error?: Error;

    /** The signal that ended it; it then has no status. */
    signal?: NodeJS.Signals;
    status?: number;
    stderr?: string;

    /** Output, as bytes where a case needs a name without a UTF-8 spelling. */
    stdout?: string | Buffer;
  }
}
