import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { MessageChannel } from "node:worker_threads";

import type { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import type { BuildExecution as BuildExecutionType } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import type { BuildTiming as BuildTimingType } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildTiming";
import type { transformProjectInMemory as transformProjectInMemoryType } from "../../../../../packages/ttsc/src/compiler/internal/transformProjectInMemory";
import type { OwnedSynchronousProcess as OwnedSynchronousProcessType } from "../../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import type { loadProjectPlugins as loadProjectPluginsType } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that `loadProjectPlugins` links a check adapter together with its
 * vertical contributors into both the utility transform host and a single
 * executable transform host declaring `preservesCheckSources`, while keeping
 * legacy executable hosts separate.
 *
 * What the loader decides is which packages a host contains, so a recorded `go
 * build` proves it without compiling TypeScript-Go. The one host that Go builds
 * and runs here imports only the fixture's registry (#2226).
 *
 * 1. Record the `go build` of each composition: check + linked transform with a
 *    warm reload, check + executable host, the standalone fallback when
 *    `skipStandaloneCheck` declines, and a legacy host without
 *    `preservesCheckSources`. Assert the packages in each host, which plugins
 *    share a binary and which shared check is planned.
 * 2. Transform with the check alone. The utility host must hold the check and be
 *    asked for the untouched source and the check's diagnostics.
 * 3. Link the check and a linked transform into the executable host and run the
 *    shared native check: both registrations and the host must run in one
 *    process, in the order of the manifest.
 *
 * @evidence contracts/testing.md#behavioral-verification The production loader selects, keys and composes every host. The command seam runs each real Go command except `go build` of the recorded loads. The production launcher composes the check-only request, and Go compiles the host that BuildExecution.runSharedNativeCheck executes.
 * @evidence contracts/testing.md#independent-expectations Literal entry and package names state what each host must contain. Authored registration strings and markers prove which code ran in the linked host, which itself refuses a manifest that differs from its registrations.
 * @evidence contracts/testing.md#distinguishing-cases A linked transform, an opted-in executable host, a declined standalone skip, a legacy host, a check without a transform and a host with both kinds cover every loader path. The exact build list also fails when a load compiles a host again.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary project, the cache of recorded builds, their lock retirements and the message channel. The linked host comes from the run's shared plugin cache. What a utility host answers to the check-only request is the Go unit `TestTransformReturnsCheckOnlySourceVerbatim`.
 */
export async function test_load_project_plugins_links_check_contributors_and_executable_host(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          module: "commonjs",
          target: "es2022",
          noEmit: true,
          types: [],
        },
        files: ["src/index.ts"],
      }),
      "src/index.ts": "export const answer = 42;\n",
      "check-mod/go.mod": [
        "module example.com/sharedcheckprobe",
        "",
        "go 1.26",
        "",
      ].join("\n"),
      "check-mod/registry/registry.go": [
        "package registry",
        "",
        "// Names lists the rules the check's contributors registered.",
        "var Names []string",
        "",
        "func Register(name string) {",
        "  Names = append(Names, name)",
        "}",
        "",
        "// Plugin is one linked registration, in Go's initialization order.",
        "type Plugin struct {",
        "  Name  string",
        "  Check func() string",
        "}",
        "",
        "var Plugins []Plugin",
        "",
        "func Link(name string, check func() string) {",
        "  Plugins = append(Plugins, Plugin{name, check})",
        "}",
        "",
      ].join("\n"),
      "check-mod/cmd/main.go": [
        "package main",
        "",
        "import (",
        '  "fmt"',
        '  "strings"',
        '  "example.com/sharedcheckprobe/registry"',
        ")",
        "",
        "func main() {",
        '  fmt.Println("standalone:" + strings.Join(registry.Names, ","))',
        "}",
        "",
      ].join("\n"),
      "check-mod/_linked/linked.go": [
        "package linked",
        "",
        "import (",
        '  "strings"',
        '  "example.com/sharedcheckprobe/registry"',
        ")",
        "",
        "func init() {",
        '  registry.Link("probe-check", func() string {',
        '    return "linked-check:" + strings.Join(registry.Names, ",")',
        "  })",
        "}",
        "",
      ].join("\n"),
      "contrib-rule/rule.go": [
        "package contribrule",
        "",
        'import "example.com/sharedcheckprobe/registry"',
        "",
        'func init() { registry.Register("evidence-probe") }',
        "",
      ].join("\n"),
      "linked-transform-mod/go.mod": [
        "module example.com/linkedtransformprobe",
        "",
        "go 1.26",
        "",
      ].join("\n"),
      "linked-transform-mod/plugin/transform.go": [
        "package linkedtransformprobe",
        "",
        'import "example.com/sharedcheckprobe/registry"',
        "",
        'func init() { registry.Link("probe-linked-transform", nil) }',
        "",
      ].join("\n"),
      "exec-host/go.mod": [
        "module example.com/exechostprobe",
        "",
        "go 1.26",
        "",
      ].join("\n"),
      // Like the driver, the host pairs manifest entries with registrations by
      // position and runs a check only when the launcher asks for it.
      "exec-host/main.go": [
        "package main",
        "",
        "import (",
        '  "encoding/json"',
        '  "fmt"',
        '  "os"',
        '  "example.com/sharedcheckprobe/registry"',
        ")",
        "",
        "func main() {",
        "  var entries []struct{ Name, Stage string }",
        '  if err := json.Unmarshal([]byte(os.Getenv("TTSC_LINKED_PLUGINS_JSON")), &entries); err != nil {',
        "    fmt.Fprintln(os.Stderr, err)",
        "    os.Exit(2)",
        "  }",
        "  if len(entries) != len(registry.Plugins) {",
        '    fmt.Fprintln(os.Stderr, "manifest", entries, "registrations", len(registry.Plugins))',
        "    os.Exit(2)",
        "  }",
        "  for i, entry := range entries {",
        "    plugin := registry.Plugins[i]",
        '    if entry.Name != plugin.Name || (entry.Stage == "check") != (plugin.Check != nil) {',
        '      fmt.Fprintln(os.Stderr, "manifest", entry, "registration", plugin.Name)',
        "      os.Exit(2)",
        "    }",
        '    if plugin.Check != nil && os.Getenv("TTSC_LINKED_CHECK_DIAGNOSTICS") == "1" {',
        "      fmt.Fprintln(os.Stderr, plugin.Check())",
        "    }",
        "  }",
        '  fmt.Println("exec-host-ok:" + os.Args[1])',
        "}",
        "",
      ].join("\n"),
      "plugins/check.cjs": [
        'const path = require("node:path");',
        "module.exports = (ctx) => ({",
        '  name: "probe-check",',
        '  stage: "check",',
        '  source: path.resolve(ctx.dirname, "..", "check-mod", "cmd"),',
        '  linkedCheckSource: path.resolve(ctx.dirname, "..", "check-mod", "_linked"),',
        '  contributors: [{ name: "evidence", source: path.resolve(ctx.dirname, "..", "contrib-rule") }],',
        "  hostInputHashes: {},",
        "});",
        "",
      ].join("\n"),
      "plugins/linked-transform.cjs": [
        'const path = require("node:path");',
        "module.exports = (ctx) => ({",
        '  name: "probe-linked-transform",',
        '  stage: "transform",',
        '  source: path.resolve(ctx.dirname, "..", "linked-transform-mod", "plugin"),',
        "  capabilities: { preservesCheckSources: true },",
        "  hostInputHashes: {},",
        "});",
        "",
      ].join("\n"),
      "plugins/exec-transform.cjs": [
        'const path = require("node:path");',
        "module.exports = (ctx) => ({",
        '  name: "probe-exec-transform",',
        '  stage: "transform",',
        '  source: path.resolve(ctx.dirname, "..", "exec-host"),',
        "  capabilities: { preservesCheckSources: true },",
        "  hostInputHashes: {},",
        "});",
        "",
      ].join("\n"),
      "plugins/legacy-exec-transform.cjs": [
        'const path = require("node:path");',
        "module.exports = (ctx) => ({",
        '  name: "probe-legacy-exec-transform",',
        '  stage: "transform",',
        '  source: path.resolve(ctx.dirname, "..", "exec-host"),',
        "  hostInputHashes: {},",
        "});",
        "",
      ].join("\n"),
    }),
  );

  const require = createRequire(
    path.join(TestProject.WORKSPACE_ROOT, "packages", "ttsc", "package.json"),
  );
  const { loadProjectPlugins } =
    require("./lib/plugin/internal/load/loadProjectPlugins.js") as {
      loadProjectPlugins: typeof loadProjectPluginsType;
    };
  const { BuildExecution } =
    require("./lib/compiler/internal/build/BuildExecution.js") as {
      BuildExecution: typeof BuildExecutionType;
    };
  const { BuildTiming } =
    require("./lib/compiler/internal/build/BuildTiming.js") as {
      BuildTiming: typeof BuildTimingType;
    };
  const { OwnedSynchronousProcess } =
    require("./lib/internal/OwnedSynchronousProcess.js") as {
      OwnedSynchronousProcess: typeof OwnedSynchronousProcessType;
    };
  const { transformProjectInMemory } =
    require("./lib/compiler/internal/transformProjectInMemory.js") as {
      transformProjectInMemory: typeof transformProjectInMemoryType;
    };

  const load = (
    cacheDir: string,
    transforms: readonly string[],
    skipStandaloneCheck: Parameters<
      typeof loadProjectPlugins
    >[0]["skipStandaloneCheck"],
  ) => {
    const loaded = loadProjectPlugins({
      binary: process.execPath,
      cacheDir,
      cwd: root,
      entries: ["check", ...transforms].map((name) => ({
        transform: `./plugins/${name}.cjs`,
      })),
      skipStandaloneCheck,
      tsconfig: path.join(root, "tsconfig.json"),
    });
    return {
      check: loaded.nativePlugins.find((p) => p.stage === "check")!,
      loaded,
      transforms: loaded.nativePlugins.filter((p) => p.stage === "transform"),
    };
  };
  const baseContext = BuildExecution.resolveExecutionContext({
    cwd: root,
    plugins: false,
    binary: process.execPath,
  });
  const plan = (composition: ReturnType<typeof load>) =>
    BuildExecution.planSharedNativeCheck(
      { emit: false },
      { ...baseContext, nativePlugins: composition.loaded.nativePlugins },
    );

  fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    path.join(root, "node_modules", "typescript"),
    process.platform === "win32" ? "junction" : "dir",
  );

  // 1. Recorded compositions. Every Go command but `go build` runs, so Go still
  // resolves and classifies the packages of each composed workspace.
  const builds: { contributors: string[]; entry: string }[] = [];
  const retirements = new Set<Promise<unknown>>();
  const scope: OwnedSynchronousProcessType.Scope = {
    cancel: new SharedArrayBuffer(4),
    launch: (command, args, options) => {
      if (args[0] !== "build") return spawnSync(command, [...args], options);
      assert.ok(typeof options.cwd === "string");
      const contributors = path.join(options.cwd, "contrib");
      const build = {
        contributors: fs.existsSync(contributors)
          ? fs.readdirSync(contributors).sort()
          : [],
        entry: args.at(-1)!,
      };
      builds.push(build);
      fs.writeFileSync(
        path.join(options.cwd, args[args.indexOf("-o") + 1]!),
        JSON.stringify(build),
      );
      return {
        output: [null, Buffer.alloc(0), Buffer.alloc(0)],
        pid: 0,
        signal: null,
        status: 0,
        stderr: Buffer.alloc(0),
        stdout: Buffer.alloc(0),
      };
    },
    retirements,
  };
  const recorded = (
    transforms: readonly string[],
    skipStandaloneCheck: Parameters<typeof load>[2],
  ) => {
    const composition = OwnedSynchronousProcess.run(scope, () =>
      load(path.join(root, ".cache"), transforms, skipStandaloneCheck),
    );
    return { ...composition, builds: builds.splice(0) };
  };
  const linkedCheck = [
    "zz_linked_check",
    "zz_linked_check_contrib_000000_evidence",
  ];
  try {
    // Check with its contributor and a linked transform: one utility host.
    const utility = recorded(["linked-transform"], true);
    assert.deepEqual(utility.builds, [
      {
        contributors: ["linked_000001", ...linkedCheck],
        entry: "./cmd/utility-host",
      },
    ]);
    assert.equal(utility.check.linkedCheck, true);
    assert.equal(utility.check.binary, utility.transforms[0]!.binary);
    assert.ok(
      Object.prototype.hasOwnProperty.call(
        utility.loaded.pluginSources,
        path.join(root, "contrib-rule"),
      ),
      "pluginSources must include the linked check contributor directory",
    );
    assert.equal(plan(utility)?.host, utility.transforms[0]);

    // A warm reload selects the same host and builds nothing.
    const warm = recorded(["linked-transform"], true);
    assert.deepEqual(warm.builds, []);
    assert.equal(warm.check.binary, utility.check.binary);

    // An executable host that preserves check sources takes the check in.
    const executable = recorded(["exec-transform"], true);
    assert.deepEqual(executable.builds, [
      { contributors: linkedCheck, entry: "." },
    ]);
    assert.equal(executable.check.linkedCheck, true);
    assert.equal(executable.check.binary, executable.transforms[0]!.binary);
    assert.equal(plan(executable)?.host, executable.transforms[0]);

    // An emitting build or a watch declines the skip and needs the check alone.
    const fallback = recorded(["exec-transform"], () => false);
    assert.deepEqual(fallback.builds, [
      { contributors: ["evidence"], entry: "./cmd" },
    ]);
    assert.equal(fallback.check.linkedCheck, true);
    assert.equal(fallback.transforms[0]!.binary, executable.check.binary);
    assert.notEqual(fallback.check.binary, fallback.transforms[0]!.binary);

    // A host without preservesCheckSources stays separate and plans nothing.
    const legacy = recorded(["legacy-exec-transform"], true);
    assert.deepEqual(legacy.builds, [{ contributors: [], entry: "." }]);
    assert.equal(legacy.check.linkedCheck, undefined);
    assert.equal(legacy.check.binary, fallback.check.binary);
    assert.notEqual(legacy.check.binary, legacy.transforms[0]!.binary);
    assert.equal(plan(legacy), undefined);

    // 2. The check without a transform. A resident utility host must be asked
    // for the source as authored, with the check's diagnostics.
    const calls: ResidentTransformServeHosts.ICall[] = [];
    const authored = "export const answer = 42;\n";
    const { port1, port2 } = new MessageChannel();
    const flag = new Int32Array(new SharedArrayBuffer(4));
    port2.postMessage = (call: ResidentTransformServeHosts.ICall) => {
      calls.push(call);
      port1.postMessage({
        status: 0,
        stderr: "",
        stdout: JSON.stringify({
          diagnostics: [{ category: "warning", messageText: "from the host" }],
          typescript: { "src/index.ts": authored },
        }),
      });
      Atomics.store(flag, 0, 1);
    };
    try {
      const answer = OwnedSynchronousProcess.run(scope, () =>
        transformProjectInMemory(
          {
            cacheDir: path.join(root, ".cache"),
            cwd: root,
            plugins: [{ transform: "./plugins/check.cjs" }],
            tsconfig: path.join(root, "tsconfig.json"),
          },
          { flag, port: port2 },
        ),
      );
      assert.deepEqual(builds.splice(0), [
        { contributors: linkedCheck, entry: "./cmd/utility-host" },
      ]);
      assert.equal(calls.length, 1);
      const [call] = calls;
      assert.ok(call!.args.includes("--source-only"));
      assert.ok(call!.args.includes("--noEmit"));
      assert.equal(call!.env.TTSC_LINKED_CHECK_DIAGNOSTICS, "transform");
      const manifest = "--plugins-json=";
      for (const text of [
        call!.args
          .find((arg) => arg.startsWith(manifest))
          ?.slice(manifest.length),
        call!.env.TTSC_LINKED_PLUGINS_JSON,
      ])
        assert.deepEqual(
          (JSON.parse(text ?? "[]") as { name: string; stage: string }[]).map(
            ({ name, stage }) => [name, stage],
          ),
          [["probe-check", "check"]],
        );
      assert.equal(answer.result.status, 0);
      assert.deepEqual(answer.typescript, { "src/index.ts": authored });
      assert.deepEqual(
        answer.result.diagnostics.map(({ messageText }) => messageText),
        ["from the host"],
      );
    } finally {
      port1.close();
      port2.close();
    }
  } finally {
    // The build locks end their heartbeats before the fixture is released.
    assert.deepEqual(
      (await Promise.allSettled(retirements)).filter(
        (result) => result.status === "rejected",
      ),
      [],
    );
  }

  // 3. One executable host holds the linked transform and the check, in the
  // order the native registrations are addressed by.
  const shared = load(
    TestProject.sharedPluginCache(),
    ["linked-transform", "exec-transform"],
    true,
  );
  assert.equal(shared.check.linkedCheck, true);
  assert.deepEqual(
    shared.loaded.nativePlugins.map((plugin) => plugin.binary),
    Array(3).fill(shared.check.binary),
  );
  const sharedPlan = plan(shared);
  assert.ok(sharedPlan);
  assert.equal(sharedPlan.host.kind, "executable");
  const result = BuildExecution.runSharedNativeCheck(
    sharedPlan,
    { ...baseContext, nativePlugins: shared.loaded.nativePlugins },
    BuildTiming.createBuildTiming({}),
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /exec-host-ok:check/);
  assert.match(result.stderr, /linked-check:evidence-probe/);
}
