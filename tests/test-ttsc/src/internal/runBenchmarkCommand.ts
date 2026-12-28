import { Worker, parentPort, workerData } from "node:worker_threads";

/** How a benchmark command ended. */
export interface IBenchmarkCommandResult {
  /** Message of the error that the command threw. */
  error?: string;

  /** Exit code that the command left behind without ending the thread. */
  exitCode?: number;
}

interface IOrder {
  command: string;
  source: string;
  owner: string;
  parameters: unknown[];
}

/**
 * Runs the `main` of one benchmark module as its executable does.
 *
 * A command reads `process.argv`, which all cases of a worker share, so it runs
 * in a thread with arguments of its own.
 *
 * @param source URL of the module.
 * @param owner Exported owner of `main`.
 * @param argv Arguments after the script name.
 * @param parameters Arguments of `main` itself.
 * @returns The end of the command, or `undefined` if it ended its process.
 */
export async function runBenchmarkCommand(
  source: URL,
  owner: string,
  argv: string[],
  parameters: unknown[] = [],
): Promise<IBenchmarkCommandResult | undefined> {
  const order: IOrder = {
    command: import.meta.url,
    source: source.href,
    owner,
    parameters,
  };
  const thread = new Worker(new URL(import.meta.url), {
    argv,
    workerData: order,
  });
  let result: IBenchmarkCommandResult | undefined;
  let failure: unknown;
  thread.once("message", (message: IBenchmarkCommandResult) => {
    result = message;
  });
  thread.once("error", (error) => {
    failure = error;
  });
  await new Promise<void>((resolve) => thread.once("exit", () => resolve()));
  if (failure !== undefined) throw failure;
  return result;
}

const received = workerData as Partial<IOrder> | null | undefined;
if (received?.command === import.meta.url) {
  const { source, owner, parameters } = received as IOrder;
  const result: IBenchmarkCommandResult = {};
  try {
    const module = (await import(source)) as Record<
      string,
      { main(...parameters: unknown[]): unknown }
    >;
    await module[owner]!.main(...parameters);
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }
  if (typeof process.exitCode === "number") result.exitCode = process.exitCode;
  parentPort!.postMessage(result);
}
