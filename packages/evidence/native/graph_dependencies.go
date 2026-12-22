package evidence

import (
  "encoding/binary"
  "hash/maphash"
  "path/filepath"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// graphInputs is the reader of one Check. The evaluation of the graph records
// its own reads apart, because the evaluation outlives the Check in the cache.
type graphInputs struct {
  rule.ProjectInputReader
  base rule.ProjectInputReader
  // unrepeatable marks an answer that can change while every read answers as
  // before, such as a remote document or a loader that failed to start.
  unrepeatable bool
}

func newGraphInputs(host rule.ProjectInputReader) *graphInputs {
  if host == nil {
    host = rule.NewProjectInputTrace(nil)
  }
  return &graphInputs{ProjectInputReader: host, base: host}
}

// recorded runs work with its reads recorded.
func (inputs *graphInputs) recorded(work func()) *rule.ProjectInputTrace {
  trace := rule.NewProjectInputTrace(inputs.base)
  inputs.ProjectInputReader = trace
  defer func() { inputs.ProjectInputReader = inputs.base }()
  work()
  return trace
}

// unrepeatable tells a running Check that its result cannot stand for the next
// cycle.
func (r evidenceInputReader) unrepeatable() {
  if inputs, ok := r.host.(*graphInputs); ok {
    inputs.unrepeatable = true
  }
}

// graphDependencies says which Program sources a finished Check depends on. The
// host confirms the reads of the Check itself.
type graphDependencies struct {
  // unknown leaves the question open, so the next cycle runs Check.
  unknown     bool
  populations []typeScriptPopulation
  modules     *loadedModules
}

// typeScriptPopulation is one base whose globs select Program sources.
type typeScriptPopulation struct {
  globs    populationGlobs
  resolved string
}

// include adds the Program populations that config selects.
func (dependencies *graphDependencies) include(config graphConfig, root string, paths *typeScriptSourcePaths) {
  for _, entry := range typeScriptMatchBasesWithPaths(config, root, paths) {
    dependencies.populations = append(dependencies.populations, typeScriptPopulation{
      globs: entry.globs, resolved: entry.resolved,
    })
  }
}

// selects reports whether a population holds the source.
func (dependencies *graphDependencies) selects(source rule.ProjectSource) bool {
  if !isTypeScriptPath(source.FileName) {
    return false
  }
  physical := filepath.ToSlash(source.PhysicalName)
  for _, population := range dependencies.populations {
    relative, inside := relativeProjectPath(population.resolved, physical)
    if inside && isTypeScriptPath(relative) && population.globs.matches(relative) {
      return true
    }
  }
  return false
}

// reusable reports whether the Check stands after changes.
func (dependencies *graphDependencies) reusable(changes rule.ProjectSourceChanges) bool {
  if dependencies.unknown {
    return false
  }
  if modules := dependencies.modules; modules != nil && modules.indexed {
    // Any module of the Program can answer a name the loader asked for.
    if len(changes.Entered) != 0 || len(changes.Left) != 0 {
      return false
    }
    for _, source := range changes.Replaced {
      if _, loaded := modules.names[source.FileName]; loaded {
        return false
      }
    }
  }
  for _, sources := range [][]rule.ProjectSource{changes.Replaced, changes.Entered, changes.Left} {
    for _, source := range sources {
      if dependencies.selects(source) {
        return false
      }
    }
  }
  return true
}

// ReuseProjectState keeps a finished graph while no source it consumed moved. A
// source matters if a TypeScript population selects it or if the loader read it
// for a reference or a link. The diagnostic gate belongs to one cycle and starts
// afresh.
func (graphRule) ReuseProjectState(state any, changes rule.ProjectSourceChanges) (any, bool) {
  cycle, ok := state.(*graphCycleState)
  if !ok || cycle == nil || !cycle.Dependencies.reusable(changes) {
    return nil, false
  }
  return &graphCycleState{Corpus: cycle.Corpus, Pending: cycle.Pending, Dependencies: cycle.Dependencies}, true
}

// loadedModules records what the TypeScript loader took from the Program.
type loadedModules struct {
  // indexed is set once the loader asked for any module by name.
  indexed bool
  // consumed holds the sources whose inventory the loader handed out.
  consumed map[*shimast.SourceFile]artifactAddress
  names    map[string]struct{}
  // targets holds what the Program answered for a specifier, empty for nothing.
  targets map[moduleQuestion]string
}

// moduleQuestion asks what one source of the Program means by a specifier.
type moduleQuestion struct {
  importer  string
  specifier string
}

func (question moduleQuestion) ask(resolve func(string, string) (string, bool)) string {
  if resolve != nil {
    if target, ok := resolve(question.importer, question.specifier); ok {
      return target
    }
  }
  return ""
}

func (modules *loadedModules) answer(question moduleQuestion, target string) {
  if modules.targets == nil {
    modules.targets = map[moduleQuestion]string{}
  }
  modules.targets[question] = target
}

func (modules *loadedModules) record(inventory *artifactInventory, address artifactAddress) {
  if modules == nil || inventory == nil || inventory.Source == nil {
    return
  }
  if modules.consumed == nil {
    modules.consumed, modules.names = map[*shimast.SourceFile]artifactAddress{}, map[string]struct{}{}
  }
  if _, known := modules.consumed[inventory.Source]; !known {
    modules.consumed[inventory.Source] = address
    modules.names[string(inventory.Source.FileName())] = struct{}{}
  }
}

// graphEvaluationProof holds what one evaluation consumed beside the inventories
// that its digest covers. It keeps no source alive.
type graphEvaluationProof struct {
  trace *rule.ProjectInputTrace
  // modules is the fingerprint of the Program's module names and physical paths.
  modules  uint64
  indexed  bool
  consumed map[weak.Pointer[shimast.SourceFile]]artifactAddress
  names    map[string]struct{}
  targets  map[moduleQuestion]string
}

var programModulesSeed = maphash.MakeSeed()

func programModulesFingerprint(sources []*shimast.SourceFile, physical func(string) (string, bool)) uint64 {
  var hash maphash.Hash
  hash.SetSeed(programModulesSeed)
  var length [8]byte
  write := func(text string) {
    binary.LittleEndian.PutUint64(length[:], uint64(len(text)))
    _, _ = hash.Write(length[:])
    _, _ = hash.WriteString(text)
  }
  for _, source := range sources {
    if source == nil {
      continue
    }
    name := string(source.FileName())
    write(name)
    if physical != nil {
      path, _ := physical(name)
      write(path)
    }
  }
  return hash.Sum64()
}

func newGraphEvaluationProof(trace *rule.ProjectInputTrace, modules *loadedModules, ctx *rule.ProjectContext) *graphEvaluationProof {
  proof := &graphEvaluationProof{trace: trace, indexed: modules.indexed, names: modules.names, targets: modules.targets}
  if !modules.indexed {
    return proof
  }
  proof.modules = programModulesFingerprint(ctx.Sources, ctx.PhysicalSource)
  proof.consumed = make(map[weak.Pointer[shimast.SourceFile]]artifactAddress, len(modules.consumed))
  for source, address := range modules.consumed {
    proof.consumed[weak.Make(source)] = address
  }
  return proof
}

// stands reports whether the evaluation would consume the same again, and keeps
// the inventories of the sources it consumed in the project's live generation.
func (proof *graphEvaluationProof) stands(root string, ctx *rule.ProjectContext, inputs rule.ProjectInputReader) bool {
  var live []*shimast.SourceFile
  if proof.indexed {
    if programModulesFingerprint(ctx.Sources, ctx.PhysicalSource) != proof.modules {
      return false
    }
    for question, target := range proof.targets {
      if question.ask(ctx.ResolvedModule) != target {
        return false
      }
    }
    if len(proof.consumed) != 0 {
      for _, source := range ctx.Sources {
        if source == nil {
          continue
        }
        if _, ok := proof.names[string(source.FileName())]; !ok {
          continue
        }
        if _, ok := proof.consumed[weak.Make(source)]; !ok {
          return false
        }
        live = append(live, source)
      }
      if len(live) != len(proof.consumed) {
        return false
      }
    }
  }
  if !proof.trace.Stands(inputs) {
    return false
  }
  for _, source := range live {
    typeScriptInventories.scanForProject(root, proof.consumed[weak.Make(source)], source)
  }
  return true
}
