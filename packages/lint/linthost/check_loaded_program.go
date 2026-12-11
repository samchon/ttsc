package linthost

import (
  "errors"
  "io"
  "path/filepath"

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
  Observations     LoadedProgramCheckObservations
}

// LoadedProgramCheckObservations carries the rule reads that a borrowed
// compiler Program did not itself observe. A consumer combines both proofs.
//
// @evidence contracts/common.md#principled-implementation Raw rule bytes, native rule and config predicates, physical paths and rule environment reads remain attached to the check that consumed them.
// @evidence contracts/common.md#clear-and-simple-design The owner of the Program receives rule observations separately from its own compiler graph.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The complete flag cannot turn absent compiler observations into proof. Per-path contradictions retain failure reasons.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes observations made during lint from the borrowed compiler's own reads.
// @evidence contracts/portability.md#os-neutral-implementation Input keys use the native absolute filesystem addresses observed by the rule and config readers.
// @evidenceExclude contracts/performance.md#efficient-algorithms This schema carries data. Rule and graph operations own traversal and projection.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The fields record one check. Consumers decide when those facts still hold.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned record belongs to the Program owner and acquires no handle or task.
type LoadedProgramCheckObservations struct {
  Complete           bool
  HostInputHashes    map[string]*string
  HostInputRealpaths map[string]*string
  EnvironmentInputs  map[string]*string
  InputObservations  map[string]transformInputObservation
  InputProofFailures map[string]string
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
// @evidence contracts/performance.md#efficient-algorithms One rule cycle runs over the selected sources. Its observed config and rule inputs are projected once, without another Program load, checker allocation or compiler-input scan.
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
  prog.recordRuleConfigInputs(rules)
  findings, err := collectScopedLint(prog, engine, opts.workspaceProjects, prog.inputReader)
  return LoadedProgramCheck{
    Diagnostics:      findingsToLintDiagnostics(findings),
    UnknownRules:     engine.UnknownRules(),
    WorkspaceOwner:   prog.workspaceOwner,
    WorkspaceConfigs: prog.workspaceConfigs,
    WorkspaceInputs:  prog.workspaceInputs,
    Observations:     prog.loadedProgramCheckObservations(),
  }, err
}

// loadedProgramCheckObservations projects the rule reader's observations.
// The reader's filesystem recorder wraps the borrowed compiler filesystem but
// holds only new rule reads. It does not traverse the compiler Program.
func (p *program) loadedProgramCheckObservations() LoadedProgramCheckObservations {
  hashes, realpaths, complete := p.rawRuleInputs()
  result := LoadedProgramCheckObservations{
    Complete:           complete,
    HostInputHashes:    hashes,
    HostInputRealpaths: realpaths,
    EnvironmentInputs:  lintEnvironmentInputs(),
    InputObservations:  map[string]transformInputObservation{},
    InputProofFailures: map[string]string{},
  }
  observer := p.inputReader.compiler
  for _, name := range observer.observedPaths() {
    observation, failure := observer.predicateProof(name)
    if failure == "" {
      result.InputObservations[filepath.Clean(name)] = observation
    } else {
      result.InputProofFailures[filepath.Clean(name)] = string(failure)
    }
  }
  p.attachRulePredicates(result.InputObservations, result.InputProofFailures, filepath.Clean)
  return result
}
