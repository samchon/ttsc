package linthost

import (
  "encoding/json"
  "fmt"
  "slices"
  "sort"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

type projectCycleResults struct {
  byName map[string]projectCycleResult
}

type projectCycleResult struct {
  status   publicrule.ProjectRuleStatus
  severity Severity
  reporter *projectReporter
  // identity and options are the configuration this rule ran under, retained so
  // a later consumer of its state — a hint corpus, say — can be handed the same
  // context Check saw without the rule stashing a copy inside its own state.
  identity publicrule.ProjectIdentity
  options  json.RawMessage
}

func (r *projectCycleResults) ProjectResult(name string) publicrule.ProjectRuleResult {
  if r == nil {
    return publicrule.ProjectRuleResult{Status: publicrule.ProjectRuleAbsent}
  }
  result, ok := r.byName[name]
  if !ok {
    return publicrule.ProjectRuleResult{Status: publicrule.ProjectRuleAbsent}
  }
  if result.reporter == nil {
    return publicrule.ProjectRuleResult{Status: result.status}
  }
  return result.reporter.snapshot()
}

type projectCycle struct {
  finalizeOnce sync.Once
  findings     []*Finding
  results      *projectCycleResults
  // registry holds the rules that produced the results.
  registry *ruleRegistry
}

type projectReporter struct {
  mu       sync.Mutex
  active   bool
  failed   bool
  messages map[string]publicrule.Severity
  severity publicrule.Severity
  state    any
}

func (r *projectReporter) Fail() {
  if r == nil {
    return
  }
  r.mu.Lock()
  defer r.mu.Unlock()
  if r.active {
    r.failed = true
  }
}

func (r *projectReporter) Report(message string) {
  if r != nil {
    r.ReportSeverity(r.severity, message)
  }
}

func (r *projectReporter) ReportSeverity(severity publicrule.Severity, message string) {
  if r == nil {
    return
  }
  r.mu.Lock()
  defer r.mu.Unlock()
  if !r.active || severity == publicrule.SeverityOff {
    return
  }
  r.failed = true
  if r.messages == nil {
    r.messages = map[string]publicrule.Severity{}
  }
  if severity > r.messages[message] {
    r.messages[message] = severity
  }
}

func (r *projectReporter) SetState(state any) {
  if r == nil {
    return
  }
  r.mu.Lock()
  defer r.mu.Unlock()
  if r.active {
    r.state = state
  }
}

func (r *projectReporter) snapshot() publicrule.ProjectRuleResult {
  return r.snapshotLocked(false)
}

func (r *projectReporter) snapshotAndClose() publicrule.ProjectRuleResult {
  return r.snapshotLocked(true)
}

func (r *projectReporter) snapshotLocked(close bool) publicrule.ProjectRuleResult {
  if r == nil {
    return publicrule.ProjectRuleResult{Status: publicrule.ProjectRuleAbsent}
  }
  r.mu.Lock()
  defer r.mu.Unlock()
  if close {
    r.active = false
  }
  messages := make([]string, 0, len(r.messages))
  for message := range r.messages {
    messages = append(messages, message)
  }
  sort.Strings(messages)
  status := publicrule.ProjectRulePassed
  if r.failed {
    status = publicrule.ProjectRuleFailed
  }
  findings := make([]publicrule.ProjectFinding, 0, len(messages))
  for _, message := range messages {
    findings = append(findings, publicrule.ProjectFinding{Message: message, Severity: r.messages[message]})
  }
  return publicrule.NewProjectRuleResult(status, r.state, findings, r)
}

func (c *projectCycle) hasActiveReporters() bool {
  if c == nil || c.results == nil {
    return false
  }
  for _, entry := range c.results.byName {
    if entry.reporter != nil {
      return true
    }
  }
  return false
}

func (c *projectCycle) finalize() []*Finding {
  if c == nil || c.results == nil {
    return nil
  }
  c.finalizeOnce.Do(func() {
    names := make([]string, 0, len(c.results.byName))
    for name := range c.results.byName {
      names = append(names, name)
    }
    sort.Strings(names)
    for _, name := range names {
      entry := c.results.byName[name]
      if entry.reporter == nil {
        continue
      }
      result := entry.reporter.snapshotAndClose()
      for _, finding := range result.Findings {
        c.findings = append(c.findings, &Finding{
          Rule:     name,
          Severity: Severity(finding.Severity),
          Message:  finding.Message,
        })
      }
    }
  })
  return append([]*Finding(nil), c.findings...)
}

func (e *Engine) evaluateProject(
  identity publicrule.ProjectIdentity,
  files []*shimast.SourceFile,
  checker *shimchecker.Checker,
) *projectCycle {
  return e.evaluateProjectCycle(&projectEvaluation{identity: identity, files: files, checker: func() *shimchecker.Checker { return checker }})
}

// evaluateProjectCycle runs every active project rule once, or takes over the
// result of its previous run while all inputs of that run stand.
func (e *Engine) evaluateProjectCycle(evaluation *projectEvaluation) *projectCycle {
  results := &projectCycleResults{byName: map[string]projectCycleResult{}}
  cycle := &projectCycle{results: results, registry: e.registry}
  names := e.registry.projectNames()
  if len(names) == 0 {
    return cycle
  }
  if evaluation.results != nil {
    evaluation.results.prepare(e)
  }
  for _, name := range names {
    setting := e.projectSettings[name]
    if !setting.Declared {
      results.byName[name] = projectCycleResult{status: publicrule.ProjectRuleNotEvaluated}
      continue
    }
    if setting.Severity == SeverityOff {
      results.byName[name] = projectCycleResult{status: publicrule.ProjectRuleOff}
      continue
    }
    adapter, exists := e.registry.projects[name]
    if !exists {
      continue
    }
    if standing, ok := e.standingProjectResult(adapter, setting, evaluation); ok {
      results.byName[name] = standing
      continue
    }
    sources, linked := evaluation.sources(e)
    // A rule that declared it needs no checker is handed none, matching the
    // TypeAwareRule contract that the host is free to leave it nil. Passing one
    // anyway would let such a rule read the checker and keep working while its
    // own declaration says it does not — until the day the engine acts on that
    // declaration and the rule faults far from the marker that caused it.
    var ruleChecker *shimchecker.Checker
    if !adapter.declinesTypeChecker && evaluation.checker != nil {
      ruleChecker = evaluation.checker()
    }
    reporter := &projectReporter{active: true, severity: publicrule.Severity(setting.Severity)}
    context := publicrule.NewProjectContext(
      evaluation.identity,
      sources,
      ruleChecker,
      publicrule.Severity(setting.Severity),
      setting.Options,
      reporter,
    )
    if evaluation.physical != nil {
      context.PhysicalSource = physicalSources(sources, linked)
    }
    context.ResolvedModule = evaluation.modules
    if evaluation.reader != nil {
      context.Inputs = evaluation.reader
      if !adapter.readsThroughInputs() {
        context.Inputs.Unavailable()
      }
    }
    var kept *projectResult
    if evaluation.results != nil && adapter.keepsResult() {
      kept = evaluation.results.begin(evaluation, context, linked)
    }
    completed := runProjectRuleCheck(adapter, context, reporter)
    if kept != nil {
      evaluation.results.store(name, kept, completed, setting, evaluation, reporter)
    }
    results.byName[name] = projectCycleResult{
      severity: setting.Severity,
      reporter: reporter,
      identity: evaluation.identity,
      options:  setting.Options,
    }
  }
  return cycle
}

// projectSourceSelection is the last answer of Engine.projectSources.
type projectSourceSelection struct {
  files   []*shimast.SourceFile
  sources []*shimast.SourceFile
  // ignored answers per file name; a name keeps its answer while the Engine
  // lives and the physical path of the file stands.
  ignored map[string]bool
  // links are the ones the answers were given under.
  links *pathLinks
  // matched counts the names matched against the ignore patterns.
  matched int
}

// projectSources applies only project-wide ignores to the source set exposed
// to project rules. File-scoped ignores merely refine their containing entry,
// so no other entry is matched. The selection stands for an unchanged file
// list under the same links. Otherwise only names that the previous one did not
// hold, or whose physical path moved, are matched.
func (e *Engine) projectSources(files []*shimast.SourceFile, memo *cycleMemo, links *pathLinks) []*shimast.SourceFile {
  selection := &e.projectSelection
  moved := links.movedSince(selection.links, e.config)
  if selection.ignored != nil && moved == nil && slices.Equal(selection.files, files) {
    selection.links = links
    return selection.sources
  }
  ignored := make(map[string]bool, len(files))
  sources := make([]*shimast.SourceFile, 0, len(files))
  for _, file := range files {
    if file == nil {
      continue
    }
    name := string(file.FileName())
    skip, known := selection.ignored[name]
    if !known || moved != nil && moved(name) {
      selection.matched++
      skip = globallyIgnored(e.config, name, memo)
    }
    ignored[name] = skip
    if !skip {
      sources = append(sources, file)
    }
  }
  selection.files, selection.sources, selection.ignored = slices.Clone(files), sources, ignored
  selection.links = links
  return sources
}

func runProjectRuleCheck(
  adapter projectRuleAdapter,
  context *publicrule.ProjectContext,
  reporter *projectReporter,
) (completed bool) {
  defer func() {
    if recovered := recover(); recovered != nil {
      completed = false
      reporter.Report(fmt.Sprintf(
        "Project rule %q panicked while checking this Program: %v. Report this to the rule's author.",
        adapter.name,
        recovered,
      ))
    }
  }()
  adapter.inner.Check(context)
  return true
}
