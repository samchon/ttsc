package linthost

import (
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type fakeLinkedCheckContext struct {
  slot          any
  hasSlot       bool
  fs            vfs.FS
  env           map[string]string
  hostInputs    []string
  hostHashes    map[string]*string
  hostRealpaths map[string]*string
  incomplete    bool
  workspace     struct {
    owner   string
    configs []string
    inputs  map[string]string
  }
  proofs []driver.LinkedCheckInputProof
}

func (f *fakeLinkedCheckContext) CheckState() *any {
  if !f.hasSlot {
    return nil
  }
  return &f.slot
}

func (f *fakeLinkedCheckContext) LinkedCheckFileSystem() vfs.FS { return f.fs }

func (f *fakeLinkedCheckContext) Env(name string) (string, bool) {
  if f.env == nil {
    if recorded, ok := lintEnvironmentInputs()[name]; ok {
      if recorded == nil {
        return "", false
      }
      return *recorded, true
    }
    return os.LookupEnv(name)
  }
  v, ok := f.env[name]
  return v, ok
}

func (f *fakeLinkedCheckContext) ReportHostInput(path string) {
  f.hostInputs = append(f.hostInputs, path)
}

func (f *fakeLinkedCheckContext) ReportHostInputHash(path string, hash *string) {
  if f.hostHashes == nil {
    f.hostHashes = map[string]*string{}
  }
  f.hostHashes[path] = hash
}

func (f *fakeLinkedCheckContext) ReportHostInputRealpath(path string, physical *string) {
  if f.hostRealpaths == nil {
    f.hostRealpaths = map[string]*string{}
  }
  f.hostRealpaths[path] = physical
}

func (f *fakeLinkedCheckContext) ReportObservationIncomplete() { f.incomplete = true }

func (f *fakeLinkedCheckContext) ReportWorkspaceChecks(owner string, configs []string, inputs map[string]string) {
  f.workspace.owner = owner
  f.workspace.configs = configs
  f.workspace.inputs = inputs
}

func (f *fakeLinkedCheckContext) ReportLinkedCheckInputProof(proof driver.LinkedCheckInputProof) {
  f.proofs = append(f.proofs, proof)
}

// TestCheckLinkedForwardsDiagnosticsWarningsAndObservations verifies the linked
// lint host adapter's argument validation, check-state reuse, severity and
// warning translation, and observation completeness forwarding.
//
// @evidence contracts/testing.md#behavioral-verification Exercises CheckLinkedProgram, checkLinkedProgram and reportLinkedCheckObservations directly on real borrowed Programs and crafted observation records.
// @evidence contracts/testing.md#independent-expectations Error and warning severities come from authored lint.config.json rules (typescript/await-thenable as error, no-var as warn, plus an unknown rule and an unreadable sibling package.json); incomplete observation triggers come from the linked-check contract.
// @evidence contracts/testing.md#distinguishing-cases Covers invalid JSON args, unmarshalable plugin entry, nil and populated CheckState slots (verifying engineBuilds == 1 reuse across repeated calls), engine errors, error/warning diagnostics, unknown rules, workspace warnings, missing input hash, env drift and proof-failure forwarding.
// @evidence contracts/testing.md#execution-ownership Runs in-process as a pure Go unit in linthost without building a native host or spawning child processes.
func TestCheckLinkedForwardsDiagnosticsWarningsAndObservations(t *testing.T) {
  // 1. CheckLinkedProgram wrapper + invalid JSON args + unmarshalable entry.
  badArgs := CheckLinkedProgram(&driver.Program{}, driver.PluginContext{}, "{not-json")
  if len(badArgs) != 1 || badArgs[0].Severity != driver.SeverityError || !strings.Contains(badArgs[0].Message, "invalid linked check arguments") {
    t.Fatalf("expected invalid args error, got %+v", badArgs)
  }
  badEntry := CheckLinkedProgram(&driver.Program{}, driver.PluginContext{
    Entry: driver.PluginEntry{Name: "@ttsc/lint", Config: map[string]any{"bad": make(chan int)}},
  }, "[]")
  if len(badEntry) != 1 || badEntry[0].Severity != driver.SeverityError || !strings.Contains(badEntry[0].Message, "invalid linked check entry") {
    t.Fatalf("expected invalid entry error, got %+v", badEntry)
  }

  // 2. Real borrowed Program: error diagnostic, warning diagnostic, unknown rule,
  //    state-slot reuse (engineBuilds == 1 across two calls), and engine failure.
  root := seedLintProject(t, "export async function run() { var value = 1; await value; }\n")
  seedLintRules(t, root, map[string]string{
    "typescript/await-thenable": "error",
    "no-var":                    "warn",
    "not-a-real-rule":           "warn",
  })
  prog, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
  if err != nil || len(diagnostics) != 0 || prog == nil {
    t.Fatalf("load Program: diagnostics=%v err=%v", diagnostics, err)
  }
  defer prog.close()

  driverProgram := &driver.Program{
    TSProgram:    prog.tsProgram,
    ParsedConfig: prog.parsed,
    Checker:      prog.checker,
  }
  entry := driver.PluginEntry{Name: "@ttsc/lint", Stage: "check", Config: map[string]any{}}
  payloadBytes, err := json.Marshal([]string{"--cwd", root})
  if err != nil {
    t.Fatalf("marshal payload: %v", err)
  }
  payload := string(payloadBytes)

  ctx := &fakeLinkedCheckContext{hasSlot: true, fs: osvfs.FS()}
  first := checkLinkedProgram(driverProgram, ctx, entry, payload)
  var sawError, sawWarning, sawUnknown bool
  for _, d := range first {
    switch {
    case d.Code == ruleCode("typescript/await-thenable") && d.Severity == driver.SeverityError:
      sawError = true
    case d.Code == ruleCode("no-var") && d.Severity == driver.SeverityWarning:
      sawWarning = true
    case d.Severity == driver.SeverityWarning && strings.Contains(d.Message, `ignoring unknown rule "not-a-real-rule"`):
      sawUnknown = true
    }
  }
  if !sawError || !sawWarning || !sawUnknown {
    t.Fatalf("expected error, warning, and unknown-rule warning, got %+v", first)
  }
  stored, ok := ctx.slot.(*LoadedProgramCheckState)
  if !ok || stored == nil || stored.engineBuilds != 1 {
    t.Fatalf("expected 1 engine build in CheckState slot, got %#v", ctx.slot)
  }
  if ctx.incomplete || len(ctx.proofs) == 0 {
    t.Fatalf("expected complete observation and input proofs, incomplete=%v proofs=%d", ctx.incomplete, len(ctx.proofs))
  }

  // Work-count guard: second call on the same CheckState slot reuses the built engine.
  second := checkLinkedProgram(driverProgram, ctx, entry, payload)
  if len(second) != len(first) || stored.engineBuilds != 1 {
    t.Fatalf("expected reused engineBuilds==1 across linked calls, builds=%d len=%d", stored.engineBuilds, len(second))
  }

  // Engine failure branch (without checker for typed rule) + nil CheckState slot.
  noChecker := &driver.Program{TSProgram: prog.tsProgram, ParsedConfig: prog.parsed}
  noSlotCtx := &fakeLinkedCheckContext{hasSlot: false, fs: osvfs.FS()}
  failedDiags := checkLinkedProgram(noChecker, noSlotCtx, entry, payload)
  if len(failedDiags) != 1 || failedDiags[0].Severity != driver.SeverityError || !strings.HasPrefix(failedDiags[0].Message, "@ttsc/lint: ") {
    t.Fatalf("expected error diagnostic when checker is unavailable, got %+v", failedDiags)
  }

  // 3. Workspace warning forwarding when a workspace sibling plugin manifest is unreadable.
  workspaceRoot := realProjectPath(t.TempDir())
  writeFile(t, filepath.Join(workspaceRoot, "pnpm-workspace.yaml"), "packages: [packages/*]\n")
  writeFile(t, filepath.Join(workspaceRoot, "package.json"), `{"name":"workspace-root"}`)
  appDir := filepath.Join(workspaceRoot, "packages", "app")
  libDir := filepath.Join(workspaceRoot, "packages", "lib")
  writeFile(t, filepath.Join(appDir, "package.json"), `{"name":"app"}`)
  writeFile(t, filepath.Join(appDir, "tsconfig.json"), `{"compilerOptions":{"noEmit":true,"strict":true,"target":"es2022","module":"esnext","moduleResolution":"bundler"},"files":["src/main.ts"]}`)
  writeFile(t, filepath.Join(appDir, "src", "main.ts"), `export { x } from "../../lib/src/index";`+"\n")
  seedLintRules(t, appDir, map[string]string{"no-var": "warn"})
  writeFile(t, filepath.Join(libDir, "package.json"), `{"name":"lib"}`)
  writeFile(t, filepath.Join(libDir, "tsconfig.json"), `{"compilerOptions":{"plugins":[{"transform":"./tool"}]},"files":["src/index.ts"]}`)
  writeFile(t, filepath.Join(libDir, "tool", "package.json"), `{`)
  writeFile(t, filepath.Join(libDir, "src", "index.ts"), `export const x = 1;`+"\n")
  seedLintRules(t, libDir, map[string]string{"no-debugger": "error"})
  wsProg, wsDiags, err := loadFixtureProgram(t, appDir, loadProgramOptions{forceNoEmit: true})
  if err != nil || len(wsDiags) != 0 || wsProg == nil {
    t.Fatalf("load workspace Program: diagnostics=%v err=%v", wsDiags, err)
  }
  defer wsProg.close()
  wsPayloadBytes, err := json.Marshal([]string{"--cwd", appDir, "--workspace-projects"})
  if err != nil {
    t.Fatalf("marshal workspace payload: %v", err)
  }
  wsCtx := &fakeLinkedCheckContext{
    hasSlot: true,
    slot:    &LoadedProgramCheckState{discovery: suppliedPackages()},
    fs:      osvfs.FS(),
  }
  wsResult := checkLinkedProgram(&driver.Program{TSProgram: wsProg.tsProgram, ParsedConfig: wsProg.parsed}, wsCtx, entry, string(wsPayloadBytes))
  var sawWorkspaceWarning bool
  for _, d := range wsResult {
    if d.Severity == driver.SeverityWarning && strings.Contains(d.Message, "the sources of ") && strings.Contains(d.Message, "package.json") {
      sawWorkspaceWarning = true
    }
  }
  if !sawWorkspaceWarning {
    t.Fatalf("expected workspace warning for broken sibling plugin manifest, got %+v", wsResult)
  }

  // 4. reportLinkedCheckObservations: missing hash, env mismatch, empty proofs, and proof failures.
  recordedVal := "expected"
  physA := "/a/real"
  physB := "/b/real"
  hashA := "abc123"

  obsCtx := &fakeLinkedCheckContext{env: map[string]string{"FOO": "drifted"}}
  reportLinkedCheckObservations(obsCtx, LoadedProgramCheckObservations{
    Complete: true,
    HostInputRealpaths: map[string]*string{
      "/b": &physB,
      "/a": &physA,
    },
    HostInputHashes: map[string]*string{
      "/a": &hashA,
    },
    EnvironmentInputs: map[string]*string{
      "FOO": &recordedVal,
    },
    InputProofFailures: map[string]string{"/b": "unhashed"},
  })
  if !obsCtx.incomplete {
    t.Fatal("expected incomplete observation when hash is missing and env drifted")
  }
  if len(obsCtx.hostInputs) != 1 || obsCtx.hostInputs[0] != "/b" {
    t.Fatalf("expected /b reported via ReportHostInput, got %v", obsCtx.hostInputs)
  }
  if obsCtx.hostHashes["/a"] == nil || *obsCtx.hostHashes["/a"] != hashA {
    t.Fatalf("expected /a hash forwarded, got %v", obsCtx.hostHashes)
  }
  if len(obsCtx.proofs) != 1 || len(obsCtx.proofs[0].Failures) != 1 {
    t.Fatalf("expected proof failure forwarded, got %+v", obsCtx.proofs)
  }

  // Empty observations & failures must not emit an empty LinkedCheckInputProof.
  emptyCtx := &fakeLinkedCheckContext{env: map[string]string{"SAME": "expected"}}
  reportLinkedCheckObservations(emptyCtx, LoadedProgramCheckObservations{
    Complete:          true,
    EnvironmentInputs: map[string]*string{"SAME": &recordedVal},
  })
  if emptyCtx.incomplete || len(emptyCtx.proofs) != 0 {
    t.Fatalf("expected complete with no proof report, incomplete=%v proofs=%+v", emptyCtx.incomplete, emptyCtx.proofs)
  }
}
