package linthost

import (
  "errors"
  "io"

  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimdw "github.com/microsoft/typescript-go/shim/diagnosticwriter"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// LoadedProgramCheck holds the lint diagnostics and consulted workspace
// boundaries from a check that borrows its Program. The caller owns the
// compiler diagnostics and decides when to release the borrowed generation.
//
// @evidence contracts/common.md#principled-implementation Findings and workspace selection belong to one lint cycle over the borrowed Program.
// @evidence contracts/common.md#clear-and-simple-design The result retains findings and workspace selection together for the host that requested both.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The fields expose actual observations rather than promising a complete compiler-input proof.
// @evidence contracts/common.md#meaningful-documentation Native prose assigns compiler diagnostics and Program lifetime to the caller.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The record transfers native paths from the owners of the observations.
// @evidenceExclude contracts/performance.md#efficient-algorithms The result declares data and performs no work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The result has no generation admission policy.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The CLI adapter owns when and how long it retains this result.
type LoadedProgramCheck struct {
  Diagnostics      []*shimdw.LintDiagnostic
  UnknownRules     []string
  WorkspaceOwner   string
  WorkspaceConfigs []string
  WorkspaceInputs  map[string]string
}

// CheckLoadedProgram runs the lint part of check on an existing generation.
// The supplied checker belongs to native and is exclusively available for
// these synchronous rules. The caller has already checked compiler options
// and project identity and provides the same argv as the lint check command.
//
// @evidence contracts/common.md#principled-implementation Rule loading and workspace scoping use the same code as ordinary lint. Checker queries stay on one borrowed lease and no compiler load or diagnostic pass runs here.
// @evidence contracts/common.md#clear-and-simple-design The borrowed value enters the existing lint cycle while the host retains compiler and result ownership.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The supplied compiler graph and checker are used directly. An absent required checker is rejected.
// @evidence contracts/common.md#meaningful-documentation Native prose states the required lease, compatible inputs and effect boundary.
// @evidence contracts/portability.md#os-neutral-implementation The existing argument parser, project identity and runtime filesystem choose paths and workspace boundaries.
// @evidence contracts/performance.md#efficient-algorithms One rule configuration and lint cycle runs over the selected sources. The compiler, syntax traversal and type queries retain their existing costs, without another Program load or checker allocation here.
// @evidence contracts/performance.md#reuse-equivalent-work The caller supplies an equivalent Program generation and checker. The function does not retain an engine or extend the lease.
// @evidence contracts/performance.md#bound-retention-and-release-resources Temporary rule and workspace state is call-local. Diagnostics may reference source files that the caller already owns. No new checker lease, native handle or subprocess is owned by this operation.
func CheckLoadedProgram(native *shimcompiler.Program, parsed *tsoptions.ParsedCommandLine, checker *shimchecker.Checker, fs vfs.FS, args []string) (LoadedProgramCheck, error) {
  opts, err := parseSubcommandFlagsWithIO("check-serve", args, io.Discard, io.Discard)
  if err != nil {
    return LoadedProgramCheck{}, err
  }
  registerContributorsOnce()
  rules, err := loadRules(opts.pluginsJSON, opts.cwd, opts.tsconfig)
  if err != nil {
    return LoadedProgramCheck{}, err
  }
  engine := NewEngineWithResolver(rules)
  if err := engine.ConfigError(); err != nil {
    return LoadedProgramCheck{}, err
  }
  if engine.needsTypeChecker && checker == nil {
    return LoadedProgramCheck{}, errors.New("@ttsc/lint: the loaded Program has no checker")
  }
  engine.SetSerial(opts.singleThreaded)
  engine.SetCurrentDirectory(opts.cwd)
  prog := &program{
    cwd:             opts.cwd,
    tsProgram:       native,
    parsed:          parsed,
    checker:         checker,
    borrowedChecker: true,
    identity:        normalizeProjectIdentity(opts.projectIdentity, opts.cwd, opts.tsconfig),
    inputReader:     newProjectInputReader(newInputObservationFS(fs)),
  }
  var workspace *workspaceProjects
  var consulted *consultedWorkspaceInputs
  if opts.workspaceProjects {
    consulted = newConsultedWorkspaceInputs(prog.inputReader)
    workspace = discoverWorkspaceProjects(prog.identity.LogicalConfigPath, consulted)
  }
  findings := collectScopedLint(prog, engine, workspace)
  return LoadedProgramCheck{
    Diagnostics:      findingsToLintDiagnostics(findings),
    UnknownRules:     engine.UnknownRules(),
    WorkspaceOwner:   prog.workspaceOwner,
    WorkspaceConfigs: prog.workspaceConfigs,
    WorkspaceInputs:  consulted.snapshot(),
  }, nil
}
