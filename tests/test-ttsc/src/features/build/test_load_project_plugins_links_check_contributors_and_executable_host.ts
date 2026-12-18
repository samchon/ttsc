import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type { BuildExecution as BuildExecutionType } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import type { BuildTiming as BuildTimingType } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildTiming";
import type { loadProjectPlugins as loadProjectPluginsType } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that `loadProjectPlugins` links a check adapter together with its
 * vertical contributors into both the utility transform host and a single
 * executable transform host declaring `preservesCheckSources`, while keeping
 * legacy executable hosts separate.
 *
 * 1. Build a self-contained Go check module (with a contributor package), a linked
 *    transform, and an executable transform host (with and without
 *    `preservesCheckSources`).
 * 2. Transform two source versions with the check alone. Its adapter must run
 *    twice in one process and preserve each original source verbatim.
 *    Load check + contributor + linked transform and run the shared native check,
 *    asserting both the check adapter and its contributor ran in one binary and
 *    a warm reload reuses the cache.
 * 3. Load check + contributor + executable transform host declaring
 *    `preservesCheckSources`, verifying shared binary, standalone fallback when
 *    `skipStandaloneCheck` returns false, and real single-Program execution.
 * 4. Load check + contributor + legacy executable transform host without
 *    `preservesCheckSources`, asserting separate binaries and no shared plan.
 *
 * @evidence contracts/testing.md#behavioral-verification Real Go compilation through loadProjectPlugins and real child execution through BuildExecution.runSharedNativeCheck exercise the complete loader, workspace overlay, contributor init and driver dispatch pipeline.
 * @evidence contracts/testing.md#independent-expectations Authored contributor registration strings and host marker output prove both check contributors and transform host ran in the same binary and Program.
 * @evidence contracts/testing.md#distinguishing-cases Check contributors with a linked transform, check contributors with an opted-in executable host, standalone fallback when skipStandaloneCheck declines, and a legacy executable host without preservesCheckSources cover all four loader paths.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary fixture project and isolated plugin cache directory without touching repository packages.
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
        "var Names []string",
        "",
        "func Register(name string) {",
        "  Names = append(Names, name)",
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
        '  "os"',
        '  "strconv"',
        '  "example.com/sharedcheckprobe/registry"',
        '  "github.com/samchon/ttsc/packages/ttsc/driver"',
        ")",
        "",
        "func init() { driver.RegisterPlugin(probeCheck{}) }",
        "",
        "type probeCheck struct{}",
        "",
        "func (probeCheck) CheckDiagnostics(_ *driver.Program, _ driver.PluginContext) []driver.Diagnostic {",
        '  if name := os.Getenv("PROBE_PIDS"); name != "" {',
        "    f, err := os.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0600)",
        "    if err != nil { panic(err) }",
        "    defer f.Close()",
        '    f.WriteString(strconv.Itoa(os.Getpid())+"\\n")',
        "  }",
        "  return []driver.Diagnostic{{",
        "    Severity: driver.SeverityWarning,",
        '    Message:  "linked-check:" + strings.Join(registry.Names, ","),',
        "  }}",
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
        "require github.com/samchon/ttsc/packages/ttsc v0.0.0",
        "",
      ].join("\n"),
      "linked-transform-mod/plugin/transform.go": [
        "package linkedtransformprobe",
        "",
        'import "github.com/samchon/ttsc/packages/ttsc/driver"',
        "",
        "func init() { driver.RegisterPlugin(noop{}) }",
        "",
        "type noop struct{}",
        "",
        "func (noop) CheckProgram(_ *driver.Program, _ driver.PluginContext) error { return nil }",
        "",
      ].join("\n"),
      "exec-host/go.mod": [
        "module example.com/exechostprobe",
        "",
        "go 1.26",
        "",
        "require github.com/samchon/ttsc/packages/ttsc v0.0.0",
        "",
      ].join("\n"),
      "exec-host/main.go": [
        "package main",
        "",
        "import (",
        '  "flag"',
        '  "fmt"',
        '  "os"',
        '  "github.com/samchon/ttsc/packages/ttsc/driver"',
        ")",
        "",
        "func main() {",
        "  fs := flag.NewFlagSet(os.Args[1], flag.ExitOnError)",
        '  cwd := fs.String("cwd", "", "")',
        '  tsconfig := fs.String("tsconfig", "tsconfig.json", "")',
        '  _ = fs.String("plugins-json", "", "")',
        "  _ = fs.Parse(os.Args[2:])",
        "  prog, diags, err := driver.LoadProgram(*cwd, *tsconfig, driver.LoadProgramOptions{ForceNoEmit: true})",
        "  if err != nil {",
        "    fmt.Fprintln(os.Stderr, err)",
        "    os.Exit(2)",
        "  }",
        "  if prog != nil {",
        "    defer prog.Close()",
        "    diags = append(diags, prog.Diagnostics()...)",
        "  }",
        "  driver.WritePrettyDiagnostics(os.Stderr, diags, *cwd)",
        '  fmt.Println("exec-host-ok")',
        "  if driver.CountErrors(diags) != 0 {",
        "    os.Exit(2)",
        "  }",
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

  const cacheDir = path.join(root, ".cache");
  const load = (
    entries: { transform: string }[],
    skipStandaloneCheck?: Parameters<
      typeof loadProjectPlugins
    >[0]["skipStandaloneCheck"],
  ) =>
    loadProjectPlugins({
      binary: process.execPath,
      cacheDir,
      cwd: root,
      entries,
      skipStandaloneCheck,
      tsconfig: path.join(root, "tsconfig.json"),
    });

  const baseContext = BuildExecution.resolveExecutionContext({
    cwd: root,
    plugins: false,
    binary: process.execPath,
  });

  const { TtscCompiler } =
    require("./lib/TtscCompiler.js") as typeof import("../../../../../packages/ttsc/src/TtscCompiler");
  fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    path.join(root, "node_modules", "typescript"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const pids = path.join(root, "check-pids");
  const compiler = new TtscCompiler({
    cwd: root,
    cacheDir,
    tsconfig: path.join(root, "tsconfig.json"),
    plugins: [{ transform: "./plugins/check.cjs" }],
    env: { PROBE_PIDS: pids },
  });
  const file = path.join(root, "src/index.ts");
  for (const value of [42, 43]) {
    const source = `export   const answer = ${value}; // retained\n`;
    fs.writeFileSync(file, source);
    const answer = await compiler.transformAsync();
    assert.equal(answer.type, "success", JSON.stringify(answer).slice(0, 500));
    if (answer.type === "success")
      assert.equal(answer.typescript["src/index.ts"], source);
  }
  const checks = fs.readFileSync(pids, "utf8").trim().split(/\r?\n/);
  assert.equal(checks.length, 2);
  assert.equal(new Set(checks).size, 1);

  // Case 1: Check plugin WITH contributor + linked transform -> 1 shared utility binary.
  const utilityLoad = load(
    [
      { transform: "./plugins/check.cjs" },
      { transform: "./plugins/linked-transform.cjs" },
    ],
    true,
  );
  const utilityCheck = utilityLoad.nativePlugins.find(
    (p) => p.stage === "check",
  )!;
  const utilityTransform = utilityLoad.nativePlugins.find(
    (p) => p.stage === "transform",
  )!;
  assert.equal(utilityCheck.linkedCheck, true);
  assert.equal(utilityCheck.binary, utilityTransform.binary);
  assert.ok(
    Object.prototype.hasOwnProperty.call(
      utilityLoad.pluginSources,
      path.join(root, "contrib-rule"),
    ),
    "pluginSources must include the linked check contributor directory",
  );

  // Warm reload reuses the exact same cached binary and records selection answers.
  const utilityWarm = load(
    [
      { transform: "./plugins/check.cjs" },
      { transform: "./plugins/linked-transform.cjs" },
    ],
    true,
  );
  assert.equal(
    utilityWarm.nativePlugins.find((p) => p.stage === "check")!.binary,
    utilityCheck.binary,
  );

  const utilityExecution = {
    ...baseContext,
    nativePlugins: utilityLoad.nativePlugins,
  };
  const utilityPlan = BuildExecution.planSharedNativeCheck(
    { emit: false },
    utilityExecution,
  );
  assert.ok(utilityPlan);
  const utilityResult = BuildExecution.runSharedNativeCheck(
    utilityPlan,
    utilityExecution,
    BuildTiming.createBuildTiming({}),
  );
  assert.equal(utilityResult.status, 0, utilityResult.stderr);
  assert.match(utilityResult.stderr, /linked-check:evidence-probe/);

  // Case 2: Check plugin WITH contributor + executable transform host declaring preservesCheckSources -> 1 shared binary.
  const execLoad = load(
    [
      { transform: "./plugins/check.cjs" },
      { transform: "./plugins/exec-transform.cjs" },
    ],
    true,
  );
  const execCheck = execLoad.nativePlugins.find((p) => p.stage === "check")!;
  const execTransform = execLoad.nativePlugins.find(
    (p) => p.stage === "transform",
  )!;
  assert.equal(execCheck.linkedCheck, true);
  assert.equal(execCheck.binary, execTransform.binary);

  const execExecution = {
    ...baseContext,
    nativePlugins: execLoad.nativePlugins,
  };
  const execPlan = BuildExecution.planSharedNativeCheck(
    { emit: false },
    execExecution,
  );
  assert.ok(execPlan);
  assert.equal(execPlan.host, execTransform);
  const execResult = BuildExecution.runSharedNativeCheck(
    execPlan,
    execExecution,
    BuildTiming.createBuildTiming({}),
  );
  assert.equal(execResult.status, 0, execResult.stderr);
  assert.match(execResult.stdout, /exec-host-ok/);
  assert.match(execResult.stderr, /linked-check:evidence-probe/);

  // Case 3: Standalone fallback when skipStandaloneCheck declines (e.g. emitting build or watch).
  const execWithStandalone = load(
    [
      { transform: "./plugins/check.cjs" },
      { transform: "./plugins/exec-transform.cjs" },
    ],
    () => false,
  );
  const fallbackCheck = execWithStandalone.nativePlugins.find(
    (p) => p.stage === "check",
  )!;
  const fallbackTransform = execWithStandalone.nativePlugins.find(
    (p) => p.stage === "transform",
  )!;
  assert.equal(fallbackCheck.linkedCheck, true);
  assert.notEqual(fallbackCheck.binary, fallbackTransform.binary);

  // Case 4: Legacy executable transform host WITHOUT preservesCheckSources stays separate.
  const legacyLoad = load(
    [
      { transform: "./plugins/check.cjs" },
      { transform: "./plugins/legacy-exec-transform.cjs" },
    ],
    true,
  );
  const legacyCheck = legacyLoad.nativePlugins.find(
    (p) => p.stage === "check",
  )!;
  const legacyTransform = legacyLoad.nativePlugins.find(
    (p) => p.stage === "transform",
  )!;
  assert.equal(legacyCheck.linkedCheck, undefined);
  assert.notEqual(legacyCheck.binary, legacyTransform.binary);
  assert.equal(
    BuildExecution.planSharedNativeCheck(
      { emit: false },
      { ...baseContext, nativePlugins: legacyLoad.nativePlugins },
    ),
    undefined,
  );
}
