package utility

import (
  "errors"
  "os"
  "path/filepath"
  "slices"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// The linked-plugin registry is process-wide and a manifest entry selects the
// registration at its own position, so the check-serve tests register their
// probes once, in a fixed order: index 0 answers CheckProgram, index 1 is a
// ProgramPlugin without it. A one-entry manifest selects only the checking
// probe; a two-entry manifest adds the mutating one. A check-stage manifest
// also asks the checking probe for diagnostics and delegation.
// The probes from index 2 on are selected by a registration plan.
func init() {
  driver.RegisterPlugin(checkServeCheckingProbe{})
  driver.RegisterPlugin(checkServeProgramPluginProbe{})
  driver.RegisterPlugin(buildServeProjectionProbe{})
  driver.RegisterPlugin(buildServeMutationProbe{})
  driver.RegisterPlugin(buildServeChainProbe{})
  driver.RegisterPlugin(buildServePreambleProbe{})
  driver.RegisterPlugin(failingPreambleProbe{})
}

// checkServeCheckingFailure makes the checking probe fail its next answers.
var checkServeCheckingFailure bool
var checkServeProgramPluginCalls int

// checkServeCheckingProbe would panic if mutated through ApplyProgram, and
// answers CheckProgram with the configured outcome. It reports a file it looked
// for and did not find.
type checkServeCheckingProbe struct{}

func (checkServeCheckingProbe) ApplyProgram(*driver.Program, driver.PluginContext) error {
  panic("check-serve must answer through CheckProgram")
}

func (checkServeCheckingProbe) CheckProgram(program *driver.Program, ctx driver.PluginContext) error {
  ctx.ReportHostInputHash("probe.json", nil)
  if len(program.SourceFiles()) != 1 {
    return errors.New("probe: missing source")
  }
  if checkServeCheckingFailure {
    return errors.New("probe: configured failure")
  }
  return nil
}

// checkServeProgramPluginProbe reads the current source from its ApplyProgram hook.
type checkServeProgramPluginProbe struct{}

func (checkServeProgramPluginProbe) ApplyProgram(program *driver.Program, _ driver.PluginContext) error {
  checkServeProgramPluginCalls++
  if len(program.SourceFiles()) != 1 {
    return errors.New("probe: missing source")
  }
  return nil
}

// checkServeReported notes what each linked check was told about the changes
// since the one before it.
var checkServeReported []checkServeReport

type checkServeReport struct {
  changed  []string
  complete bool
}

func (checkServeCheckingProbe) CheckDiagnostics(program *driver.Program, ctx driver.PluginContext) []driver.Diagnostic {
  changed, complete := program.ReportedChanges()
  checkServeReported = append(checkServeReported, checkServeReport{slices.Clone(changed), complete})
  input := filepath.Join(ctx.Cwd, "pnpm-workspace.yaml")
  if _, err := os.Stat(input); os.IsNotExist(err) {
    ctx.ReportWorkspaceChecks("", nil, map[string]string{input: "missing"})
    return []driver.Diagnostic{{Severity: driver.SeverityError, Message: "probe: workspace removed"}}
  }
  ctx.ReportWorkspaceChecks(ctx.Tsconfig, []string{filepath.Join(ctx.Cwd, "peer", "tsconfig.json")}, map[string]string{input: "file"})
  return []driver.Diagnostic{{Severity: driver.SeverityWarning, Message: "probe: workspace present"}}
}
