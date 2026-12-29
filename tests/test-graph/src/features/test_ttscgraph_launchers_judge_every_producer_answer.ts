import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";
import type { ITtscCapabilityPlugin } from "ttsc";

import { launchGraph } from "../../../../packages/graph/src/internal/launchGraph";
import { ArtifactPublication } from "../../../../packages/graph/src/model/ArtifactPublication";
import { TtscGraphSession } from "../../../../packages/graph/src/model/TtscGraphSession";
import { loadGraph } from "../../../../packages/graph/src/model/loadGraph";
import { captureProcessOutput } from "../../../../packages/graph/src/nativeExecutable";
import { TestProject } from "../../../utils/src/TestProject";
import { abandonTempDirectory } from "../../../utils/src/abandonTempDirectory";
import { serveContract } from "./internal/graphContract";
import {
  type ISuppliedAnswer,
  type ISuppliedProgram,
  settle,
  suppliedGraphHost,
} from "./internal/suppliedGraphHost";

const PRODUCER = path.resolve("/producer/ttscgraph");
const SOURCE = fs.realpathSync.native(
  path.join(TestProject.WORKSPACE_ROOT, "packages", "graph", "src"),
);

/**
 * Verifies the dump command, the loader and the viewer ask the producer and the
 * artifact publishers for the same thing, and accept only a whole answer.
 *
 * The three reach one graph on three paths. Each has to say why a producer gave
 * none, because an empty or cut graph looks like a small project.
 *
 * 1. Let the producer fail to start, refuse, end by a signal, print half a dump,
 *    nothing, another schema or another shape, and compare what each path
 *    reports. A capture a killed launcher left there is gone, and one that
 *    opens halfway or is let go twice takes no file of another owner with it.
 * 2. Let a publisher answer every way it can, over the one-shot and the resident
 *    path, and compare the requests and the artifacts the producer is given.
 * 3. Run without a producer installed, with a malformed command line and with a
 *    failure that is not the user's.
 * 4. Load the launcher and the package entry, run every command and the loader,
 *    and require that only the default command loads the MCP server
 *    (samchon/ttsc#2691).
 *
 * @evidence contracts/testing.md#behavioral-verification The launcher, loader, session and publication run whole over a supplied machine; their requests, status, messages, errors and artifact files are read. What the launcher's modules load is read from the requests they make as they run.
 * @evidence contracts/testing.md#independent-expectations The valid dump is the one the real command printed for the shared contract. The other answers are what Node reports for a program that cannot start, exits or is signalled, and each expected status and message is written out.
 * @evidence contracts/testing.md#distinguishing-cases A half and an empty dump, another schema and another shape each have their own message; a publisher that fails contrasts with one that answers an empty and a filled set, and with a caller who names the artifacts. The command that serves contrasts with those that must not load its module, whether by a static import or on their way.
 * @evidence contracts/testing.md#execution-ownership Everything runs in this process with supplied programs, so nothing is started. The captures are checked to be gone and the temporary directory is removed.
 */
export async function test_ttscgraph_launchers_judge_every_producer_answer(): Promise<void> {
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-answers-"),
  );
  const cwd = path.join(temporary, "project");
  fs.mkdirSync(cwd);
  // The first capture removes it, or the counts of the captures below are off.
  abandonTempDirectory("ttsc-graph-spawn-", temporary);
  const dump = JSON.stringify(serveContract().steps[0]!.dump);
  const machine = (
    run: (program: ISuppliedProgram) => ISuppliedAnswer,
    plugins: readonly ITtscCapabilityPlugin[] = [],
    env: NodeJS.ProcessEnv = { TTSC_GRAPH_BINARY: PRODUCER },
  ) =>
    suppliedGraphHost({
      temporary,
      env,
      arch: "unknown",
      run,
      plugins: () => plugins,
    });
  try {
    // 1. Every way the producer can end. `dump` hands its streams through, so
    // it reports the status alone.
    for (const [name, answer, status, message, dumpStatus] of [
      [
        "not started",
        { error: new Error("spawnSync ttscgraph ENOENT") },
        1,
        /spawnSync ttscgraph ENOENT/u,
        1,
      ],
      [
        "refused",
        { status: 3, stderr: "no such config\n" },
        3,
        /no such config/u,
        3,
      ],
      ["signalled", { status: null }, 1, /exited with null|dump failed/u, 1],
      ["cut", { stdout: dump.slice(0, -20) }, 1, /not valid JSON/u, 0],
      ["empty", {}, 1, /not valid JSON/u, 0],
      [
        "another schema",
        { stdout: dump.replace(/"schemaVersion":\d+/u, '"schemaVersion":7') },
        1,
        /schema v7, this client reads v\d+\. Reinstall @ttsc\/graph/u,
        0,
      ],
      [
        "another shape",
        { stdout: dump.replace('"nodes":[', '"node":[') },
        1,
        /does not match schema/u,
        0,
      ],
    ] as const) {
      // The dump is captured in the place the host names, while it is written.
      let captures = 0;
      const loader = machine(() => {
        captures = fs.readdirSync(temporary).length - 1;
        return answer;
      });
      assert.throws(
        () => loadGraph({ cwd }, loader.host),
        (error: Error) => message.test(error.message),
        name,
      );
      assert.deepEqual([captures, loader.placed], [1, [cwd]], name);

      const viewer = machine(() => answer);
      launchGraph(["view", "--cwd", cwd, "--no-open"], viewer.host);
      while (viewer.statuses.length === 0) await settle(1);
      assert.deepEqual(viewer.statuses, [status], name);
      assert.match(viewer.written.stderr, message, name);
      assert.doesNotMatch(viewer.written.stderr, /serving/u, name);

      const command = machine(() => answer);
      launchGraph(["dump", "--cwd", cwd, "--pretty"], command.host);
      assert.deepEqual(command.statuses, [dumpStatus], name);
      assert.equal(command.written.stdout, "", name);

      for (const { ran } of [loader, viewer])
        assert.deepEqual(
          ran.map(({ binary, args, options }) => ({
            binary,
            args,
            options: { ...options, stdio: undefined },
          })),
          [
            {
              binary: PRODUCER,
              args: ["dump", "--cwd", cwd, "--tsconfig", "tsconfig.json"],
              options: { stdio: undefined, windowsHide: true },
            },
          ],
          name,
        );
      assert.deepEqual(command.ran, [
        {
          binary: PRODUCER,
          args: ["dump", "--cwd", cwd, "--pretty"],
          options: { stdio: "inherit", windowsHide: true },
        },
      ]);
    }
    assert.deepEqual(fs.readdirSync(temporary), ["project"], "left a capture");

    // A capture that cannot open its second file leaves nothing of the first.
    const isOpen = (descriptor: number): boolean => {
      try {
        fs.fstatSync(descriptor);
        return true;
      } catch {
        return false;
      }
    };
    const full = new Error("EMFILE: too many open files");
    const opened: number[] = [];
    assert.throws(
      () =>
        captureProcessOutput(
          cwd,
          () => temporary,
          (file) => {
            if (opened.length === 1) throw full;
            opened.push(fs.openSync(file, "w+"));
            return opened[0]!;
          },
        ),
      (error) => error === full,
    );
    assert.deepEqual(
      [opened.map(isOpen), fs.readdirSync(temporary)],
      [[false], ["project"]],
    );
    // Its numbers belong to whoever opens a file next, once it let them go.
    const capture = captureProcessOutput(cwd, () => temporary);
    capture.dispose();
    assert.deepEqual([capture.stdoutFd, capture.stderrFd].map(isOpen), [
      false,
      false,
    ]);
    const later = ["dump", "log"].map((name) =>
      fs.openSync(path.join(cwd, name), "w"),
    );
    capture.dispose();
    assert.deepEqual(later.map(isOpen), [true, true]);
    for (const descriptor of later) fs.closeSync(descriptor);

    // 2. Every way a publisher can answer.
    const publisher = { binary: "/plugin/lint", manifest: "[]" };
    const artifact =
      '[{"address":"a.md","kind":"markdown_document","readable":"a","file":"a.md"}]';
    for (const [name, answer, published] of [
      ["not started", { error: new Error("spawnSync EACCES") }, null],
      ["older than the verb", { status: 2, stdout: artifact }, null],
      ["signalled", { status: null, stdout: artifact }, null],
      ["cut", { stdout: artifact.slice(0, -1) }, null],
      ["empty", { stdout: "" }, null],
      ["another shape", { stdout: "{}" }, null],
      ["nothing to publish", { stdout: "[]" }, null],
      ["published", { stdout: artifact }, artifact],
    ] as const) {
      const run = ({ binary }: ISuppliedProgram) =>
        binary === PRODUCER ? { stdout: dump } : answer;
      const environment = { TTSC_GRAPH_BINARY: PRODUCER, INHERITED: "yes" };
      const shared = machine(run, [publisher], environment);
      loadGraph({ cwd, runExternalCode: false }, shared.host);
      const loaderRan = shared.ran.splice(0);
      launchGraph(
        ["dump", "--cwd", cwd, "--runExternalCode=false"],
        shared.host,
      );
      const commandRan = shared.ran.splice(0);
      shared.statuses.splice(0);
      // Without a page to serve, the viewer ends once it has its graph.
      launchGraph(
        ["view", "--cwd", cwd, "--no-open", "--runExternalCode=false"],
        shared.host,
      );
      while (shared.statuses.length === 0) await settle(1);
      assert.match(shared.written.stderr, /bundled viewer is missing/u, name);
      const viewerRan = shared.ran.splice(0);
      const result = await ArtifactPublication.publishResident(
        { cwd, tsconfig: "tsconfig.json", runExternalCode: false },
        () => undefined,
        shared.host.resolver(),
        shared.host,
      );
      const residentRan = shared.ran.splice(0);

      const asked = loaderRan.slice(0, 2);
      assert.deepEqual(
        asked.map(({ binary, args, options }) => [
          binary,
          args,
          options.env?.INHERITED,
          JSON.parse(options.env?.TTSC_TSGO_ARGS ?? "[]"),
        ]),
        ["project-inputs", "graph-nodes"].map((verb) => [
          publisher.binary,
          [
            verb,
            "--cwd",
            cwd,
            "--tsconfig",
            "tsconfig.json",
            "--plugins-json=[]",
          ],
          "yes",
          ["--runExternalCode", "false"],
        ]),
        name,
      );
      assert.deepEqual(commandRan.slice(0, 2), asked, name);
      assert.deepEqual(viewerRan.slice(0, 2), asked, name);
      assert.deepEqual(residentRan, asked, name);

      const file = result.file;
      assert.equal(file === null, published === null, name);
      if (file !== null) assert.equal(fs.readFileSync(file, "utf8"), published);
      const given = file === null ? [] : ["--artifacts", file];
      assert.deepEqual(viewerRan[2]!.args, loaderRan[2]!.args, name);
      assert.deepEqual(
        [loaderRan[2]!.args, commandRan[2]!.args],
        [
          [
            "dump",
            "--cwd",
            cwd,
            "--tsconfig",
            "tsconfig.json",
            ...given,
            "--runExternalCode=false",
          ],
          ["dump", "--cwd", cwd, "--runExternalCode=false", ...given],
        ],
        name,
      );
      for (const exit of shared.leaving) exit();
    }
    const named = machine(() => ({ stdout: dump }), [publisher]);
    launchGraph(["dump", "--cwd", cwd, "--artifacts", "own.json"], named.host);
    assert.deepEqual(
      named.ran.map(({ args }) => args),
      [["dump", "--cwd", cwd, "--artifacts", "own.json"]],
      "a publisher was asked for artifacts the caller named",
    );

    // 3. No producer, a mistaken command line and an unexpected failure.
    for (const [argv, status, stdout, stderr] of [
      [
        ["dump", "--cwd", cwd],
        1,
        /^$/u,
        /@ttsc\/graph-win32-unknown is present/u,
      ],
      [["dump", "--help"], 0, /^Usage: ttsc-graph dump/u, /^$/u],
      [["dump", "-help"], 0, /^Usage: ttsc-graph dump/u, /^$/u],
      [["dump", "-h"], 0, /^Usage: ttsc-graph dump/u, /^$/u],
      [
        ["view", "--cwd", cwd],
        1,
        /^$/u,
        /@ttsc\/graph-win32-unknown is present/u,
      ],
      [["dump", "--cwd"], 2, /^$/u, /^@ttsc\/graph: --cwd requires .*\n$/u],
      [["view", "--nope"], 2, /^$/u, /^@ttsc\/graph: .*--nope.*\n$/u],
      [["--nope"], 2, /^$/u, /^@ttsc\/graph: .*--nope.*\n$/u],
    ] as const) {
      const bare = machine(() => ({}), [], {});
      launchGraph(argv, bare.host);
      assert.deepEqual(bare.statuses, [status], argv.join(" "));
      assert.match(bare.written.stdout, stdout, argv.join(" "));
      assert.match(bare.written.stderr, stderr, argv.join(" "));
      assert.deepEqual([bare.ran, bare.started], [[], []]);
    }
    const bare = machine(() => ({}), [], {});
    for (const open of [
      () => loadGraph({ cwd }, bare.host),
      () => new TtscGraphSession({ cwd, tsconfig: "tsconfig.json" }, bare.host),
    ])
      assert.throws(open, /@ttsc\/graph-win32-unknown is present/u);
    const broken = new Error("discovery failed");
    const { host, statuses } = machine(() => ({}));
    assert.throws(
      () =>
        launchGraph(["dump", "--cwd", cwd], {
          ...host,
          discover: () => {
            throw broken;
          },
        }),
      (error) => error === broken,
    );
    assert.deepEqual(statuses, []);

    // 4. Only the default command loads the server.
    const server = path.join(SOURCE, "server", "startServer.ts");
    const served: unknown[][] = [];
    const { load, requested } = evaluateGraph(
      server,
      async (...given: unknown[]) => void served.push(given),
    );
    const api = load(path.join(SOURCE, "index.ts")) as {
      loadGraph: typeof loadGraph;
    };
    const command = load(path.join(SOURCE, "internal", "launchGraph.ts")) as {
      launchGraph: typeof launchGraph;
    };
    const supplied = machine(() => ({ stdout: dump }));
    api.loadGraph({ cwd }, supplied.host);
    for (const argv of [
      ["dump", "--cwd", cwd],
      ["view", "--cwd", cwd, "--no-open"],
      ["--nope"],
    ])
      command.launchGraph(argv, supplied.host);
    while (supplied.statuses.length < 3) await settle(1);
    const ofServer = () =>
      requested.filter(
        (name) =>
          name === server ||
          /^@(?:typia\/mcp|modelcontextprotocol\/)/u.test(name),
      );
    assert.ok(requested.includes("ttsc") && requested.includes("node:http"));
    assert.deepEqual([ofServer(), served], [[], []]);
    command.launchGraph(["--cwd", cwd], supplied.host);
    assert.deepEqual(ofServer(), [server]);
    assert.equal(served.length, 1);
    assert.equal(served[0]![1], supplied.host);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

/**
 * Evaluate modules of the graph's source with a `require` of this case, which
 * records every request and answers the server's module itself.
 *
 * The unit loader compiles them as it does for every case. They are evaluated
 * again because another case of this worker may have loaded the server.
 */
function evaluateGraph(
  server: string,
  startServer: (...given: unknown[]) => Promise<void>,
) {
  const compile = createRequire(import.meta.url).extensions[
    ".ts"
  ] as unknown as (
    module: { _compile(source: string): void },
    file: string,
  ) => void;
  const requested: string[] = [];
  const modules = new Map<string, { exports: unknown }>([
    [server, { exports: { startServer } }],
  ]);
  const load = (file: string): unknown => {
    const known = modules.get(file);
    if (known !== undefined) return known.exports;
    const module: { exports: unknown } = { exports: {} };
    modules.set(file, module);
    const native = createRequire(file);
    const require = (specifier: string): unknown => {
      const target = specifier.startsWith(".")
        ? native.resolve(specifier)
        : specifier;
      requested.push(target);
      return target.endsWith(".ts") ? load(target) : native(target);
    };
    compile(
      {
        _compile: (source) =>
          vm.compileFunction(
            source,
            ["exports", "require", "module", "__filename", "__dirname"],
            { filename: file },
          )(module.exports, require, module, file, path.dirname(file)),
      },
      file,
    );
    return module.exports;
  };
  return { load, requested };
}
