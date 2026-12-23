import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { TtsxNodeOptions } from "../../../../../packages/ttsc/src/internal/TtsxNodeOptions";
import { COMMONJS_PLUGIN_DESCRIPTOR_SHIM_SOURCE } from "../../../../../packages/ttsc/src/plugin/internal/load/COMMONJS_PLUGIN_DESCRIPTOR_SHIM_SOURCE";
import { PLUGIN_DESCRIPTOR_SHIM_SOURCE } from "../../../../../packages/ttsc/src/plugin/internal/load/PLUGIN_DESCRIPTOR_SHIM_SOURCE";
import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import type { answerCommands } from "../../internal/answerCommands";

type Evaluation = AuthoredDescriptorEvaluator.IEvaluation;
type Reply = answerCommands.IReply | void;

/**
 * Verifies what a plugin load asks a descriptor evaluator, what it makes of
 * every answer, and that it keeps an answer only while its inputs prove it.
 *
 * Node evaluates a descriptor first, and `ttsx` evaluates a TypeScript one Node
 * cannot load. Both start a runtime, so an unchanged project must start neither
 * (samchon/ttsc#2298), and an answer that lacks one proof must never be served
 * again. The evaluators are answered here; their programs have a case of their
 * own. The runtime of the host matters only to a load whose environment names
 * none (samchon/ttsc#2800).
 *
 * 1. Load a TypeScript descriptor and compare both requests: executable, program,
 *    directory, environment and streams.
 * 2. Answer with every failure and every unproven success of either evaluator;
 *    none is kept, each names its cause, and no scratch folder stays.
 * 3. Keep a proven answer, then move one thing it depends on at a time. Let a
 *    searched file and an unrelated one arrive during an evaluation.
 * 4. Load two descriptors and replace the runtime between their answers.
 *
 * @evidence contracts/testing.md#behavioral-verification The production loader runs whole, with its real recorder reading real files; each load ends at the declared source that does not exist, whose name comes from the answered descriptor.
 * @evidence contracts/testing.md#independent-expectations Requests are literals of the evaluator protocol. The number of evaluations per load follows from what each row withholds or edits.
 * @evidence contracts/testing.md#distinguishing-cases Spawn errors, signals, statuses, absent, malformed and foreign reports, contradicting, malformed and unstable records, an input edited meanwhile, a searched against an unrelated file that arrives meanwhile, printed output, an unexplained preload, a wrapper, Bun and an older Node, and edits of a descriptor, its import, its configuration, its environment and its context.
 * @evidence contracts/testing.md#execution-ownership A unit over one private project and cache; the launch owner of the task answers each command, so no process starts.
 */
export function test_descriptor_evaluations_are_asked_exactly_and_kept_only_while_proven(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-descriptor-evaluations-"),
  );
  TestProject.writeFiles(root, {
    "package.json": '{"private":true}',
    "tsconfig.json": '{"files":[]}',
    "plugin/tsconfig.json": "{}",
    "plugin/name.ts": 'export const name: string = "kept";\n',
    "plugin/index.ts": 'export { name } from "./name";\n',
    "plugin/index.cjs": "// descriptor\n",
    "tools/node": "authored node",
    "tools/editor": "authored editor",
    "tools/bun": "authored bun",
    "tools/old": "authored older node",
    "tools/wrapper": "authored wrapper",
  });
  const file = (name: string): string => path.join(root, ...name.split("/"));
  const cache = file("cache");
  const node = file("tools/node");
  const ttsx = file("tools/ttsx.js");
  const base = SidecarEnvironment.merge(process.env, {
    NODE_OPTIONS: undefined,
    TTSC_CACHE_DIR: undefined,
    TTSC_NODE_BINARY: node,
    TTSC_TTSX_BINARY: ttsx,
    [TtsxNodeOptions.RECORD]: undefined,
  });
  const described = { name: "kept", source: "./absent", hostInputHashes: {} };
  let typescript = false;
  const evaluator = new AuthoredDescriptorEvaluator(
    () => described,
    () =>
      typescript ? [file("plugin/name.ts"), file("plugin/tsconfig.json")] : [],
  );
  // Everything a request says that is gone once its load ended.
  const seen: { program: string; siblings: string[] }[] = [];
  const load = (
    descriptor: "index.cjs" | "index.ts",
    change: (evaluation: Evaluation) => Reply = () => undefined,
    env: NodeJS.ProcessEnv = {},
    options: Partial<Parameters<typeof loadProjectPlugins>[0]> = {},
  ) => {
    typescript = descriptor === "index.ts";
    evaluator.evaluations.length = 0;
    evaluator.printed = "";
    seen.length = 0;
    evaluator.reply = (evaluation) => {
      const config = evaluation.command.args.find((arg) =>
        arg.startsWith("--config="),
      );
      if (config !== undefined)
        assert.equal(
          fs.readFileSync(config.slice(9), "utf8"),
          "",
          "no preloads",
        );
      seen.push({
        program: fs.readFileSync(evaluation.command.args.at(-1)!, "utf8"),
        siblings: fs.readdirSync(path.dirname(evaluation.out)).sort(),
      });
      if (typescript && !evaluation.typed) {
        evaluation.report = AuthoredDescriptorEvaluator.failure(
          "Cannot find module './name'",
          true,
        );
        evaluation.rows = undefined;
        return { status: 1, stderr: "node cannot load it" };
      }
      return change(evaluation) as answerCommands.IReply | undefined;
    };
    let message = "";
    try {
      evaluator.run(() =>
        loadProjectPlugins({
          binary: "",
          cacheDir: cache,
          cwd: root,
          entries: [{ transform: `./plugin/${descriptor}` }],
          env: SidecarEnvironment.merge(base, env),
          print: evaluator.print,
          tsconfig: file("tsconfig.json"),
          ...options,
        }),
      );
    } catch (error) {
      message = (error as Error).message;
    }
    for (const { out } of evaluator.evaluations)
      assert.equal(fs.existsSync(path.dirname(out)), false, "scratch stays");
    return {
      count: evaluator.evaluations.length,
      evaluations: [...evaluator.evaluations],
      message,
      printed: evaluator.printed,
    };
  };
  const answered = /plugin "kept" source does not exist/;

  // 1. Both requests, in full, and no question to the runtime of the host.
  const probed = new Set<string>();
  evaluator.probe = ({ binary }) => void probed.add(binary);
  const first = load("index.ts");
  evaluator.probe = () => undefined;
  assert.deepEqual([...probed], [node]);
  assert.match(first.message, answered);
  assert.equal(first.printed, "", "the attempt ttsx repeats prints nothing");
  assert.deepEqual(
    first.evaluations.map(({ typed }) => typed),
    [false, true],
  );
  const request = file("plugin/index.ts");
  for (const [
    index,
    { command, out, rowsOut },
  ] of first.evaluations.entries()) {
    const scratch = path.dirname(out);
    assert.equal(command.binary, node);
    assert.equal(command.cwd, root);
    assert.equal((command.options.stdio as unknown[])[0], "ignore");
    assert.equal(command.options.windowsHide, true);
    assert.equal(path.dirname(rowsOut), scratch);
    assert.notEqual(rowsOut, out);
    assert.equal(
      path.relative(root, scratch).startsWith(".."),
      true,
      "scratch must not appear in the project",
    );
    const context = JSON.parse(command.env.TTSC_PLUGIN_CONTEXT!);
    assert.deepEqual(context, {
      binary: "",
      cwd: root,
      dirname: path.dirname(request),
      filename: request,
      plugin: { transform: "./plugin/index.ts" },
      projectRoot: root,
      tsconfig: file("tsconfig.json"),
    });
    assert.deepEqual(
      [
        command.env.TTSC_PLUGIN_ENTRY,
        command.env.TTSC_PLUGIN_DESCRIPTOR_LOAD,
        command.env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE,
        command.env.TTSC_NODE_BINARY,
        command.env.TTSC_TTSX_BINARY,
      ],
      [request, "1", index === 0 ? "1" : "0", node, ttsx],
    );
  }
  const [direct, typed] = first.evaluations as [Evaluation, Evaluation];
  const hook = direct.command.args[1]!;
  assert.equal(path.basename(hook), "runtimeHookPreload.js");
  assert.deepEqual(direct.command.args, [
    "--require",
    hook,
    "--input-type",
    "",
    `${direct.out}.cjs`,
  ]);
  assert.deepEqual(typed.command.args.slice(0, 2), [ttsx, "--no-plugins"]);
  assert.equal(typed.command.args.length, 3);
  assert.equal(path.extname(typed.command.args[2]!), ".mts");
  assert.deepEqual(
    seen.map(({ program }) => program),
    [COMMONJS_PLUGIN_DESCRIPTOR_SHIM_SOURCE, PLUGIN_DESCRIPTOR_SHIM_SOURCE],
  );
  assert.ok(
    seen[1]!.siblings.includes("tsconfig.json"),
    "ttsx needs a project",
  );

  // A proven answer of ttsx starts neither evaluator again.
  assert.equal(load("index.ts").count, 0);
  const member = fs.readFileSync(file("plugin/name.ts"));
  const loud = (): Reply => ({ stderr: "descriptor noise" });
  fs.appendFileSync(file("plugin/name.ts"), "// printing\n");
  for (const pass of [1, 2]) {
    const printing = load("index.ts", loud);
    assert.equal(printing.count, 2, `a printed answer is not kept (${pass})`);
    assert.equal(printing.printed, "descriptor noise");
  }
  fs.writeFileSync(file("plugin/name.ts"), member);
  assert.equal(load("index.ts").count, 0, "the first answer holds again");
  for (const name of [
    "plugin/tsconfig.json",
    "plugin/name.ts",
    "plugin/index.ts",
  ]) {
    fs.appendFileSync(file(name), "\n");
    assert.equal(load("index.ts").count, 2, `edited ${name}`);
    assert.equal(load("index.ts").count, 0, `kept after ${name}`);
  }

  // 2. Every answer that must not be kept. The rows of one descriptor share one
  // key, so a kept answer would serve the row after it, which then asks nobody.
  const contents = fs.readFileSync(file("plugin/index.cjs"));
  const failed = (message: string, retry = false) =>
    AuthoredDescriptorEvaluator.failure(message, retry);
  const none = (evaluation: Evaluation): void => {
    evaluation.report = evaluation.rows = undefined;
  };
  const report =
    (value: unknown, reply?: answerCommands.IReply) =>
    (evaluation: Evaluation): Reply => {
      evaluation.report = value as Evaluation["report"];
      return reply;
    };
  const patch =
    (change: Record<string, unknown>) =>
    (evaluation: Evaluation): void => {
      Object.assign(evaluation.report!, change);
    };
  const records =
    (extra: string, both = true) =>
    (evaluation: Evaluation): void => {
      const observation = evaluation.report!.observation as { lines: string[] };
      if (both) observation.lines.push(extra);
      evaluation.rows += extra;
    };
  // The report's own maps are then the only proof of the inputs.
  const reported = (evaluation: Evaluation): void => {
    evaluation.rows = undefined;
    evaluation.report!.observation = { complete: true, lines: [] };
  };
  const garbage = (evaluation: Evaluation): void => {
    none(evaluation);
    fs.writeFileSync(evaluation.out, "{");
  };
  const missing = Object.assign(new Error("spawn EACCES"), { code: "EACCES" });
  type Row = [
    name: string,
    change: (evaluation: Evaluation) => Reply,
    message: RegExp,
    printed?: string,
  ];
  const shared = (entry: string): Row[] => [
    [
      "a report that is not finished",
      (evaluation) => {
        (evaluation.report!.observation as { complete: boolean }).complete =
          false;
      },
      answered,
    ],
    ["no observation", patch({ observation: undefined }), answered],
    ["a malformed record", records("{\n"), answered],
    ["a record of another shape", records("[]\n"), answered],
    ["records that differ", records("{}\n", false), answered],
    [
      "an unstable input",
      records(`${JSON.stringify({ resolved: entry, unstable: true })}\n`),
      answered,
    ],
    [
      "an input without a signature",
      records(
        `${JSON.stringify({ resolved: file("other"), hash: null, realpath: null })}\n`,
      ),
      answered,
    ],
    [
      "an input edited meanwhile",
      () => fs.appendFileSync(entry, "// edited\n"),
      answered,
    ],
    [
      "reads the descriptor does not declare",
      patch({ descriptor: { name: "kept", source: "./absent" } }),
      answered,
    ],
    ["output beside the answer", loud, answered, "descriptor noise"],
    [
      "a descriptor that is no object",
      patch({ descriptor: 1 }),
      /does not export a valid ttsc plugin/,
    ],
  ];
  const directRows: Row[] = [
    ...shared(file("plugin/index.cjs")),
    [
      "a runtime that cannot start",
      (evaluation) => (none(evaluation), { error: missing }),
      /failed to launch an isolated process for .*index\.cjs": spawn EACCES$/,
    ],
    [
      "a killed runtime",
      (evaluation) => (none(evaluation), { signal: "SIGKILL" }),
      /isolated evaluation was killed by signal SIGKILL\.$/,
    ],
    [
      "a silent failure",
      (evaluation) => (none(evaluation), { status: 3, stderr: "stack" }),
      /isolated evaluation failed with exit code 3$/,
      "stack",
    ],
    [
      "a factory that throws",
      report(failed("boom"), { status: 1, stderr: "stack" }),
      /exit code 1\nboom$/,
      "stack",
    ],
    [
      "a script that imports TypeScript",
      report(failed("no loader", true), { status: 1, stderr: "stack" }),
      /exit code 1\nno loader$/,
      "stack",
    ],
    ["no report", none, /in an isolated process produced no descriptor output/],
    ["a partial report", garbage, /produced invalid isolated output: /],
    ["a foreign report", report([]), /produced an invalid isolated result$/],
    ["an unread startup graph", patch({ startupPreloadFiles: null }), answered],
    [
      "a startup module no option names",
      patch({ startupPreloadFiles: [file("plugin/name.ts")] }),
      answered,
    ],
    [
      "an input without content",
      (evaluation) => {
        reported(evaluation);
        evaluation.report!.inputHashes = {};
      },
      answered,
    ],
    [
      "another physical path",
      (evaluation) => {
        reported(evaluation);
        const paths = evaluation.report!.inputRealpaths as Record<
          string,
          string
        >;
        paths[file("plugin/index.cjs")] = file("plugin/name.ts");
      },
      answered,
    ],
  ];
  const typedRows: Row[] = [
    ...shared(request),
    [
      "ttsx that cannot start",
      (evaluation) => (none(evaluation), { error: missing }),
      /failed to launch ttsx for .*index\.ts": spawn EACCES$/,
    ],
    [
      "a killed ttsx",
      (evaluation) => (none(evaluation), { signal: "SIGTERM" }),
      /through ttsx was killed by signal SIGTERM\.$/,
    ],
    [
      "a type error",
      (evaluation) => (none(evaluation), { status: 2, stdout: "TS2322" }),
      /through ttsx failed with exit code 2$/,
      "TS2322",
    ],
    [
      "a typed factory that throws",
      report(failed("boom"), { status: 1 }),
      /exit code 1\nboom$/,
    ],
    ["no typed report", none, /through ttsx produced no descriptor output/],
    ["a partial typed report", garbage, /produced invalid JSON: /],
    [
      "a typed report of another shape",
      report(1),
      /produced invalid JSON: isolated output must contain a descriptor/,
    ],
  ];
  // The kept answer of the TypeScript descriptor must not serve these rows.
  fs.appendFileSync(file("plugin/index.ts"), "// rows\n");
  for (const [descriptor, rows, evaluations] of [
    ["index.cjs", directRows, 1],
    ["index.ts", typedRows, 2],
  ] as const) {
    let before = "its edit";
    for (const [name, change, message, printed = ""] of [...rows, rows[0]!]) {
      const loaded = load(descriptor, change);
      const label = `${descriptor}: ${name}, after ${before}`;
      assert.equal(loaded.count, evaluations, label);
      assert.match(loaded.message, message, label);
      assert.equal(loaded.printed, printed, label);
      before = name;
    }
  }
  const alone = load("index.ts", undefined, { TTSC_TTSX_BINARY: "" });
  assert.equal(alone.count, 1);
  assert.match(alone.message, /exit code 1\nCannot find module '\.\/name'$/);
  assert.equal(alone.printed, "node cannot load it");

  // 3. A runtime decides how it is started, and only itself owns an answer.
  fs.writeFileSync(file("plugin/index.cjs"), contents);
  const runtime = (name: string, reply: answerCommands.IReply) => {
    evaluator.probe = ({ binary }) =>
      binary === file(`tools/${name}`) ? reply : undefined;
    const change = { TTSC_NODE_BINARY: file(`tools/${name}`) };
    return [
      load("index.cjs", undefined, change),
      load("index.cjs", undefined, change),
    ] as const;
  };
  const wrapped = runtime("wrapper", AuthoredDescriptorEvaluator.runtime(node));
  assert.deepEqual(
    wrapped.map(({ count }) => count),
    [1, 1],
    "a wrapper can read inputs no recorder sees",
  );
  assert.equal(wrapped[0].evaluations[0]!.command.env.TTSC_NODE_BINARY, node);
  const old = runtime(
    "old",
    AuthoredDescriptorEvaluator.runtime(file("tools/old"), {
      registerHooks: false,
    }),
  );
  assert.deepEqual(old[0].evaluations[0]!.command.args.slice(0, 2), [
    "--input-type",
    "",
  ]);
  const bun = runtime(
    "bun",
    AuthoredDescriptorEvaluator.runtime(file("tools/bun"), {
      bun: true,
      registerHooks: false,
    }),
  );
  const bunned = bun[0].evaluations[0]!;
  assert.deepEqual(bunned.command.args, [
    "--no-env-file",
    "--no-install",
    `--config=${path.join(path.dirname(bunned.out), "bunfig.toml")}`,
    `--tsconfig-override=${file("tsconfig.json")}`,
    `${bunned.out}.cjs`,
  ]);
  assert.notEqual(bunned.command.env.TTSC_NODE_BINARY, file("tools/bun"));
  for (const [, repeated] of [old, bun]) assert.equal(repeated.count, 0);

  // One change at a time from a kept answer, which it must not touch.
  assert.equal(load("index.cjs").count, 1);
  const given = TtsxNodeOptions.give({}, `--require=${file("run-hook.cjs")}`);
  for (const [name, env, options, repeats] of [
    ["nothing", {}, {}, [0, 0]],
    ["a reporting switch", { TTSC_EXPLAIN_CACHE: "1" }, {}, [0, 0]],
    ["a run channel", { TTSX_RUNTIME_ANY: "run" }, {}, [0, 0]],
    ["a variable", { TTSC_UNIT_VALUE: "1" }, {}, [1, 0]],
    [
      "an option that loads no code",
      { NODE_OPTIONS: "--no-warnings" },
      {},
      [1, 0],
    ],
    ["an option that selects files", { NODE_OPTIONS: "-C unit" }, {}, [1, 1]],
    ["the preloads of a ttsx run", given, {}, [1, 0]],
    ["the native helper", {}, { binary: node }, [1, 0]],
    ["the invocation directory", {}, { cwd: file("plugin") }, [1, 0]],
  ] as const) {
    const loads = [
      load("index.cjs", undefined, env, options),
      load("index.cjs", undefined, env, options),
    ];
    assert.deepEqual(
      loads.map(({ count }) => count),
      [...repeats],
      name,
    );
    if (env === given)
      assert.equal(
        loads[0]!.evaluations[0]!.command.env.NODE_OPTIONS,
        undefined,
        "an evaluator runs under the user's options, not ttsx's",
      );
  }
  assert.equal(load("index.cjs").count, 0);

  // An editor that is no Node hosts a load whose environment names no runtime.
  const located = process.env.TTSC_NODE_BINARY;
  probed.clear();
  evaluator.probe = ({ binary }) => {
    probed.add(binary);
    return binary === file("tools/editor")
      ? { status: 1 }
      : AuthoredDescriptorEvaluator.runtime(node);
  };
  fs.appendFileSync(file("plugin/index.cjs"), "// hosted\n");
  const hosted = load(
    "index.cjs",
    undefined,
    { TTSC_NODE_BINARY: undefined },
    { host: file("tools/editor") },
  );
  assert.deepEqual(
    hosted.evaluations.map(({ command }) => command.binary),
    [node],
  );
  assert.deepEqual([...probed].slice(0, 2), [file("tools/editor"), "node"]);
  assert.equal(process.env.TTSC_NODE_BINARY, located, "lent for one load");
  assert.equal(load("index.cjs").count, 0, "one runtime, one answer");
  fs.appendFileSync(file("plugin/index.cjs"), "// moved\n");
  assert.equal(load("index.cjs", reported).count, 1);
  assert.equal(load("index.cjs").count, 0, "the report's own proof suffices");

  // The search passed the absent `plugin/package.json`, and only its arrival is
  // a moved input, not that of another entry in the same directory.
  for (const [arrived, repeats] of [
    ["plugin/unrelated.txt", 0],
    ["plugin/package.json", 1],
  ] as const) {
    fs.appendFileSync(file("plugin/index.cjs"), `// ${arrived}\n`);
    const meanwhile = load("index.cjs", () =>
      fs.writeFileSync(file(arrived), "{}"),
    );
    assert.equal(meanwhile.count, 1, arrived);
    fs.rmSync(file(arrived));
    assert.equal(load("index.cjs").count, repeats, `${arrived} came and left`);
  }

  // 4. One closing proof covers every recorded answer of a load.
  const names = ["first.cjs", "second.cjs"];
  for (const name of names)
    fs.writeFileSync(file(`plugin/${name}`), "// descriptor\n");
  const pair = (change?: (evaluation: Evaluation) => Reply): string[] =>
    load("index.cjs", change, undefined, {
      entries: names.map((name) => ({ transform: `./plugin/${name}` })),
    }).evaluations.map(({ command }) =>
      path.basename(command.env.TTSC_PLUGIN_ENTRY!),
    );
  assert.deepEqual(pair(), names);
  assert.deepEqual(pair(), []);
  fs.appendFileSync(file("plugin/second.cjs"), "// edited\n");
  assert.deepEqual(pair(), ["second.cjs"], "the evaluator stands");
  fs.appendFileSync(file("plugin/second.cjs"), "// edited again\n");
  assert.deepEqual(
    pair(({ command }) => {
      if (command.env.TTSC_PLUGIN_ENTRY === file("plugin/second.cjs"))
        fs.writeFileSync(node, "another authored node");
    }),
    ["second.cjs", "first.cjs"],
    "an answer of the replaced runtime is not served",
  );
  assert.deepEqual(pair(), names, "nothing was kept across the replacement");
  assert.deepEqual(pair(), []);
}
