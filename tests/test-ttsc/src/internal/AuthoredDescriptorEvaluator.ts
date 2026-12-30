import fs from "node:fs";

import { createResolutionInputRecorder } from "../../../../packages/ttsc/src/plugin/internal/load/createResolutionInputRecorder";
import { answerCommands } from "./answerCommands";

/**
 * Answer the isolated evaluations of a plugin load without starting a runtime.
 *
 * The loader starts a program that loads the descriptor, records what it read
 * and writes both to files the environment names. This owner writes the same
 * files from an authored descriptor. The product's own recorder reads the
 * inputs, so the records keep the shape the real evaluators write, and this is
 * the one place that holds the envelope around them.
 */
export class AuthoredDescriptorEvaluator {
  /** Every evaluation so far, in order. */
  public readonly evaluations: AuthoredDescriptorEvaluator.IEvaluation[] = [];

  /** What the evaluations printed and the loader passed on. */
  public printed = "";

  /** Change one evaluation's report, or answer in its place. */
  public reply: (
    evaluation: AuthoredDescriptorEvaluator.IEvaluation,
  ) => answerCommands.IReply | undefined = () => undefined;

  /** What a runtime says about itself, in place of what it is. */
  public probe: (
    command: answerCommands.ICommand,
  ) => answerCommands.IReply | undefined = () => undefined;

  /**
   * @param describe The descriptor a requested file evaluates to now.
   * @param inputs The files a request loads now, beside itself.
   */
  public constructor(
    private readonly describe: (request: string) => unknown,
    private readonly inputs: () => readonly string[] = () => [],
  ) {}

  /** Collect what the loader prints. */
  public readonly print = (output: Buffer): void => {
    this.printed += output.toString();
  };

  /** Answer one evaluation, for a load that also starts other commands. */
  public readonly answer = (
    command: answerCommands.ICommand,
  ): answerCommands.IReply => {
    const evaluation = this.evaluate(command);
    this.evaluations.push(evaluation);
    const replied = this.reply(evaluation);
    if (evaluation.report !== undefined)
      fs.writeFileSync(evaluation.out, JSON.stringify(evaluation.report));
    if (evaluation.rows !== undefined)
      fs.writeFileSync(evaluation.rowsOut, evaluation.rows);
    return replied ?? {};
  };

  /** Run one synchronous load whose evaluations are answered here. */
  public run<T>(task: () => T): T {
    return answerCommands(this.answer, task, (command) => {
      return (
        this.probe(command) ??
        AuthoredDescriptorEvaluator.runtime(command.binary)
      );
    });
  }

  /**
   * The answer of a runtime that is the executable it was started from and that
   * loaded no module before the probe.
   */
  public static runtime(
    executable: string,
    features: { bun?: boolean; registerHooks?: boolean } = {},
  ): answerCommands.IReply {
    return {
      stdout: JSON.stringify({
        bun: false,
        executable,
        preloadGraph: [],
        registerHooks: true,
        ...features,
      }),
    };
  }

  private evaluate(
    command: answerCommands.ICommand,
  ): AuthoredDescriptorEvaluator.IEvaluation {
    const request = command.env.TTSC_PLUGIN_ENTRY!;
    // A real evaluation starts a process, which is longer than a stamp needs to
    // grow old enough for a proof. This one is as long after the last write.
    const recorder = createResolutionInputRecorder({ now: () => 1n << 62n });
    recorder.recordFile(request);
    for (const input of this.inputs()) recorder.recordFile(input);
    const finished = recorder.finish();
    const lines = recorder
      .takeInputs()
      .map((input) => `${JSON.stringify(input)}\n`);
    const typed = command.args.includes("--no-plugins");
    const observation = { complete: finished.complete, lines };
    const descriptor = this.describe(request);
    return {
      command,
      out: command.env.TTSC_PLUGIN_DESCRIPTOR_OUT!,
      report: typed
        ? { descriptor, observation }
        : {
            descriptor,
            inputHashes: finished.hashes,
            inputRealpaths: finished.realpaths,
            inputs: finished.inputs,
            observation,
            startupPreloadFiles: [],
          },
      rows: lines.join(""),
      rowsOut: command.env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_OUT!,
      typed,
    };
  }
}

export namespace AuthoredDescriptorEvaluator {
  /** One evaluation the loader asked for, and what it is about to be told. */
  export interface IEvaluation {
    command: answerCommands.ICommand;

    /** File the evaluator reports to. */
    out: string;

    /** The report, or `undefined` to write none. */
    report: Record<string, unknown> | undefined;

    /** The records beside the report, or `undefined` to write none. */
    rows: string | undefined;

    /** File the records go to. */
    rowsOut: string;

    /** Whether `ttsx` evaluates, after Node could not load the source. */
    typed: boolean;
  }

  /**
   * The report of an evaluation that failed.
   *
   * @param inputs The files the thrown error lists in `hostInputs`, if it does.
   */
  export function failure(message: string, retry: boolean, inputs?: string[]) {
    return { __ttscLoaderError: message, __ttscRetryWithTtsx: retry, inputs };
  }
}
