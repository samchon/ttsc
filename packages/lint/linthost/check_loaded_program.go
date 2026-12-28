package linthost

import (
  "errors"
  "io"
  "path/filepath"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimdw "github.com/microsoft/typescript-go/shim/diagnosticwriter"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// LoadedProgramCheck holds the lint diagnostics and consulted workspace
// boundaries from a check that borrows its Program. The caller owns the
// compiler diagnostics and decides when to release the borrowed generation.
// UnlintedPackages has one sentence for each workspace package whose sources were
// not linted because a file could not be read. The host shows it as a warning.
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
  UnlintedPackages []string
  WorkspaceOwner   string
  WorkspaceConfigs []string
  WorkspaceInputs  map[string]string
  Observations     LoadedProgramCheckObservations
}

// LoadedProgramCheckObservations carries the rule reads that a borrowed
// compiler Program did not itself observe. A consumer combines both proofs.
// HostInputRealpaths names every raw input, including missing files with a
// nil target. A missing HostInputHashes entry leaves that path unproved.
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
  InputObservations  map[string]inputledger.Observation
  InputProofFailures map[string]string
}

// LoadedProgramHistory answers what moved since the state's previous check. Each
// nil function means that its answer is unknown.
//
// @evidence contracts/common.md#principled-implementation Both answers come from the owner of the generation, which applied the edits and ran the diagnostic pass.
// @evidence contracts/common.md#clear-and-simple-design Two functions let the check ask only for what a rule needs.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown answer repeats the work; it never counts as unchanged.
// @evidence contracts/common.md#meaningful-documentation Native prose states the period each answer covers and the meaning of its absence.
// @evidence contracts/portability.md#os-neutral-implementation Changed paths are native absolute paths, as the launcher's watcher spelled them.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type declares no processing.
// @evidence contracts/performance.md#reuse-equivalent-work The answers let the check keep its type-aware findings and its workspace ownership index.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns what the functions close over.
type LoadedProgramHistory struct {
  // Declarations answers from the diagnostic pass the caller already ran.
  Declarations DeclarationHistory
  // Changes returns the paths that changed on disk, and whether it names all.
  Changes func() (changed []string, complete bool)
}

// LoadedProgramCheckState belongs to one resident check registration. Its
// zero value is ready for serial use. The owner discards it with its Program.
//
// @evidence contracts/common.md#principled-implementation Both the standalone host and the borrower validate the same config, file and package dependencies.
// @evidence contracts/common.md#clear-and-simple-design Only reusable lint state lives here. The caller supplies each compiler generation and its checker.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Entries belong to a single registration and cannot leak through a process-global resolver.
// @evidence contracts/common.md#meaningful-documentation The prose describes initialization, ownership, serialization and release.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This state holds references and counts without touching the filesystem.
// @evidenceExclude contracts/performance.md#efficient-algorithms The operations using this state own validation and traversal.
// @evidence contracts/performance.md#reuse-equivalent-work The engine is reused only for the validated resolver generation, threading choice and directory. Pure AST file findings require the same source and engine; type-scoped findings additionally require the file to sit outside the generation's reverse-dependency affected closure. Both, and the ignore answers of project rules, require the physical paths of the source and of the directories its config patterns are relative to. Per-sibling state follows the same rules. Import targets and their proofs stand while the listings and physical paths of their directories do, and a physical path while no part of it leads elsewhere.
// @evidence contracts/performance.md#bound-retention-and-release-resources Cleanup retains an empty pointer index sized to the current Program while caches need it. Changing file counts replaces the index. Reset drops it with the consumer's file and project results, sibling states and graph. The path index holds the directories of the current Program's sources. Borrowed checks retain only this cycle's import answers and directory proofs. Standalone checks retire targets after their last file reader leaves, including when a sibling disables or delegates lint. No compiler or checker lease is owned here.
type LoadedProgramCheckState struct {
  discovery        *pnpmDiscovery
  ownership        workspaceOwnership
  importTargets    *importTargets
  projectResults   projectResults
  physicalPaths    *physicalPaths
  rules            residentRuleCache
  engine           *Engine
  engineGeneration uint64
  engineSerial     bool
  engineCwd        string
  engineBuilds     int
  fileCache        residentFileLintCache
  sourceIndex      map[*shimast.SourceFile]struct{}
  sourceCount      int
  siblings         map[string]*siblingLintState
  graph            *residentProgramGraph
  environment      *typeEnvironment
}

// followChanges applies the changes reported since the previous check to what
// the state keeps beside the Program's own files.
func (s *LoadedProgramCheckState) followChanges(complete bool, changed []string) {
  s.ownership.follow(complete, changed)
  s.projectResults.follow(complete, changed)
  for _, sibling := range s.siblings {
    sibling.projectResults.follow(complete, changed)
  }
}

func (s *LoadedProgramCheckState) clearResidentLintState() {
  // Once the compiler options are gone, a later load cannot check whether
  // they still justify these findings, even for identical files (#3278).
  if s.importTargets != nil {
    // All readers retire together. There is no next refresh to prepare.
    s.importTargets.standalone = false
    s.importTargets = nil
  }
  s.fileCache.clear()
  s.projectResults.clear()
  // A validated Engine can survive the failed load. Its last selection
  // also holds the previous Program's files, including ignored sources.
  if s.engine != nil {
    s.engine.projectSelection = projectSourceSelection{}
  }
  for key, sibling := range s.siblings {
    sibling.clear()
    delete(s.siblings, key)
  }
  s.siblings = nil
  s.sourceIndex = nil
  s.sourceCount = 0
  if s.graph != nil {
    s.graph.reset()
  }
  s.environment = nil
}

func (s *LoadedProgramCheckState) invalidateTypeState() {
  s.fileCache.invalidateTypeFindings()
  s.projectResults.clear()
  for _, sibling := range s.siblings {
    sibling.invalidateTypeFindings()
    sibling.projectResults.clear()
  }
  if s.graph != nil {
    s.graph.reset()
  }
}

// admitTypeEnvironment withdraws every type-scoped result and every project rule
// result when prog was loaded with other compiler options. Every other
// difference between two generations is a file, a resolution or a module format,
// which the graph compares.
func (s *LoadedProgramCheckState) admitTypeEnvironment(prog *program) {
  next := typeEnvironmentOf(prog)
  if s.environment != nil && !s.environment.equal(next) {
    s.invalidateTypeState()
  }
  s.environment = next
}

// dropAffectedTypeFindings invalidates the stored type-scoped results an edit
// reaches. The graph already describes the new generation, so a file this cycle
// does not get to, as after another package's config error, must not keep a
// result from the old one.
func (s *LoadedProgramCheckState) dropAffectedTypeFindings(affected affectedFileSet) {
  s.fileCache.invalidateAffectedTypeFindings(affected)
  for _, sibling := range s.siblings {
    sibling.invalidateAffectedTypeFindings(affected)
  }
}

func (s *LoadedProgramCheckState) prepareLintCycle(prog *program, engine *Engine, declarations DeclarationHistory) {
  if s.discovery == nil {
    s.discovery = &pnpmDiscovery{}
  }
  if s.siblings == nil {
    s.siblings = make(map[string]*siblingLintState)
  }
  if s.graph == nil {
    s.graph = &residentProgramGraph{}
  }
  prog.discovery = s.discovery
  prog.ownership = &s.ownership
  first := s.importTargets == nil
  if first {
    s.importTargets = newImportTargets()
    s.importTargets.standalone = prog.inputReader == nil
  }
  if s.importTargets.inputs = prog.inputReader; prog.inputReader != nil {
    s.importTargets.beginBorrowed(prog.physicalPaths)
  } else if !first {
    s.importTargets.refresh(physicalPathWorkers())
  }
  prog.importTargets = s.importTargets
  prog.projectResults = &s.projectResults
  prog.siblingStates = s.siblings
  prog.reachedSiblings = nil
  s.fileCache.prepare(engine, prog.cwd)
  prog.fileCache = &s.fileCache
  prog.affectedComputed = false
  prog.affected = affectedFileSet{}
  s.admitTypeEnvironment(prog)
  prog.affectedFn = func() affectedFileSet {
    affected := s.graph.update(programGeneration{
      program:           prog.tsProgram,
      movedDeclarations: declarations,
      checker:           prog.checkerForFile,
    })
    s.dropAffectedTypeFindings(affected)
    return affected
  }
}

// needsSourceIndex avoids indexing a Program when no surviving cache holds
// a source. A sibling can have a whole result without per-file findings.
func (s *LoadedProgramCheckState) needsSourceIndex(prog *program) bool {
  if s.fileCache.size() != 0 {
    return true
  }
  for config, sibling := range s.siblings {
    if _, reached := prog.reachedSiblings[config]; reached && sibling != nil &&
      (len(sibling.cachedFiles) != 0 || sibling.fileCache.size() != 0) {
      return true
    }
  }
  return false
}

func (s *LoadedProgramCheckState) finishLintCycle(prog *program) {
  // Reuse the storage but rebuild membership on every cycle (#2118). Even
  // with the same number of files, an edit can replace a source at its path.
  if s.needsSourceIndex(prog) {
    files := prog.tsProgram.SourceFiles()
    if s.sourceIndex == nil || s.sourceCount != len(files) {
      s.sourceIndex = make(map[*shimast.SourceFile]struct{}, len(files))
      s.sourceCount = len(files)
    }
    defer clear(s.sourceIndex)
    for _, file := range files {
      if file != nil {
        s.sourceIndex[file] = struct{}{}
      }
    }
  } else {
    s.sourceIndex = nil
    s.sourceCount = 0
  }
  s.fileCache.prune(s.sourceIndex)
  for config, sibling := range s.siblings {
    if _, reached := prog.reachedSiblings[config]; !reached {
      sibling.clear()
      delete(s.siblings, config)
      continue
    }
    sibling.prune(s.sourceIndex)
  }
  prog.fileCache = nil
  prog.discovery = nil
  prog.ownership = nil
  prog.importTargets = nil
  prog.projectResults = nil
  if s.importTargets != nil {
    if s.importTargets.inputs != nil {
      s.importTargets.finishBorrowed()
      s.importTargets.inputs = nil
    } else {
      s.importTargets.finishStandalone()
    }
    clear(s.importTargets.listings)
  }
  prog.siblingStates = nil
  prog.reachedSiblings = nil
  prog.affectedFn = nil
  prog.affectedComputed = false
  prog.affected = affectedFileSet{}
}

// CheckLoadedProgram runs the lint part of check on an existing generation.
// The supplied checker belongs to native and is exclusively available for
// these synchronous rules. The caller has already checked compiler options
// and project identity and provides the same argv as the lint check command.
// history says what moved since the previous call; without it every edited file
// counts as changed for its importers, workspace ownership is probed again, and
// so is every directory of a source.
//
// @evidence contracts/common.md#principled-implementation Rule loading and workspace scoping use the same code as ordinary lint. Checker queries stay on one borrowed lease and no compiler load or diagnostic pass runs here.
// @evidence contracts/common.md#clear-and-simple-design The borrowed value enters the existing lint cycle while the host retains compiler and result ownership.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The supplied compiler graph and checker are used directly. An absent required checker is rejected.
// @evidence contracts/common.md#meaningful-documentation Native prose states the required lease, compatible inputs and effect boundary.
// @evidence contracts/portability.md#os-neutral-implementation The existing argument parser, project identity and runtime filesystem choose paths and workspace boundaries.
// @evidence contracts/performance.md#efficient-algorithms One rule cycle runs over the selected sources. Its observed config and rule inputs are projected once, without another Program load, checker allocation or compiler-input scan.
// @evidence contracts/performance.md#reuse-equivalent-work Equal rule policies reuse engines and valid findings. The current resolver supplies config observations even when the engine predates those reads. Program and checker leases end with the call.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each call has its own input reader. Unreached sibling states and dropped SourceFiles are pruned on return. Diagnostics may reference source files that the caller already owns. No new checker lease, native handle or subprocess is owned by this operation.
func (s *LoadedProgramCheckState) CheckLoadedProgram(native *shimcompiler.Program, parsed *tsoptions.ParsedCommandLine, checker *shimchecker.Checker, fs vfs.FS, args []string, history LoadedProgramHistory) (LoadedProgramCheck, error) {
  opts, err := parseSubcommandFlagsWithIO("check-serve", args, io.Discard, io.Discard)
  if err != nil {
    return LoadedProgramCheck{}, err
  }
  // The owner reports each change once, so the state follows it before anything
  // below can fail.
  var changed []string
  complete := false
  if history.Changes != nil {
    changed, complete = history.Changes()
  }
  s.followChanges(complete, changed)
  physicalPaths := s.followPhysicalPaths(complete, changed)
  registerContributorsOnce()
  engine, rules, err := s.acquireEngine(opts)
  if err != nil {
    return LoadedProgramCheck{}, err
  }
  if engine.needsTypeChecker && checker == nil {
    return LoadedProgramCheck{}, errors.New("@ttsc/lint: the loaded Program has no checker")
  }
  prog := &program{
    cwd:             opts.cwd,
    tsProgram:       native,
    parsed:          parsed,
    checker:         checker,
    borrowedChecker: true,
    identity:        normalizeProjectIdentity(opts.projectIdentity, opts.cwd, opts.tsconfig),
    inputReader:     newProjectInputReader(inputledger.New(fs)),
    physicalPaths:   physicalPaths,
  }
  prog.recordRuleConfigInputs(rules)
  s.prepareLintCycle(prog, engine, history.Declarations)
  defer s.finishLintCycle(prog)
  findings, err := collectScopedLint(prog, engine, opts.workspaceProjects, prog.inputReader)
  if err != nil {
    // Repair watches survive a failed sibling load, but partial reads
    // cannot certify a completed lint cycle.
    prog.inputReader.Unavailable()
  }
  return LoadedProgramCheck{
    Diagnostics:      findingsToLintDiagnostics(findings),
    UnknownRules:     prog.unknownRules(engine),
    UnlintedPackages: prog.unlintedPackages,
    WorkspaceOwner:   prog.workspaceOwner,
    WorkspaceConfigs: prog.workspaceConfigs,
    WorkspaceInputs:  prog.workspaceInputs,
    Observations:     prog.loadedProgramCheckObservations(),
  }, err
}

// followPhysicalPaths returns the path index the borrowed generations share,
// after it followed the reported changes.
func (s *LoadedProgramCheckState) followPhysicalPaths(complete bool, changed []string) *physicalPaths {
  if s.physicalPaths == nil {
    s.physicalPaths = newPhysicalPaths()
  } else {
    s.physicalPaths.follow(complete, changed)
  }
  return s.physicalPaths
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
    InputObservations:  map[string]inputledger.Observation{},
    InputProofFailures: map[string]string{},
  }
  observer := p.inputReader.compiler
  for _, name := range observer.Paths() {
    observation, failure := observer.Prove(name)
    if failure == "" {
      result.InputObservations[filepath.Clean(name)] = observation
    } else {
      result.InputProofFailures[filepath.Clean(name)] = string(failure)
    }
  }
  p.attachRulePredicates(result.InputObservations, result.InputProofFailures, filepath.Clean)
  return result
}
