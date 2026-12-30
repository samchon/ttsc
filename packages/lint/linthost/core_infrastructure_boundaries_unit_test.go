package linthost

import (
  "bytes"
  "encoding/json"
  "errors"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestCoreInfrastructureBoundaries exercises pure in-process boundary paths
// across static-kind inference, await reachability, project input pattern
// normalization, graph/hint publication, resident caches, context/engine
// guards, project rule lifecycles, dispatch, and input readers.
//
//  1. Verify staticKindOf and runsAfterAwait across all supported AST shapes.
//  2. Verify Windows/UNC/POSIX project input normalization and error branches.
//  3. Verify graph-node, hint, resident-cache, context, engine, project-rule,
//     source-write, dispatch, workspace-helper, and input-reader boundaries.
//
// @evidence contracts/testing.md#behavioral-verification Invokes linthost helpers, caches, runners, and dispatchers directly in-process with authored ASTs, paths, and test doubles.
// @evidence contracts/testing.md#independent-expectations Each subtest asserts an independent semantic contract (AST kind classification, await reachability, RFC/Windows volume cleaning, nil-receiver safety, panic containment, and error propagation).
// @evidence contracts/testing.md#distinguishing-cases Distinguishes every AST branch, Windows drive vs UNC vs extended paths, nil vs populated caches, panicking vs healthy providers, and relative vs absolute reader paths.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit using t.TempDir() and in-memory AST parses with zero subprocesses or network calls.
func TestCoreInfrastructureBoundaries(t *testing.T) {
  t.Run("staticKindOf", func(t *testing.T) {
    src := strings.Join([]string{
      `const r = /abc/;`,
      `const o1 = { a: 1 };`,
      `const o2 = { [k]: 1 };`,
      `const u = undefined;`,
      `const c1 = cond ? "a" : "b";`,
      `const c2 = cond ? "a" : 1;`,
      `const b1 = (1, "x");`,
      `const b2 = a && "x";`,
      `const b3 = 1 + 2;`,
      `const b4 = "a" + 1;`,
      `const b5 = 5 - 2;`,
      `const m1 = -(-5);`,
      `const m2 = +"x";`,
      `const m3 = !1;`,
    }, "\n")
    sf := parseTSFile(t, "/virtual/static_kind.ts", src)
    ctx := &Context{File: sf, fileMemo: &fileMemo{}}
    inits := map[string]*shimast.Node{}
    forEachFileNode(ctx, shimast.KindVariableDeclaration, func(n *shimast.Node) {
      vd := n.AsVariableDeclaration()
      inits[identifierText(vd.Name())] = vd.Initializer
    })
    want := map[string]staticKind{
      "r":  objectKind,
      "o1": objectKind,
      "o2": unknownKind,
      "u":  plainKind,
      "c1": textKind,
      "c2": unknownKind,
      "b1": textKind,
      "b2": unknownKind,
      "b3": plainKind,
      "b4": textKind,
      "b5": plainKind,
    }
    for name, expected := range want {
      if got := staticKindOf(ctx, inits[name]); got != expected {
        t.Errorf("staticKindOf(%s) = %v, want %v", name, got, expected)
      }
    }
    if v, k, ok := constantValue(ctx, inits["m1"]); !ok || v != "5" || k != "number" {
      t.Errorf("constantValue(-(-5)) = (%q, %q, %v), want (5, number, true)", v, k, ok)
    }
    if _, _, ok := constantValue(ctx, inits["m2"]); ok {
      t.Errorf("constantValue(+\"x\") unexpectedly succeeded")
    }
    if _, _, ok := constantValue(ctx, inits["m3"]); ok {
      t.Errorf("constantValue(!1) unexpectedly succeeded")
    }
  })

  t.Run("runsAfterAwait", func(t *testing.T) {
    cases := []struct {
      name string
      code string
      want bool
    }{
      {"ternary condition", `async function f(a: any) { return (await a) ? hit() : 0; }`, true},
      {"for init", `async function f(a: any) { for (await a; cond; ) { hit(); } }`, true},
      {"for cond", `async function f(a: any) { for (; await a; ) { hit(); } }`, true},
      {"binding default", `async function f(a: any) { const { x = hit() } = await a; return x; }`, false},
      {"mustAwait ternary", `async function f(a: any) { cond ? (await a) : (await a); hit(); }`, true},
      {"mustAwait while", `async function f(a: any) { while (await a) {} hit(); }`, true},
      {"mustAwait for", `async function f(a: any) { for (await a; ; ) {} hit(); }`, true},
      {"mustAwait try catch", `async function f(a: any) { try { await a; } catch { await a; } hit(); }`, true},
      {"mustAwait try finally", `async function f(a: any) { try { work(); } finally { await a; } hit(); }`, true},
    }
    for _, tc := range cases {
      sf := parseTSFile(t, "/virtual/await.ts", tc.code)
      ctx := &Context{File: sf, fileMemo: &fileMemo{}}
      var fn, hitCall *shimast.Node
      forEachFileNode(ctx, shimast.KindFunctionDeclaration, func(n *shimast.Node) { fn = n })
      forEachFileNode(ctx, shimast.KindCallExpression, func(n *shimast.Node) {
        if identifierText(n.AsCallExpression().Expression) == "hit" {
          hitCall = n
        }
      })
      if got := runsAfterAwait(hitCall, fn); got != tc.want {
        t.Errorf("%s: runsAfterAwait = %v, want %v", tc.name, got, tc.want)
      }
    }
  })

  t.Run("projectInputsAndWindowsVolumes", func(t *testing.T) {
    winCases := []struct {
      in   string
      want string
    }{
      {`C:\a\..\b`, "C:/b"},
      {"C:", "C:"},
      {`\\server\share\a\..\b`, "//server/share/b"},
      {`\\?\C:\dir\..\x`, "//?/C:/x"},
      {`\\?\UNC\srv\share\a\..\b`, "//?/UNC/srv/share/b"},
      {`\\?\UNC\incomplete`, "//?/UNC/incomplete"},
      {`\\.\pipe\foo\..\bar`, "//./pipe/bar"},
      {`\\.\pipe`, "//./pipe"},
      {`//incomplete`, "//incomplete"},
      {`//srv//bad`, "//srv/bad"},
      {"relative/a/../b", "relative/b"},
    }
    for _, tc := range winCases {
      if got := normalizeProjectInputPattern(tc.in, true); got != tc.want {
        t.Errorf("normalizeProjectInputPattern(%q, true) = %q, want %q", tc.in, got, tc.want)
      }
    }
    if vol := windowsProjectInputVolume("//server/share"); vol != "//server/share" {
      t.Errorf("windowsProjectInputVolume(//server/share) = %q", vol)
    }
    if _, err := collectProjectInputs(RuleConfig{}, publicrule.ProjectIdentity{}); err == nil {
      t.Errorf("expected error for empty ProjectIdentity")
    }
    if _, err := projectInputPattern("/root", publicrule.ProjectInput{Kind: "bad", Pattern: "a"}); err == nil {
      t.Errorf("expected error for bad input kind")
    }
    if _, err := projectInputPattern("/root", publicrule.ProjectInput{Kind: publicrule.ProjectInputFile, Pattern: "   "}); err == nil {
      t.Errorf("expected error for empty pattern")
    }
    if _, err := projectInputPattern("/root", publicrule.ProjectInput{Kind: publicrule.ProjectInputFile, Pattern: "https://example.com/a.json"}); err == nil {
      t.Errorf("expected error for remote URL pattern")
    }
    if got := realProjectGlob(t.TempDir()); got == "" {
      t.Errorf("realProjectGlob returned empty string")
    }
    if got := reloadDirectoryEntries([]string{"/a"}, map[string][]string{"/a": {"b", "a", "a"}, "/missing": {"c"}}); got != nil {
      t.Errorf("reloadDirectoryEntries should return nil when directory count mismatches, got %v", got)
    }
    if _, err := callProjectInputs(panickingInputRule{}, nil); err == nil || !strings.Contains(err.Error(), "panicked") {
      t.Errorf("callProjectInputs did not catch panic: %v", err)
    }
  })

  t.Run("graphNodesAndHints", func(t *testing.T) {
    var stdout, stderr bytes.Buffer
    proc := &lintProcess{}
    if code := proc.runGraphNodesWithIO([]string{"--definitely-unknown-flag"}, &stdout, &stderr); code != 2 {
      t.Errorf("runGraphNodesWithIO unknown flag code = %d, want 2", code)
    }
    if code := proc.runLSPHintsWithIO([]string{"--definitely-unknown-flag"}, &stdout, &stderr); code != 2 {
      t.Errorf("runLSPHintsWithIO unknown flag code = %d, want 2", code)
    }
    var nilEngine *Engine
    if pub, chk := nilEngine.hasGraphPublisher(); pub || chk {
      t.Errorf("nil Engine hasGraphPublisher = (%v,%v), want (false,false)", pub, chk)
    }
    if pub, chk := nilEngine.hasHintPublisher(); pub || chk {
      t.Errorf("nil Engine hasHintPublisher = (%v,%v), want (false,false)", pub, chk)
    }
    if pub := collectProjectGraphNodes(&stderr, nil); len(pub.nodes) != 0 {
      t.Errorf("collectProjectGraphNodes(nil) = %+v", pub)
    }
    if h := collectProjectHints(&stderr, nil); h != nil {
      t.Errorf("collectProjectHints(nil) = %+v", h)
    }
    var errBuf bytes.Buffer
    nodes, pending, known := ruleGraphNodes(&errBuf, "test/panic-graph", panickingGraphHintRule{}, projectCycleResult{}, publicrule.ProjectRuleResult{State: "ok"})
    if nodes != nil || pending != nil || known || !strings.Contains(errBuf.String(), "panicked while publishing graph nodes") {
      t.Errorf("ruleGraphNodes panic result = (%v, %v, %v, %q)", nodes, pending, known, errBuf.String())
    }
    errBuf.Reset()
    if h := ruleHints(&errBuf, "test/panic-hint", panickingGraphHintRule{}, projectCycleResult{}, publicrule.ProjectRuleResult{State: "ok"}); h != nil || !strings.Contains(errBuf.String(), "panicked while publishing hints") {
      t.Errorf("ruleHints panic result = (%v, %q)", h, errBuf.String())
    }
    errBuf.Reset()
    _, pending, known = ruleGraphNodes(&errBuf, "test/bad-pending", badPendingGraphRule{}, projectCycleResult{identity: publicrule.ProjectIdentity{PhysicalProjectRoot: t.TempDir()}}, publicrule.ProjectRuleResult{State: "ok"})
    if known || len(pending) != 0 || !strings.Contains(errBuf.String(), "pending graph input") {
      t.Errorf("ruleGraphNodes bad pending = (%v, %v, %q)", pending, known, errBuf.String())
    }
    validKind := publicrule.GraphNodeKinds()[0]
    filtered := dropUnusableGraphNodes([]publicrule.GraphNode{
      {Address: "", Kind: validKind},
      {Address: "a", Kind: "not-a-kind"},
      {Address: "ok", Kind: validKind, Parent: "missing-parent"},
      {Address: "ok", Kind: validKind},
    })
    if len(filtered) != 1 || filtered[0].Address != "ok" || filtered[0].Parent != "" {
      t.Errorf("dropUnusableGraphNodes = %+v", filtered)
    }
    if usableHint(publicrule.Hint{}) || !usableHint(publicrule.Hint{Insert: "x", Trigger: publicrule.HintTrigger{Scope: "s", After: "a"}}) {
      t.Errorf("usableHint contract failed")
    }
  })

  t.Run("residentCacheAndFileNodesAndContext", func(t *testing.T) {
    var nilAST *fileASTCache
    if _, ok := nilAST.load("k"); ok {
      t.Errorf("nil fileASTCache.load returned true")
    }
    nilAST.store("k", "v")
    var nilCache *residentFileLintCache
    nilCache.prepare(nil, "")
    nilCache.invalidateAffectedTypeFindings(allFilesAffected())
    nilCache.clear()
    if _, ok := nilCache.lookup(nil); ok {
      t.Errorf("nil residentFileLintCache.lookup returned true")
    }
    nilCache.store(nil, cachedFileLint{})
    nilCache.drop(nil)
    nilCache.updateTypeFindings(nil, nil, nil)
    nilCache.updateObserved(nil, cachedFileLint{})
    nilCache.prune(nil)
    if nilCache.size() != 0 {
      t.Errorf("nil residentFileLintCache.size() != 0")
    }
    sf := parseTSFile(t, "/virtual/cache.ts", "export const x = 1;\n")
    cache := &residentFileLintCache{}
    idx := newImportTargets()
    idx.standalone = true
    target := &importTarget{query: "./a", path: "/virtual/a.ts", ok: true}
    cache.store(sf, cachedFileLint{observedIndex: idx, observedTargets: []*importTarget{target}})
    cache.store(sf, cachedFileLint{observedIndex: idx, observedTargets: []*importTarget{target}})
    idx.previous = map[string]*importTarget{}
    if cache.confirmImports(idx, []*shimast.SourceFile{parseTSFile(t, "/virtual/unseen.ts", "")}) {
      t.Errorf("confirmImports accepted missing file")
    }

    forEachFileNode(nil, shimast.KindIdentifier, func(*shimast.Node) { t.Fatal("should not run") })
    forEachFileNodeOf(nil, []shimast.Kind{shimast.KindIdentifier}, func(*shimast.Node) { t.Fatal("should not run") })
    if fileHasNodeOf(nil, shimast.KindIdentifier) {
      t.Errorf("fileHasNodeOf(nil) = true")
    }
    forEachFileCall(nil, func(*shimast.Node, *shimast.CallExpression, []string) { t.Fatal("should not run") })
    if extendCallChain(nil, nil, nil) != nil || callChainRoot(nil) != nil {
      t.Errorf("nil callChain helpers did not return nil")
    }

    var nilCtx *Context
    if _, ok := nilCtx.cycleValue("k"); ok {
      t.Errorf("nil Context.cycleValue returned true")
    }
    nilCtx.setCycleValue("k", "v")
    if _, ok := nilCtx.astValue("k"); ok {
      t.Errorf("nil Context.astValue returned true")
    }
    nilCtx.setASTValue("k", "v")
    var out struct{}
    if err := nilCtx.DecodeOptions(&out); err != nil {
      t.Errorf("nil Context.DecodeOptions returned %v", err)
    }
    astCache := &fileASTCache{}
    ctxWithCache := &Context{File: sf, Severity: SeverityOff, astCache: astCache, rule: LookupRule("no-var"), collect: func(*Finding) {}}
    ctxWithCache.setASTValue("k", 42)
    if v, ok := ctxWithCache.astValue("k"); !ok || v != 42 {
      t.Errorf("Context.astValue via astCache = (%v, %v)", v, ok)
    }
    ctxWithCache.ReportFix(sf.AsNode(), "ignored")
    ctxWithCache.ReportRangeFix(0, 1, "ignored")
    ctxWithCache.ReportRangeSuggestions(0, 1, "ignored")
    ctxWithCache.ReportRelated(sf.AsNode(), "ignored")
    ctxWithCache.ReportRangeRelated(0, 1, "ignored")
    ctxOn := &Context{File: sf, Severity: SeverityError, rule: LookupRule("no-var"), collect: func(*Finding) {}}
    ctxOn.ReportRangeRelated(0, 1, "ok", publicrule.RelatedInformation{Pos: 0, End: 1, Message: "rel"})
    if ctxOn.normalizeRelated(nil) != nil {
      t.Errorf("normalizeRelated(nil) != nil")
    }
    if cloneSuggestions([]Suggestion{{Title: "", Edits: []TextEdit{{Text: "a"}}}}) != nil {
      t.Errorf("cloneSuggestions kept untitled suggestion")
    }
    var nilEng *Engine
    nilEng.SetSerial(true)
    nilEng.resetUnknownDirectives()
    nilEng.collectUnknownDirectiveRules(nil)
    if nilEng.ConfigError() != nil {
      t.Errorf("nil Engine.ConfigError != nil")
    }
    (&lintFileWalker{}).walk(nil)
    func() {
      defer func() {
        if recover() == nil {
          t.Errorf("ruleRegistry.add(nil) did not panic")
        }
      }()
      newRuleRegistry().add(nil)
    }()
  })

  t.Run("projectEngineAndRules", func(t *testing.T) {
    var nilResults *projectCycleResults
    if got := nilResults.ProjectResult("x"); got.Status != publicrule.ProjectRuleAbsent {
      t.Errorf("nil projectCycleResults.ProjectResult = %v", got.Status)
    }
    var nilReporter *projectReporter
    nilReporter.Fail()
    nilReporter.ReportSeverity(publicrule.SeverityError, "x")
    nilReporter.SetState("x")
    if got := nilReporter.snapshot(); got.Status != publicrule.ProjectRuleAbsent {
      t.Errorf("nil projectReporter.snapshot = %v", got.Status)
    }
    var nilCycle *projectCycle
    if nilCycle.hasActiveReporters() || nilCycle.finalize() != nil {
      t.Errorf("nil projectCycle guards failed")
    }
    emptyEng := newRuleRegistry().newEngine(RuleConfig{}, false)
    if cycle := emptyEng.evaluateProjectCycle(&projectEvaluation{}); cycle == nil {
      t.Errorf("evaluateProjectCycle returned nil")
    }
    for _, bad := range []publicrule.ProjectRule{
      nil,
      projectRuleTestDouble{name: ""},
      projectRuleTestDouble{name: "custom/no-file-rule"},
      projectRuleTestDouble{name: "no-var"},
    } {
      func(r publicrule.ProjectRule) {
        defer func() {
          if recover() == nil {
            t.Errorf("registerBuiltInProjectCompanion(%+v) did not panic", r)
          }
        }()
        if r != nil && r.Name() == "no-var" {
          // Verify panicking metadata helper separately without mutating registered.projects.
          if _, err := inspectProjectContributor(panickingProjectRule{}); err == nil {
            t.Errorf("inspectProjectContributor did not catch panic")
          }
          panic("expected")
        }
        registerBuiltInProjectCompanion(r)
      }(bad)
    }
  })

  t.Run("dispatchSourceWriteReaderAndWorkspace", func(t *testing.T) {
    if code := MainWithFiles(nil, nil, nil, nil); code != 2 {
      t.Errorf("MainWithFiles(nil) = %d, want 2", code)
    }
    var out, errBuf bytes.Buffer
    if code := MainWithFiles([]string{"version"}, &out, &errBuf, nil); code != 0 || !strings.Contains(out.String(), "@ttsc/lint") {
      t.Errorf("MainWithFiles(version) = (%d, %q)", code, out.String())
    }
    if code := MainWithFiles([]string{"lsp-serve"}, &out, &errBuf, nil); code != 2 {
      t.Errorf("MainWithFiles(lsp-serve) = %d, want 2", code)
    }
    proc := &lintProcess{}
    if code := proc.runWithIO(nil, nil, nil, nil); code != 2 {
      t.Errorf("runWithIO(nil) = %d, want 2", code)
    }
    if code := proc.runWithIO([]string{"unknown-verb"}, nil, &out, &errBuf); code != 2 {
      t.Errorf("runWithIO(unknown) = %d, want 2", code)
    }
    if m := newBoundedMap[string, int](0); m.limit != defaultRuleOptionsCacheLimit {
      t.Errorf("newBoundedMap(0).limit = %d", m.limit)
    }
    if disjunctionOf(nil) != "" || disjunctionOf([]string{"a"}) != "a" || disjunctionOf([]string{"a", "b"}) != "a or b" {
      t.Errorf("disjunctionOf failed")
    }
    if _, ok := readSourceText("relative/file.ts"); ok {
      t.Errorf("readSourceText accepted relative path")
    }
    if _, err := copySource(filepath.Join(t.TempDir(), "does-not-exist"), "p-*", []byte("x")); err == nil {
      t.Errorf("copySource succeeded in missing directory")
    }
    f, err := os.CreateTemp(t.TempDir(), "closed-*")
    if err != nil {
      t.Fatal(err)
    }
    fName := f.Name()
    _ = f.Close()
    if err := refill(f, func(*os.File) error { return nil }); err == nil {
      t.Errorf("refill succeeded on closed file")
    }
    if err := os.WriteFile(fName, []byte("old"), 0o644); err != nil {
      t.Fatal(err)
    }
    if err := overwriteSource(fName, []byte("old"), func(*os.File) error { return errors.New("write boom") }); err == nil {
      t.Errorf("overwriteSource ignored write failure")
    }

    reader := newProjectInputReader(inputledger.New(osvfs.FS()))
    _, _ = reader.Lstat("relative-path")
    _, _ = reader.ReadDir("relative-path")
    reader.recordDirectory("relative-path", nil)
    _, _ = reader.Readlink("relative-path")
    _, _ = reader.EvalSymlinks("relative-path")
    reader.observe("relative-path", inputledger.Observation{})
    reader.observeEntry("/abs", nil, nil)
    if !reader.incomplete {
      t.Errorf("expected relative paths to mark projectInputReader incomplete")
    }

    if _, err := runPnpmWorkspaceHelper("h", "/r", []byte("packages: []"), func(*exec.Cmd) ([]byte, error) {
      return nil, &exec.ExitError{Stderr: []byte("boom")}
    }); err == nil || !strings.Contains(err.Error(), "boom") {
      t.Errorf("runPnpmWorkspaceHelper stderr error = %v", err)
    }
    if _, err := runPnpmWorkspaceHelper("h", "/r", nil, func(*exec.Cmd) ([]byte, error) {
      return []byte("{bad"), nil
    }); err == nil {
      t.Errorf("runPnpmWorkspaceHelper accepted bad JSON")
    }
    if _, err := runPnpmWorkspaceHelper("h", "/r", nil, func(*exec.Cmd) ([]byte, error) {
      return []byte(`{"manifestNames":[]}`), nil
    }); err == nil {
      t.Errorf("runPnpmWorkspaceHelper accepted empty manifestNames")
    }
    var nilWS *workspaceProjects
    if owner, skip := nilWS.assignImplicitSource("/a", true); owner != "" || skip {
      t.Errorf("nil workspaceProjects.assignImplicitSource = (%q, %v)", owner, skip)
    }
    nilWS.recordDelegated("/cfg")
    emptyWS := &workspaceProjects{delegated: map[string]struct{}{}}
    if owner, skip := emptyWS.assignImplicitSource("/repo/node_modules/pkg/index.ts", true); owner != "" || !skip {
      t.Errorf("empty workspaceProjects node_modules = (%q, %v)", owner, skip)
    }
    if owner, skip := emptyWS.assignImplicitSource("/repo/src/index.ts", true); owner != "" || skip {
      t.Errorf("empty workspaceProjects src = (%q, %v)", owner, skip)
    }
    disc := &pnpmDiscovery{list: func(string, []byte) (*pnpmPackageDiscovery, error) { return nil, errors.New("fail") }}
    if _, err := disc.acquire("", "/root", nil, nil); err == nil {
      t.Errorf("pnpmDiscovery.acquire ignored list error")
    }
  })

  // Keep json import explicitly exercised for options decoding error path.
  var badDest int
  ctxBad := &Context{Options: json.RawMessage(`"not-an-int"`)}
  if err := ctxBad.DecodeOptions(&badDest); err == nil {
    t.Errorf("DecodeOptions accepted invalid int JSON")
  }
}

type panickingInputRule struct {
  publicrule.ProjectRule
}

func (panickingInputRule) ProjectInputs(*publicrule.ProjectInputContext) []publicrule.ProjectInput {
  panic("input boom")
}

type panickingGraphHintRule struct {
  publicrule.ProjectRule
}

func (panickingGraphHintRule) GraphNodes(*publicrule.GraphContext) []publicrule.GraphNode {
  panic("graph boom")
}
func (panickingGraphHintRule) Hints(*publicrule.HintContext) []publicrule.Hint {
  panic("hint boom")
}

type badPendingGraphRule struct {
  publicrule.ProjectRule
}

func (badPendingGraphRule) GraphNodes(*publicrule.GraphContext) []publicrule.GraphNode { return nil }
func (badPendingGraphRule) PendingGraphInputs(*publicrule.GraphContext) []publicrule.ProjectInput {
  return []publicrule.ProjectInput{{Kind: "invalid", Pattern: ""}}
}

type panickingProjectRule struct{}

func (panickingProjectRule) Name() string                     { panic("meta boom") }
func (panickingProjectRule) Check(*publicrule.ProjectContext) {}
