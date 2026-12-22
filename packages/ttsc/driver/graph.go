package driver

import (
  "maps"
  "path/filepath"
  "slices"
  "sort"
  "strings"

  "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/ttsc/driver/globalinputs"
)

// bundledScheme prefixes the virtual paths of the TypeScript-Go standard
// library files embedded in the binary. They are not filesystem inputs — they
// change only with the compiler itself — so the reference graph excludes them.
const bundledScheme = "bundled:///"

// TransformGraph is the host-owned reference-graph section of a transform
// envelope (`graph` in the stdout JSON). It reports the loaded compiler
// program's references, global contributors, configuration ancestry and
// resolver observations. Consumers choose graph inputs alongside independent
// plugin and host inputs; this graph alone does not certify every dependency
// of an arbitrary plugin's transformed output or continued filesystem freshness:
//
//   - Edges maps each file to its direct resolved references — imports,
//     re-exports, `/// <reference>` targets, type reference directives, and
//     ambient-module declaration files, type-only edges included. A leaf file
//     has an empty list so the node and its compiler-time input proof remain
//     explicit. Consumers that need a flat per-file graph list compute the
//     reachability closure themselves.
//   - Globals lists the files that contribute to the global scope (ambient
//     declaration files, script files, global augmentations, `typeRoots`
//     entries and UMD exports) and the files their declared types come from.
//     An inferred or unresolved type brings in everything its file references.
//   - Configs lists the project tsconfig followed by its `extends` ancestry.
//   - Candidates maps each importing file to the resolution probes that precede
//     or otherwise participate in its selected module and type-reference
//     results. They are a separate class from resolved edges: a predicate or
//     package manifest changing can change an unchanged reference's meaning.
//   - ResolutionInputs lists automatic type discovery and resolution inputs
//     whose state can affect every source file, including compiler response files and type-root directory
//     membership.
//   - InputObservations preserves the independent filesystem predicates the
//     compiler actually asked. InputHashes and InputRealpaths retain the legacy
//     collapsed content/identity projection for older consumers.
//   - InputProofFailures gives a stable reason when a realized member lacks
//     proof or a replayed resolver predicate changed.
//   - UseCaseSensitiveFileNames is the case policy the compiler matched the
//     project's root specs and compared paths with, so a host deciding the
//     same membership uses the compiler's policy rather than a guess from the
//     platform.
//   - ContentMapperInputs lists mapper manifests and upstream-declared dynamic
//     dependencies for every output. They are declarations, not observed reads,
//     and require independent before/after dependency witnesses.
//
// A failed-load recovery graph contains only the CLI/config predicates observed
// before Program construction failed. Empty source/config lists and absent
// membership settings supply no completed Program authority. Failure status and
// explicit observation limitations remain in the containing response.
//
// Keys and values use the same convention as the envelope's `typescript`
// map: project-relative slash paths, falling back to slash-normalized
// absolute paths outside the project root (see TransformOutputKey).
//
// @evidence contracts/common.md#principled-implementation Resolved references, globals, resolver predicates, and proof failures retain distinct meanings in the envelope.
// @evidence contracts/common.md#clear-and-simple-design Each field carries one input class or observation projection under the shared key convention.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Compiler observations and explicit failures replace guessed dependencies or assumed validity.
// @evidence contracts/common.md#meaningful-documentation Native prose defines the input classes, leaf semantics, case policy, and key convention following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation The reported compiler case policy is distinct from slash-normalized protocol keys and reported native realpaths carried by observations/InputRealpaths. Native VFS realpath errors can retain lexical spelling, so presence alone does not certify physical alias resolution. TransformOutputKey preserves cwd-relative or outside-root/cross-volume absolute coordinates; neither protocol spelling nor absent proof establishes capabilities from an OS name.
// @evidenceExclude contracts/performance.md#efficient-algorithms Graph construction owns traversal; this type describes the result.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This schema carries proof without coordinating artifact reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller-owned value owns no resident cache or resource.
type TransformGraph struct {
  // CompilationSnapshot identifies the shared read-once view of every native stage.
  // It authorizes fresh delivery, not reuse after the disk changes.
  CompilationSnapshot string `json:"compilationSnapshot,omitempty"`
  // Membership is the effective native root-admission and output-exclusion policy.
  Membership *TransformMembership `json:"membership,omitempty"`
  // ContentMapperInputs are declared project dependencies, not observed reads.
  // Consumers witness them before compilation independently of graph proof.
  ContentMapperInputs       []string                             `json:"contentMapperInputs,omitempty"`
  Edges                     map[string][]string                  `json:"edges"`
  Globals                   []string                             `json:"globals"`
  Configs                   []string                             `json:"configs"`
  Candidates                map[string][]string                  `json:"candidates,omitempty"`
  ResolutionInputs          []string                             `json:"resolutionInputs,omitempty"`
  InputObservations         map[string]TransformInputObservation `json:"inputObservations,omitempty"`
  InputHashes               map[string]*string                   `json:"inputHashes,omitempty"`
  InputRealpaths            map[string]*string                   `json:"inputRealpaths,omitempty"`
  InputProofFailures        map[string]string                    `json:"inputProofFailures,omitempty"`
  UseCaseSensitiveFileNames bool                                 `json:"useCaseSensitiveFileNames"`

  // What UpdateTransformGraph carries forward: the resolution answers before
  // global inputs and compiler arguments joined them.
  universal          []string
  universalFailure   bool
  resolutionFailures map[string]string
}

// LinkedCheckInputProof carries extra filesystem observations made by linked
// checks. Paths are native and absolute. The observations live only until the
// linked check is invalidated, independently of the compiler's own reads.
//
// @evidence contracts/common.md#principled-implementation Rule predicates and sticky proof failures from the current linked check augment the owning Program's compiler graph.
// @evidence contracts/common.md#clear-and-simple-design A check-owned layer keeps rule invalidation separate from compiler-generation observation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The graph joins actual observed facts and keeps contradictions; it does not reread to replace them.
// @evidence contracts/common.md#meaningful-documentation Native prose names the paths and check lifetime.
// @evidence contracts/portability.md#os-neutral-implementation The observations use native absolute input paths until graph publication projects them to the output root.
// @evidenceExclude contracts/performance.md#efficient-algorithms This representation carries data; its producers and graph publication choose the work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The current Program owns equivalence and invalidation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The record owns no filesystem or process handle.
type LinkedCheckInputProof struct {
  Observations map[string]TransformInputObservation
  Failures     map[string]string
}

func (p *Program) addLinkedCheckInputProof(proof LinkedCheckInputProof) {
  for name, observation := range proof.Observations {
    p.linkedCheckInputProof.observe(name, observation)
  }
  for name, failure := range proof.Failures {
    p.linkedCheckInputProof.fail(name, failure)
  }
}

func (proof *LinkedCheckInputProof) observe(name string, next TransformInputObservation) {
  if proof.Failures[name] != "" {
    return
  }
  observation, failure := mergeInputObservation(proof.Observations[name], next)
  if failure != "" {
    proof.fail(name, string(failure))
    return
  }
  if proof.Observations == nil {
    proof.Observations = map[string]TransformInputObservation{}
  }
  proof.Observations[name] = observation
}

func (proof *LinkedCheckInputProof) fail(name, reason string) {
  if proof.Failures == nil {
    proof.Failures = map[string]string{}
  }
  if proof.Failures[name] == "" {
    proof.Failures[name] = reason
  }
}

// NewTransformGraph computes the reference graph of a loaded program, keyed
// relative to cwd exactly like the transform envelope's `typescript` map.
// Hosts stamp the result into their stdout envelope's `graph` field;
// `cmd/ttsc api-transform` and the linked-plugin utility host both do.
// Returns nil only for a nil or unloaded program.
//
// @evidence contracts/common.md#principled-implementation Compiler references, global scope, config ancestry and replayed predicates form one generation's dependency proof; a shared snapshot identity is attached only after its captured answers are published.
// @evidence contracts/common.md#clear-and-simple-design Reference collection, resolution replay, and proof attachment share one output-key owner.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Unobserved or contradictory inputs remain failures rather than later filesystem snapshots substituted for compiler reads.
// @evidence contracts/common.md#meaningful-documentation Native prose specifies envelope integration and unloaded-program behavior following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Keys use native filepath conversion and compiler case policy; identity metadata comes from reported adapter realpaths, whose native VFS error fallback can retain lexical spelling rather than certifying physical resolution.
// @evidence contracts/performance.md#efficient-algorithms Direct adjacency avoids computing every transitive closure. Construction scans resident sources/references, converts path text and sorts per-source targets, globals and resolver inputs; a distinct-input set selects proof attachment, deriving both rich and legacy projections from one observer lookup per input. Resolver task sorting, native replay reads/metadata/enumeration and observation merging remain part of this call's delegated cost; dirty snapshot publication additionally encodes and writes the complete captured text, paths and predicate population. No work or byte ceiling is imposed here.
// @evidence contracts/performance.md#reuse-equivalent-work Final proof projection reuses the current Program observer, including its exact physical-target read for a lexical alias; it does not replace missing compiler evidence with a new read. Resolver replay separately performs native queries and merges contradictions into that generation. No prior graph or later filesystem generation is reused by this constructor.
// @evidence contracts/performance.md#bound-retention-and-release-resources Temporary adjacency/input/proof maps grow with resident references, distinct paths and reported predicate bytes. Graph arrays/maps transfer to the caller, while replay observations merge into the caller-owned current Program observer. Snapshot encoding adds a temporary complete document buffer, and a failed rename can leave invocation-owned staging for coordinator cleanup. This call owns no resident historical graph cache or persistent native handle, and supplies no population/byte ceiling or caller-lifetime disposal policy.
func NewTransformGraph(prog *Program, cwd string) *TransformGraph {
  graph, _ := newTransformGraph(prog, cwd, nil, nil)
  return graph
}

// UpdateTransformGraph returns NewTransformGraph's result for a Program whose
// only difference from the one previous describes is the text of the files keys
// name. Resolutions are replayed for those files and for files previous does
// not hold; every other answer, with its observed predicates, is previous's.
// The count is the number of files replayed.
//
// The caller proves the premise. A file added, removed or relinked, or an
// edited config or package manifest, can move a resolution of a file keys does
// not name and needs NewTransformGraph. prog must keep the input observer the
// previous graph was built with. A nil previous replays everything.
//
// @evidence contracts/common.md#principled-implementation Text edits cannot move the resolution of an unedited file, so its recorded answer and predicates are what a replay would give.
// @evidence contracts/common.md#clear-and-simple-design Both constructors share one builder and differ only in which files are replayed.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A file previous does not hold is replayed even if the caller did not name it.
// @evidence contracts/common.md#meaningful-documentation The premise, its owner and the changes that break it are stated.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The shared builder owns path keys and case policy.
// @evidence contracts/performance.md#efficient-algorithms Replays follow the edited and new files. Edges and proof records are still assembled for every file, because an edited augmentation or ambient module can move the edges of files that did not change.
// @evidence contracts/performance.md#reuse-equivalent-work Candidates, universal inputs and failures of unedited files are carried over, and the reference sets are the ones the generation's diagnostics computed.
// @evidence contracts/performance.md#bound-retention-and-release-resources The new graph shares the previous candidate lists and drops everything else of it.
func UpdateTransformGraph(prog *Program, cwd string, keys map[string]struct{}, previous *TransformGraph) (*TransformGraph, int) {
  return newTransformGraph(prog, cwd, keys, previous)
}

func newTransformGraph(prog *Program, cwd string, keys map[string]struct{}, previous *TransformGraph) (*TransformGraph, int) {
  if prog == nil || prog.TSProgram == nil {
    return nil, 0
  }
  // A file is the target of many edges, an ambient module's of one per file, so
  // each path is converted once.
  names := map[*ast.SourceFile]string{}
  files := map[string]*ast.SourceFile{}
  for _, file := range prog.TSProgram.SourceFiles() {
    if !strings.HasPrefix(string(file.FileName()), bundledScheme) {
      key := TransformOutputKey(cwd, string(file.FileName()))
      names[file], files[key] = key, file
    }
  }
  var resolution ProgramResolutionObservation
  replayed := 0
  if previous == nil {
    resolution, replayed = observeProgramResolutions(prog, cwd, nil)
  } else {
    sources := map[*ast.SourceFile]struct{}{}
    var kept []string
    for file, key := range names {
      _, held := previous.Edges[key]
      if _, named := keys[key]; named || !held {
        sources[file] = struct{}{}
      } else {
        kept = append(kept, key)
      }
    }
    resolution, replayed = observeProgramResolutions(prog, cwd, sources)
    resolution.Universal = slices.Clone(previous.universal)
    resolution.universalFailure = previous.universalFailure
    carried := slices.Clone(previous.universal)
    for _, key := range kept {
      if candidates, held := previous.Candidates[key]; held {
        resolution.Candidates[key] = candidates
        carried = append(carried, candidates...)
      }
      if failure, held := previous.resolutionFailures[key]; held {
        resolution.Failures[key] = failure
      }
    }
    if prog.replacedInputs != nil {
      for index, key := range carried {
        carried[index] = transformInputPath(cwd, key)
      }
      prog.inputObserver.adopt(carried, prog.replacedInputs)
    }
  }
  prog.replacedInputs = nil
  graph := &TransformGraph{
    Membership:                programRootMembership(prog),
    Edges:                     map[string][]string{},
    Globals:                   []string{},
    Configs:                   []string{},
    Candidates:                resolution.Candidates,
    ResolutionInputs:          resolution.Universal,
    UseCaseSensitiveFileNames: prog.TSProgram.UseCaseSensitiveFileNames(),
    universal:                 slices.Clone(resolution.Universal),
    universalFailure:          resolution.universalFailure,
    resolutionFailures:        maps.Clone(resolution.Failures),
  }
  for _, input := range prog.mapperDependencies {
    graph.ContentMapperInputs = append(graph.ContentMapperInputs, TransformOutputKey(cwd, input))
  }
  sort.Strings(graph.ContentMapperInputs)
  for _, input := range prog.compilerArgumentInputs {
    graph.ResolutionInputs = append(graph.ResolutionInputs, TransformOutputKey(cwd, input))
  }
  for _, file := range prog.TSProgram.SourceFiles() {
    key, reported := names[file]
    if !reported {
      continue
    }
    if globalinputs.Provides(file) {
      graph.Globals = append(graph.Globals, key)
    }
    // Keep leaf modules as empty adjacency-list entries. Besides making the
    // graph's node universe explicit, this lets attachInputProof bind every
    // source file to the bytes TypeScript-Go actually read. Omitting a leaf
    // would let an A-B-A edit during compilation pair B's output with identical
    // pre/post project snapshots for A.
    graph.Edges[key] = referenceTargets(prog, cwd, names, file)
  }
  // The files the providers' declared types come from (samchon/ttsc#2167).
  graph.Globals = globalinputs.Narrow(graph.Globals, graph.Edges, files, prog.Checker)
  // A new resolution winner can change a global without changing its owner.
  for _, owner := range graph.Globals {
    graph.ResolutionInputs = append(graph.ResolutionInputs, graph.Candidates[owner]...)
    if _, failed := resolution.Failures[owner]; failed {
      resolution.universalFailure = true
    }
  }
  graph.Configs = configChain(prog, cwd)
  resolution.ApplyUniversalResolutionFailure(graph.Edges)
  if len(resolution.Failures) != 0 {
    graph.InputProofFailures = resolution.Failures
  }
  graph.attachInputProof(prog, cwd)
  graph.attachLinkedCheckProof(prog.linkedCheckInputProof, cwd)
  // Universal is already unique and ordered. Compiler proof consumes a set
  // before rule inputs join, so only the final publication needs ordering.
  if len(graph.ResolutionInputs) != len(resolution.Universal) {
    slices.Sort(graph.ResolutionInputs)
    graph.ResolutionInputs = slices.Compact(graph.ResolutionInputs)
  }
  // The identifier is the document's own. Writing it here encoded every read
  // again; Close publishes once, and a stage that retains the document still
  // reports the identifier (samchon/ttsc#2165).
  if snapshot := prog.compilationSnapshot; snapshot != nil {
    graph.CompilationSnapshot = snapshot.data.ID
  }
  return graph, replayed
}

// attachLinkedCheckProof publishes check-owned paths alongside the compiler's
// resolution inputs without modifying its remembered filesystem reads.
func (graph *TransformGraph) attachLinkedCheckProof(check LinkedCheckInputProof, cwd string) {
  if len(check.Observations) == 0 && len(check.Failures) == 0 {
    return
  }
  proof := LinkedCheckInputProof{Observations: graph.InputObservations, Failures: graph.InputProofFailures}
  for name, observation := range check.Observations {
    key := TransformOutputKey(cwd, name)
    graph.ResolutionInputs = append(graph.ResolutionInputs, key)
    proof.observe(key, observation)
  }
  for name, failure := range check.Failures {
    key := TransformOutputKey(cwd, name)
    graph.ResolutionInputs = append(graph.ResolutionInputs, key)
    proof.fail(key, failure)
  }
  graph.InputObservations = proof.Observations
  graph.InputProofFailures = proof.Failures
}

// attachInputProof pairs every graph path with the state the compiler
// filesystem actually returned while constructing the resident Program. A
// missing entry means proof was incomplete or contradictory; persistent hosts
// then keep the fresh result but decline cross-build reuse.
func (graph *TransformGraph) attachInputProof(prog *Program, cwd string) {
  if prog == nil || prog.inputObserver == nil {
    return
  }
  graph.attachObservedInputProof(prog.inputObserver, cwd)
}

// attachObservedInputProof projects only this observer's existing predicates.
// Failed CLI/config loads use it without constructing a compiler Program;
// successful graph construction retains the same realized-source requirements.
func (graph *TransformGraph) attachObservedInputProof(observer *inputObservationFS, cwd string) {
  inputs := map[string]struct{}{}
  realized := map[string]struct{}{}
  addRealized := func(input string) {
    inputs[input] = struct{}{}
    realized[input] = struct{}{}
  }
  for source, targets := range graph.Edges {
    addRealized(source)
    for _, target := range targets {
      addRealized(target)
    }
  }
  for _, input := range graph.Globals {
    addRealized(input)
  }
  for _, input := range graph.Configs {
    addRealized(input)
  }
  for source, candidates := range graph.Candidates {
    addRealized(source)
    for _, candidate := range candidates {
      inputs[candidate] = struct{}{}
    }
  }
  for _, input := range graph.ResolutionInputs {
    inputs[input] = struct{}{}
  }
  hashes := map[string]*string{}
  realpaths := map[string]*string{}
  observations := map[string]TransformInputObservation{}
  failures := graph.InputProofFailures
  if failures == nil {
    failures = map[string]string{}
  }
  for input := range inputs {
    observation, predicateFailure := observer.predicateProof(transformInputPath(cwd, input))
    if predicateFailure == "" {
      observations[input] = observation
    }
    var hash, realpath *string
    legacyFailure := predicateFailure
    if predicateFailure == "" {
      hash, realpath, legacyFailure = legacyProofFromObservation(observation)
    }
    if legacyFailure != "" {
      // A resolver input can have a complete predicate proof that the legacy
      // path-kind projection cannot represent, such as a successful file check
      // whose content was never requested. The rich proof remains sufficient
      // for that input; only a predicate failure, or any realized-input
      // failure, makes the generation inadmissible.
      _, isRealized := realized[input]
      if isRealized || (predicateFailure != "" && predicateFailure != inputProofUnobserved) {
        failures[input] = string(legacyFailure)
      }
      continue
    }
    hashes[input] = hash
    realpaths[input] = realpath
  }
  if len(hashes) != 0 {
    graph.InputHashes = hashes
    graph.InputRealpaths = realpaths
  }
  if len(observations) != 0 {
    graph.InputObservations = observations
  }
  if len(failures) != 0 {
    graph.InputProofFailures = failures
  }
}

// referenceTargets resolves one file's direct reference set to sorted envelope
// keys, dropping bundled library files and the file itself. names holds the keys
// of the Program's files. The diagnostics of a resident generation have already
// found its references; any other Program asks a checker (samchon/ttsc#2763).
func referenceTargets(prog *Program, cwd string, names map[*ast.SourceFile]string, file *ast.SourceFile) []string {
  paths, found := prog.incremental.ReferencedFilePaths(prog.TSProgram, file)
  if !found {
    prog.referenceLookups++
    paths = shimcompiler.GetReferencedFilePaths(prog.TSProgram, file)
  }
  targets := make([]string, 0, len(paths))
  for _, referencedPath := range paths {
    // Referenced paths are case-canonicalized tspath.PathKey values; recover the
    // resident source and its real spelling from the Program. The incremental
    // helper can retain a raw extensionless project-reference directive even
    // when no corresponding source became resident. That spelling is a
    // resolver candidate, not a realized graph edge, and has no compiler-time
    // content proof.
    resolved := prog.TSProgram.GetSourceFileByPath(shimtspath.PathKey(referencedPath))
    if resolved == nil || resolved == file || strings.HasPrefix(string(resolved.FileName()), bundledScheme) {
      continue
    }
    target, named := names[resolved]
    if !named {
      target = TransformOutputKey(cwd, string(resolved.FileName()))
    }
    targets = append(targets, target)
  }
  sort.Strings(targets)
  return targets
}

// configChain returns the project tsconfig followed by its `extends` ancestry
// as envelope keys. An inferred (config-less) program yields an empty list.
func configChain(prog *Program, cwd string) []string {
  configs := []string{}
  parsed := prog.ParsedConfig
  if parsed == nil || parsed.ConfigFile == nil {
    return configs
  }
  if source := parsed.ConfigFile.SourceFile; source != nil {
    configs = append(configs, TransformOutputKey(cwd, string(source.FileName())))
  }
  for _, extended := range parsed.ExtendedSourceFiles() {
    configs = append(configs, TransformOutputKey(cwd, string(extended)))
  }
  return configs
}

// TransformOutputKey converts an absolute fileName to the key used by the
// transform and compile envelopes: a slash-separated path relative to cwd,
// falling back to the slash-normalized absolute path when the file lives
// outside the project root. Every envelope section (`typescript`, `graph`,
// `dependencies` producers) must share this one implementation so a consumer
// can join sections by key.
//
// @evidence contracts/common.md#principled-implementation One key convention keeps source, dependency, and graph sections joinable across project boundaries.
// @evidence contracts/common.md#clear-and-simple-design Native relative-path calculation and one escape predicate choose serialization.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Structural traversal and cross-volume checks replace guessed string-prefix roots.
// @evidence contracts/common.md#meaningful-documentation Native prose states absolute input and outside-root behavior following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation filepath.Rel handles volumes and separators; ToSlash supplies envelope spelling.
// @evidence contracts/performance.md#efficient-algorithms Native filepath.Rel normalization, volume/segment comparisons, escape-prefix checks and ToSlash output copying scale with cwd/fileName/relative path text. Delegation does not make this conversion constant work; the relative result is preferred when structurally within cwd, with no filesystem traversal or repeated collection scan.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This conversion owns no repeated-work coordinator.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the caller-owned result is retained.
func TransformOutputKey(cwd, fileName string) string {
  rel, err := filepath.Rel(cwd, fileName)
  if err != nil || isOutsideRelativePath(rel) {
    return filepath.ToSlash(fileName)
  }
  return filepath.ToSlash(rel)
}

// transformInputPath is the native path of an envelope key.
func transformInputPath(cwd, key string) string {
  file := filepath.FromSlash(key)
  if filepath.IsAbs(file) {
    return file
  }
  return filepath.Join(cwd, file)
}

// isOutsideRelativePath reports whether rel escapes the project root (starts
// with ".." or is exactly "..").
func isOutsideRelativePath(rel string) bool {
  return rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
