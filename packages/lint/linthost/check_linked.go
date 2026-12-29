package linthost

import (
  "encoding/json"
  "fmt"
  "maps"
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// linkedCheckContext is the reporting surface driver.PluginContext exposes to
// the linked lint adapter during CheckDiagnostics.
type linkedCheckContext interface {
  CheckState() *any
  LinkedCheckFileSystem() vfs.FS
  Env(name string) (string, bool)
  ReportHostInput(path string)
  ReportHostInputHash(path string, hash *string)
  ReportHostInputRealpath(path string, physical *string)
  ReportObservationIncomplete()
  ReportWorkspaceChecks(owner string, configs []string, inputs map[string]string)
  ReportLinkedCheckInputProof(proof driver.LinkedCheckInputProof)
}

// CheckLinkedProgram runs lint over a borrowed compiler Program on behalf of
// the linked native host plugin adapter, forwarding diagnostics, unknown-rule
// and workspace warnings, and input/environment observations to context.
//
// @evidence contracts/common.md#principled-implementation Decodes linked arguments and manifest entry, reuses the driver-owned check state slot across cycles, forwards error/warning severities, unknown rules and workspace warnings, and marks observations incomplete whenever a host input lacks a hash or an observed environment variable drifted.
// @evidence contracts/common.md#clear-and-simple-design Keeps linked adapter logic inside linthost so _linked/check.go stays a thin driver registration shim covered by linthost unit tests and Evidence.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Fails explicitly on malformed args/entry or engine errors without fabricating clean results, mutating globals or substituting disk reads for the borrowed Program.
// @evidence contracts/common.md#meaningful-documentation Prose states payload decoding, state slot reuse, diagnostic/warning translation and observation forwarding.
// @evidence contracts/portability.md#os-neutral-implementation Relies on driver.PluginContext's VFS and native paths without OS-name or path-separator assumptions.
// @evidence contracts/performance.md#efficient-algorithms Performs one CheckLoadedProgram call and linear translation over returned diagnostics, warnings and sorted observation keys.
// @evidence contracts/performance.md#reuse-equivalent-work Reuses *LoadedProgramCheckState stored in context.CheckState() across linked check cycles on the same registration slot.
// @evidence contracts/performance.md#bound-retention-and-release-resources Stores at most one replaceable *LoadedProgramCheckState in the driver-owned slot; acquires no handles or goroutines.
func CheckLinkedProgram(program *driver.Program, context driver.PluginContext, payload string) []driver.Diagnostic {
  return checkLinkedProgram(program, context, context.Entry, payload)
}

func checkLinkedProgram(program *driver.Program, context linkedCheckContext, entry driver.PluginEntry, payload string) []driver.Diagnostic {
  var args []string
  if err := json.Unmarshal([]byte(payload), &args); err != nil {
    return failedLinkedCheck(fmt.Errorf("invalid linked check arguments: %w", err))
  }
  manifest, err := json.Marshal([]driver.PluginEntry{entry})
  if err != nil {
    return failedLinkedCheck(fmt.Errorf("invalid linked check entry: %w", err))
  }
  var state *LoadedProgramCheckState
  slot := context.CheckState()
  if slot != nil {
    state, _ = (*slot).(*LoadedProgramCheckState)
  }
  if state == nil {
    state = &LoadedProgramCheckState{}
    if slot != nil {
      *slot = state
    }
  }
  result, err := state.CheckLoadedProgram(
    program.TSProgram,
    program.ParsedConfig,
    program.Checker,
    context.LinkedCheckFileSystem(),
    append(args, "--plugins-json="+string(manifest)),
    LoadedProgramHistory{Declarations: program.MovedDeclarations, Changes: program.ReportedChanges},
  )
  context.ReportWorkspaceChecks(result.WorkspaceOwner, result.WorkspaceConfigs, result.WorkspaceInputs)
  reportLinkedCheckObservations(context, result.Observations)
  if err != nil {
    return failedLinkedCheck(err)
  }
  diagnostics := make([]driver.Diagnostic, 0, len(result.Diagnostics)+len(result.UnknownRules)+len(result.WorkspaceWarnings))
  for _, diagnostic := range result.Diagnostics {
    source, _ := diagnostic.File().(*shimast.SourceFile)
    severity := driver.SeverityWarning
    if diagnostic.IsError() {
      severity = driver.SeverityError
    }
    diagnostics = append(diagnostics, driver.NewLintDiagnostic(source, diagnostic.Pos(), diagnostic.End(), diagnostic.Code(), severity, diagnostic.Message()))
  }
  for _, rule := range result.UnknownRules {
    diagnostics = append(diagnostics, driver.Diagnostic{Severity: driver.SeverityWarning, Message: fmt.Sprintf("@ttsc/lint: ignoring unknown rule %q", rule)})
  }
  for _, sentence := range result.WorkspaceWarnings {
    diagnostics = append(diagnostics, driver.Diagnostic{Severity: driver.SeverityWarning, Message: "@ttsc/lint: " + sentence})
  }
  return diagnostics
}

// reportLinkedCheckObservations carries the lint reader's own observations into
// the compiler generation in deterministic key order.
func reportLinkedCheckObservations(context linkedCheckContext, observed LoadedProgramCheckObservations) {
  complete := observed.Complete
  for _, name := range slices.Sorted(maps.Keys(observed.HostInputRealpaths)) {
    physical := observed.HostInputRealpaths[name]
    if hash, recorded := observed.HostInputHashes[name]; recorded {
      context.ReportHostInputHash(name, hash)
    } else {
      context.ReportHostInput(name)
      complete = false
    }
    context.ReportHostInputRealpath(name, physical)
  }
  for _, name := range slices.Sorted(maps.Keys(observed.EnvironmentInputs)) {
    recorded := observed.EnvironmentInputs[name]
    value, present := context.Env(name)
    if present != (recorded != nil) || present && value != *recorded {
      complete = false
    }
  }
  if !complete {
    context.ReportObservationIncomplete()
  }
  if len(observed.InputObservations) == 0 && len(observed.InputProofFailures) == 0 {
    return
  }
  context.ReportLinkedCheckInputProof(driver.LinkedCheckInputProof{
    Observations: observed.InputObservations,
    Failures:     observed.InputProofFailures,
  })
}

func failedLinkedCheck(err error) []driver.Diagnostic {
  return []driver.Diagnostic{{Severity: driver.SeverityError, Message: "@ttsc/lint: " + err.Error()}}
}
