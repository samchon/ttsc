package linthost

import (
  "encoding/json"
  "errors"
  "fmt"
  "maps"
  "os"
  "path/filepath"
  "sort"
  "strings"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/driver/globalinputs"
)

// nativeInputPredicate retains the actual config loader's fingerprint semantics.
// The wire version is independent of the executable config cache namespace.
type nativeInputPredicate struct {
  Version        int     `json:"version"`
  Kind           string  `json:"kind"`
  Digest         string  `json:"digest"`
  IdentityStable bool    `json:"identityStable"`
  Realpath       *string `json:"realpath"`
  Scope          string  `json:"scope"`
}

// lintCheckGraph is the wire schema of the compiler's check result, filled from
// the lint host's own Program. Its source and predicate proofs come from that
// Program's host filesystem.
type lintCheckGraph struct {
  Edges                     map[string][]string                  `json:"edges"`
  Globals                   []string                             `json:"globals"`
  Configs                   []string                             `json:"configs"`
  ResolutionInputs          []string                             `json:"resolutionInputs,omitempty"`
  InputObservations         map[string]transformInputObservation `json:"inputObservations,omitempty"`
  InputHashes               map[string]*string                   `json:"inputHashes,omitempty"`
  InputRealpaths            map[string]*string                   `json:"inputRealpaths,omitempty"`
  InputProofFailures        map[string]string                    `json:"inputProofFailures,omitempty"`
  UseCaseSensitiveFileNames bool                                 `json:"useCaseSensitiveFileNames"`
}

// lintInputKey uses relative wire spelling only inside cwd; cross-volume and
// outside-root paths retain absolute native addresses with slash separators.
func lintInputKey(cwd, name string) string {
  relative, err := filepath.Rel(cwd, name)
  if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
    return filepath.ToSlash(name)
  }
  return filepath.ToSlash(relative)
}

// recordRuleConfigInputs captures resolver-owned file and directory witnesses.
// An observed path guard alone cannot supply the bytes of an executable config.
func (p *program) recordRuleConfigInputs(rules RuleResolver) {
  if p.inputReader == nil {
    return
  }
  p.configInputs = nil
  p.appendRuleConfigInputs(rules, nil)
}

// appendRuleConfigInputs appends resolver-owned file and directory witnesses
// (for example, from an in-process sibling workspace lint config) to this
// generation's observation ledger. The packages of one check share proofs.
func (p *program) appendRuleConfigInputs(rules RuleResolver, proofs *configProofs) {
  if p == nil || p.inputReader == nil {
    return
  }
  state := ruleConfigState(rules)
  p.configInputs = append(p.configInputs, proofs.directories(state.dependencies)...)
  for _, tracked := range state.files {
    if !tracked {
      p.inputReader.Unavailable()
      return
    }
  }
}

// rawRuleInputs projects only raw file bytes read by rules, not compiler text.
// Every read has a realpaths entry. A file whose digest means directory
// keeps its path without a hash (#3343). That makes the answer incomplete,
// as do an unproved read and a rule that depends on the time.
func (p *program) rawRuleInputs() (hashes, realpaths map[string]*string, complete bool) {
  if p == nil || p.inputReader == nil {
    return nil, nil, false
  }
  reader := p.inputReader
  reader.mu.Lock()
  defer reader.mu.Unlock()
  hashes = make(map[string]*string, len(reader.inputs))
  complete = !reader.incomplete && !reader.clock
  for name, digest := range reader.inputs {
    if digest != nil && *digest == observedDirectoryDigest {
      complete = false
      continue
    }
    hashes[name] = digest
  }
  return hashes, maps.Clone(reader.realpaths), complete
}

// checkGraph projects this Program's resident sources and observed predicates.
// Sorting makes wire lists deterministic. Config fingerprints keep their own
// versioned kind/scope encoding; disagreeing same-kind witnesses remain failed.
// No source file is reread to fill a missing construction-time observation.
func (p *program) checkGraph() *lintCheckGraph {
  if p == nil || p.tsProgram == nil || p.inputObserver == nil {
    return nil
  }
  graph := &lintCheckGraph{Edges: map[string][]string{}, Globals: []string{}, Configs: []string{}, ResolutionInputs: []string{}, InputObservations: map[string]transformInputObservation{}, InputHashes: map[string]*string{}, InputRealpaths: map[string]*string{}, InputProofFailures: map[string]string{}, UseCaseSensitiveFileNames: p.tsProgram.UseCaseSensitiveFileNames()}
  realized := map[string]bool{}
  for _, file := range p.tsProgram.SourceFiles() {
    if file == nil || strings.HasPrefix(string(file.FileName()), "bundled:///") {
      continue
    }
    key := lintInputKey(p.cwd, string(file.FileName()))
    realized[string(file.FileName())] = true
    targets := []string{}
    // The shim returns canonical tspath.PathKey values, not filenames. Preserve
    // that exact key and recover this Program's resident source spelling;
    // unresolved candidates are not realized edges.
    for _, referenced := range shimcompiler.GetReferencedFilePaths(p.tsProgram, file) {
      source := p.tsProgram.GetSourceFileByPath(shimtspath.PathKey(referenced))
      if source == nil || source == file || strings.HasPrefix(string(source.FileName()), "bundled:///") {
        continue
      }
      realized[string(source.FileName())] = true
      targets = append(targets, lintInputKey(p.cwd, string(source.FileName())))
    }
    sort.Strings(targets)
    graph.Edges[key] = targets
    if globalinputs.Provides(file) {
      graph.Globals = append(graph.Globals, key)
    }
  }
  graph.Globals = globalinputs.Closure(graph.Globals, graph.Edges)
  if p.parsed != nil && p.parsed.ConfigFile != nil {
    if file := p.parsed.ConfigFile.SourceFile; file != nil {
      realized[string(file.FileName())] = true
      graph.Configs = append(graph.Configs, lintInputKey(p.cwd, string(file.FileName())))
    }
    for _, file := range p.parsed.ExtendedSourceFiles() {
      realized[string(file)] = true
      graph.Configs = append(graph.Configs, lintInputKey(p.cwd, string(file)))
    }
  }
  // Conservatively universalize actual compiler predicates. This needs no
  // second resolver or filesystem read and cannot drop an importing owner.
  paths := map[string]bool{}
  for _, name := range p.inputObserver.observedPaths() {
    if !strings.HasPrefix(name, "bundled:///") {
      paths[name] = true
      graph.ResolutionInputs = append(graph.ResolutionInputs, lintInputKey(p.cwd, name))
    }
  }
  for name := range realized {
    paths[name] = true
  }
  sort.Strings(graph.ResolutionInputs)
  for name := range paths {
    key := lintInputKey(p.cwd, name)
    observation, failure := p.inputObserver.predicateProof(name)
    if failure != "" {
      graph.InputProofFailures[key] = string(failure)
      continue
    }
    graph.InputObservations[key] = observation
    hash, physical, failure := p.inputObserver.proof(name)
    if failure == "" {
      graph.InputHashes[key] = hash
      graph.InputRealpaths[key] = physical
    } else if realized[name] {
      graph.InputProofFailures[key] = string(failure)
    }
  }
  projectKey := func(name string) string { return lintInputKey(p.cwd, name) }
  graph.ResolutionInputs = append(graph.ResolutionInputs, p.attachRulePredicates(graph.InputObservations, graph.InputProofFailures, projectKey)...)
  sort.Strings(graph.ResolutionInputs)
  return graph
}

// attachRulePredicates joins config-loader and contributor facts without
// asserting the compiler read them. Same-kind conflicts retain a failure.
func (p *program) attachRulePredicates(observations map[string]transformInputObservation, failures map[string]string, projection func(string) string) []string {
  touched := map[string]struct{}{}
  attach := func(name string, predicate nativeInputPredicate) {
    key := projection(name)
    observation := observations[key]
    observation.NativePredicates = append(observation.NativePredicates, predicate)
    observations[key] = observation
    touched[key] = struct{}{}
    if !predicate.IdentityStable {
      failures[key] = "config-identity-unavailable"
    }
  }
  for _, input := range p.configInputs {
    attach(input.Path, nativeInputPredicate{Version: 1, Kind: input.Kind, Digest: input.Digest, IdentityStable: input.IdentityStable, Realpath: cloneConfigDependencyRealpath(input.Realpath), Scope: input.Scope})
  }
  if reader := p.inputReader; reader != nil {
    reader.mu.Lock()
    for name, predicate := range reader.nativeInputs {
      attach(name, predicate)
    }
    for name, predicate := range reader.directoryInputs {
      attach(name, predicate)
    }
    reader.mu.Unlock()
  }
  paths := make([]string, 0, len(touched))
  for key := range touched {
    paths = append(paths, key)
    observation := observations[key]
    unique := map[string]nativeInputPredicate{}
    byKind := map[string]nativeInputPredicate{}
    for _, predicate := range observation.NativePredicates {
      if prior, seen := byKind[predicate.Kind]; seen && (prior.Digest != predicate.Digest || prior.IdentityStable != predicate.IdentityStable || !equalObservedString(prior.Realpath, predicate.Realpath)) {
        failures[key] = "config-predicate-conflict"
      }
      byKind[predicate.Kind] = predicate
      unique[predicate.Kind+":"+predicate.Scope] = predicate
    }
    observation.NativePredicates = nil
    for _, predicate := range unique {
      observation.NativePredicates = append(observation.NativePredicates, predicate)
    }
    sort.Slice(observation.NativePredicates, func(i, j int) bool {
      return observation.NativePredicates[i].Kind+":"+observation.NativePredicates[i].Scope < observation.NativePredicates[j].Kind+":"+observation.NativePredicates[j].Scope
    })
    observations[key] = observation
  }
  return paths
}

// compilerObservations reports every filesystem predicate the compiler asked
// while this Program was loaded and checked, keyed by the native absolute
// spelling each path was first asked under, and whether that population is a
// complete proof of the Program's inputs. It has the meaning and wire shape of
// the ttsc driver's Program.CompilerObservations, but describes the Program the
// lint host loaded itself.
//
// The compiler reads the disk only through the observed filesystem, so a later
// process that finds every predicate answering as before loads the same
// Program. A host can then prove a stored check result without loading it.
// Files embedded in the compiler binary are not filesystem inputs and are not
// reported.
//
// complete is false without an observed Program, when any path's predicates
// conflicted or failed, and when a content mapper declared dependencies or
// failed to report them, because declarations are not observed reads. Rule
// reads and lint configuration stay in their own host and graph witnesses.
func (p *program) compilerObservations() (observations map[string]transformInputObservation, complete bool) {
  if p == nil || p.tsProgram == nil || p.inputObserver == nil {
    return nil, false
  }
  complete = declaresNoInputs(p.hosts)
  paths := p.inputObserver.observedPaths()
  observations = make(map[string]transformInputObservation, len(paths))
  for _, name := range paths {
    observation, failure := p.inputObserver.predicateProof(name)
    if failure != "" {
      complete = false
      continue
    }
    observations[name] = observation
  }
  return observations, complete
}

// declaresNoInputs reports whether the content mappers of a Program are known to
// read nothing that its filesystem did not observe. A nil *ProjectHosts has no
// mapper.
func declaresNoInputs(mappers interface{ Dependencies() ([]string, error) }) bool {
  dependencies, err := mappers.Dependencies()
  return len(dependencies) == 0 && err == nil
}

// writeCheckObservations publishes before the owning Program is released.
// Absent Programs and withdrawn readers publish false, never invented true.
// The invocation owns its temporary file through close/rename and reports
// non-missing cleanup errors alongside the original publication error.
func (p *program) writeCheckObservations(name string) (resultErr error) {
  if !filepath.IsAbs(name) {
    return fmt.Errorf("@ttsc/lint: check observations path must be absolute: %q", name)
  }
  inputs := []string{}
  hashes, physicals, complete := p.rawRuleInputs()
  complete = complete && p.tsProgram != nil
  if hashes == nil {
    hashes = map[string]*string{}
  }
  if physicals == nil {
    physicals = map[string]*string{}
  }
  for name := range physicals {
    inputs = append(inputs, name)
  }
  sort.Strings(inputs)
  // The launcher compares these with the answers of Node's own lookup.
  physicals = recordedRealpaths(physicals, configevaluations.PhysicalPathWitness)
  var graph *lintCheckGraph
  var workspaceConfigs []string
  var workspaceOwner string
  var workspaceInputs map[string]string
  if p != nil {
    graph = p.checkGraph()
    workspaceConfigs = p.workspaceConfigs
    workspaceOwner = p.workspaceOwner
    workspaceInputs = p.workspaceInputs
  }
  var unavailable *bool
  if !complete {
    value := false
    unavailable = &value
  }
  // Taken after the graph, so every predicate the projection asked is in it.
  compiler, compilerComplete := p.compilerObservations()
  var checkedFiles, lintedFiles *int
  if p != nil && p.tsProgram != nil {
    checked := p.checkedFiles
    linted := p.lintedFiles
    checkedFiles = &checked
    lintedFiles = &linted
  }
  data, err := json.Marshal(struct {
    Graph                *lintCheckGraph    `json:"graph,omitempty"`
    WorkspaceConfigs     []string           `json:"workspaceConfigs,omitempty"`
    WorkspaceOwner       string             `json:"workspaceOwner,omitempty"`
    WorkspaceInputs      map[string]string  `json:"workspaceInputs,omitempty"`
    HostInputs           []string           `json:"hostInputs"`
    HostInputHashes      map[string]*string `json:"hostInputHashes"`
    HostInputRealpaths   map[string]*string `json:"hostInputRealpaths"`
    ObservationsComplete *bool              `json:"observationsComplete,omitempty"`
    EnvironmentInputs    map[string]*string `json:"environmentInputs,omitempty"`
    // CompilerObservations is every filesystem predicate the compiler asked
    // for this Program. It is proof only while CompilerObservationsComplete.
    CompilerObservations         map[string]transformInputObservation `json:"compilerObservations,omitempty"`
    CompilerObservationsComplete bool                                 `json:"compilerObservationsComplete,omitempty"`
    CheckedFiles                 *int                                 `json:"checkedFiles,omitempty"`
    LintedFiles                  *int                                 `json:"lintedFiles,omitempty"`
  }{graph, workspaceConfigs, workspaceOwner, workspaceInputs, inputs, hashes, physicals, unavailable, lintEnvironmentInputs(), compiler, compilerComplete, checkedFiles, lintedFiles})
  if err != nil {
    return err
  }
  temp, err := os.CreateTemp(filepath.Dir(name), ".lint-check-observations-*")
  if err != nil {
    return err
  }
  temporary := temp.Name()
  defer func() {
    if err := os.Remove(temporary); err != nil && !os.IsNotExist(err) {
      resultErr = errors.Join(resultErr, err)
    }
  }()
  if _, err = temp.Write(data); err != nil {
    return errors.Join(err, temp.Close())
  }
  if err = temp.Close(); err != nil {
    return err
  }
  return os.Rename(temporary, name)
}
