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
  // Lint's config and rule reads are distinct from compiler observations.
  context.ReportObservationIncomplete()
  result, err := linthost.CheckLoadedProgram(program.TSProgram, program.ParsedConfig, program.Checker, program.FS, append(args, "--plugins-json="+string(manifest)))
  context.ReportWorkspaceChecks(result.WorkspaceOwner, result.WorkspaceConfigs, result.WorkspaceInputs)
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

func failed(err error) []driver.Diagnostic {
  return []driver.Diagnostic{{Severity: driver.SeverityError, Message: "@ttsc/lint: " + err.Error()}}
}
