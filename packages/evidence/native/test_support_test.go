package evidence

import (
  "encoding/json"
  "maps"
  "os"
  "path/filepath"
  "runtime"
  "sort"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

type capturedProjectReporter struct {
  messages []string
  findings graphDiagnostics
  failed   bool
  state    any
}

func (reporter *capturedProjectReporter) Fail() {
  reporter.failed = true
}

func (reporter *capturedProjectReporter) Report(message string) {
  reporter.failed = true
  reporter.messages = append(reporter.messages, message)
}

func (reporter *capturedProjectReporter) ReportSeverity(severity rule.Severity, message string) {
  reporter.Report(message)
  reporter.findings = reporter.findings.add(severity, message)
}

func (reporter *capturedProjectReporter) SetState(state any) {
  reporter.state = state
}

// runGraphHints drives the graph rule and returns the corpus a consumer would
// actually receive, together with whatever the rule reported.
//
// The gate is reproduced here rather than bypassed. `collectProjectHints` in
// `linthost/hints.go` skips a rule whose snapshot is not `ProjectRulePassed` or
// whose state is nil, and `projectReporter.ReportSeverity` in
// `linthost/project_engine.go` marks an active rule failed on any report whose
// severity is not off. Calling `Hints` directly would answer a
// question no editor asks — what the rule *could* publish — while the behavior
// under test is what an author sees, which is nothing on the cycle an
// obligation goes unmet.
func runGraphHints(
  t *testing.T,
  files map[string]string,
  config string,
) ([]rule.Hint, []string) {
  t.Helper()
  project := newMemoryProject("", files)
  reporter := project.check(config, rule.SeverityError)
  if reporter.failed || reporter.state == nil {
    return nil, reporter.messages
  }
  hints := graphRule{}.Hints(&rule.HintContext{
    Identity: project.identity(),
    State:    reporter.state,
    Severity: rule.SeverityError,
    Options:  json.RawMessage(config),
  })
  return hints, reporter.messages
}

// targetHintsAt narrows a corpus to one trigger, preserving published order.
func targetHintsAt(hints []rule.Hint, after string) []rule.Hint {
  narrowed := []rule.Hint{}
  for _, hint := range hints {
    if hint.Trigger.After == after {
      narrowed = append(narrowed, hint)
    }
  }
  return narrowed
}

// targetInserts lists what a corpus would insert, in offered order.
func targetInserts(hints []rule.Hint) []string {
  inserts := make([]string, 0, len(hints))
  for _, hint := range hints {
    inserts = append(inserts, hint.Insert)
  }
  return inserts
}

// runIndexRule drives the graph rule over files that exist in memory only.
func runIndexRule(
  t *testing.T,
  files map[string]string,
  config string,
) []string {
  t.Helper()
  return runIndexRuleInMemory(t, files, config, rule.SeverityError).messages
}

// runIndexRuleInMemory is runIndexRule for a case that judges the severities.
func runIndexRuleInMemory(t *testing.T, files map[string]string, config string, severity rule.Severity) *capturedProjectReporter {
  t.Helper()
  reporter := newMemoryProject("", files).check(config, severity)
  sort.Strings(reporter.messages)
  return reporter
}

// runIndexRuleAtRoot drives the same project-rule path from a caller-owned
// folder, for a case that links, caches or edits files before the rule runs.
func runIndexRuleAtRoot(
  t *testing.T,
  root string,
  files map[string]string,
  config string,
) []string {
  t.Helper()
  return runIndexRuleAtSeverity(t, root, files, config, rule.SeverityError).messages
}

func runIndexRuleAtSeverity(t *testing.T, root string, files map[string]string, config string, severity rule.Severity) *capturedProjectReporter {
  t.Helper()
  paths := make([]string, 0, len(files))
  for path := range files {
    paths = append(paths, path)
  }
  sort.Strings(paths)
  sources := []*shimast.SourceFile{}
  for _, relative := range paths {
    content := files[relative]
    absolute := filepath.Join(root, filepath.FromSlash(relative))
    if err := os.MkdirAll(filepath.Dir(absolute), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(absolute, []byte(content), 0o644); err != nil {
      t.Fatal(err)
    }
    if !isTypeScriptTestPath(relative) {
      continue
    }
    sources = append(sources, parseTestSource(absolute, content))
  }
  reporter := &capturedProjectReporter{}
  context := rule.NewProjectContext(
    rule.ProjectIdentity{PhysicalProjectRoot: root},
    sources,
    nil,
    severity,
    json.RawMessage(config),
    reporter,
  )
  graphRule{}.Check(context)
  sort.Strings(reporter.messages)
  return reporter
}

// capturedFileReporter records what a file rule reported.
//
// Both reporter interfaces are implemented together because Go interface
// satisfaction is all-or-nothing: a fake missing the fix half silently stops
// being a FixReporter, and the rule's findings would vanish from the capture.
type capturedFileReporter struct {
  messages []string
}

func (reporter *capturedFileReporter) Report(
  _ *shimast.Node,
  message string,
) {
  reporter.messages = append(reporter.messages, message)
}

func (reporter *capturedFileReporter) ReportRange(
  _ int,
  _ int,
  message string,
) {
  reporter.messages = append(reporter.messages, message)
}

func (reporter *capturedFileReporter) ReportFix(
  _ *shimast.Node,
  message string,
  _ ...rule.TextEdit,
) {
  reporter.messages = append(reporter.messages, message)
}

func (reporter *capturedFileReporter) ReportRangeFix(
  _ int,
  _ int,
  message string,
  _ ...rule.TextEdit,
) {
  reporter.messages = append(reporter.messages, message)
}

var _ rule.Reporter = &capturedFileReporter{}
var _ rule.FixReporter = &capturedFileReporter{}

// testSourcePath names a source that exists in memory only. No folder is made
// for it: every cache tells such sources apart by their parsed tree.
func testSourcePath(path string) shimtspath.RootedFilePath {
  return shimtspath.RootedFilePathFromAbsolute(
    filepath.Join(os.TempDir(), "ttsc-evidence-memory", filepath.FromSlash(path)),
  )
}

// parseTestSource parses content under the grammar that the absolute path selects.
func parseTestSource(absolute string, content string) *shimast.SourceFile {
  kind := shimcore.ScriptKindTS
  if strings.HasSuffix(strings.ToLower(absolute), ".tsx") {
    kind = shimcore.ScriptKindTSX
  }
  return shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute(absolute)},
    content,
    kind,
  )
}

// parseTestSourceFile parses the source that testSourcePath names.
func parseTestSourceFile(
  t *testing.T,
  path string,
  content string,
) *shimast.SourceFile {
  t.Helper()
  return parseTestSource(string(testSourcePath(path)), content)
}

func runSingularRule(t *testing.T, path string, content string) []string {
  t.Helper()
  file := parseTestSourceFile(t, path, content)
  reporter := &capturedFileReporter{}
  singularRule{}.Check(
    rule.NewContext(file, nil, rule.SeverityError, nil, reporter),
    file.AsNode(),
  )
  return reporter.messages
}

func runDocumentedRule(
  t *testing.T,
  path string,
  content string,
  options string,
) []string {
  t.Helper()
  file := parseTestSourceFile(t, path, content)
  reporter := &capturedFileReporter{}
  documentedRule{}.Check(
    rule.NewContext(
      file,
      nil,
      rule.SeverityError,
      json.RawMessage(options),
      reporter,
    ),
    file.AsNode(),
  )
  return reporter.messages
}

// assertDocumentedBy requires that the documented rule accepts source, and that
// it reports exactly the listed identity once block is taken out of it.
//
// A rule that selects no declaration is as silent as a satisfied one. The
// identity is written out as a diagnostic spells it, such as "type 'ISale'".
func assertDocumentedBy(t *testing.T, path string, source string, block string, identity string) {
  t.Helper()
  assertNoProblems(t, runDocumentedRule(t, path, source, ""))
  bare := strings.Replace(source, block+"\n", "", 1)
  if block == "" || bare == source {
    t.Fatalf("the source holds no line %q to take away", block)
  }
  assertReported(t, runDocumentedRule(t, path, bare, ""), "Missing JSDoc on exported "+identity+". ")
}

// runTodoRule drives the todo rule with no options, the only form the host
// ever delivers: the rule declares `AcceptsTtscLintOptions() false`, so a
// configured options object is refused at engine construction and Check never
// runs against one.
func runTodoRule(t *testing.T, path string, content string) []string {
  t.Helper()
  file := parseTestSourceFile(t, path, content)
  reporter := &capturedFileReporter{}
  todoRule{}.Check(
    rule.NewContext(file, nil, rule.SeverityError, nil, reporter),
    file.AsNode(),
  )
  return reporter.messages
}

// scanProjectMarkdown scans one document at the default population base.
//
// Every case predating `root` addressed a document by its project-relative
// path, which is exactly what the default base still produces — so the helper
// keeps those cases asserting the behavior they were written for rather than
// silently becoming cases about a rooted population.
func scanProjectMarkdown(
  path string,
  content string,
) (*artifactInventory, []string) {
  return scanMarkdownInventory(
    resolvePopulationBase("", "").addressOf(path),
    content,
  )
}

// anchoredGraph resolves a hand-built configuration the way Check does.
//
// A population reaches `materializeClaimStates` already anchored on the base its
// globs resolve against, so a literal that skipped this step would describe a
// configuration no consumer can produce — and would then match nothing, which
// reads exactly like a glob that selects nothing.
func anchoredGraph(root string, config graphConfig) graphConfig {
  resolveGraphBases(root, &config)
  return config
}

func assertReported[T string | graphDiagnostic](t *testing.T, problems []T, expected string) {
  messages := problemMessages(problems)
  t.Helper()
  if len(messages) != 1 {
    t.Fatalf(
      "expected exactly one diagnostic containing %q, got %d:\n%s",
      expected,
      len(messages),
      strings.Join(messages, "\n"),
    )
  }
  if !strings.Contains(messages[0], expected) {
    t.Fatalf("expected diagnostic containing %q, got:\n%s", expected, messages[0])
  }
}

func isTypeScriptTestPath(path string) bool {
  path = strings.ToLower(path)
  for _, extension := range []string{".ts", ".tsx", ".mts", ".cts"} {
    if strings.HasSuffix(path, extension) {
      return true
    }
  }
  return false
}

func parseTypeScriptInventory(
  t *testing.T,
  path string,
  content string,
) *artifactInventory {
  t.Helper()
  return scanTypeScriptInventory(path, parseTestSourceFile(t, path, content))
}

func assertNoProblems[T string | graphDiagnostic](t *testing.T, problems []T) {
  messages := problemMessages(problems)
  t.Helper()
  if len(messages) != 0 {
    t.Fatalf("expected no evidence diagnostics, got:\n%s", strings.Join(messages, "\n"))
  }
}

func assertProblemContains[T string | graphDiagnostic](t *testing.T, problems []T, expected string) {
  messages := problemMessages(problems)
  t.Helper()
  for _, message := range messages {
    if strings.Contains(message, expected) {
      return
    }
  }
  t.Fatalf(
    "expected one evidence diagnostic containing %q, got:\n%s",
    expected,
    strings.Join(messages, "\n"),
  )
}

// assertOwed requires one missing acknowledgement per target and nothing else.
//
// A claim without a selected host reports nothing, so silence cannot show that
// a host exists. A case about a host leaves one unit uncited and requires it.
func assertOwed[T string | graphDiagnostic](t *testing.T, problems []T, targets ...string) {
  t.Helper()
  messages := problemMessages(problems)
  if len(messages) != len(targets) {
    t.Fatalf("expected missing acknowledgements for %q only, got:\n%s", targets, strings.Join(messages, "\n"))
  }
  expected := map[string]int{}
  for _, target := range targets {
    expected[target]++
  }
  for target, count := range expected {
    if owed := countProblemsContaining(messages, "Missing acknowledgement for '"+target+"'"); owed != count {
      t.Fatalf("%q is owed %d times, want %d:\n%s", target, owed, count, strings.Join(messages, "\n"))
    }
  }
}

// owedUnit is one unit that a case expects to lack an acknowledgement: its kind
// as a diagnostic spells it, such as "Markdown H2", and its target.
type owedUnit struct {
  kind   string
  target string
}

// assertSatisfied requires that the citations of files answer for exactly the
// listed units and leave nothing else to report.
//
// A claim without a selected host and a reference that selects nothing are as
// silent as a satisfied claim. The same files without their citation tags must
// therefore report one missing acknowledgement for each listed unit.
func assertSatisfied(
  t *testing.T,
  run func(t *testing.T, files map[string]string, config string) []string,
  files map[string]string,
  config string,
  units ...owedUnit,
) {
  t.Helper()
  if len(units) == 0 {
    t.Fatal("a satisfied claim must name the units that its citations answer for")
  }
  assertNoProblems(t, run(t, files, config))
  assertUnacknowledged(t, run(t, withoutCitations(t, files), config), units...)
}

// assertUnacknowledged is assertOwed for a case that also states the kinds.
func assertUnacknowledged(t *testing.T, problems []string, units ...owedUnit) {
  t.Helper()
  targets := make([]string, 0, len(units))
  for _, unit := range units {
    targets = append(targets, unit.target)
    if countProblemsContaining(problems, "Missing acknowledgement for '"+unit.target+"' ("+unit.kind+" '") == 0 {
      t.Fatalf("no %s %q is owed, got:\n%s", unit.kind, unit.target, strings.Join(problems, "\n"))
    }
  }
  assertOwed(t, problems, targets...)
}

// withoutCitations takes the citation tags out of files and leaves the text
// behind them, so that every declaration and heading stays where it was.
func withoutCitations(t *testing.T, files map[string]string) map[string]string {
  t.Helper()
  tags := strings.NewReplacer("@evidenceExclude ", "", "@evidence ", "", "@link ", "")
  bare := make(map[string]string, len(files))
  for path, content := range files {
    bare[path] = tags.Replace(content)
  }
  if maps.Equal(files, bare) {
    t.Fatal("no file holds a citation to take away")
  }
  return bare
}

func countProblemsContaining[T string | graphDiagnostic](problems []T, expected string) int {
  messages := problemMessages(problems)
  count := 0
  for _, message := range messages {
    if strings.Contains(message, expected) {
      count++
    }
  }
  return count
}

// linkDirectory creates a directory link fixture: a symbolic link on POSIX and
// a directory junction on Windows. The product's resolver treats a junction as
// a link exactly as it treats a symbolic link, and a junction needs no
// privilege, so the case runs unchanged on a developer machine.
func linkDirectory(t *testing.T, target string, link string) error {
  t.Helper()
  if runtime.GOOS == "windows" {
    return windowsjunction.Create(link, target)
  }
  return os.Symlink(target, link)
}

func problemMessages[T string | graphDiagnostic](problems []T) []string {
  messages := make([]string, 0, len(problems))
  for _, problem := range problems {
    switch value := any(problem).(type) {
    case string:
      messages = append(messages, value)
    case graphDiagnostic:
      messages = append(messages, value.Message)
    }
  }
  return messages
}
