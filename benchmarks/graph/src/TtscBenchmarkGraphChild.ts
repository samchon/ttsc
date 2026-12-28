import type { ChildProcess } from "node:child_process";

/** Reads what one harness process of the suite printed and how it ended. */
export namespace TtscBenchmarkGraphChild {
  /** End of one harness process. */
  export interface IEnding {
    /** Exit code, or null after a signal or a refused start. */
    exitCode: number | null;

    /** Everything written to the standard output. */
    stdout: string;

    /** Everything written to the standard error, and why a start failed. */
    stderr: string;
  }

  /**
   * Waits for the end of a harness process.
   *
   * Node.js reports a refused start through an `error` event, and an event
   * without a listener ends the whole suite (#3701). Its reason therefore joins
   * the standard error, so one prompt fails and the others go on. A `close` can
   * follow the error and changes nothing.
   *
   * @param child The process, before it emitted any event.
   */
  export function end(
    child: Pick<ChildProcess, "once" | "stderr" | "stdout">,
  ): Promise<IEnding> {
    let stdout: string = "";
    let stderr: string = "";
    child.stdout?.on("data", (data: Buffer | string) => (stdout += data));
    child.stderr?.on("data", (data: Buffer | string) => (stderr += data));
    return new Promise((resolve) => {
      child.once("error", (error) =>
        resolve({ exitCode: null, stdout, stderr: stderr + error.message }),
      );
      child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
    });
  }
}
