import { GraphArgumentError } from "../launcherArgs";
import { runGraph } from "../runGraph";
import type { reflectGraph } from "../server/createServer";
import { GraphHost } from "./GraphHost";
import type { IGraphHost } from "./IGraphHost";

/**
 * Run the `ttsc-graph` command and record the status its process ends with. A
 * malformed command line is the caller's mistake: it is answered with its
 * message and status 2, without a stack trace.
 *
 * @evidence contracts/common.md#principled-implementation Status 2 belongs to the argument error's own type, and every other failure keeps its stack.
 * @evidence contracts/common.md#clear-and-simple-design The executable file only calls this, so the command's outcome is decided in one place.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown failure is thrown again instead of being reported as a usage error.
 * @evidence contracts/common.md#meaningful-documentation The comment states both outcomes and the reason for the special one.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation It interprets no path and starts no process.
 * @evidenceExclude contracts/performance.md#efficient-algorithms One call and one branch.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work One command runs once per process.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It keeps nothing.
 */
export function launchGraph(
  argv: readonly string[],
  host: IGraphHost = GraphHost.NATIVE,
  reflect?: typeof reflectGraph,
): void {
  try {
    const code = runGraph(argv, host, reflect);
    if (typeof code === "number") host.complete(code);
  } catch (error) {
    if (!(error instanceof GraphArgumentError)) throw error;
    host.write("stderr", `@ttsc/graph: ${error.message}\n`);
    host.complete(2);
  }
}
