import { Session } from "node:inspector/promises";

/**
 * How often the engine enters the function `name` of `script` during `run`.
 *
 * Call it only from a case that runs in `runCoverageCase`. In a shared worker
 * an earlier case can leave compiled functions that are not counted.
 *
 * @param script The end of the source's URL, with its folder's slash.
 * @param name The function's own name.
 * @param run Synchronous work.
 */
export async function countCalls(
  script: string,
  name: string,
  run: () => void,
): Promise<number> {
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    await session.post("Profiler.takePreciseCoverage");
    run();
    const { result } = await session.post("Profiler.takePreciseCoverage");
    await session.post("Profiler.stopPreciseCoverage");
    return result
      .filter(({ url }) => url.replaceAll("\\", "/").endsWith(script))
      .flatMap(({ functions }) => functions)
      .filter(({ functionName }) => functionName === name)
      .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
  } finally {
    session.disconnect();
  }
}
