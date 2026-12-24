import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { buildSingleRootInMemory } from "../../../../../packages/ttsc/src/launcher/internal/buildSingleRootInMemory";
import { buildSingleRootProject } from "../../../../../packages/ttsc/src/launcher/internal/buildSingleRootProject";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies the build of a file outside its project's file set through
 * TypeScript 7.1's own API: what it asks, what it writes, when it fails and
 * when it leaves the build to the command line.
 *
 * Only a run with a real 7.1 compiler reached this route, so a lost option, an
 * output written into the user's tree or a session left open showed on no unit
 * run (samchon/ttsc#2350).
 *
 * 1. Build a checked script and read the session's requests, the outputs and their
 *    recorded sources.
 * 2. Report each group of diagnostics, in both lanes.
 * 3. Offer every input this route cannot carry.
 *
 * @evidence contracts/testing.md#behavioral-verification The production route resolves the installed compiler, loads its published API, translates the arguments and writes the outputs; only the API's answers are authored.
 * @evidence contracts/testing.md#independent-expectations The config, the written files, the order of the diagnostic groups and the messages are written out.
 * @evidence contracts/testing.md#distinguishing-cases Checked and emit-only lanes, five diagnostic groups, outputs inside and outside the private directory, sources that are known, unnamed and gone, and each refused input are separate.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project whose authored API runs in this process; every session is proven closed.
 */
export function test_single_root_in_memory_build_writes_reports_or_leaves_the_command_line(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-memory-"));
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const write = (name: string, text: string): string => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
    return at(name);
  };
  write(
    "node_modules/typescript/package.json",
    JSON.stringify({
      name: "typescript",
      version: AuthoredCompiler.VERSION,
      exports: { "./package.json": "./package.json", "./sync": "./sync.cjs" },
    }),
  );
  const api = createRequire(import.meta.url)(
    write("node_modules/typescript/sync.cjs", SYNC_API),
  ) as { answer: IAnswer; sessions: ISession[] };
  write("package.json", '{"name":"app"}');
  const tsconfig = write(
    "tsconfig.json",
    '{"compilerOptions":{"outDir":"lib","composite":true},"include":["src"]}',
  );
  write("src/index.ts", "export const index = 1;\n");
  const source = write("scripts/tool.ts", "export const tool = 1;\n");
  const volumeRoot = path.parse(root).root;
  const emitDir = at("run/emit");
  const output = path.join(emitDir, path.relative(volumeRoot, source));
  const script = output.replace(/\.ts$/, ".js");

  const props = {
    source,
    tsconfig,
    projectRoot: root,
    key: "run-1",
    emitDir,
    checked: true,
    role: "entry" as const,
  };
  /** One build with these answers, and the session it opened. */
  const build = (
    answer: IAnswer,
    change: Partial<Parameters<typeof buildSingleRootInMemory>[0]> = {},
  ) => {
    api.answer = answer;
    api.sessions.length = 0;
    fs.rmSync(emitDir, { force: true, recursive: true });
    const outcome: {
      built?: ReturnType<typeof buildSingleRootInMemory>;
      error?: string;
    } = {};
    try {
      outcome.built = compiler.run(() =>
        buildSingleRootInMemory({
          ...props,
          options: {},
          volumeRoot,
          ...change,
        }),
      );
    } catch (error) {
      outcome.error = (error as Error).message;
    }
    for (const session of api.sessions)
      assert.equal(session.closed, 1, "every session is closed once");
    return { ...outcome, sessions: [...api.sessions] };
  };
  const emitted: IAnswer = {
    outputs: [[script, "exports.tool = 1;\n", source]],
  };

  // 1. The caller of both routes takes this one, and nothing else is started.
  const outside = at("lib/tool.js");
  // Two dots begin a name here and leave no directory (samchon/ttsc#2708).
  const unnamed = path.join(emitDir, "..shared", "unnamed.mjs");
  const gone = path.join(emitDir, "gone.cjs");
  api.answer = {
    outputs: [
      ...emitted.outputs!,
      [`${script}.map`, "{}", source],
      [outside, "outside", source],
      [unnamed, "unnamed"],
      [gone, "gone", at("scripts/gone.cts")],
    ],
  };
  compiler.taken();
  const before = fs.readdirSync(root).sort();
  const built = compiler.run(() =>
    buildSingleRootProject({
      ...props,
      options: { passthrough: ["--strict", "--target", "ES2022"] },
    }),
  );
  assert.deepEqual(compiler.taken(), [], "no command line runs");
  assert.deepEqual(
    fs.readdirSync(root).sort(),
    [...before, "run"].sort(),
    "the project keeps its own files only",
  );
  assert.equal(built.rootDir, volumeRoot);
  assert.equal(built.project.path, tsconfig);
  assert.deepEqual(
    { ...built.emittedSources },
    { [script]: [source], [unnamed]: [], [gone]: [] },
  );
  assert.deepEqual(Object.keys(built.emittedSourceProofFailures!).sort(), [
    unnamed,
    gone,
  ]);
  assert.match(
    built.emittedSourceProofFailures![unnamed]!,
    /reported no source/,
  );
  assert.match(built.emittedSourceProofFailures![gone]!, /no longer resolves/);
  assert.equal(fs.readFileSync(script, "utf8"), "exports.tool = 1;\n");
  assert.equal(fs.readFileSync(`${script}.map`, "utf8"), "{}");
  assert.equal(fs.existsSync(outside), false);

  const [session] = api.sessions as [ISession];
  assert.equal(api.sessions.length, 1);
  assert.equal(session.closed, 1);
  assert.deepEqual(session.options, {
    cwd: root,
    tsserverPath: compiler.binary,
  });
  const flags = AuthoredCompiler.parse(session.args);
  assert.equal(flags.has("-p"), false);
  assert.equal(flags.get("--outDir"), emitDir);
  const config = at(".ttsx-entry.run-1.tsconfig.json");
  assert.deepEqual(session.params.openProjects, [config]);
  assert.equal(session.opened, config);
  assert.equal(session.params.fileSystem.kind, "layer");
  assert.deepEqual(Object.keys(session.params.fileSystem.files), [config]);
  const overlay = JSON.parse(session.params.fileSystem.files[config]!) as {
    compilerOptions: Record<string, unknown>;
  };
  const slashed = (file: string): string => file.replaceAll(path.sep, "/");
  assert.deepEqual(
    { ...overlay, compilerOptions: undefined },
    {
      compilerOptions: undefined,
      exclude: [],
      extends: slashed(tsconfig),
      files: [slashed(source)],
      include: [],
    },
  );
  // The command line's own options win over the ones the project declares.
  const { compilerOptions } = overlay;
  assert.deepEqual(
    [
      "composite",
      "declaration",
      "noEmitOnError",
      "outDir",
      "rootDir",
      "strict",
      "target",
    ].map((name) => compilerOptions[name]),
    [false, false, true, emitDir, slashed(volumeRoot), true, "es2022"],
  );
  const forwarded = build(emitted, {
    options: { passthrough: ["--rootDir", root] },
  });
  assert.equal(
    forwarded.built?.rootDir,
    root,
    "a root the command line names is the one of the layout",
  );
  const [text] = Object.values(
    forwarded.sessions[0]!.params.fileSystem.files,
  ) as [string];
  assert.equal(
    (JSON.parse(text) as typeof overlay).compilerOptions.rootDir,
    root,
    "the compiler is given that root",
  );
  assert.equal(
    build(emitted, { options: { env: {} } }).built?.emittedSourceProofFailures,
    undefined,
  );

  // 2. A later group is asked only while the earlier ones found nothing.
  for (const [answer, reported] of [
    [{ config: 1, syntax: 2, program: 3, global: 4, semantic: 5 }, "TS1 TS2"],
    [{ config: 1, program: 3, global: 4, semantic: 5 }, "TS1 TS3 TS4"],
    [{ global: 4, semantic: 5 }, "TS4"],
    [{ config: 1, semantic: 5 }, "TS1 TS5"],
    [{ semantic: 5, found: 6 }, "TS5 TS6"],
    [{ found: 6 }, "TS6"],
    [{ emit: 7 }, "TS7"],
  ] as const) {
    const checked = build({ ...answer, ...emitted });
    assert.equal(
      checked.error,
      `ttsx: entry check failed for ${source}\n${reported}`,
    );
    assert.equal(fs.existsSync(script), false, "nothing is written");

    // An installed package's file runs as long as it has any JavaScript.
    const lenient = build({ ...answer, ...emitted }, { checked: false });
    assert.equal(lenient.error, undefined);
    assert.deepEqual(Object.keys(lenient.built!.emittedSources), [script]);
    const silent = build(
      { ...answer, outputs: [[`${script}.map`, "{}", source]] },
      { checked: false, role: "root" },
    );
    assert.equal(
      silent.error,
      [
        `ttsx: root build produced no output for ${source}`,
        ...("emit" in answer ? [] : [reported]),
      ].join("\n"),
    );
  }
  const [unchecked] = build(emitted, { checked: false }).sessions;
  assert.equal(
    (
      JSON.parse(Object.values(unchecked!.params.fileSystem.files)[0]!) as {
        compilerOptions: { noEmitOnError?: boolean };
      }
    ).compilerOptions.noEmitOnError,
    false,
  );
  assert.equal(
    build({ ...emitted, unopened: true }).error,
    `ttsx: TypeScript did not open the entry project for ${source}`,
  );

  // 3. What a config in memory cannot carry stays on the command line.
  const custom = write("custom/tsc", "another compiler\n");
  write("options.rsp", "--strict\n");
  for (const [name, options, sessions] of [
    ["a response file", { passthrough: ["@options.rsp"] }, 0],
    ["an environment", { env: { GOMAXPROCS: "1" } }, 0],
    ["a custom compiler", { binary: custom }, 0],
    ["a missing compiler", { binary: at("absent") }, 0],
    ["a native plugin", { plugins: [{ transform: "./plugin.cjs" }] }, 0],
    ["a terminal flag", { passthrough: ["--init"] }, 0],
    [
      "a trace the compiler writes",
      { passthrough: ["--generateTrace", "t"] },
      0,
    ],
    ["an argument the compiler refuses", { passthrough: ["--strict"] }, 1],
  ] as const) {
    const refused = build(
      { ...emitted, ...(sessions === 1 ? { argument: 5023 } : {}) },
      { options: options as never },
    );
    assert.deepEqual(
      [refused.built, refused.error, refused.sessions.length],
      [undefined, undefined, sessions],
      name,
    );
    assert.equal(fs.existsSync(emitDir), false, name);
  }
}

/** What the authored API answers; each number is the code of a diagnostic. */
interface IAnswer {
  /** Refused by the command-line parser. */
  argument?: number;
  config?: number;
  syntax?: number;
  program?: number;
  global?: number;
  semantic?: number;
  /** A global diagnostic that only checking finds. */
  found?: number;
  emit?: number;
  unopened?: boolean;
  outputs?: [file: string, text: string, source?: string][];
}

/** What a session was asked. */
interface ISession {
  args: string[];
  closed: number;
  opened: string;
  options: { cwd: string; tsserverPath: string };
  params: {
    fileSystem: { files: Record<string, string>; kind: string };
    openProjects: string[];
  };
}

/** `typescript/sync` with the members and shapes TypeScript 7.1 publishes. */
const SYNC_API = `
const list = (code) => (code === undefined ? [] : [{ code }]);
exports.answer = {};
exports.sessions = [];
exports.API = class API {
  constructor(options) {
    this.options = options;
    this.closed = 0;
    exports.sessions.push(this);
  }
  parseCommandLine(args) {
    this.args = args;
    return { errors: list(exports.answer.argument) };
  }
  createSnapshot(params) {
    this.params = params;
    return {
      getConfiguredProject: (name) => {
        this.opened = name;
        return exports.answer.unopened ? undefined : { id: name };
      },
      getProgram: (id) => (id === this.opened ? new exports.Program() : undefined),
    };
  }
  close() {
    this.closed++;
  }
};
exports.Program = class Program {
  getConfigFileParsingDiagnostics() { return list(exports.answer.config); }
  getSyntacticDiagnostics() { return list(exports.answer.syntax); }
  getProgramDiagnostics() { return list(exports.answer.program); }
  getGlobalDiagnostics() {
    return list(this.checked ? exports.answer.found : exports.answer.global);
  }
  getSemanticDiagnostics() {
    this.checked = true;
    return list(exports.answer.semantic);
  }
  emitToString() {
    return {
      emitSkipped: false,
      diagnostics: list(exports.answer.emit),
      outputFiles: new Map(
        (exports.answer.outputs ?? []).map(([file, text, sourceFileName]) => [
          file,
          { text, sourceFileName },
        ]),
      ),
    };
  }
};
exports.formatDiagnostics = (diagnostics) =>
  diagnostics.map(({ code }) => "TS" + code).join(" ");
`;
