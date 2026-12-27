import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import type { LSPLaunchEdges } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/LSPLaunchEdges";
import { runTtscserver } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/runTtscserver";
import { TestProject } from "../../../../utils/src/TestProject";

type Answer = Partial<SpawnSyncReturns<string | Buffer>>;

/** What one launch is answered with; an absent member is the healthy answer. */
type Answers = {
  /** An edit made while the first compiler is being selected. */
  beforeCompiler?: () => void;
  binary?: string | null;
  env?: NodeJS.ProcessEnv;
  /** What the native host makes of the arguments; a string is printed as is. */
  launch?: Record<string, unknown> | string;
  /** Host inputs of the load at this ordinal, with a digest that never holds. */
  moved?: (load: number) => boolean;
  /** The name the plugins carry in the load at this ordinal. */
  named?: (load: number) => string;
  /** Whether the load reports the config as an input it holds no digest of. */
  observed?: boolean;
  plugins?: readonly Record<string, unknown>[];
  /** The end of the options query. */
  query?: Answer;
  /** The end of the session, or what starting it throws. */
  session?: Answer | Error;
  sidecar?: Answer;
};

/**
 * Verifies what a language-server launch asks of the native server, the plugin
 * sidecars and the project, and what it makes of every answer.
 *
 * 1. Without an installed server nothing starts and the reason is printed. Every
 *    invocation asks for its launch options with the caller's arguments, and
 *    `--stdio` is added unless it is there or the invocation is a banner. A
 *    failed, stopped, unstartable or malformed options query ends the launch
 *    with its own status and output, before any project is read.
 * 2. An invocation without a session runs with the caller's environment alone. A
 *    session gets the private manifest, the selected programs and no channel
 *    left over from an outer launch. The end of the session is the end of the
 *    launch, and the manifest is removed whatever that end is.
 * 3. Each distinct sidecar is asked once for its project inputs, as a batch. A
 *    sidecar that fails, stops or answers something else ends the launch.
 * 4. A selection that moves once is confirmed; one that never settles is refused
 *    after three attempts. A project without a config starts without plugins,
 *    unless the caller named it. Repair an invalid config during startup and
 *    check that its plugins load.
 *
 * @evidence contracts/testing.md#behavioral-verification The real launcher runs over a real project; its requests, printed text, exit status and manifest file are observed.
 * @evidence contracts/testing.md#independent-expectations Requests, environments and statuses are written out here from the launch contract and the POSIX signal numbers, not read from the launcher.
 * @evidence contracts/testing.md#distinguishing-cases Program answers cover success, refusal, signal, failed start and malformed payloads. Missing configs and stable marker bytes permit an empty selection. Repair during compiler selection requires a fresh project.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary project; every program is supplied, so no process starts.
 */
export function test_ttscserver_launch_follows_every_answer_of_its_programs(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttscserver-launch-"),
  );
  const project = path.join(root, "app");
  const bare = path.join(root, "bare");
  const config = path.join(project, "tsconfig.json");
  fs.mkdirSync(project);
  fs.mkdirSync(bare);
  fs.writeFileSync(config, "{}\n");
  const lsp = {
    binary: "lint-host",
    capabilities: { lsp: true, projectInputs: true },
    config: { transform: "lint" },
    kind: "executable",
    name: "lint",
    source: root,
    stage: "check",
  };
  const inputs = { files: ["rules.json"], globs: [], root: project };
  const options = {
    cwd: project,
    lsp: true,
    tsconfig: "",
    tsconfigExplicit: false,
    tsgo: "",
  };
  const outer = { KEPT: "1", TTSC_TTSX_BINARY: "own-ttsx" };

  const launch = (argv: readonly string[], answers: Answers = {}) => {
    const starts: { args: readonly string[]; options: object }[] = [];
    const asked: Parameters<LSPLaunchEdges["spawn"]>[] = [];
    const compilers: unknown[] = [];
    const printed = { stderr: "", stdout: "" };
    let loads = 0;
    let manifest: { file: string; value: Record<string, any> } | undefined;
    const ended = (answer: Answer): SpawnSyncReturns<string | Buffer> => ({
      output: [],
      pid: 1,
      signal: null,
      status: 0,
      stderr: "",
      stdout: "",
      ...answer,
    });
    const stream = (name: "stderr" | "stdout") => ({
      write: (text: string | Buffer) => (printed[name] += String(text)),
    });
    const edges: LSPLaunchEdges = {
      binary: () => (answers.binary === undefined ? "server" : answers.binary),
      env: answers.env ?? outer,
      helper: () => null,
      node: () => "node",
      plugins: (request) => {
        const load = ++loads;
        assert.deepEqual(
          { ...request },
          {
            binary: "",
            cwd: project,
            pluginConfigDir: answers.env?.TTSC_PLUGIN_CONFIG_DIR
              ? path.join(project, "plugin-config")
              : undefined,
            tsconfig: config,
          },
        );
        const moved = answers.moved?.(load) === true;
        return {
          deferredHostInputs: [],
          hostInputHashes: moved ? { [config]: "another state" } : {},
          hostInputRealpaths: {},
          hostInputs: moved || answers.observed ? [config] : [],
          identities: { root: "records" },
          nativePlugins: (answers.plugins ?? [lsp]).map((plugin) => ({
            ...plugin,
            ...(answers.named && { name: answers.named(load) }),
          })),
          pluginSources: {},
          project: readProjectConfig({ cwd: project }),
        } as unknown as ReturnType<LSPLaunchEdges["plugins"]>;
      },
      prepare: (binary) => assert.equal(binary, "server"),
      sourceHolds: () => assert.fail("no plugin has sources"),
      spawn: (...request) => {
        asked.push(request);
        return ended({ stdout: JSON.stringify(inputs), ...answers.sidecar });
      },
      start: (binary, args, given) => {
        assert.equal(binary, "server");
        starts.push({ args, options: { ...given } });
        if (starts.length === 1)
          return ended({
            stdout:
              typeof answers.launch === "string"
                ? answers.launch
                : JSON.stringify({ ...options, ...answers.launch }),
            ...answers.query,
          });
        if (args[0] === "--lsp-plugins-file")
          manifest = {
            file: args[1]!,
            value: JSON.parse(fs.readFileSync(args[1]!, "utf8")),
          };
        if (answers.session instanceof Error) throw answers.session;
        return ended(answers.session ?? {});
      },
      stderr: stream("stderr"),
      stdout: stream("stdout"),
      tsgo: (request) => {
        compilers.push(request?.cwd);
        if (compilers.length === 1) answers.beforeCompiler?.();
        return {
          binary: "tsgo",
          packageJson: "",
          packageRoot: "",
          version: "custom",
        };
      },
    };
    let thrown: unknown;
    let code: number | undefined;
    try {
      code = runTtscserver(argv, edges);
    } catch (error) {
      thrown = error;
    }
    if (manifest !== undefined)
      assert.equal(fs.existsSync(manifest.file), false, "manifest removed");
    return {
      asked,
      code,
      compilers,
      loads,
      manifest: manifest?.value,
      starts,
      thrown,
      ...printed,
    };
  };
  const environment = (options: object): Record<string, unknown> => ({
    ...(options as { env: NodeJS.ProcessEnv }).env,
  });

  // 1. No installed server.
  const missing = launch(["--stdio"], { binary: null });
  assert.equal(missing.code, 1);
  assert.equal(missing.starts.length, 0);
  assert.match(
    missing.stderr,
    /^ttscserver: platform-specific binary not found \(@ttsc\/.*\)\.\nSet TTSCSERVER_BINARY .*\n$/,
  );

  // 1 and 2. The options query, and a run without a session.
  for (const [argv, sent] of [
    [[], []],
    [["--version"], ["--version"]],
    [["-v"], ["-v"]],
    [["version"], ["version"]],
    [["--help"], ["--help"]],
    [["-h"], ["-h"]],
    [["help"], ["help"]],
    [["--stdio"], ["--stdio"]],
    [
      ["--cwd", "a b", "--stdio"],
      ["--cwd", "a b", "--stdio"],
    ],
    [
      ["--cwd=x", "--version"],
      ["--stdio", "--cwd=x", "--version"],
    ],
  ] as const) {
    const run = launch(argv, { launch: { lsp: false } });
    assert.equal(run.code, 0);
    assert.deepEqual(run.starts, [
      {
        args: ["--ttsc-resolve-launch", ...sent],
        options: {
          encoding: "utf8",
          env: outer,
          maxBuffer: Infinity,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        },
      },
      {
        args: [...sent],
        options: { env: outer, stdio: "inherit", windowsHide: true },
      },
    ]);
    assert.equal(run.loads + run.compilers.length, 0, "no project is read");
  }

  // 1. Every other end of the query, and 2. of the session.
  const ends: [string, Answer, number, string][] = [
    ["refused", { status: 2 }, 2, ""],
    ["interrupted", { signal: "SIGINT", status: null }, 130, ""],
    ["killed", { signal: "SIGKILL", status: null }, 137, ""],
    ["terminated", { signal: "SIGTERM", status: null }, 143, ""],
    ["unknown signal", { signal: "SIGNEW" as never, status: null }, 1, ""],
    ["no status", { status: null }, 1, ""],
    [
      "not started",
      { error: new Error("spawn EACCES"), status: null },
      1,
      "ttscserver: spawn EACCES\n",
    ],
  ];
  for (const [name, end, code, message] of ends) {
    const refused = launch(["--stdio"], {
      query: { stderr: "why\n", stdout: Buffer.from("partial"), ...end },
    });
    assert.deepEqual(
      [refused.code, refused.stdout, refused.stderr, refused.starts.length],
      [code, "partial", "why\n" + message, 1],
      `query ${name}`,
    );
    const ended = launch(["--stdio"], { session: end });
    assert.deepEqual(
      [ended.code, ended.stdout, ended.stderr, ended.starts.length],
      [code, "", message, 2],
      `session ${name}`,
    );
    assert.ok(ended.manifest);
  }
  const failure = new Error("cannot start");
  assert.equal(launch(["--stdio"], { session: failure }).thrown, failure);
  for (const text of [
    "",
    "{",
    "null",
    "[]",
    ...Object.entries({
      cwd: 1,
      lsp: "true",
      tsconfig: null,
      tsconfigExplicit: 0,
      tsgo: undefined,
    }).map(([key, value]) => JSON.stringify({ ...options, [key]: value })),
  ]) {
    const run = launch(["--stdio"], { launch: text });
    assert.deepEqual([run.code, run.starts.length, run.loads], [1, 1, 0], text);
    assert.match(
      run.stderr,
      text === "" || text === "{"
        ? /^ttscserver: .*JSON.*\n$/
        : /^ttscserver: native host returned malformed launch options\n$/,
    );
  }

  // 2 and 3. A session with plugins, started from inside another launch.
  const inherited = {
    ...outer,
    TTSC_BATCH: "1",
    TTSC_LSP_PLUGINS_FILE: "outer.json",
    TTSC_LSP_PLUGINS_JSON: "[]",
    TTSC_NODE_BINARY: "outer-node",
    TTSC_PLUGIN_CONFIG_DIR: "plugin-config",
    TTSC_TSGO_BINARY: "outer-tsgo",
  };
  const contextual = {
    ...lsp,
    capabilities: {
      ...lsp.capabilities,
      projectContextArgs: true,
      projectDiagnostics: true,
    },
    name: "contextual",
  };
  const plugins = [
    lsp,
    { ...lsp, name: "second entry of the same host" },
    contextual,
    { ...lsp, capabilities: { lsp: true }, name: "without inputs" },
    { ...lsp, capabilities: { projectInputs: true }, name: "without server" },
  ];
  const full = launch(["--log=all"], { env: inherited, plugins });
  assert.deepEqual([full.code, full.stderr], [0, ""]);
  const selected = {
    KEPT: "1",
    TTSC_NATIVE_PLUGIN_RECORD_ROOT: "records",
    TTSC_NODE_BINARY: "node",
    TTSC_PLUGIN_CONFIG_DIR: path.join(project, "plugin-config"),
    TTSC_TSGO_BINARY: "tsgo",
    TTSC_TTSX_BINARY: "own-ttsx",
  };
  const session = full.starts[1]!;
  assert.deepEqual(
    [session.args[0], ...session.args.slice(2)],
    ["--lsp-plugins-file", "--stdio", "--log=all"],
  );
  assert.equal(
    path.relative(project, session.args[1]!).split(path.sep)[0],
    "..",
    "the manifest lies outside the project",
  );
  assert.deepEqual(environment(session.options), selected);
  assert.deepEqual(new Set(full.compilers), new Set([project]));
  const { initialProjectInputs, lspPlugins, projectContext, ...rest } =
    full.manifest!;
  assert.deepEqual(rest, {
    plugins: plugins.map(({ config, name, stage }) => ({
      config,
      name,
      stage,
    })),
  });
  const held = {
    ...inputs,
    reloadDirectoryDigests: {},
    reloadFileDigests: {},
  };
  assert.deepEqual(initialProjectInputs, {
    "lint-host\u00000": held,
    "lint-host\u00001": held,
  });
  assert.equal(projectContext.logicalProjectRoot, project);
  assert.equal(
    projectContext.pluginConfigOrigin,
    selected.TTSC_PLUGIN_CONFIG_DIR,
  );
  const listed = {
    binary: "lint-host",
    projectContextArgs: false,
    projectDiagnostics: false,
    projectInputs: true,
    stage: "check",
  };
  assert.deepEqual(lspPlugins, [
    { ...listed, initialProjectInputKey: "lint-host\u00000", name: "lint" },
    {
      ...listed,
      initialProjectInputKey: "lint-host\u00000",
      name: "second entry of the same host",
    },
    {
      ...listed,
      initialProjectInputKey: "lint-host\u00001",
      name: "contextual",
      projectContextArgs: true,
      projectDiagnostics: true,
    },
    { ...listed, name: "without inputs", projectInputs: false },
  ]);
  assert.equal(full.asked.length, 2 * full.loads, "one question per host");
  for (const [index, contexts] of [
    [0, 0],
    [1, 1],
  ] as const) {
    const [binary, args, given] = full.asked[index]!;
    assert.equal(binary, "lint-host");
    assert.deepEqual(args.slice(0, 4), [
      "project-inputs",
      "--tsconfig=" + config,
      "--plugins-json=" + JSON.stringify(rest.plugins),
      "--cwd=" + project,
    ]);
    assert.equal(args.length, 4 + contexts);
    if (contexts === 1) assert.match(args[4]!, /^--project-context-json=\{/);
    assert.deepEqual(environment(given), { ...selected, TTSC_BATCH: "1" });
    assert.equal(given.cwd, project);
    assert.ok(given.additionalProjectRoots?.includes(project));
  }

  // A session without anything to hand over takes no manifest, and finds the
  // packaged launcher when none is given.
  const plain = launch(["--stdio"], { env: { KEPT: "1" }, plugins: [] });
  assert.deepEqual(plain.starts[1]!.args, ["--stdio"]);
  assert.match(
    String(environment(plain.starts[1]!.options).TTSC_TTSX_BINARY),
    /[\\/]launcher[\\/]ttsx\.js$/,
  );
  assert.equal(plain.manifest, undefined);
  const watched = launch(["--stdio"], { observed: true, plugins: [] });
  assert.deepEqual(watched.manifest?.lspPlugins, []);
  assert.match(
    watched.manifest?.selectionInputs.descriptorFiles[project]["tsconfig.json"],
    /^[0-9a-f]{64}$/,
    "an input alone is handed over too",
  );

  // 3. Every other answer of a sidecar.
  const refusal = "ttscserver: lint project-inputs ";
  for (const [answer, message] of [
    [{ error: new Error("spawn ENOENT") }, "failed: spawn ENOENT"],
    [{ status: 3, stderr: " bad rule \n", stdout: "x" }, "failed: bad rule"],
    [{ status: 3, stdout: Buffer.from("bad file\n") }, "failed: bad file"],
    [{ status: 3, stdout: "" }, "failed"],
    [
      { signal: "SIGSEGV", status: null, stdout: "" },
      "failed: stopped by SIGSEGV",
    ],
    ...["", '{"files":['].map((stdout) => [{ stdout }, "returned invalid"]),
    ...[
      null,
      {},
      { ...inputs, root: 1 },
      { ...inputs, files: "a" },
      { ...inputs, files: [1] },
      { ...inputs, globs: undefined },
      { ...inputs, reloadFiles: [null] },
      { ...inputs, reloadDirectories: {} },
      { ...inputs, reloadDirectoryEntries: [1] },
    ].map((value) => [
      { stdout: JSON.stringify(value) },
      "returned a malformed snapshot",
    ]),
  ] as [Answer, string][]) {
    const run = launch(["--stdio"], { sidecar: answer });
    const label = JSON.stringify(answer);
    assert.deepEqual([run.code, run.starts.length], [1, 1], label);
    if (message === "returned invalid")
      assert.ok(run.stderr.startsWith(`${refusal}${message} JSON: `), label);
    else assert.equal(run.stderr, `${refusal}${message}\n`, label);
  }

  // 4. A selection that moves, once and without end.
  const settled = launch(["--stdio"], { moved: (load) => load === 1 });
  assert.deepEqual([settled.code, settled.loads], [0, 2]);
  const renamed = launch(["--stdio"], {
    moved: (load) => load === 1 || load === 3,
    named: (load) => (load === 1 ? "before" : "after"),
  });
  assert.deepEqual([renamed.code, renamed.loads], [0, 4]);
  assert.equal(renamed.manifest?.lspPlugins[0].name, "after");
  const restless = launch(["--stdio"], { moved: () => true });
  assert.deepEqual(
    [restless.code, restless.loads, restless.starts.length, restless.stderr],
    [
      1,
      6,
      1,
      "ttscserver: project plugin selection remained unstable across 3 bounded startup attempts\n",
    ],
  );

  // A project without a config.
  const configless = launch(["--stdio"], { launch: { cwd: bare } });
  assert.deepEqual([configless.code, configless.loads], [0, 0]);
  assert.deepEqual(configless.starts[1]!.args.slice(2), ["--stdio"]);
  assert.deepEqual(
    [configless.manifest?.plugins, configless.manifest?.lspPlugins],
    [[], []],
  );
  assert.deepEqual(configless.compilers, [bare]);
  const named = launch(["--stdio"], {
    launch: { cwd: bare, tsconfig: "absent.json", tsconfigExplicit: true },
  });
  assert.deepEqual([named.code, named.starts.length], [1, 1]);
  assert.match(named.stderr, /^ttscserver: (?!ttsc: ).*absent\.json/);

  fs.writeFileSync(config, "ttsc:host-input:directory\0");
  const broken = launch(["--stdio"]);
  assert.deepEqual([broken.code, broken.loads], [0, 0]);
  assert.deepEqual(broken.manifest?.lspPlugins, []);
  assert.ok(broken.manifest?.selectionInputs.descriptorFiles[project]);
  const repaired = launch(["--stdio"], {
    beforeCompiler: () => fs.writeFileSync(config, "{}\n"),
  });
  assert.equal(
    repaired.manifest?.lspPlugins[0]?.name,
    "lint",
    "ignored a repaired marker config",
  );
  assert.equal(repaired.code, 0);
}
