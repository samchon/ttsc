package linthost

import (
  "bytes"
  "encoding/json"
  "maps"
  "slices"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// projectEvaluation is the input of one package's project rules in one cycle.
type projectEvaluation struct {
  identity publicrule.ProjectIdentity
  files    []*shimast.SourceFile
  // checker supplies the checker of the first rule that runs and needs one; nil
  // has none to give.
  checker func() *shimchecker.Checker
  // reader records the reads of the cycle; nil reads without recording.
  reader *projectInputReader
  // results keeps the results between cycles; nil keeps none.
  results *projectResults
  // physical resolves a file of the Program; nil leaves it to the rules.
  physical func(fileName string) string
  // links returns the links the engine's ignore patterns are matched under; nil
  // knows of none.
  links func(engine *Engine) *pathLinks
  // modules answers ProjectContext.ResolvedModule.
  modules       func(importer string, specifier string) (string, bool)
  program       *shimcompiler.Program
  moduleAnswers map[projectModuleQuery]projectModuleAnswer
  memo          *cycleMemo
  // standing holds the answer for each rule already asked in this cycle. The
  // question can repeat every read of the rule, so a refusal is kept too.
  standing map[string]standingResult

  selected       bool
  projectSources []*shimast.SourceFile
  linked         map[string]string
}

// standingResult is the previous result of one rule, if ok says that it stands.
type standingResult struct {
  result projectCycleResult
  ok     bool
}

// sources returns the rules' sources and the physical paths that differ from
// their names.
func (e *projectEvaluation) sources(engine *Engine) ([]*shimast.SourceFile, map[string]string) {
  if !e.selected {
    e.selected = true
    var links *pathLinks
    if e.links != nil {
      links = e.links(engine)
    }
    e.projectSources = engine.projectSources(e.files, e.memo, links)
    if e.physical != nil {
      e.linked = linkedSources(e.projectSources, e.physical)
    }
  }
  return e.projectSources, e.linked
}

// standingProjectResult takes over the previous result of one rule. An
// evaluation asks once for each rule.
func (e *Engine) standingProjectResult(adapter projectRuleAdapter, setting ProjectRuleSetting, evaluation *projectEvaluation) (projectCycleResult, bool) {
  if evaluation.results == nil {
    return projectCycleResult{}, false
  }
  answer, asked := evaluation.standing[adapter.name]
  if !asked {
    if reporter, ok := evaluation.results.reuse(adapter, setting, evaluation, e); ok {
      answer = standingResult{ok: true, result: projectCycleResult{
        severity: setting.Severity,
        reporter: reporter,
        identity: evaluation.identity,
        options:  setting.Options,
      }}
    }
    if evaluation.standing == nil {
      evaluation.standing = map[string]standingResult{}
    }
    evaluation.standing[adapter.name] = answer
  }
  return answer.result, answer.ok
}

// standingProjectResults takes over the results of every active project rule, or
// reports false when one of them has to run. The evaluation keeps each answer.
func (e *Engine) standingProjectResults(evaluation *projectEvaluation) bool {
  if evaluation.results == nil {
    return false
  }
  evaluation.results.prepare(e)
  all := true
  for _, name := range e.registry.projectNames() {
    setting := e.projectSettings[name]
    adapter, exists := e.registry.projects[name]
    if !setting.Declared || setting.Severity == SeverityOff || !exists {
      continue
    }
    _, ok := e.standingProjectResult(adapter, setting, evaluation)
    all = all && ok
  }
  return all
}

// projectResults keeps the results of one package's project rules between the
// cycles of a resident host. A rule that implements ProjectResultReuseRule runs
// again only if something it consumed moved; every other rule always runs.
type projectResults struct {
  engine *Engine
  byName map[string]*projectResult
  // checks, reuses and replays count Checks that ran, results that stood and
  // results whose reads were repeated.
  checks, reuses, replays int
}

// projectResult is what one Check consumed and produced.
type projectResult struct {
  identity publicrule.ProjectIdentity
  severity Severity
  options  json.RawMessage
  sources  []*shimast.SourceFile
  // linked holds the physical paths of the sources that differ from the name.
  linked map[string]string
  // Only a rule that asked about modules keeps the Program's resolution maps.
  // Neither the Program nor its lookup callback survives here.
  modules     map[projectModuleQuery]projectModuleAnswer
  resolutions shimcompiler.ProgramResolutions

  trace *publicrule.ProjectInputTrace
  // proof holds the records of the trace for the host's published inputs.
  proof *projectInputReader
  // unconfirmed asks for the recorded reads to be repeated.
  unconfirmed bool

  state    any
  messages map[string]publicrule.Severity
  failed   bool
}

type projectModuleQuery struct{ importer, specifier string }

type projectModuleAnswer struct {
  path string
  ok   bool
}

// moduleAnswer shares each lookup between validation and a replacement Check.
// Project rules run in order. A Check serializes its own concurrent questions.
func (e *projectEvaluation) moduleAnswer(query projectModuleQuery) projectModuleAnswer {
  if answer, known := e.moduleAnswers[query]; known {
    return answer
  }
  path, ok := e.modules(query.importer, query.specifier)
  answer := projectModuleAnswer{path, ok}
  if e.moduleAnswers == nil {
    e.moduleAnswers = make(map[projectModuleQuery]projectModuleAnswer)
  }
  e.moduleAnswers[query] = answer
  return answer
}

func (r *projectResults) clear() {
  r.engine, r.byName = nil, nil
}

// follow applies the changes reported since the previous cycle. The recorded
// reads are repeated unless complete certifies that changed names every change
// and every source-like name is independent of all reads. Touches also
// checks directories and intervening links with source suffixes (#3238).
func (r *projectResults) follow(complete bool, changed []string) {
  for _, result := range r.byName {
    if result.unconfirmed {
      continue
    }
    if !complete {
      result.unconfirmed = true
      continue
    }
    for _, location := range changed {
      path, ok := residentCheckPath(location)
      if !ok || !isLintSourceFileName(path) || result.trace.Touches(path) {
        result.unconfirmed = true
        break
      }
    }
  }
}

// prepare binds the results to the engine whose rules produced them.
func (r *projectResults) prepare(engine *Engine) {
  if r.engine != engine {
    r.engine, r.byName = engine, map[string]*projectResult{}
  }
}

// linkedSources returns the physical paths that differ from the source's name.
func linkedSources(sources []*shimast.SourceFile, physical func(string) string) map[string]string {
  linked := map[string]string{}
  for _, source := range sources {
    name := string(source.FileName())
    if path := physical(name); path != absoluteProjectPath("", name) {
      linked[name] = path
    }
  }
  return linked
}

// sourceChanges compares two source lists. It reports false when a source that
// both hold moves to another physical path or changes order relative to
// another retained source. Neither move fits ProjectSourceChanges (#3571).
func sourceChanges(before, after []*shimast.SourceFile, linkedBefore, linkedAfter map[string]string) (publicrule.ProjectSourceChanges, bool) {
  var changes publicrule.ProjectSourceChanges
  if slices.Equal(before, after) {
    return changes, maps.Equal(linkedBefore, linkedAfter)
  }
  describe := func(source *shimast.SourceFile, linked map[string]string) publicrule.ProjectSource {
    name := string(source.FileName())
    path, ok := linked[name]
    if !ok {
      path = absoluteProjectPath("", name)
    }
    return publicrule.ProjectSource{FileName: name, PhysicalName: path}
  }
  known := make(map[string]int, len(before))
  for i, source := range before {
    known[string(source.FileName())] = i
  }
  last := -1
  for _, source := range after {
    name := string(source.FileName())
    prior, held := known[name]
    if !held {
      changes.Entered = append(changes.Entered, describe(source, linkedAfter))
      continue
    }
    delete(known, name)
    if prior <= last || linkedBefore[name] != linkedAfter[name] {
      return changes, false
    }
    last = prior
    if before[prior] != source {
      changes.Replaced = append(changes.Replaced, describe(source, linkedAfter))
    }
  }
  for i, source := range before {
    if prior, held := known[string(source.FileName())]; held && prior == i {
      changes.Left = append(changes.Left, describe(source, linkedBefore))
    }
  }
  return changes, true
}

// begin records the reads of one Check that is about to run.
func (r *projectResults) begin(e *projectEvaluation, context *publicrule.ProjectContext, linked map[string]string) *projectResult {
  proof := e.proof()
  trace := publicrule.NewProjectInputTrace(projectInputs(proof))
  context.Inputs = trace
  r.checks++
  result := &projectResult{trace: trace, proof: proof, linked: linked}
  if e.modules != nil {
    // Retain only the questions this Check asked. Validation may have
    // consulted other names that no longer matter to the replacement.
    var mu sync.Mutex
    context.ResolvedModule = func(importer, specifier string) (string, bool) {
      query := projectModuleQuery{importer, specifier}
      mu.Lock()
      defer mu.Unlock()
      answer := e.moduleAnswer(query)
      if result.modules == nil {
        result.modules = make(map[projectModuleQuery]projectModuleAnswer)
        if e.program != nil {
          result.resolutions = shimcompiler.ResolutionsOf(e.program)
        }
      }
      result.modules[query] = answer
      return answer.path, answer.ok
    }
  }
  return result
}

// sameModules checks the answers the rule consumed, including misses. A
// package manifest can redirect a name between two current sources without
// changing either file or any compiler option (#3283).
func (r *projectResult) sameModules(e *projectEvaluation) bool {
  if len(r.modules) == 0 {
    return true
  }
  if e.modules == nil {
    return false
  }
  var current shimcompiler.ProgramResolutions
  if e.program != nil {
    current = shimcompiler.ResolutionsOf(e.program)
    // A rebuild creates fresh maps. ReuseProgram shares them only with
    // the same file names, importers and package redirects.
    if r.resolutions.Shared(current) {
      return true
    }
  }
  for query, answer := range r.modules {
    if e.moduleAnswer(query) != answer {
      return false
    }
  }
  r.resolutions = current
  return true
}

// store publishes the reads of a Check and keeps what it produced, before file
// rules add their reports. A check that stopped or observed conflicting answers
// must run again even if nothing changed after it finished (#3208).
func (r *projectResults) store(name string, result *projectResult, completed bool, setting ProjectRuleSetting, e *projectEvaluation, reporter *projectReporter) {
  if e.reader != nil {
    e.reader.mergeFrom(result.proof)
  }
  if !completed || !result.trace.Consistent() {
    delete(r.byName, name)
    return
  }
  reporter.mu.Lock()
  defer reporter.mu.Unlock()
  result.identity, result.sources = e.identity, e.projectSources
  result.severity, result.options = setting.Severity, setting.Options
  result.state, result.messages, result.failed = reporter.state, maps.Clone(reporter.messages), reporter.failed
  r.byName[name] = result
}

// keeps reports whether the results of every active project rule were kept.
func (r *projectResults) keeps(engine *Engine) bool {
  if !engine.hasActiveProjectRules {
    return true
  }
  if r.engine != engine {
    return false
  }
  for name, setting := range engine.projectSettings {
    if _, exists := engine.registry.projects[name]; exists && setting.Declared && setting.Severity != SeverityOff && r.byName[name] == nil {
      return false
    }
  }
  return true
}

// sameProject compares two identities without the per-cycle LifecycleID.
func sameProject(a, b publicrule.ProjectIdentity) bool {
  a.LifecycleID, b.LifecycleID = "", ""
  return a == b
}

// reuse returns the cycle result of a rule whose previous Check still stands.
func (r *projectResults) reuse(adapter projectRuleAdapter, setting ProjectRuleSetting, e *projectEvaluation, engine *Engine) (*projectReporter, bool) {
  result := r.byName[adapter.name]
  if result == nil {
    return nil, false
  }
  if !sameProject(result.identity, e.identity) || result.severity != setting.Severity || !bytes.Equal(result.options, setting.Options) {
    return nil, false
  }
  sources, linked := e.sources(engine)
  changes, ok := sourceChanges(result.sources, sources, result.linked, linked)
  if !ok || !result.sameModules(e) {
    return nil, false
  }
  next, ok := reuseProjectState(adapter, result.state, changes)
  if !ok {
    return nil, false
  }
  if result.unconfirmed || (e.reader != nil && result.proof == nil) {
    r.replays++
    proof := e.proof()
    if !result.trace.Stands(projectInputs(proof)) {
      return nil, false
    }
    result.proof, result.unconfirmed = proof, false
  }
  if e.reader != nil {
    e.reader.mergeFrom(result.proof)
  }
  r.reuses++
  result.identity, result.sources, result.linked, result.state = e.identity, sources, linked, next
  return &projectReporter{
    active:   true,
    severity: publicrule.Severity(setting.Severity),
    messages: maps.Clone(result.messages),
    failed:   result.failed,
    state:    next,
  }, true
}

// reuseProjectState asks the rule; a panic only repeats its Check, which reports
// the panic as a finding.
func reuseProjectState(adapter projectRuleAdapter, state any, changes publicrule.ProjectSourceChanges) (next any, ok bool) {
  defer func() {
    if recover() != nil {
      next, ok = nil, false
    }
  }()
  return adapter.inner.(publicrule.ProjectResultReuseRule).ReuseProjectState(state, changes)
}

// proof returns a recorder for one rule's reads, or nil when the cycle publishes
// none. A kept result publishes them again in every later cycle.
func (e *projectEvaluation) proof() *projectInputReader {
  if e.reader == nil {
    return nil
  }
  return newProjectInputReader(inputledger.New(e.reader.compiler.FS))
}

func projectInputs(reader *projectInputReader) publicrule.ProjectInputReader {
  if reader == nil {
    return nil
  }
  return reader
}

// physicalSources returns ProjectContext.PhysicalSource over sources.
func physicalSources(sources []*shimast.SourceFile, linked map[string]string) func(string) (string, bool) {
  names := sync.OnceValue(func() map[string]struct{} {
    names := make(map[string]struct{}, len(sources))
    for _, source := range sources {
      names[string(source.FileName())] = struct{}{}
    }
    return names
  })
  return func(fileName string) (string, bool) {
    if path, ok := linked[fileName]; ok {
      return path, true
    }
    if _, ok := names()[fileName]; !ok {
      return "", false
    }
    return absoluteProjectPath("", fileName), true
  }
}
