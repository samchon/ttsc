import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { TestProject } from "../../../../utils/src/TestProject";
import { passClock } from "../../../../utils/src/internal/passClock";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import type { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a watching load names the files that decided its descriptors and the
 * same source folders whether its build succeeds, fails or cannot start, and an
 * unchanged load starts nothing.
 *
 * A watch can only recover from a broken plugin when it hears the edit that
 * repairs it. A folder missing from a failed load's report leaves the watch
 * waiting for good. A file a descriptor listed selects other plugins later, so
 * a load that succeeds has to name it too (samchon/ttsc#3937).
 *
 * 1. Load a host with a replaced module, a contributor and a linked package, and
 *    collect what each handoff names and what Go had done by then. Every load
 *    of the case names the descriptors' files once, before any source: an
 *    import, both descriptors and an absent file that one of them lists. A
 *    `configFile` only the native plugin reads is not among them. The time told
 *    with them precedes every evaluation (samchon/ttsc#3903).
 * 2. Load again unchanged, then edit each source; only an edit builds, and the
 *    load after the last one starts nothing.
 * 3. Lose Go, let Go refuse the metadata, and fail the build over one edit; the
 *    named folders stay the same, and the next good load recovers.
 *
 * @evidence contracts/testing.md#behavioral-verification The loader runs whole with a real project, record store and binary cache.
 * @evidence contracts/testing.md#independent-expectations The four folders and the files of the descriptors are authored here, and the number of builds follows from the edits between two loads.
 * @evidence contracts/testing.md#distinguishing-cases A cold, an unchanged and an edited load of each kind of source, a compile error, a killed build, an absent toolchain and refused package metadata.
 * @evidence contracts/testing.md#execution-ownership A unit over one private project; Go and the descriptor runtime are answered here, so no process starts.
 */
export function test_plugin_load_names_every_source_before_a_build_can_fail(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"files":[]}',
      "contributor/rule.go": "package rule\n",
      "host/go.mod":
        "module example.com/host\n\nrequire example.com/shared v0.0.0\n\nreplace example.com/shared => ../shared\n",
      "host/main.go": "package main\n",
      "linked/go.mod": "module example.com/linked\n",
      "linked/plugin/transform.go": "package transform\n",
      "shared/go.mod": "module example.com/shared\n",
      "shared/shared.go": "package shared\n",
      "plugins/dep.cjs": "// import\n",
      "plugins/host.cjs": "// host\n",
      "plugins/linked.cjs": "// linked\n",
    }),
  );
  const file = (name: string): string => path.join(root, ...name.split("/"));
  fs.mkdirSync(file("node_modules"));
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    file("node_modules/typescript"),
    process.platform === "win32" ? "junction" : "dir",
  );
  // `rules.json` is absent, and `host.config.json` is no descriptor's.
  const deciding = [
    "plugins/dep.cjs",
    "plugins/host.cjs",
    "plugins/linked.cjs",
    "rules.json",
  ];
  const rules = file("rules.json");
  const descriptors: Record<string, object> = {
    host: {
      contributors: [{ name: "rule", source: file("contributor") }],
      hostInputHashes: { [rules]: null },
      hostInputs: [rules],
      source: file("host"),
      stage: "transform",
    },
    linked: { source: file("linked/plugin"), stage: "transform" },
  };
  /** When the present load first evaluated a descriptor, if it did. */
  let evaluatedAt: number | undefined;
  const evaluator = new AuthoredDescriptorEvaluator(
    (request) => {
      evaluatedAt ??= Date.now();
      // Whatever the load does from here on has a later time.
      passClock(evaluatedAt);
      const name = path.basename(request, ".cjs");
      return { hostInputHashes: {}, name, ...descriptors[name] };
    },
    () => [file("plugins/dep.cjs")],
  );
  const go = new AuthoredGoTool(file("sdk"));
  go.authorOverlay();
  const node = go.authorNode();
  AuthoredGoTool.settle();
  let ending: { name: string; reply: answerCommands.IReply } | undefined;
  let builds = 0;
  go.reply = (query) => {
    if (query.args[0]?.startsWith("--") || query.env.TTSC_PLUGIN_ENTRY)
      return evaluator.answer(query);
    if (query.binary !== go.binary)
      return {
        error: Object.assign(new Error("spawnSync go ENOENT"), {
          code: "ENOENT",
        }),
      };
    if (query.args[0] === "build") ++builds;
    if (ending !== undefined && ending.name === query.args[0])
      return ending.reply;
    if (query.args[0] !== "build") return undefined;
    fs.writeFileSync(
      path.join(query.cwd, query.args[query.args.indexOf("-o") + 1]!),
      "authored binary",
    );
    return {};
  };
  const load = (binary: string = go.binary) => {
    builds = 0;
    evaluator.evaluations.length = 0;
    evaluatedAt = undefined;
    const started = Date.now();
    const start = go.commands.length;
    const handoffs: { builds: number; inputs: string[] }[] = [];
    const decided: {
      files: readonly string[];
      /** Whether the load told a time before any of its reads. */
      timely: boolean;
      sources: number;
    }[] = [];
    let message = "";
    let sources: string[] = [];
    try {
      const loaded = go.run(() =>
        loadProjectPlugins({
          binary: "",
          cacheDir: file("cache"),
          cwd: root,
          entries: ["host", "linked"].map((name) => ({
            configFile: "host.config.json",
            transform: `./plugins/${name}.cjs`,
          })),
          env: SidecarEnvironment.merge(process.env, {
            CGO_ENABLED: "0",
            GOENV: "off",
            GOFLAGS: undefined,
            GOTOOLCHAIN: "local",
            TTSC_CACHE_DIR: undefined,
            TTSC_GO_BINARY: binary,
            TTSC_NODE_BINARY: node,
            TTSC_TSGO_BINARY: undefined,
            TTSC_TSGO_SOURCE: undefined,
          }),
          onDescriptorInputs: (files, since) => {
            decided.push({
              files,
              timely: started <= since && since <= (evaluatedAt ?? Date.now()),
              sources: handoffs.length,
            });
          },
          onWatchInputs: (inputs) => {
            handoffs.push({ builds, inputs: [...inputs] });
          },
          tsconfig: file("tsconfig.json"),
        }),
      );
      sources = Object.keys(loaded.pluginSources);
    } catch (error) {
      message = (error as Error).message;
    }
    assert.deepEqual(
      decided.map(({ files, ...rest }) => ({
        files: [...deciding, "host.config.json"].filter((name) =>
          files.includes(file(name)),
        ),
        ...rest,
      })),
      [{ files: deciding, timely: true, sources: 0 }],
      "the descriptors' files are named once and before any source",
    );
    return {
      builds,
      evaluations: evaluator.evaluations.length,
      // Queries of another tool than Go are the descriptor's.
      go: go.commands
        .slice(start)
        .filter(([name]) => /^(build|env|list|mod|work)$/.test(name!)),
      handoffs,
      message,
      sources,
    };
  };
  const named = (inputs: readonly string[] | undefined): string[] =>
    ["contributor", "host", "linked", "shared"].filter((name) =>
      inputs?.some(
        (input) =>
          input === file(name) || input.startsWith(file(name) + path.sep),
      ),
    );
  const everything = ["contributor", "host", "linked", "shared"];

  // 1. A cold load.
  const first = load();
  assert.equal(first.message, "");
  assert.deepEqual([first.builds, first.evaluations], [1, 2]);
  assert.deepEqual(named(first.sources), everything);
  assert.deepEqual(
    named(first.handoffs[0]!.inputs),
    ["contributor", "host", "linked"],
    "the declared folders are named before Go is asked",
  );
  const selected = first.handoffs.findLast(({ builds }) => builds === 0)!;
  assert.deepEqual(
    [...selected.inputs].sort(),
    [...first.sources].sort(),
    "the watched folders are those the binaries are keyed on",
  );

  // 2. Unchanged, then one edit at a time.
  const warm = load();
  assert.deepEqual(
    [warm.message, warm.evaluations, warm.go],
    ["", 0, []],
    "an unchanged load starts no program",
  );
  assert.deepEqual(warm.sources, first.sources);
  for (const name of [
    "host/main.go",
    "shared/shared.go",
    "contributor/rule.go",
    "linked/plugin/transform.go",
  ]) {
    fs.appendFileSync(file(name), "\n// edited\n");
    AuthoredGoTool.settle();
    const edited = load();
    assert.deepEqual([edited.message, edited.builds], ["", 1], name);
  }
  fs.appendFileSync(file("plugins/host.cjs"), "// edited\n");
  AuthoredGoTool.settle();
  const described = load();
  assert.deepEqual([described.evaluations, described.builds], [1, 0]);
  // A record that an edit left behind would ask a program again.
  const settled = load();
  assert.deepEqual([settled.evaluations, settled.go], [0, []]);

  // 3. A load that fails names no less. All fail over one edit, so a failure that
  // was kept would answer the next one.
  fs.appendFileSync(file("host/main.go"), "// to be refused\n");
  AuthoredGoTool.settle();
  const missing = file("absent/go");
  for (const [name, failure, message, binary] of [
    [
      "no Go",
      undefined,
      /Go toolchain was not found.*Reinstall ttsc.*TTSC_GO_BINARY/s,
      missing,
    ],
    [
      "refused metadata",
      { name: "list", reply: { status: 1, stderr: "go: bad module\n" } },
      /go: bad module/,
      go.binary,
    ],
    [
      "a compile error",
      { name: "build", reply: { status: 1, stderr: "main.go:3: bad\n" } },
      /main\.go:3: bad/,
      go.binary,
    ],
    [
      "a killed build",
      { name: "build", reply: { signal: "SIGKILL" } },
      /go was ended by SIGKILL/,
      go.binary,
    ],
  ] as [string, typeof ending, RegExp, string][]) {
    ending = failure;
    const failed = load(binary);
    ending = undefined;
    assert.match(failed.message, message, name);
    const inputs = failed.handoffs.flatMap((handoff) => handoff.inputs);
    assert.deepEqual(
      named(inputs).filter((one) => name !== "no Go" || one !== "shared"),
      // Without Go the manifest that names the replacement may stay unread, but
      // it lies in a named folder.
      name === "no Go" ? ["contributor", "host", "linked"] : everything,
      name,
    );
  }
  const repaired = load();
  assert.deepEqual([repaired.message, repaired.builds], ["", 1]);
}
