package rule

import (
  "encoding/json"
  "errors"
  "io/fs"
  "os"
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type minimalReporter struct {
  nodes  []string
  ranges []string
}

func (r *minimalReporter) Report(_ *shimast.Node, message string) { r.nodes = append(r.nodes, message) }
func (r *minimalReporter) ReportRange(_, _ int, message string) {
  r.ranges = append(r.ranges, message)
}

type fullReporter struct {
  minimalReporter
  fixes       int
  rangeFixes  int
  suggestions int
  rangeSugg   int
  related     int
  rangeRel    int
}

func (r *fullReporter) ReportFix(_ *shimast.Node, _ string, _ ...TextEdit)          { r.fixes++ }
func (r *fullReporter) ReportRangeFix(_, _ int, _ string, _ ...TextEdit)            { r.rangeFixes++ }
func (r *fullReporter) ReportSuggestion(_ *shimast.Node, _ string, _ ...Suggestion) { r.suggestions++ }
func (r *fullReporter) ReportRangeSuggestion(_, _ int, _ string, _ ...Suggestion)   { r.rangeSugg++ }
func (r *fullReporter) ReportRelated(_ *shimast.Node, _ string, _ ...RelatedInformation) {
  r.related++
}
func (r *fullReporter) ReportRangeRelated(_, _ int, _ string, _ ...RelatedInformation) {
  r.rangeRel++
}

type minimalProjectReporter struct {
  failed   int
  messages []string
}

func (r *minimalProjectReporter) Fail()                 { r.failed++ }
func (r *minimalProjectReporter) Report(message string) { r.messages = append(r.messages, message) }

type fullProjectReporter struct {
  minimalProjectReporter
  state      any
  severities []Severity
}

func (r *fullProjectReporter) SetState(state any) { r.state = state }
func (r *fullProjectReporter) ReportSeverity(sev Severity, message string) {
  r.severities = append(r.severities, sev)
  r.messages = append(r.messages, message)
}

type stubRule struct{}

func (stubRule) Name() string           { return "unit/stub" }
func (stubRule) Visits() []shimast.Kind { return nil }
func (stubRule) Check(*Context, *shimast.Node) {
}

type stubProjectRule struct{}

func (stubProjectRule) Name() string { return "unit/project-stub" }
func (stubProjectRule) Check(*ProjectContext) {
}

type stubProjectResults struct{ result ProjectRuleResult }

func (s stubProjectResults) ProjectResult(string) ProjectRuleResult { return s.result }

type failingReadDirReader struct {
  ProjectInputReader
  failDir string
  err     error
}

func (r failingReadDirReader) ReadDir(name string) ([]os.DirEntry, error) {
  if name == r.failDir {
    return nil, r.err
  }
  return r.ProjectInputReader.ReadDir(name)
}

// TestContextAndRegistryFallbacks exercises optional reporter fallbacks,
// off/nil suppression, option decoding on GraphContext/HintContext,
// GraphNodeKinds, Register/RegisterProject nil panics, WalkProjectInputs
// control flow, and nativeProjectInputs reads.
//
// @evidence contracts/testing.md#behavioral-verification Invokes Context, ProjectContext, ProjectRuleResult, GraphContext, HintContext, GraphNodeKinds, Register/Registered, RegisterProject/RegisteredProjects, WalkProjectInputs, and ProjectInputTrace with nil inner directly.
// @evidence contracts/testing.md#independent-expectations Every fallback, suppression, panic message, and WalkDir skip/error behavior is derived from each method's public contract.
// @evidence contracts/testing.md#distinguishing-cases Contrasts minimal vs capable reporters, empty vs non-empty edits/suggestions/related slices, nil/off vs active contexts, nil vs valid registrations, and SkipDir/SkipAll/ReadDir-error/root-error walk outcomes.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit in package rule using t.TempDir() for native filesystem reads; zero subprocesses or network calls.
func TestContextAndRegistryFallbacks(t *testing.T) {
  node := &shimast.Node{}
  edit := TextEdit{Pos: 0, End: 1, Text: "a"}
  sugg := Suggestion{Title: "fix", Edits: []TextEdit{edit}}
  rel := RelatedInformation{Pos: 0, End: 1, Message: "here"}

  // Nil and SeverityOff contexts stay silent.
  var nilCtx *Context
  nilCtx.Report(node, "x")
  nilCtx.ReportFix(node, "x", edit)
  nilCtx.ReportRange(0, 1, "x")
  nilCtx.ReportRangeFix(0, 1, "x", edit)
  nilCtx.ReportSuggestion(node, "x", sugg)
  nilCtx.ReportRangeSuggestion(0, 1, "x", sugg)
  nilCtx.ReportRelated(node, "x", rel)
  nilCtx.ReportRangeRelated(0, 1, "x", rel)
  if res := nilCtx.ProjectResult("p"); res.Status != ProjectRuleAbsent {
    t.Fatalf("nil Context.ProjectResult = %v", res.Status)
  }

  // Minimal reporter receives plain fallback for empty slices and missing extensions.
  minRep := &minimalReporter{}
  minCtx := NewContext(nil, nil, SeverityError, nil, minRep)
  minCtx.Report(node, "n1")
  minCtx.ReportFix(node, "n2")
  minCtx.ReportFix(node, "n3", edit)
  minCtx.ReportSuggestion(node, "n4")
  minCtx.ReportSuggestion(node, "n5", sugg)
  minCtx.ReportRelated(node, "n6")
  minCtx.ReportRelated(node, "n7", rel)
  minCtx.ReportRange(0, 1, "r1")
  minCtx.ReportRangeFix(0, 1, "r2")
  minCtx.ReportRangeFix(0, 1, "r3", edit)
  minCtx.ReportRangeSuggestion(0, 1, "r4")
  minCtx.ReportRangeSuggestion(0, 1, "r5", sugg)
  minCtx.ReportRangeRelated(0, 1, "r6")
  minCtx.ReportRangeRelated(0, 1, "r7", rel)
  if len(minRep.nodes) != 7 || len(minRep.ranges) != 7 {
    t.Fatalf("minimal reporter counts: nodes=%d ranges=%d", len(minRep.nodes), len(minRep.ranges))
  }

  // Full reporter receives optional channels, and ProjectResult forwards to reader.
  fullRep := &fullReporter{}
  fullCtx := NewContextWithProjectResults(nil, nil, SeverityWarn, nil, fullRep, stubProjectResults{
    result: NewProjectRuleResult(ProjectRulePassed, "ok", nil, nil),
  })
  fullCtx.ReportFix(node, "f", edit)
  fullCtx.ReportRangeFix(0, 1, "rf", edit)
  fullCtx.ReportSuggestion(node, "s", sugg)
  fullCtx.ReportRangeSuggestion(0, 1, "rs", sugg)
  fullCtx.ReportRelated(node, "rel", rel)
  fullCtx.ReportRangeRelated(0, 1, "rrel", rel)
  if fullRep.fixes != 1 || fullRep.rangeFixes != 1 || fullRep.suggestions != 1 ||
    fullRep.rangeSugg != 1 || fullRep.related != 1 || fullRep.rangeRel != 1 {
    t.Fatalf("full reporter counts: %+v", fullRep)
  }
  if got := fullCtx.ProjectResult("p"); got.Status != ProjectRulePassed || got.State != "ok" {
    t.Fatalf("ProjectResult = %+v", got)
  }

  // ProjectRuleResult.Fail / Report + ProjectContext.Fail / Report / ReportSeverity / SetState.
  minProjRep := &minimalProjectReporter{}
  pr := NewProjectRuleResult(ProjectRulePassed, nil, nil, minProjRep)
  pr.Fail()
  pr.Report("from-result")
  minProjCtx := NewProjectContext(ProjectIdentity{}, nil, nil, SeverityError, nil, minProjRep)
  minProjCtx.SetState("ignored")
  minProjCtx.Fail()
  minProjCtx.Report("from-ctx")
  minProjCtx.ReportSeverity(SeverityOff, "ignored")
  minProjCtx.ReportSeverity(SeverityWarn, "fallback-sev")
  if minProjRep.failed != 2 || len(minProjRep.messages) != 3 {
    t.Fatalf("minimalProjectReporter = %+v", minProjRep)
  }
  var nilProjCtx *ProjectContext
  nilProjCtx.Fail()
  nilProjCtx.Report("ignored")
  nilProjCtx.ReportSeverity(SeverityError, "ignored")

  fullProjRep := &fullProjectReporter{}
  fullProjCtx := NewProjectContext(ProjectIdentity{}, nil, nil, SeverityError, json.RawMessage(`{"x":2}`), fullProjRep)
  fullProjCtx.SetState("state-v")
  fullProjCtx.ReportSeverity(SeverityWarn, "explicit-warn")
  if fullProjRep.state != "state-v" || len(fullProjRep.severities) != 1 || fullProjRep.severities[0] != SeverityWarn {
    t.Fatalf("fullProjectReporter = %+v", fullProjRep)
  }

  // GraphNodeKinds, GraphContext.DecodeOptions, HintContext.DecodeOptions.
  if len(GraphNodeKinds()) != 6 {
    t.Fatalf("GraphNodeKinds len = %d", len(GraphNodeKinds()))
  }
  var gOut struct{ A int }
  if err := (*GraphContext)(nil).DecodeOptions(&gOut); err != nil {
    t.Fatalf("nil GraphContext.DecodeOptions: %v", err)
  }
  gc := &GraphContext{Options: json.RawMessage(`{"A":7}`)}
  if err := gc.DecodeOptions(&gOut); err != nil || gOut.A != 7 {
    t.Fatalf("GraphContext.DecodeOptions: out=%+v err=%v", gOut, err)
  }
  var hOut struct{ B string }
  if err := (*HintContext)(nil).DecodeOptions(&hOut); err != nil {
    t.Fatalf("nil HintContext.DecodeOptions: %v", err)
  }
  hc := &HintContext{Options: json.RawMessage(`{"B":"hi"}`)}
  if err := hc.DecodeOptions(&hOut); err != nil || hOut.B != "hi" {
    t.Fatalf("HintContext.DecodeOptions: out=%+v err=%v", hOut, err)
  }

  // Register(nil) and RegisterProject(nil) panic; owned registries record entries and return defensive copies.
  assertPanics := func(fn func()) {
    t.Helper()
    defer func() {
      if recover() == nil {
        t.Fatal("expected panic")
      }
    }()
    fn()
  }
  assertPanics(func() { Register(nil) })
  assertPanics(func() { RegisterProject(nil) })
  _ = Registered()
  _ = RegisteredProjects()

  var ownedRules ruleRegistry[Rule]
  ownedRules.register(stubRule{}, "rule: Register called with nil rule")
  gotRules := ownedRules.registered()
  if len(gotRules) != 1 || gotRules[0].Name() != "unit/stub" {
    t.Fatalf("ownedRules.registered() = %+v", gotRules)
  }
  gotRules[0] = nil
  if ownedRules.registered()[0] == nil {
    t.Fatal("ownedRules.registered() must return a defensive copy")
  }

  var ownedProjects ruleRegistry[ProjectRule]
  ownedProjects.register(stubProjectRule{}, "rule: RegisterProject called with nil rule")
  gotProjects := ownedProjects.registered()
  if len(gotProjects) != 1 || gotProjects[0].Name() != "unit/project-stub" {
    t.Fatalf("ownedProjects.registered() = %+v", gotProjects)
  }
  gotProjects[0] = nil
  if ownedProjects.registered()[0] == nil {
    t.Fatal("ownedProjects.registered() must return a defensive copy")
  }

  // nativeProjectInputs + WalkProjectInputs skip/error control flow.
  dir := t.TempDir()
  sub := filepath.Join(dir, "sub")
  skipSub := filepath.Join(dir, "skip")
  if err := os.MkdirAll(sub, 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.MkdirAll(skipSub, 0o755); err != nil {
    t.Fatal(err)
  }
  filePath := filepath.Join(sub, "a.txt")
  if err := os.WriteFile(filePath, []byte("hello"), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(skipSub, "b.txt"), []byte("skip"), 0o644); err != nil {
    t.Fatal(err)
  }

  trace := NewProjectInputTrace(nil)
  if _, err := trace.ReadFile(filePath); err != nil {
    t.Fatalf("native ReadFile: %v", err)
  }
  if _, err := trace.Stat(filePath); err != nil {
    t.Fatalf("native Stat: %v", err)
  }
  if _, err := trace.Lstat(filePath); err != nil {
    t.Fatalf("native Lstat: %v", err)
  }
  if _, err := trace.ReadDir(sub); err != nil {
    t.Fatalf("native ReadDir: %v", err)
  }
  _, _ = trace.Readlink(filePath)
  if _, err := trace.EvalSymlinks(filePath); err != nil {
    t.Fatalf("native EvalSymlinks: %v", err)
  }
  if err := trace.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
    if err != nil {
      return err
    }
    if p == skipSub {
      return fs.SkipDir
    }
    return nil
  }); err != nil {
    t.Fatalf("trace.WalkDir: %v", err)
  }
  trace.Unavailable()
  if !trace.Consistent() {
    t.Fatal("trace should remain consistent on unchanged reads")
  }
  if !trace.Stands(nil) {
    t.Fatal("trace should stand on unchanged native filesystem")
  }
  if NewProjectInputTrace(nil).Touches(filePath) {
    t.Fatal("empty trace must not touch any path")
  }
  if !trace.Touches(sub + string(os.PathSeparator) + ".." + string(os.PathSeparator) + "a.txt") {
    t.Fatal("uncleanable parent-segment Touches argument must conservatively request replay")
  }
  if trace.Touches(filepath.Join(t.TempDir(), "unrelated-missing.txt")) {
    t.Fatal("unrelated missing path must not touch recorded trace")
  }
  unindexedTrace := NewProjectInputTrace(nil)
  _, _ = unindexedTrace.Stat(sub + string(os.PathSeparator) + ".." + string(os.PathSeparator) + "a.txt")
  if !unindexedTrace.Touches(filePath) || !unindexedTrace.Touches(filePath) {
    t.Fatal("trace with an uncleanable read must become unindexed and request replay")
  }
  // nativeProjectInputs.WalkDir directly.
  if err := (nativeProjectInputs{}).WalkDir(dir, func(string, fs.DirEntry, error) error { return fs.SkipAll }); err != nil {
    t.Fatalf("native WalkDir: %v", err)
  }

  // WalkProjectInputs root SkipDir, root error, SkipAll, file SkipDir, ReadDir error (SkipDir + fatal), and callback error.
  if err := WalkProjectInputs(nativeProjectInputs{}, dir, func(string, fs.DirEntry, error) error {
    return fs.SkipDir
  }); err != nil {
    t.Fatalf("WalkProjectInputs root SkipDir: %v", err)
  }
  if err := WalkProjectInputs(nativeProjectInputs{}, filepath.Join(dir, "missing"), func(_ string, _ fs.DirEntry, err error) error {
    return err
  }); err == nil {
    t.Fatal("expected root Lstat error")
  }
  if err := WalkProjectInputs(nativeProjectInputs{}, dir, func(p string, d fs.DirEntry, _ error) error {
    if !d.IsDir() {
      return fs.SkipDir
    }
    return nil
  }); err != nil {
    t.Fatalf("WalkProjectInputs file SkipDir: %v", err)
  }
  sentinel := errors.New("stop")
  if err := WalkProjectInputs(nativeProjectInputs{}, dir, func(p string, d fs.DirEntry, _ error) error {
    if !d.IsDir() {
      return sentinel
    }
    return nil
  }); !errors.Is(err, sentinel) {
    t.Fatalf("expected sentinel error, got %v", err)
  }
  failReader := failingReadDirReader{ProjectInputReader: nativeProjectInputs{}, failDir: sub, err: sentinel}
  if err := WalkProjectInputs(failReader, dir, func(_ string, _ fs.DirEntry, err error) error {
    if errors.Is(err, sentinel) {
      return fs.SkipDir
    }
    return err
  }); err != nil {
    t.Fatalf("ReadDir SkipDir should succeed, got %v", err)
  }
  if err := WalkProjectInputs(failReader, dir, func(_ string, _ fs.DirEntry, err error) error {
    return err
  }); !errors.Is(err, sentinel) {
    t.Fatalf("ReadDir fatal error expected sentinel, got %v", err)
  }
}
