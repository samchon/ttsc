import assert from "node:assert/strict";
import childProcess from "node:child_process";
import path from "node:path";

/**
 * Verifies the installed `@ttsc/graph` graphs both installed layouts of
 * TypeScript 7.1 with the packed producer.
 *
 * `ttscgraph` links the compiler, so the graph platform package names its
 * producer after the TypeScript line it was built for (samchon/ttsc#1803). The
 * graph client reads the line from what the graphed project installs. The
 * source unit owns that reading over inert files; this case runs the packed
 * producer.
 *
 * 1. Run the packed producer's `--version` and require the compiler it names.
 * 2. Dump a project that installs TypeScript 7.1.2 as `typescript`, and one that
 *    installs it as `@typescript/native` beside TypeScript 6, with the
 *    installed `ttsc-graph` launcher.
 * 3. Require each dump to record the producer's compiler.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the packed producer's --version and the installed launcher's dump for both projects; the printed compiler and each dump's provenance.producer.typescript are the observed results.
 * @evidence contracts/testing.md#independent-expectations The producer must name 7.1.2, the version its pinned compiler declares, as a literal.
 * @evidence contracts/testing.md#distinguishing-cases The second project's `typescript` is version 6, which no producer supports. A client that read that package instead of the native alias would refuse the project.
 * @evidence contracts/testing.md#execution-ownership runCandidateBoundaries (packaging.graph-producers) supplies the packed graph installation and the projects of the compiler-target case; this case starts one producer version process and two launcher dumps.
 * @evidence contracts/e2e.md#necessary-boundary The packed platform package's producer and the installed client's selection meet only in an installation; the source unit resolves inert files.
 * @evidence contracts/e2e.md#shared-execution Reuses the consumer and both projects of the compiler-target case instead of installing TypeScript again.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Dumps write to stdout only and leave the projects as the compiler-target case left them.
 * @evidence contracts/e2e.md#preserved-coverage A new boundary; no existing assertion moves or is removed.
 */
export function case_installed_graph_runs_the_producer_of_each_typescript_line(input: {
  /** The installed `@ttsc/graph` package directory. */
  graph: string;

  /** The installed `@ttsc/graph-<platform>-<arch>` package directory. */
  graphPlatform: string;

  /** The project of each installed layout. */
  projects: { readonly direct: string; readonly "7.1": string };
}): void {
  const suffix = process.platform === "win32" ? ".exe" : "";
  const expected = { direct: "7.1.2", "7.1": "7.1.2" } as const;
  for (const [line, producer] of [["7.1", "ttscgraph-7.1"]] as const) {
    const version = childProcess.spawnSync(
      path.join(input.graphPlatform, "bin", producer + suffix),
      ["--version"],
      { encoding: "utf8" },
    );
    assert.equal(
      version.status,
      0,
      `${producer} --version:\n${version.stderr}`,
    );
    assert.match(
      version.stdout,
      new RegExp(`\\btypescript ${expected[line].replace(/\./g, "\\.")},`),
      `${producer} must link the TypeScript ${line} compiler`,
    );
  }

  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.TTSC_GRAPH_BINARY;
  delete env.TTSC_TSGO_BINARY;
  for (const line of ["direct", "7.1"] as const) {
    const dump = childProcess.spawnSync(
      process.execPath,
      [
        path.join(input.graph, "lib", "bin.js"),
        "dump",
        "--cwd",
        input.projects[line],
      ],
      { encoding: "utf8", env, maxBuffer: 1 << 28 },
    );
    assert.equal(
      dump.status,
      0,
      `ttsc-graph dump in the ${line} project:\n${dump.stderr}`,
    );
    const producer = (
      JSON.parse(dump.stdout) as {
        provenance: { producer: { tool: string; typescript: string } };
      }
    ).provenance.producer;
    assert.equal(producer.tool, "ttscgraph");
    assert.equal(producer.typescript, expected[line]);
  }
}
