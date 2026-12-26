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
  diagnostics := make([]driver.Diagnostic, 0, len(result.Diagnostics)+len(result.UnknownRules))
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
  return diagnostics
}

// Carry the lint reader's own observations into the compiler generation.
// Matching wire fields preserve the distinction between raw rule reads and
// decoded compiler predicates.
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
  proof := driver.LinkedCheckInputProof{
    Observations: make(map[string]driver.TransformInputObservation, len(observed.InputObservations)),
    Failures:     observed.InputProofFailures,
  }
  for name, input := range observed.InputObservations {
    next := driver.TransformInputObservation{
      DirectoryExists: input.DirectoryExists,
      FileExists:      input.FileExists,
      Stat:            input.Stat,
    }
    if input.Realpath != nil {
      realpath := driver.TransformInputRealpathObservation(*input.Realpath)
      next.Realpath = &realpath
    }
    if input.ReadFile != nil {
      read := driver.TransformInputReadObservation(*input.ReadFile)
      next.ReadFile = &read
    }
    if input.AccessibleEntries != nil {
      entries := driver.TransformInputEntriesObservation(*input.AccessibleEntries)
      next.AccessibleEntries = &entries
    }
    if len(input.NativePredicates) != 0 {
      next.NativePredicates = make([]driver.NativeInputPredicate, 0, len(input.NativePredicates))
      for _, predicate := range input.NativePredicates {
        next.NativePredicates = append(next.NativePredicates, driver.NativeInputPredicate(predicate))
      }
    }
    proof.Observations[name] = next
  }
  context.ReportLinkedCheckInputProof(proof)
}

func failed(err error) []driver.Diagnostic {
  return []driver.Diagnostic{{Severity: driver.SeverityError, Message: "@ttsc/lint: " + err.Error()}}
}
