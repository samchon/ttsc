//go:build !js || !wasm

package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestCheckSingleProgramWorkspaceLint verifies sibling workspace packages are
// linted in-process on the consumer's single TypeScript-Go Program using only
// each sibling's @ttsc/lint plugin configuration.
//
//  1. Check a NodeNext consumer importing a CommonJS sibling with its own
//     lint rules, a sibling without @ttsc/lint, and a sibling with enabled:false,
//     asserting one Program load, zero delegated configs, and isolated rules.
//  2. Edit only the consumer source and assert unaffected sibling reuse, then
//     edit the sibling's lint config and assert warm re-lint and observation.
//  3. Verify lazy standalone checker creation and borrowed CheckLoadedProgram
//     when an AST-only consumer imports a sibling using a project rule via
//     tsconfig extends + configFile.
//  4. Verify a sibling declaring an uncompiled Go contributor falls back to
//     WorkspaceConfigs while an ordinary unknown-rule typo warns in-process.
//  5. Break the manifest of a sibling's local plugin and require each kind of
//     check to pass with one line on it, until the manifest is repaired. Beside
//     a dependency on @ttsc/lint the sibling is linted, with another line.
//
// @evidence contracts/testing.md#behavioral-verification Drives real residentCheckState, RunCheckWithIO, and LoadedProgramCheckState.CheckLoadedProgram cycles over temporary pnpm workspaces, verifying single-Program telemetry, per-sibling diagnostics, warm whole-sibling reuse, workspace input observations, lazy checker allocation, and missing-contributor fallback.
// @evidence contracts/testing.md#independent-expectations Authored var, debugger, console.log, await-number, project-rule, unknown-rule, and contributor configs independently fix every expected diagnostic, reuse counter, observation digest, and fallback config path.
// @evidence contracts/testing.md#distinguishing-cases Contrasts an enabled CommonJS sibling under a NodeNext consumer, a sibling without @ttsc/lint, a sibling with enabled:false overriding package.json, a consumer-only edit vs sibling lint-config edit, a lazy standalone checker under an AST-only consumer, a borrowed Program check, and an uncompiled contributor vs a genuine unknown-rule typo.
// @evidence contracts/testing.md#execution-ownership Executes in-process native lint host entry points over temporary directories without spawning external ttsc builds or daemons; TestMain registers the project rule.
func TestCheckSingleProgramWorkspaceLint(t *testing.T) {
  runBesideOthers(t)
  t.Run("different-module-and-rules-one-program", func(t *testing.T) {
    t.Parallel()
    root := realProjectPath(t.TempDir())
    app := filepath.Join(root, "app")
    api := filepath.Join(root, "packages", "api")
    quiet := filepath.Join(root, "packages", "quiet")
    disabled := filepath.Join(root, "packages", "disabled")

    writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, packages/*]\n")
    writeFile(t, filepath.Join(root, "package.json"), `{"name":"workspace-root","private":true}`)
    writeFile(t, filepath.Join(app, "package.json"), `{"name":"app","type":"module","devDependencies":{"@ttsc/lint":"workspace:*"}}`)
    writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"module":"NodeNext","moduleResolution":"NodeNext","strict":true,"noEmit":true},"files":["src/main.ts"]}`)
    writeFile(t, filepath.Join(app, "src", "main.ts"), strings.Join([]string{
      `import { apiValue } from "../../packages/api/src/index.js";`,
      `import { quietValue } from "../../packages/quiet/src/index.js";`,
      `import { disabledValue } from "../../packages/disabled/src/index.js";`,
      `export var consumerVar = apiValue + quietValue + disabledValue;`,
    }, "\n")+"\n")
    seedLintRules(t, app, map[string]string{"no-var": "error"})

    // CommonJS sibling with @ttsc/lint in devDependencies and its own AST + type-aware rules.
    writeFile(t, filepath.Join(api, "package.json"), `{"name":"api","devDependencies":{"@ttsc/lint":"workspace:*"}}`)
    writeFile(t, filepath.Join(api, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"module":"CommonJS","strict":true},"files":["src/index.ts"]}`)
    writeFile(t, filepath.Join(api, "src", "index.ts"), strings.Join([]string{
      `export var apiValue = 1;`,
      `export async function runApi() {`,
      `  debugger;`,
      `  console.log(apiValue);`,
      `  return await apiValue;`,
      `}`,
    }, "\n")+"\n")
    seedLintRules(t, api, map[string]string{
      "no-debugger":               "error",
      "typescript/await-thenable": "error",
    })

    // Sibling without @ttsc/lint at all: must not be linted by consumer rules or delegated.
    writeFile(t, filepath.Join(quiet, "package.json"), `{"name":"quiet"}`)
    writeFile(t, filepath.Join(quiet, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"module":"CommonJS"},"files":["src/index.ts"]}`)
    writeFile(t, filepath.Join(quiet, "src", "index.ts"), "export var quietValue = 2;\ndebugger;\n")

    // Sibling with @ttsc/lint in package.json but enabled: false in tsconfig.json.
    writeFile(t, filepath.Join(disabled, "package.json"), `{"name":"disabled","dependencies":{"@ttsc/lint":"workspace:*"}}`)
    writeFile(t, filepath.Join(disabled, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"module":"CommonJS","plugins":[{"transform":"@ttsc/lint","enabled":false}]},"files":["src/index.ts"]}`)
    writeFile(t, filepath.Join(disabled, "src", "index.ts"), "export var disabledValue = 3;\ndebugger;\n")
    seedLintRules(t, disabled, map[string]string{"no-debugger": "error"})

    opts, err := parseFixtureFlags("check-serve", []string{
      "--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects",
    }, nil, nil)
    if err != nil {
      t.Fatal(err)
    }
    opts.noEmit = true
    state := workspaceCheckState()
    defer state.close()

    first := state.run(opts, false)
    if first.Status != 2 || first.Telemetry.ProgramLoads != 1 || len(first.WorkspaceConfigs) != 0 {
      t.Fatalf("first check: status=%d loads=%d configs=%v\n%s", first.Status, first.Telemetry.ProgramLoads, first.WorkspaceConfigs, first.Stderr)
    }
    if strings.Count(first.Stderr, "[no-var]") != 1 || !strings.Contains(first.Stderr, "main.ts") {
      t.Fatalf("expected exactly one consumer [no-var] on main.ts:\n%s", first.Stderr)
    }
    if strings.Count(first.Stderr, "[no-debugger]") != 1 || strings.Count(first.Stderr, "[typescript/await-thenable]") != 1 {
      t.Fatalf("expected sibling api [no-debugger] and [typescript/await-thenable]:\n%s", first.Stderr)
    }
    if strings.Contains(first.Stderr, "packages/quiet") || strings.Contains(first.Stderr, "packages/disabled") {
      t.Fatalf("quiet and disabled siblings must produce no diagnostics:\n%s", first.Stderr)
    }
    apiLintConfig := filepath.Join(api, "lint.config.json")
    if obs := workspaceInputObservation(first.WorkspaceInputs, apiLintConfig); !strings.HasPrefix(obs, "sha256:") {
      t.Fatalf("expected sibling lint.config.json sha256 in WorkspaceInputs, got %q in %v", obs, first.WorkspaceInputs)
    }

    // Consumer-only edit must reuse the unaffected sibling in O(1) on the same warm Program.
    mainFile := filepath.Join(app, "src", "main.ts")
    writeFile(t, mainFile, strings.Join([]string{
      `import { apiValue } from "../../packages/api/src/index.js";`,
      `import { quietValue } from "../../packages/quiet/src/index.js";`,
      `import { disabledValue } from "../../packages/disabled/src/index.js";`,
      `export const consumerConst = apiValue + quietValue + disabledValue;`,
    }, "\n")+"\n")
    second := state.run(opts, state.apply(serveCheckRequest{Changed: []string{mainFile}}))
    if second.Status != 2 || second.Telemetry.ProgramLoads != 1 || !second.Telemetry.Reused || len(second.WorkspaceConfigs) != 0 {
      t.Fatalf("second check: status=%d loads=%d reused=%t configs=%v\n%s", second.Status, second.Telemetry.ProgramLoads, second.Telemetry.Reused, second.WorkspaceConfigs, second.Stderr)
    }
    if strings.Contains(second.Stderr, "[no-var]") {
      t.Fatalf("consumer var was fixed, unexpected [no-var]:\n%s", second.Stderr)
    }
    if strings.Count(second.Stderr, "[no-debugger]") != 1 || strings.Count(second.Stderr, "[typescript/await-thenable]") != 1 {
      t.Fatalf("sibling api findings must persist on consumer edit:\n%s", second.Stderr)
    }
    apiConfigPath := filepath.Join(api, "tsconfig.json")
    sibState := state.siblings[apiConfigPath]
    if sibState == nil || sibState.wholeHits.Load() != 1 {
      t.Fatalf("unaffected sibling api must reuse whole-sibling findings: state=%v hits=%d", sibState, func() int64 {
        if sibState == nil {
          return -1
        }
        return sibState.wholeHits.Load()
      }())
    }

    // Edit sibling api's lint.config.json: must re-lint on the same warm Program and update WorkspaceInputs.
    beforeDigest := workspaceInputObservation(second.WorkspaceInputs, apiLintConfig)
    seedLintRules(t, api, map[string]string{"no-console": "error"})
    third := state.run(opts, state.apply(serveCheckRequest{}))
    if third.Status != 2 || third.Telemetry.ProgramLoads != 1 || len(third.WorkspaceConfigs) != 0 {
      t.Fatalf("third check: status=%d loads=%d configs=%v\n%s", third.Status, third.Telemetry.ProgramLoads, third.WorkspaceConfigs, third.Stderr)
    }
    if strings.Contains(third.Stderr, "[no-debugger]") || strings.Count(third.Stderr, "[no-console]") != 1 {
      t.Fatalf("sibling api config edit did not take effect:\n%s", third.Stderr)
    }
    afterDigest := workspaceInputObservation(third.WorkspaceInputs, apiLintConfig)
    if afterDigest == "" || afterDigest == beforeDigest {
      t.Fatalf("sibling lint.config.json observation did not update: before=%q after=%q", beforeDigest, afterDigest)
    }
  })

  t.Run("lazy-checker-and-borrowed-program", func(t *testing.T) {
    t.Parallel()
    root := realProjectPath(t.TempDir())
    app := filepath.Join(root, "app")
    api := filepath.Join(root, "packages", "api")
    writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, packages/*]\n")
    writeFile(t, filepath.Join(root, "package.json"), `{"name":"workspace-root"}`)
    writeFile(t, filepath.Join(root, "tsconfig.base.json"), `{
      // Base config with explicit @ttsc/lint and custom configFile.
      "compilerOptions": {
        "skipDefaultLibCheck": true,
        "plugins": [{"transform": "@ttsc/lint", "configFile": "./custom-lint.json"}],
      }
    }`)
    writeFile(t, filepath.Join(app, "package.json"), `{"name":"app"}`)
    writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"strict":true},"files":["src/main.ts"]}`)
    writeFile(t, filepath.Join(app, "src", "main.ts"), `export { apiValue } from "../../packages/api/src/index";`+"\n")
    // Consumer is AST-only (prog.checker starts nil!).
    seedLintRules(t, app, map[string]string{"no-var": "error"})

    writeFile(t, filepath.Join(api, "package.json"), `{"name":"api"}`)
    writeFile(t, filepath.Join(api, "tsconfig.json"), `{"extends":"../../tsconfig.base.json","files":["src/index.ts"]}`)
    writeFile(t, filepath.Join(api, "custom-lint.json"), `{"rules":{"`+siblingProjectWitnessRuleName+`":"error"}}`)
    writeFile(t, filepath.Join(api, "src", "index.ts"), "export const apiValue = 1;\n")

    report := filepath.Join(root, "check.json")
    var stdout, stderr bytes.Buffer
    status := fixtureProcess.checkProject([]string{
      "--cwd", app, "--tsconfig", filepath.Join(app, "tsconfig.json"), "--plugins-json", lintManifest(t),
      "--workspace-projects", "--check-observations-json", report,
    }, &stdout, &stderr, suppliedPackages(), nil)
    if status != 2 || !strings.Contains(stderr.String(), "sibling-project:api") {
      t.Fatalf("lazy standalone checker for sibling project rule failed: status=%d\n%s", status, stderr.String())
    }
    rawReport, err := os.ReadFile(report)
    if err != nil {
      t.Fatal(err)
    }
    var obs struct {
      WorkspaceConfigs     []string          `json:"workspaceConfigs"`
      WorkspaceInputs      map[string]string `json:"workspaceInputs"`
      ObservationsComplete *bool             `json:"observationsComplete"`
    }
    if err := json.Unmarshal(rawReport, &obs); err != nil {
      t.Fatal(err)
    }
    if len(obs.WorkspaceConfigs) != 0 {
      t.Fatalf("expected 0 delegated configs, got %v", obs.WorkspaceConfigs)
    }
    if obs.ObservationsComplete != nil && !*obs.ObservationsComplete {
      t.Fatalf("expected complete check observations: %s", string(rawReport))
    }
    for _, watched := range []string{
      filepath.Join(api, "tsconfig.json"),
      filepath.Join(root, "tsconfig.base.json"),
      filepath.Join(api, "custom-lint.json"),
    } {
      if got := workspaceInputObservation(obs.WorkspaceInputs, watched); !strings.HasPrefix(got, "sha256:") {
        t.Fatalf("expected sha256 observation for %s, got %q in %v", watched, got, obs.WorkspaceInputs)
      }
    }

    // Borrowed CheckLoadedProgram path must also lint the sibling on 1 Program.
    prog, diags, err := loadProgram(app, "tsconfig.json", loadProgramOptions{forceNoEmit: true, needsRuleChecker: true, process: fixtureProcess})
    if err != nil || len(diags) != 0 || prog == nil {
      t.Fatalf("loadProgram: diags=%v err=%v", diags, err)
    }
    defer prog.close()
    borrowedState := LoadedProgramCheckState{discovery: suppliedPackages()}
    borrowed, err := borrowedState.CheckLoadedProgram(prog.tsProgram, prog.parsed, prog.checker, osvfs.FS(), []string{
      "--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects",
    }, LoadedProgramHistory{})
    if err != nil {
      t.Fatalf("CheckLoadedProgram: %v", err)
    }
    if len(borrowed.WorkspaceConfigs) != 0 || !borrowed.Observations.Complete {
      t.Fatalf("borrowed check: configs=%v complete=%t", borrowed.WorkspaceConfigs, borrowed.Observations.Complete)
    }
    foundWitness := false
    for _, diag := range borrowed.Diagnostics {
      if strings.Contains(diag.Message(), "sibling-project:api") {
        foundWitness = true
      }
    }
    if !foundWitness {
      t.Fatalf("borrowed check missing sibling project diagnostic: %+v", borrowed.Diagnostics)
    }

    // Only the sibling needs a checker, and a borrowed Program builds none.
    without := LoadedProgramCheckState{discovery: suppliedPackages()}
    if _, err := without.CheckLoadedProgram(prog.tsProgram, prog.parsed, nil, osvfs.FS(), []string{
      "--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects",
    }, LoadedProgramHistory{}); err == nil || !strings.Contains(err.Error(), "the loaded Program has no checker") {
      t.Fatalf("a sibling that needs a checker ran without one: %v", err)
    }
  })

  t.Run("missing-compiled-contributor-falls-back", func(t *testing.T) {
    t.Parallel()
    root := realProjectPath(t.TempDir())
    app := filepath.Join(root, "app")
    custom := filepath.Join(root, "packages", "custom")
    typo := filepath.Join(root, "packages", "typo")
    writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, packages/*]\n")
    writeFile(t, filepath.Join(root, "package.json"), `{"name":"workspace-root"}`)
    writeFile(t, filepath.Join(root, "tsconfig.json"), `{"files":["app/src/main.ts"]}`)
    writeFile(t, filepath.Join(app, "package.json"), `{"name":"app"}`)
    writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"strict":true},"files":["src/main.ts"]}`)
    writeFile(t, filepath.Join(app, "src", "main.ts"), strings.Join([]string{
      `export { customVal } from "../../packages/custom/src/index";`,
      `export { typoVal } from "../../packages/typo/src/index";`,
    }, "\n")+"\n")
    seedLintRules(t, app, map[string]string{"no-var": "error"})

    writeFile(t, filepath.Join(custom, "package.json"), `{"name":"custom","devDependencies":{"@ttsc/lint":"workspace:*"}}`)
    writeFile(t, filepath.Join(custom, "tsconfig.json"), `{"files":["src/index.ts"]}`)
    writeFile(t, filepath.Join(custom, "lint.config.json"), `{
      "plugins": {"custom": {"source": "./rules"}},
      "rules": {"custom/no-foo": "error"}
    }`)
    writeFile(t, filepath.Join(custom, "src", "index.ts"), "export const customVal = 1;\n")

    writeFile(t, filepath.Join(typo, "package.json"), `{"name":"typo","devDependencies":{"@ttsc/lint":"workspace:*"}}`)
    writeFile(t, filepath.Join(typo, "tsconfig.json"), `{"files":["src/index.ts"]}`)
    writeFile(t, filepath.Join(typo, "lint.config.json"), `{"rules":{"no-varr":"error"}}`)
    writeFile(t, filepath.Join(typo, "src", "index.ts"), "export const typoVal = 2;\n")

    report := filepath.Join(root, "check.json")
    var stdout, stderr bytes.Buffer
    status := fixtureProcess.checkProject([]string{
      "--cwd", app, "--tsconfig", filepath.Join(app, "tsconfig.json"), "--plugins-json", lintManifest(t),
      "--workspace-projects", "--check-observations-json", report,
    }, &stdout, &stderr, suppliedPackages(), nil)
    result := readWorkspaceDelegationReport(t, status, report, stderr.String())

    wantDelegated := []string{filepath.Join(custom, "tsconfig.json")}
    if status != 0 || !slices.Equal(result.WorkspaceConfigs, wantDelegated) {
      t.Fatalf("status=%d configs=%v want=%v\n%s", status, result.WorkspaceConfigs, wantDelegated, stderr.String())
    }
    if owner := filepath.Join(app, "tsconfig.json"); result.WorkspaceOwner != owner {
      t.Fatalf("workspace owner=%q want=%q", result.WorkspaceOwner, owner)
    }
    if !strings.Contains(stderr.String(), `ignoring unknown rule "no-varr"`) {
      t.Fatalf("expected unknown rule warning for typo sibling:\n%s", stderr.String())
    }
  })

  t.Run("unread-plugin-manifest-warns", func(t *testing.T) {
    t.Parallel()
    root := realProjectPath(t.TempDir())
    app := filepath.Join(root, "app")
    api := filepath.Join(root, "packages", "api")
    manifest := filepath.Join(api, "tool", "package.json")
    writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, packages/*]\n")
    writeFile(t, filepath.Join(root, "package.json"), `{"name":"workspace-root"}`)
    writeFile(t, filepath.Join(app, "package.json"), `{"name":"app"}`)
    writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"strict":true},"files":["src/main.ts"]}`)
    writeFile(t, filepath.Join(app, "src", "main.ts"), `export { apiValue } from "../../packages/api/src/index";`+"\n")
    seedLintRules(t, app, map[string]string{"no-var": "error"})
    writeFile(t, filepath.Join(api, "package.json"), `{"name":"api"}`)
    writeFile(t, filepath.Join(api, "tsconfig.json"), `{"compilerOptions":{"plugins":[{"transform":"./tool"}]},"files":["src/index.ts"]}`)
    writeFile(t, filepath.Join(api, "src", "index.ts"), "export const apiValue = 1;\ndebugger;\n")
    writeFile(t, manifest, `{`)
    seedLintRules(t, api, map[string]string{"no-debugger": "error"})

    sentence := "the sources of " + filepath.Join(api, "tsconfig.json") + " are not linted: parse " + manifest + ": "
    warnsOnce := func(name string, status int, output string) {
      t.Helper()
      if status != 0 || strings.Count(output, "@ttsc/lint: "+sentence) != 1 || strings.Contains(output, "[no-debugger]") {
        t.Fatalf("%s: status=%d, want 0 and one warning on %s:\n%s", name, status, manifest, output)
      }
    }
    args := []string{"--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects"}

    var stdout, stderr bytes.Buffer
    status := fixtureProcess.checkProject(append([]string{
      "--tsconfig", filepath.Join(app, "tsconfig.json"), "--check-observations-json", filepath.Join(root, "check.json"),
    }, args...), &stdout, &stderr, suppliedPackages(), nil)
    warnsOnce("one check", status, stderr.String())

    opts, err := parseFixtureFlags("check-serve", args, nil, nil)
    if err != nil {
      t.Fatal(err)
    }
    opts.noEmit = true
    state := workspaceCheckState()
    defer state.close()
    first := state.run(opts, false)
    warnsOnce("resident check", first.Status, first.Stderr)
    second := state.run(opts, state.apply(serveCheckRequest{}))
    warnsOnce("repeated resident check", second.Status, second.Stderr)

    linked := LoadedProgramCheckState{discovery: suppliedPackages()}
    borrowed, err := linked.CheckLoadedProgram(state.program.tsProgram, state.program.parsed, nil, osvfs.FS(), args, LoadedProgramHistory{})
    if err != nil || len(borrowed.Diagnostics) != 0 || len(borrowed.WorkspaceWarnings) != 1 || !strings.HasPrefix(borrowed.WorkspaceWarnings[0], sentence) {
      t.Fatalf("borrowed check: diagnostics=%d warnings=%q err=%v", len(borrowed.Diagnostics), borrowed.WorkspaceWarnings, err)
    }

    writeFile(t, manifest, `{"name":"@ttsc/lint"}`)
    repaired := state.run(opts, state.apply(serveCheckRequest{}))
    if repaired.Status != 2 || strings.Count(repaired.Stderr, "[no-debugger]") != 1 || strings.Contains(repaired.Stderr, "the sources of ") {
      t.Fatalf("repaired manifest: status=%d\n%s", repaired.Status, repaired.Stderr)
    }

    // A dependency names the rules where the plugin cannot be read.
    dependency := filepath.Join(api, "package.json")
    writeFile(t, manifest, `{`)
    writeFile(t, dependency, `{"name":"api","devDependencies":{"@ttsc/lint":"workspace:*"}}`)
    depends := state.run(opts, state.apply(serveCheckRequest{Changed: []string{dependency}}))
    linted := "@ttsc/lint: the sources of " + filepath.Join(api, "tsconfig.json") + " are linted, but an unread file may name other rules: parse " + manifest + ": "
    if depends.Status != 2 || strings.Count(depends.Stderr, "[no-debugger]") != 1 || strings.Count(depends.Stderr, linted) != 1 || strings.Contains(depends.Stderr, "are not linted") {
      t.Fatalf("dependency beside a broken plugin: status=%d\n%s", depends.Status, depends.Stderr)
    }
  })
}
