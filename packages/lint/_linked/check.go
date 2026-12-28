// Package linked registers lint with a host that already owns a compiler Program.
// The native build copies this adapter into its host module on request.
package linked

import (
  "encoding/json"
  "fmt"
  "os"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/linthost"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

func init() { driver.RegisterPlugin(check{}) }

type check struct{}

func (check) CheckDiagnostics(program *driver.Program, context driver.PluginContext) []driver.Diagnostic {
  var args []string
  payload := os.Getenv("TTSC_LINKED_LINT_ARGS")
  if err := json.Unmarshal([]byte(payload), &args); err != nil {
    return failed(fmt.Errorf("invalid linked check arguments: %w", err))
  }
  manifest, err := json.Marshal([]driver.PluginEntry{context.Entry})
  if err != nil {
    return failed(fmt.Errorf("invalid linked check entry: %w", err))
  }
  var state *linthost.LoadedProgramCheckState
  slot := context.CheckState()
  if slot != nil {
    state, _ = (*slot).(*linthost.LoadedProgramCheckState)
  }
  if state == nil {
    state = &linthost.LoadedProgramCheckState{}
    if slot != nil {
      *slot = state
    }
  }
  result, err := state.CheckLoadedProgram(program.TSProgram, program.ParsedConfig, program.Checker, context.LinkedCheckFileSystem(), append(args, "--plugins-json="+string(manifest)), linthost.LoadedProgramHistory{Declarations: program.MovedDeclarations, Changes: program.ReportedChanges})
  context.ReportWorkspaceChecks(result.WorkspaceOwner, result.WorkspaceConfigs, result.WorkspaceInputs)
  reportCheckObservations(context, result.Observations)
  if err != nil {
    return failed(err)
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

// Carry the lint reader's own observations into the compiler generation.
func reportCheckObservations(context driver.PluginContext, observed linthost.LoadedProgramCheckObservations) {
  complete := observed.Complete
  for name, physical := range observed.HostInputRealpaths {
    if hash, recorded := observed.HostInputHashes[name]; recorded {
      context.ReportHostInputHash(name, hash)
    } else {
      context.ReportHostInput(name)
      complete = false
    }
    context.ReportHostInputRealpath(name, physical)
  }
  for name, recorded := range observed.EnvironmentInputs {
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

func failed(err error) []driver.Diagnostic {
  return []driver.Diagnostic{{Severity: driver.SeverityError, Message: "@ttsc/lint: " + err.Error()}}
}
