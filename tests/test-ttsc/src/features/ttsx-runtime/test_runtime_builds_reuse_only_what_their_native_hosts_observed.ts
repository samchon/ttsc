import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { BuildEdges } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildEdges";
import { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import type { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import type { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies that a runtime build with plugins is reused exactly while everything
 * its native hosts said they read stands, and never when they did not say it.
 *
 * Only the host's report tells what a rule or a transform reads, so a missed
 * input or a believed broken report serves output that the current rules refuse
 * (samchon/ttsc#2350).
 *
 * 1. Build with a check host and a transform host, then again: nothing starts.
 * 2. Change each kind of input alone, including a compiler question only
 *    the checker asked (#3290).
 * 3. Fail the check, and require no compile, no stored result and its state in the
 *    next check.
 * 4. Withhold or break each part of a report, and require every later run to build
 *    without another compiler process (samchon/ttsc#2858), or an error where
 *    the check host broke its protocol.
 *
 * @evidence contracts/testing.md#behavioral-verification The production build finds, proves, runs, stores and restores over real files; the two hosts and the plugin load alone are answered.
 * @evidence contracts/testing.md#independent-expectations The authored output names the source, the rule and the variable it was built from, so a stale build shows as another text and a needless one as a started host.
 * @evidence contracts/testing.md#distinguishing-cases Separate paths and different predicates at one path distinguish the two compiler records. Empty keys, malformed refusals and a legacy witness the other host appears to cover prevent hits until repair. Changes to a variable, a rule, a descriptor and a source exercise independent proofs. Failed checks and incomplete or conflicting reports must cost reuse.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or Node starts.
 */
export function test_runtime_builds_reuse_only_what_their_native_hosts_observed(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-native-inputs-"),
  );
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
  TestProject.writeFiles(root, {
    "package.json": '{"name":"app"}',
    "tsconfig.json":
      '{"compilerOptions":{"target":"es2022"},"include":["src"]}',
    "src/main.ts": "export const main = 0;\n",
    "rules.json": "first",
    "descriptor.cjs": "one",
    "node_modules/hosts/lint": "a check host",
    "node_modules/hosts/compile": "a transform host",
    "node_modules/hosts/node": "a Node executable",
  });
  // A built host is executable. ttsc would otherwise make it so at its first
  // start, and the mode is part of the identity its build is stored under.
  for (const host of ["lint", "compile", "node"])
    fs.chmodSync(at(`node_modules/hosts/${host}`), 0o755);
  const sha = (text: string): string =>
    crypto.createHash("sha256").update(text).digest("hex");
  const text = (name: string): string => fs.readFileSync(at(name), "utf8");
  const witnesses = (name: string) => ({
    hostInputs: [at(name)],
    hostInputHashes: { [at(name)]: sha(text(name)) },
    hostInputRealpaths: { [at(name)]: fs.realpathSync.native(at(name)) },
  });
  const plugins: ITtscLoadedNativePlugin[] = [
    {
      binary: at("node_modules/hosts/lint"),
      capabilities: {
        checkIncrementalState: true,
        checkObservations: true,
        environmentInputs: true,
      },
      config: { transform: "lint" },
      kind: "executable",
      name: "lint",
      source: "lint",
      stage: "check",
    },
    {
      binary: at("node_modules/hosts/compile"),
      capabilities: {
        emitObservations: true,
        emitProvenance: true,
        environmentInputs: true,
      },
      config: { transform: "compile" },
      kind: "executable",
      name: "compile",
      source: "compile",
      stage: "transform",
    },
  ];
  const flagOf = (command: answerCommands.ICommand, name: string) =>
    command.args
      .find((arg) => arg.startsWith(`--${name}=`))
      ?.slice(name.length + 3);

  type Report = Record<string, unknown>;
  interface IVariant {
    /** Replaces the plugins the project loads. */
    plugins?: ITtscLoadedNativePlugin[];

    /** Changes what the plugin load says it read. */
    loaded?: Report;

    /** Changes what the check host reports; a string is written as it is. */
    lint?: (report: Report) => Report | string | undefined;
    compile?: (report: Report) => Report | string | undefined;

    /** How the check host ends. */
    ends?: answerCommands.IReply;
  }
  let sequence = 0;
  const run = (env: NodeJS.ProcessEnv = {}, variant: IVariant = {}) => {
    const started: string[] = [];
    let state: string | undefined;
    const loaded = variant.plugins ?? plugins;
    const edges: BuildEdges = {
      plugins: function* () {
        return {
          ...witnesses("descriptor.cjs"),
          deferredHostInputs: [],
          descriptorReadsDeclared: true,
          discoveryInputsComplete: true,
          nativePlugins: loaded,
          pluginSources: {},
          ...variant.loaded,
        } as unknown as ReturnType<typeof loadProjectPlugins>;
      },
    };
    const answer = (
      command: answerCommands.ICommand,
    ): answerCommands.IReply => {
      if (command.args[0] === "-e")
        return {
          stdout: JSON.stringify({
            bun: false,
            executable: command.binary,
            registerHooks: true,
          }),
        };
      const host = path.basename(command.binary);
      started.push(`${host} ${command.args[0]}`);
      assert.equal(command.cwd, root);
      const source = text("src/main.ts");
      // Both hosts load the Program, and say so in one form.
      const observed = {
        [at("src/main.ts")]: {
          fileExists: true,
          readFile: { hash: sha(source), ok: true },
        },
      };
      const report: Report = {
        ...(host === "lint"
          ? witnesses("rules.json")
          : { hostInputs: [], hostInputHashes: {}, hostInputRealpaths: {} }),
        compilerObservations: observed,
        compilerObservationsComplete: true,
        environmentInputs:
          host === "lint" ? { RULE_MODE: command.env.RULE_MODE ?? null } : {},
        graph: { configs: [at("tsconfig.json")], inputObservations: observed },
      };
      const place = (
        flag: string,
        change: IVariant["lint"] = (same) => same,
      ): void => {
        const file = flagOf(command, flag);
        const value = change(report);
        if (file !== undefined && value !== undefined)
          fs.writeFileSync(
            file,
            typeof value === "string" ? value : JSON.stringify(value),
          );
      };
      if (host === "lint") {
        const directory = flagOf(command, "check-incremental-dir");
        if (directory !== undefined) {
          const file = path.join(directory, "lint-state.json");
          state = fs.existsSync(file)
            ? fs.readFileSync(file, "utf8")
            : undefined;
          fs.writeFileSync(file, `linted ${source}`);
        }
        place("check-observations-json", variant.lint);
        return variant.ends ?? {};
      }
      const output = path.join(flagOf(command, "outDir")!, "main.js");
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.writeFileSync(output, built(command.env.RULE_MODE));
      fs.writeFileSync(
        flagOf(command, "emit-provenance-json")!,
        JSON.stringify({ [output]: [at("src/main.ts")] }),
      );
      place("emit-observations-json", variant.compile);
      return {};
    };
    const runDir = at(`node_modules/runs/${++sequence}`);
    const emitDir = path.join(runDir, "emit");
    fs.mkdirSync(emitDir, { recursive: true });
    compiler.settle();
    const result = compiler.run(
      () =>
        runBuild({
          binary: compiler.binary,
          cacheDir: at("node_modules/store/plugins"),
          cwd: root,
          edges,
          emit: true,
          env: { TTSC_NODE_BINARY: at("node_modules/hosts/node"), ...env },
          forceEmitProvenance: true,
          isolateOutputsTo: emitDir,
          outDir: emitDir,
          plugins: loaded.map(({ config }) => config),
          quiet: true,
          runtimeBuildRunDir: runDir,
          runtimeCacheDir: at("node_modules/store/runtime"),
          tsconfig: at("tsconfig.json"),
        }),
      answer,
    );
    const output = path.join(emitDir, "main.js");
    if (result.status === 0) {
      assert.equal(fs.readFileSync(output, "utf8"), built(env.RULE_MODE));
      assert.deepEqual(result.emittedSources, {
        [output]: [at("src/main.ts")],
      });
    }
    // Of a run, nothing but its outputs stays.
    assert.deepEqual(fs.readdirSync(runDir), ["emit"]);
    return { result, started, state };
  };
  /** The output of a build over the inputs as they are now. */
  const built = (mode: string | undefined): string =>
    JSON.stringify([
      text("src/main.ts"),
      text("rules.json"),
      text("descriptor.cjs"),
      mode ?? null,
    ]);
  const both = ["lint check", "compile build"];
  let generation = 0;
  const edit = (): string => {
    const source = `export const main = ${++generation};\n`;
    fs.writeFileSync(at("src/main.ts"), source);
    return source;
  };

  // 1 and 2. Each input the hosts read, and one they did not.
  let last = text("src/main.ts");
  for (const [name, change, env, started] of [
    ["the first run", () => {}, {}, both],
    ["an unchanged run", () => {}, {}, []],
    ["a variable no host read", () => {}, { OTHER: "1" }, []],
    ["a variable the check read", () => {}, { RULE_MODE: "strict" }, both],
    ["the same value again", () => {}, { RULE_MODE: "strict" }, []],
    ["the variable unset again", () => {}, {}, []],
    ["the rule file", () => write("rules.json", "second"), {}, both],
    ["the descriptor", () => write("descriptor.cjs", "two"), {}, both],
    ["the source", edit, {}, both],
    ["a file nobody read", () => write("notes.txt", "note"), {}, []],
  ] as [string, () => unknown, NodeJS.ProcessEnv, string[]][]) {
    change();
    const ran = run(env);
    assert.equal(ran.result.status, 0, `${name}: ${ran.result.stderr}`);
    assert.deepEqual(ran.started, started, name);
    // Another value of a read variable names another build.
    if (/^the (rule file|descriptor|source)$/.test(name))
      assert.equal(ran.state, `linted ${last}`, `${name}: state is carried`);
    last = text("src/main.ts");
  }
  assert.deepEqual(compiler.taken(), [], "the hosts replace the compiler");

  // 3. A check that refuses the project, or was stopped in it.
  for (const [name, ends, status] of [
    ["a finding", { status: 2, stderr: "refused\n" }, 2],
    ["a killed host", { signal: "SIGKILL" }, 1],
  ] as [string, answerCommands.IReply, number][]) {
    last = edit();
    for (const attempt of [1, 2]) {
      const { result, started, state } = run({}, { ends });
      assert.equal(result.status, status, `${name} ${attempt}`);
      assert.deepEqual(started, ["lint check"], `${name} ${attempt}`);
      if (status !== 2) continue;
      assert.match(result.stderr, /refused/);
      if (attempt === 2) assert.equal(state, `linted ${last}`, name);
    }
    const repaired = run();
    assert.deepEqual(repaired.started, both, `${name}: nothing was stored`);
    assert.deepEqual(run().started, [], name);
  }

  // 4. Reports that prove nothing cost the reuse, not the build.
  const without =
    (...names: string[]) =>
    (report: Report): Report =>
      Object.fromEntries(
        Object.entries(report).filter(([name]) => !names.includes(name)),
      );
  const withValue =
    (value: Report) =>
    (report: Report): Report => ({ ...report, ...value });
  // A check host can ask a resolution question that emit skips. In the
  // second case both compilers ask about that path, but only the checker
  // distinguishes a file from absence. The graph uses relative keys.
  const candidate = at("candidate.ts");
  for (const shared of [false, true]) {
    edit();
    const phases: IVariant = {
      lint: (report) => {
        const answer = { fileExists: fs.existsSync(candidate) };
        return {
          ...report,
          compilerObservations: {
            ...(report.compilerObservations as Report),
            [candidate]: answer,
          },
          graph: {
            configs: [at("tsconfig.json")],
            inputObservations: { "candidate.ts": answer },
          },
        };
      },
      compile: (report) =>
        shared
          ? {
              ...report,
              compilerObservations: {
                ...(report.compilerObservations as Report),
                [candidate]: { directoryExists: false },
              },
            }
          : report,
    };
    assert.deepEqual(run({}, phases).started, both);
    assert.deepEqual(run({}, phases).started, [], "unchanged check input");
    write("candidate.ts", "export {};");
    assert.deepEqual(
      run({}, phases).started,
      both,
      "check-only compiler input did not invalidate the emit",
    );
    assert.deepEqual(run({}, phases).started, [], "unchanged added input");
    fs.unlinkSync(candidate);
    assert.deepEqual(run({}, phases).started, both, "removed check input");
  }
  // A complete report must name every path, including the ones only one
  // phase observed. A valid neighbor cannot stand for a lost entry (#3297).
  for (const phase of ["lint", "compile"] as const) {
    edit();
    const malformed: IVariant = {
      [phase]: (report: Report) => ({
        ...report,
        compilerObservations: {
          ...(report.compilerObservations as Report),
          "": { fileExists: false },
        },
      }),
    };
    assert.deepEqual(run({}, malformed).started, both, phase);
    assert.deepEqual(
      run().started,
      both,
      "an empty compiler path admitted a runtime hit",
    );
    assert.deepEqual(run().started, [], phase);
  }
  // A valid neighboring predicate or the other host's answer must not
  // replace lost evidence from this phase (#3305).
  const source = at("src/main.ts");
  const current = sha(edit());
  for (const phase of ["lint", "compile"] as const) {
    for (const changes of [
      { inputProofFailures: { "": "unobserved" } },
      { inputProofFailures: { [source]: "NOT SAFE" } },
      {
        inputObservations: [],
        inputHashes: { [source]: current },
      },
      {
        inputObservations: undefined,
        inputHashes: { [source]: sha("older") },
        inputRealpaths: { [source]: source },
      },
    ]) {
      const attempt = run(
        {},
        {
          [phase]: (report: Report) => ({
            ...report,
            graph: { ...(report.graph as Report), ...changes },
          }),
        },
      );
      assert.equal(attempt.result.status, 0, phase);
      assert.deepEqual(
        attempt.started,
        both,
        "a lost graph proof allowed a hit",
      );
    }
  }
  assert.deepEqual(run().started, both, "a lost graph proof allowed a hit");
  assert.deepEqual(run().started, [], "a repaired graph permits reuse");
  const older = {
    [at("src/main.ts")]: { readFile: { hash: sha("older"), ok: true } },
  };
  const unproved: Record<string, IVariant> = {
    "a check that calls itself incomplete": {
      lint: withValue({ observationsComplete: false }),
    },
    "a check without a graph": { lint: without("graph") },
    "a check without compiler observations": {
      lint: without("compilerObservationsComplete"),
    },
    "a check with a conflicting compiler answer": {
      lint: withValue({ compilerObservations: older }),
    },
    "a check with a graph predicate outside its compiler proof": {
      lint: withValue({
        graph: {
          configs: [at("tsconfig.json")],
          inputObservations: { "candidate.ts": { fileExists: false } },
        },
      }),
    },
    "a check with only a legacy witness for another path": {
      lint: withValue({
        graph: {
          configs: [at("tsconfig.json")],
          inputHashes: { "candidate.ts": null },
          inputRealpaths: { "candidate.ts": null },
        },
      }),
    },
    "a check of an older source": {
      lint: withValue({
        graph: {
          configs: [],
          edges: {},
          globals: [at("a.d.ts")],
          inputObservations: older,
        },
      }),
    },
    "a check of an older rule": {
      lint: withValue({
        hostInputHashes: { [at("rules.json")]: sha("older") },
      }),
    },
    "a rule without a witness": { lint: withValue({ hostInputHashes: {} }) },
    "hosts that read two values of one variable": {
      compile: withValue({ environmentInputs: { RULE_MODE: "other" } }),
    },
    "a transform that calls itself incomplete": {
      compile: withValue({ observationsComplete: false }),
    },
    "a transform without the compiler's questions": {
      compile: without("compilerObservations"),
    },
    "a transform that does not vouch for them": {
      compile: without("compilerObservationsComplete"),
    },
    "a transform of an older source": {
      compile: withValue({ compilerObservations: older }),
    },
    "a transform without a report": { compile: () => undefined },
    "a transform with a cut-off report": { compile: () => '{"hostInputs":[' },
    "a check host that cannot report": {
      plugins: plugins.map((plugin) =>
        plugin.stage === "check"
          ? {
              ...plugin,
              capabilities: {
                ...plugin.capabilities,
                checkObservations: undefined,
              },
            }
          : plugin,
      ),
    },
    "a transform host that cannot report": {
      plugins: plugins.map((plugin) =>
        plugin.stage === "transform"
          ? {
              ...plugin,
              capabilities: {
                ...plugin.capabilities,
                emitObservations: undefined,
              },
            }
          : plugin,
      ),
    },
    // Such a request has no name, and nothing asks the compiler for another.
    "a descriptor that moved after its load": {
      loaded: { hostInputHashes: { [at("descriptor.cjs")]: sha("older") } },
    },
  };
  // The inputs stay as they are, so a build kept from one row serves the next.
  // Other plugins can name another build, so those rows follow themselves.
  const rows = Object.entries(unproved);
  assert.equal(rows.length, 19);
  edit();
  // The failed checks above asked the compiler for its own diagnostics.
  compiler.taken();
  let before = "the edit";
  for (const [name, variant] of [
    ...rows.flatMap((row) =>
      row[1].plugins === undefined ? [row] : [row, row],
    ),
    rows[0]!,
  ]) {
    const { result, started } = run({}, variant);
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    assert.deepEqual(started, both, `${name}, after ${before}`);
    assert.deepEqual(compiler.taken(), [], `${name}: no compiler starts`);
    before = name;
  }

  // A check host that passed must have written its report.
  for (const [report, message] of [
    [undefined, /check observation metadata is unavailable/],
    ['{"hostInputs":[', /invalid check observation metadata/],
    ['{"hostInputs":["rules.json"]}', /invalid check observation metadata/],
    ['{"hostInputs":[]}', /invalid check observation metadata/],
  ] as const) {
    edit();
    assert.throws(() => run({}, { lint: () => report }), message);
  }
  assert.deepEqual(run().started, both);
  assert.deepEqual(run().started, [], "the store still serves a proven build");

  function write(name: string, value: string): void {
    fs.writeFileSync(at(name), value);
  }
}
