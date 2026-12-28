import { HeldTerminationSignals } from "ttsc/internal/process";

import { TtscGraphLauncherArguments } from "./TtscGraphLauncherArguments";
import { GraphHost } from "./internal/GraphHost";
import type { IGraphHost } from "./internal/IGraphHost";
import { ArtifactPublication } from "./model/ArtifactPublication";
import { ensureExecutable } from "./nativeExecutable";
import { resolveGraphBinary } from "./resolveGraphBinary";
import type { reflectGraph } from "./server/createServer";
import { runView } from "./view";

// The server version reported in the MCP handshake; read from this package.
const VERSION: string = (require("../package.json") as { version: string })
  .version;

/**
 * Run the `@ttsc/graph` launcher.
 *
 * - `view`: JS-orchestrated 3D viewer (dump -> reduce -> serve -> open).
 * - `dump`: pass through to the native `ttscgraph dump`, which prints the whole
 *   graph as JSON for piping or the viewer.
 * - Default: serve the MCP graph over stdio. The TypeScript server keeps a native
 *   incremental compiler session resident, checks the disk snapshot before each
 *   graph operation, and reuses the in-memory graph when unchanged; the agent's
 *   MCP client speaks JSON-RPC over this process's stdin/stdout. A server that
 *   cannot start reports why and ends the process with status 1.
 *
 * @evidence contracts/common.md#principled-implementation The first command token selects view, native dump or stdio MCP; shared project parsing supplies the producer coordinates consistently.
 * @evidence contracts/common.md#clear-and-simple-design The launcher owns lane dispatch while viewer, server and native dump helpers own their respective execution boundaries.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing dump binary exposes only an explicitly qualified help summary; execution failures retain nonzero outcomes instead of fake graph answers.
 * @evidence contracts/common.md#meaningful-documentation Native lane bullets explain observable CLI behavior and resident refresh ownership with a blank line before tags.
 * @evidence contracts/portability.md#os-neutral-implementation Native lanes resolve this package's installed platform binary and pass argv directly; stdio MCP uses Node transport APIs without shell path construction.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources starts the stdio server (owned by startServer), runs a synchronous dump child to completion or hands over to runView, and keeps no handle itself.
 * @evidenceExclude contracts/performance.md#efficient-algorithms dispatches on the first argv token to one lane and the lanes own the work.
 * @evidence contracts/performance.md#reuse-equivalent-work One lane runs per process, and only the MCP lane loads the server's modules.
 */
export function runGraph(
  argv: readonly string[] = process.argv.slice(2),
  host: IGraphHost = GraphHost.NATIVE,
  reflect?: typeof reflectGraph,
): number | void {
  if (argv[0] === "view") return runView(argv.slice(1), host);
  if (argv[0] === "dump") return runDump(argv.slice(1), host);

  const { cwd, tsconfig, runExternalCode } =
    TtscGraphLauncherArguments.project(argv);
  // The other commands, and a program that imports this package for its loader,
  // have no use for the MCP SDK behind this module.
  const { startServer } =
    require("./server/startServer") as typeof import("./server/startServer");
  void startServer(
    { cwd, tsconfig, runExternalCode, version: VERSION },
    host,
    reflect,
  ).catch((error: unknown) => {
    host.write(
      "stderr",
      `@ttsc/graph: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    host.exit(1);
  });
}

/**
 * Pass `dump` through to the native binary, inheriting stdio so the JSON lands
 * on this process's stdout. Returns the child's exit code.
 */
function runDump(argv: readonly string[], host: IGraphHost): number {
  // The producer belongs to this package's installation; `--cwd` selects the
  // project the native process graphs and, by its TypeScript line, which of
  // the installation's producers graphs it.
  const { cwd, tsconfig, artifactsSpecified, runExternalCode } =
    TtscGraphLauncherArguments.dump(argv);
  const binary = resolveGraphBinary(host.env, cwd, host);
  if (binary === null) {
    // `ttscgraph` owns the flag contract, so a resolvable binary always answers
    // `--help` itself and stays the single source of truth. It cannot answer
    // when it is absent, and that is exactly when a caller is most likely to be
    // asking what the command needs — so fall back to a summary that names the
    // authority rather than making usage unreachable behind an install error.
    const fallback = TtscGraphLauncherArguments.missingDump(argv, host);
    if (fallback.stdout !== undefined) host.write("stdout", fallback.stdout);
    if (fallback.stderr !== undefined) host.write("stderr", fallback.stderr);
    return fallback.code;
  }
  ensureExecutable(binary, host.platform);
  // The same artifacts `loadGraph` and the resident session ask for, so the
  // three ways to reach a dump answer a citation the same way. A caller that
  // named `--artifacts` itself owns the answer and is not overridden.
  const published = artifactsSpecified
    ? null
    : ArtifactPublication.publish({ cwd, tsconfig, runExternalCode }, host);
  // The publication may have waited for a plugin build and set the held
  // termination listeners aside; the dump runs with them back.
  const result = HeldTerminationSignals.whileChildRuns(() =>
    host.spawnSync(
      binary,
      TtscGraphLauncherArguments.dumpVector(argv, published?.file ?? null),
      {
        stdio: "inherit",
        windowsHide: true,
      },
    ),
  );
  const completion = TtscGraphLauncherArguments.dumpCompletion(result);
  if (completion.diagnostic !== undefined)
    host.write("stderr", completion.diagnostic);
  return completion.code;
}
