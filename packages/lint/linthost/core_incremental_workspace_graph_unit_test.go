package linthost

import (
  "bytes"
  "encoding/json"
  "errors"
  "io/fs"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

type customPolicyResolver struct {
  RuleResolver
}

type fakeDirEntry struct {
  name string
  mode fs.FileMode
}

func (e fakeDirEntry) Name() string               { return e.name }
func (e fakeDirEntry) IsDir() bool                { return e.mode.IsDir() }
func (e fakeDirEntry) Type() fs.FileMode          { return e.mode.Type() }
func (e fakeDirEntry) Info() (fs.FileInfo, error) { return nil, nil }

// TestCoreIncrementalWorkspaceGraphAndReaderBoundaries verifies incremental
// check state, workspace package discovery, graph/hint publication, project
// input reader settlement, sibling caches, config proofs, config globs, and
// raw JSON config decoding boundaries.
//
//  1. Verify resolverPolicySnapshot, extractUnknownDirectiveRules,
//     lintIncrementalConfigHash, prepareIncrementalCheck, reachImporters, and
//     incrementalCheckSession.finish edge cases.
//  2. Verify workspaceProjects, pnpmDiscovery, packageDirectoryObservation,
//     readModules, and runPnpmWorkspaceHelper edge cases.
//  3. Verify graph_nodes, hints, projectInputReader, check_observations,
//     siblingLintState, configProofs, configGlob, and decodeConfigJSON edges.
//
// @evidence contracts/testing.md#behavioral-verification Exercises linthost incremental, workspace, publication, observation, cache, glob, and reader helpers directly in-process.
// @evidence contracts/testing.md#independent-expectations Each subtest asserts an independent semantic invariant (policy hash invalidation, cache reuse vs invalidation, panic containment, and settlement withdrawal).
// @evidence contracts/testing.md#distinguishing-cases Pairs valid vs corrupted persisted state, stable vs moving physical paths, nil vs active receivers, and matching vs failing workspace helpers.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit using t.TempDir() and in-memory Programs with zero subprocesses or network calls.
func TestCoreIncrementalWorkspaceGraphAndReaderBoundaries(t *testing.T) {
  t.Run("incrementalPolicyAndDirectives", func(t *testing.T) {
    if got := resolverPolicySnapshot(nil); got != nil {
      t.Errorf("resolverPolicySnapshot(nil) = %v, want nil", got)
    }
    var nilStore *ConfigStore
    if got := resolverPolicySnapshot(nilStore); got != nil {
      t.Errorf("resolverPolicySnapshot((*ConfigStore)(nil)) = %v, want nil", got)
    }
    store := &ConfigStore{
      entries: []ConfigEntry{{
        BaseDir: "/virtual",
        Rules:   RuleConfig{"no-var": SeverityError},
        Options: RuleOptionsMap{"prefer-const": json.RawMessage(`{"destructuring":"all"}`)},
      }},
    }
    if got := resolverPolicySnapshot(boundProjectRuleResolver{RuleResolver: store}); got == nil {
      t.Errorf("resolverPolicySnapshot(bound *ConfigStore) = nil")
    }
    inline := InlineRuleResolver{
      Rules:   RuleConfig{"no-var": SeverityWarn},
      Options: RuleOptionsMap{"no-var": json.RawMessage(`true`)},
    }
    if got := resolverPolicySnapshot(inline); got == nil {
      t.Errorf("resolverPolicySnapshot(InlineRuleResolver) = nil")
    }
    if got := resolverPolicySnapshot(RuleConfig{"no-var": SeverityError}); got == nil {
      t.Errorf("resolverPolicySnapshot(RuleConfig) = nil")
    }
    custom := customPolicyResolver{
      RuleResolver: InlineRuleResolver{
        Rules:   RuleConfig{"no-var": SeverityError},
        Options: RuleOptionsMap{"no-var": json.RawMessage(`{"x":1}`)},
      },
    }
    if got := resolverPolicySnapshot(custom); got == nil {
      t.Errorf("resolverPolicySnapshot(custom) = nil")
    }

    if got := extractUnknownDirectiveRules(nil, nil); got != nil {
      t.Errorf("extractUnknownDirectiveRules(nil, nil) = %v, want nil", got)
    }
    dirs := &lintInlineDirectives{
      records: []lintDirectiveRecord{{
        ruleList: []string{"", "no-var", "unknown/z", "unknown/a", "unknown/a"},
      }},
    }
    got := extractUnknownDirectiveRules(nil, dirs)
    if len(got) != 2 || got[0] != "unknown/a" || got[1] != "unknown/z" {
      t.Errorf("extractUnknownDirectiveRules = %v, want [unknown/a unknown/z]", got)
    }
  })

  t.Run("incrementalSessionLifecycleAndHash", func(t *testing.T) {
    if s := prepareIncrementalCheck(nil, nil, nil, nil); s != nil {
      t.Errorf("prepareIncrementalCheck(nil...) = %v, want nil", s)
    }
    var nilSession *incrementalCheckSession
    nilSession.finish()

    root := memoryProjectRoot(t)
    prog, _, err := loadMemoryProgram(t, root, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","strict":true,"assumeChangesOnlyAffectDirectDependencies":true},"files":["a.ts","b.ts","g.d.ts"]}`,
      "a.ts":          `import { b } from "./b"; export const a = b + 1;`,
      "b.ts":          `export const b = 1;`,
      "g.d.ts":        `declare global { var __incTestGlobal: number; } export {};`,
    }, loadProgramOptions{})
    if err != nil {
      t.Fatalf("loadMemoryProgram: %v", err)
    }
    defer prog.close()

    eng := NewEngineWithResolver(RuleConfig{"prefer-const": SeverityError})
    // Unstable dependency disables config persistence.
    unstableStore := &ConfigStore{
      cache: residentRuleConfigState{
        dependencies: []configDependencyFingerprint{
          {Path: filepath.Join(root, "b.ts"), Kind: "file", Scope: "watch", IdentityStable: false},
        },
      },
    }
    if _, stable := lintIncrementalConfigHash(&subcommandOpts{cwd: root}, prog, unstableStore, eng); stable {
      t.Errorf("expected unstable dependency to return stable=false")
    }
    // Dependency sort tie-breakers (same Path, different Kind/Scope).
    sortedStore := &ConfigStore{
      cache: residentRuleConfigState{
        dependencies: []configDependencyFingerprint{
          {Path: filepath.Join(root, "a.ts"), Kind: "file", Scope: "watch", IdentityStable: true},
          {Path: filepath.Join(root, "a.ts"), Kind: "file", Scope: "cache", IdentityStable: true},
          {Path: filepath.Join(root, "a.ts"), Kind: "directory", Scope: "watch", IdentityStable: true},
          {Path: filepath.Join(root, "b.ts"), Kind: "file", Scope: "watch", IdentityStable: true},
        },
      },
    }
    if h, stable := lintIncrementalConfigHash(&subcommandOpts{cwd: root}, prog, sortedStore, eng); !stable || h == "" {
      t.Errorf("lintIncrementalConfigHash(sortedStore) = (%q, %v)", h, stable)
    }

    incDir := t.TempDir()
    opts := &subcommandOpts{cwd: root, checkIncrementalDir: incDir}
    // Unstable config returns early session with canPersistLint=false.
    early := prepareIncrementalCheck(opts, prog, unstableStore, eng)
    if early == nil || early.canPersistLint {
      t.Errorf("expected early non-persistable session")
    }
    early.finish()

    // Malformed lint-state.json and wrong-format lint-state.json fall back cleanly.
    if err := os.WriteFile(filepath.Join(incDir, "check.tsbuildinfo"), []byte(`{"version":"7.0"}`), 0o600); err != nil {
      t.Fatalf("write buildinfo: %v", err)
    }
    if err := os.WriteFile(filepath.Join(incDir, "lint-state.json"), []byte(`{bad`), 0o600); err != nil {
      t.Fatalf("write bad state: %v", err)
    }
    s := prepareIncrementalCheck(opts, prog, sortedStore, eng)
    if s == nil {
      t.Fatalf("expected non-nil incrementalCheckSession")
    }
    // Exercise reachImporters: empty, normal importer edge, duplicate key, missing sf, and global declaration.
    affected := map[*shimast.SourceFile]struct{}{}
    if !s.reachImporters(nil, affected) {
      t.Errorf("reachImporters(nil) = false")
    }
    var aKey, bKey, gKey shimtspath.PathKey
    for _, sf := range prog.tsProgram.SourceFiles() {
      switch filepath.Base(string(sf.FileName())) {
      case "a.ts":
        aKey = sf.PathKey()
      case "b.ts":
        bKey = sf.PathKey()
      case "g.d.ts":
        gKey = sf.PathKey()
      }
    }
    s.fileRefs[aKey] = resolvedRefSnapshot{keys: []string{string(bKey)}}
    if !s.reachImporters([]shimtspath.PathKey{bKey, bKey, shimtspath.PathKey("/nonexistent.ts")}, affected) {
      t.Errorf("reachImporters(bKey) = false")
    }
    if s.reachImporters([]shimtspath.PathKey{gKey}, affected) {
      t.Errorf("reachImporters(global d.ts) = true, want false")
    }
    // Exercise finish with incomplete inputReader and invalid observed targets.
    prog.inputReader = newProjectInputReader(inputledger.New(osvfs.FS()))
    prog.inputReader.Unavailable()
    s.finish()
    prog.inputReader = nil
    for _, sf := range prog.tsProgram.SourceFiles() {
      if sf != nil && !isBundledSourceFile(sf) {
        prog.fileCache.store(sf, cachedFileLint{
          hasObservedRules: true,
          observedTargets:  []*importTarget{{query: ""}},
        })
      }
    }
    // Wrong format in lint-state.json.
    wrongFormat, _ := json.Marshal(persistedLintState{Format: 1, ConfigHash: "x", BuildInfo: "y", Files: map[string]persistedFileLint{}})
    _ = os.WriteFile(filepath.Join(incDir, "lint-state.json"), wrongFormat, 0o600)
    _ = prepareIncrementalCheck(opts, prog, sortedStore, eng)
    // Snapshot empty refs.
    if snap := snapshotResolvedReferences(prog.tsProgram, prog.tsProgram.GetSourceFileByPath(bKey)); len(snap.keys) != 0 {
      t.Errorf("expected empty refs for b.ts, got %v", snap.keys)
    }
  })

  t.Run("workspaceProjectsAndDiscovery", func(t *testing.T) {
    var nilWS *workspaceProjects
    if owner, skip := nilWS.assignImplicitSource("/x/a.ts", true); owner != "" || skip {
      t.Errorf("nilWS.assignImplicitSource = (%q, %v)", owner, skip)
    }
    nilWS.recordDelegated("/x/tsconfig.json")
    if c, list := nilWS.configs(); c != "" || list != nil {
      t.Errorf("nilWS.configs = (%q, %v)", c, list)
    }
    if got := nilWS.takeUnread(); got != nil {
      t.Errorf("nilWS.takeUnread = %v", got)
    }

    emptyRoot := &workspaceProjects{}
    if _, skip := emptyRoot.assignImplicitSource(filepath.Join("/repo", "node_modules", "pkg", "a.ts"), true); !skip {
      t.Errorf("expected node_modules under empty root to skip")
    }
    if _, skip := emptyRoot.assignImplicitSource(filepath.Join("/repo", "src", "a.ts"), true); skip {
      t.Errorf("expected non-node_modules under empty root not to skip")
    }

    // noteUnread dedup per folder + takeUnread offset advance.
    emptyRoot.noteUnread(filepath.Join("/repo", "dir", "a.yaml"), errors.New("denied"))
    emptyRoot.noteUnread(filepath.Join("/repo", "dir", "b.yaml"), errors.New("denied"))
    first := emptyRoot.takeUnread()
    if len(first) != 1 {
      t.Errorf("expected 1 deduped unread entry, got %d", len(first))
    }
    if second := emptyRoot.takeUnread(); len(second) != 0 {
      t.Errorf("expected 0 new unread entries on second takeUnread, got %d", len(second))
    }

    // packageDirectoryObservation with dir + symlink + regular file.
    dir := t.TempDir()
    obs1 := packageDirectoryObservation(dir, []os.DirEntry{
      fakeDirEntry{name: "pkg-a", mode: fs.ModeDir},
      fakeDirEntry{name: "pkg-b", mode: fs.ModeSymlink},
      fakeDirEntry{name: "readme.md", mode: 0},
    })
    obs2 := packageDirectoryObservation(dir, []os.DirEntry{
      fakeDirEntry{name: "pkg-a", mode: fs.ModeDir},
    })
    if !strings.HasPrefix(obs1, "entries:") || obs1 == obs2 {
      t.Errorf("unexpected packageDirectoryObservation: %q vs %q", obs1, obs2)
    }

    // pnpmDiscovery.acquire cache hit + Inputs == nil marks reader unavailable.
    calls := 0
    disc := &pnpmDiscovery{
      list: func(root string, manifest []byte) (*pnpmPackageDiscovery, error) {
        calls++
        return &pnpmPackageDiscovery{
          ManifestNames: []string{"package.json"},
          Inputs:        &pnpmDiscoveryInputs{Entries: map[string]string{}, Candidates: map[string]struct{ Manifest, Physical string }{}},
        }, nil
      },
    }
    reader := newProjectInputReader(inputledger.New(osvfs.FS()))
    m1, err := disc.acquire(filepath.Join(dir, "tsconfig.json"), dir, []byte("packages:\n  - a\n"), reader)
    if err != nil || m1 == nil || calls != 1 {
      t.Fatalf("first acquire = (%v, %v, calls=%d)", m1, err, calls)
    }
    m2, err := disc.acquire(filepath.Join(dir, "tsconfig.json"), dir, []byte("packages:\n  - a\n"), reader)
    if err != nil || m2 != m1 || calls != 1 {
      t.Errorf("expected cache hit on second acquire, got calls=%d err=%v", calls, err)
    }
    // Nil Inputs withdraws reader.
    discNoInputs := &pnpmDiscovery{
      list: func(root string, manifest []byte) (*pnpmPackageDiscovery, error) {
        return &pnpmPackageDiscovery{ManifestNames: []string{"package.json"}, Inputs: nil}, nil
      },
    }
    if _, err := discNoInputs.acquire(filepath.Join(dir, "tsconfig.json"), dir, []byte("packages:\n  - a\n"), reader); err != nil {
      t.Fatalf("acquire(nil inputs): %v", err)
    }
    if !reader.incomplete {
      t.Errorf("expected nil Inputs to mark reader incomplete")
    }

    // pnpmWorkspaceHelper via env var override.
    t.Setenv("TTSC_PNPM_WORKSPACE_HELPER", filepath.Join(dir, "custom-helper.cjs"))
    if got, err := pnpmWorkspaceHelper(filepath.Join(dir, "tsconfig.json")); err != nil || !strings.HasSuffix(got, "custom-helper.cjs") {
      t.Errorf("pnpmWorkspaceHelper env = (%q, %v)", got, err)
    }

    // runPnpmWorkspaceHelper error paths: plain error, bad JSON, empty ManifestNames.
    if _, err := runPnpmWorkspaceHelper("h", dir, nil, func(*exec.Cmd) ([]byte, error) {
      return nil, errors.New("boom")
    }); err == nil {
      t.Errorf("expected runPnpmWorkspaceHelper plain error")
    }
    if _, err := runPnpmWorkspaceHelper("h", dir, nil, func(*exec.Cmd) ([]byte, error) {
      return []byte("{bad"), nil
    }); err == nil {
      t.Errorf("expected runPnpmWorkspaceHelper bad JSON error")
    }
    if _, err := runPnpmWorkspaceHelper("h", dir, nil, func(*exec.Cmd) ([]byte, error) {
      return []byte(`{"ManifestNames":[]}`), nil
    }); err == nil {
      t.Errorf("expected runPnpmWorkspaceHelper empty ManifestNames error")
    }

    // readModules invalid yaml, wrong layoutVersion, conflicting injectedDeps.
    nm := filepath.Join(dir, "node_modules")
    _ = os.MkdirAll(nm, 0o755)
    ws := &workspaceProjects{
      root:   dir,
      inputs: newConsultedWorkspaceInputs(newProjectInputReader(inputledger.New(osvfs.FS()))),
    }
    _ = os.WriteFile(filepath.Join(nm, ".modules.yaml"), []byte(":::bad"), 0o600)
    if ws.readModules(nm) != nil {
      t.Errorf("expected nil for invalid yaml")
    }
    _ = os.WriteFile(filepath.Join(nm, ".modules.yaml"), []byte("layoutVersion: 4\n"), 0o600)
    if ws.readModules(nm) != nil {
      t.Errorf("expected nil for layoutVersion 4")
    }
    conflictYAML := "layoutVersion: 5\ninjectedDeps:\n  pkg-a:\n    - node_modules/.pnpm/shared\n  pkg-b:\n    - node_modules/.pnpm/shared\n"
    _ = os.WriteFile(filepath.Join(nm, ".modules.yaml"), []byte(conflictYAML), 0o600)
    if ws.readModules(nm) != nil {
      t.Errorf("expected nil for conflicting injectedDeps")
    }
  })

  t.Run("graphNodesHintsAndProcessIO", func(t *testing.T) {
    var nilEng *Engine
    if pub, chk := nilEng.hasGraphPublisher(); pub || chk {
      t.Errorf("nilEng.hasGraphPublisher = (%v, %v)", pub, chk)
    }
    if pub, chk := nilEng.hasHintPublisher(); pub || chk {
      t.Errorf("nilEng.hasHintPublisher = (%v, %v)", pub, chk)
    }
    if pub := collectProjectGraphNodes(nil, nil); len(pub.nodes) != 0 {
      t.Errorf("collectProjectGraphNodes(nil, nil) = %v", pub.nodes)
    }
    if got := collectProjectHints(nil, nil); got != nil {
      t.Errorf("collectProjectHints(nil, nil) = %v", got)
    }

    // runGraphNodesWithIO / runLSPHintsWithIO invalid flags and valid non-publishing project.
    proc := &lintProcess{}
    var out, errBuf bytes.Buffer
    if code := proc.runGraphNodesWithIO([]string{"--unknown-flag"}, &out, &errBuf); code != 2 {
      t.Errorf("runGraphNodesWithIO invalid flag = %d, want 2", code)
    }
    if code := proc.runLSPHintsWithIO([]string{"--unknown-flag"}, &out, &errBuf); code != 2 {
      t.Errorf("runLSPHintsWithIO invalid flag = %d, want 2", code)
    }

    dir := t.TempDir()
    _ = os.WriteFile(filepath.Join(dir, "ttsc.lint.json"), []byte(`{"rules":{"no-var":"error"}}`), 0o600)
    out.Reset()
    errBuf.Reset()
    if code := proc.runGraphNodesWithIO([]string{"--cwd", dir}, &out, &errBuf); code != 0 || strings.TrimSpace(out.String()) != "[]" {
      t.Errorf("runGraphNodesWithIO non-publisher = (code=%d, out=%q, err=%q)", code, out.String(), errBuf.String())
    }
    out.Reset()
    errBuf.Reset()
    if code := proc.runLSPHintsWithIO([]string{"--cwd", dir}, &out, &errBuf); code != 0 || strings.TrimSpace(out.String()) != "[]" {
      t.Errorf("runLSPHintsWithIO non-publisher = (code=%d, out=%q, err=%q)", code, out.String(), errBuf.String())
    }

    // dropUnusableGraphNodes filters empty address, invalid kind, duplicate address, and clears missing parent.
    kinds := publicrule.GraphNodeKinds()
    validKind := kinds[0]
    cleaned := dropUnusableGraphNodes([]publicrule.GraphNode{
      {Address: "", Kind: validKind},
      {Address: "bad-kind", Kind: "not-a-valid-kind"},
      {Address: "n1", Kind: validKind, Parent: "missing-parent"},
      {Address: "n1", Kind: validKind},
      {Address: "n2", Kind: validKind, Parent: "n1"},
    })
    if len(cleaned) != 2 || cleaned[0].Parent != "" || cleaned[1].Parent != "n1" {
      t.Errorf("dropUnusableGraphNodes = %+v", cleaned)
    }

    // usableHint checks.
    if usableHint(publicrule.Hint{}) {
      t.Errorf("expected empty hint to be unusable")
    }
    if !usableHint(publicrule.Hint{Insert: "x", Trigger: publicrule.HintTrigger{Scope: "s", After: "@"}}) {
      t.Errorf("expected complete hint to be usable")
    }
  })

  t.Run("projectInputReaderSettlementAndRelativePaths", func(t *testing.T) {
    dir := t.TempDir()
    file := filepath.Join(dir, "a.txt")
    _ = os.WriteFile(file, []byte("hello"), 0o600)

    r := newProjectInputReader(inputledger.New(osvfs.FS()))
    // Record conflict marks incomplete.
    d1, d2 := "h1", "h2"
    p1 := file
    r.record(file, &d1, &p1)
    r.record(file, &d2, &p1)
    if !r.incomplete {
      t.Errorf("expected digest conflict to mark reader incomplete")
    }

    // Empty (non-absolute) paths on every method mark incomplete.
    for _, check := range []func(*projectInputReader){
      func(rd *projectInputReader) { _, _ = rd.Stat("") },
      func(rd *projectInputReader) { _, _ = rd.Lstat("") },
      func(rd *projectInputReader) { _, _ = rd.ReadDir("") },
      func(rd *projectInputReader) { rd.recordDirectory("", nil) },
      func(rd *projectInputReader) { _, _ = rd.Readlink("") },
      func(rd *projectInputReader) { _, _ = rd.EvalSymlinks("") },
      func(rd *projectInputReader) { rd.observe("", inputledger.Observation{}) },
    } {
      rd := newProjectInputReader(inputledger.New(osvfs.FS()))
      check(rd)
      if !rd.incomplete {
        t.Errorf("expected relative path call to mark reader incomplete")
      }
    }

    // Unsettled directory read (physicalPath changes between before and after).
    step := 0
    moving := newProjectInputReader(inputledger.New(osvfs.FS()))
    moving.physicalPath = func(string) *string {
      step++
      s := filepath.Join(dir, "v"+string(rune('0'+step)))
      return &s
    }
    if _, proof, err := moving.readDirectory(dir); err != nil || proof != nil {
      t.Errorf("expected nil proof for moving physicalPath, got proof=%v err=%v", proof, err)
    }

    // Readlink with nil physicalPath on existing file marks incomplete.
    nilPhys := newProjectInputReader(inputledger.New(osvfs.FS()))
    nilPhys.physicalPath = func(string) *string { return nil }
    _, _ = nilPhys.Readlink(file)
    if !nilPhys.incomplete {
      t.Errorf("expected Readlink with nil physicalPath on existing file to mark incomplete")
    }

    // mergeFrom(nil) and conflicting mergeFrom.
    base := newProjectInputReader(inputledger.New(osvfs.FS()))
    base.mergeFrom(nil)
    other := newProjectInputReader(inputledger.New(osvfs.FS()))
    base.record(file, &d1, &p1)
    other.record(file, &d2, &p1)
    base.recordEntry(file, "file\x00", &p1)
    other.recordEntry(file, "directory\x00", &p1)
    base.mergeFrom(other)
    if !base.incomplete {
      t.Errorf("expected conflicting mergeFrom to mark incomplete")
    }
  })

  t.Run("siblingCacheProofsObservationsGlobAndJSON", func(t *testing.T) {
    // resident_sibling_cache nil receivers + invalidation/prune.
    var nilSib *siblingLintState
    nilSib.clear()
    nilSib.resetEngine()
    nilSib.invalidateTypeFindings()
    nilSib.invalidateAffectedTypeFindings(allFilesAffected())
    nilSib.prune(nil)

    sf := parseTSFile(t, "/virtual/sib.ts", "export const x = 1;\n")
    eng := NewEngineWithResolver(RuleConfig{"prefer-const": SeverityError})
    sib := &siblingLintState{
      cachedEngine: eng,
      cachedFiles:  []*shimast.SourceFile{sf},
      cachedValid:  true,
    }
    sib.invalidateAffectedTypeFindings(allFilesAffected())
    if sib.cachedValid {
      t.Errorf("expected invalidateAffectedTypeFindings to clear cachedValid")
    }
    sib.cachedValid = true
    sib.cachedFiles = []*shimast.SourceFile{sf}
    sib.prune(map[*shimast.SourceFile]struct{}{})
    if sib.cachedValid {
      t.Errorf("expected prune with absent file to clear cachedValid")
    }

    // configProofs nil receiver + forget + concurrent loadOnce.
    var nilProofs *configProofs
    if nilProofs.evaluations() != processConfigEvaluations {
      t.Errorf("expected nil configProofs to use processConfigEvaluations")
    }
    nilProofs.forget()
    if got := nilProofs.ask("k", "p", func(s string) string { return s + "!" }); got != "p!" {
      t.Errorf("nilProofs.ask = %q", got)
    }
    if _, err := nilProofs.loadOnce("k", func() (evaluatedConfigFile, error) { return evaluatedConfigFile{}, nil }); err != nil {
      t.Errorf("nilProofs.loadOnce: %v", err)
    }
    proofs := &configProofs{}
    proofs.ask("k", "p", func(string) string { return "v" })
    proofs.forget()

    // check_observations nil program & relative output path & predicate conflicts.
    var nilProg *program
    if nilProg.checkGraph() != nil {
      t.Errorf("nilProg.checkGraph != nil")
    }
    if obs, ok := nilProg.compilerObservations(); obs != nil || ok {
      t.Errorf("nilProg.compilerObservations = (%v, %v)", obs, ok)
    }
    if err := nilProg.writeCheckObservations("relative.json"); err == nil {
      t.Errorf("expected relative writeCheckObservations to fail")
    }
    p := &program{
      configInputs: []configDependencyFingerprint{
        {Path: "/virtual/a.ts", Kind: "file", Digest: "d1", Scope: "watch", IdentityStable: false},
        {Path: "/virtual/a.ts", Kind: "file", Digest: "d2", Scope: "cache", IdentityStable: true},
      },
      inputReader: newProjectInputReader(inputledger.New(osvfs.FS())),
    }
    p.inputReader.recordEntry("/virtual/b.ts", "file\x00", nil)
    obsMap := map[string]inputledger.Observation{}
    failMap := map[string]string{}
    p.attachRulePredicates(obsMap, failMap, func(s string) string { return s })
    if failMap["/virtual/a.ts"] != "config-predicate-conflict" {
      t.Errorf("expected config-predicate-conflict, got %q", failMap["/virtual/a.ts"])
    }

    // decodeConfigJSON non-object + invalid rule entry errors.
    if v, err := decodeConfigJSON([]byte(`[1,2]`)); err != nil || v == nil {
      t.Errorf("decodeConfigJSON array = (%v, %v)", v, err)
    }
    if _, err := decodeConfigJSON([]byte(`{"rules":{"no-var":[bad]}}`)); err == nil {
      t.Errorf("expected error for malformed rule tuple")
    }
    if _, err := decodeConfigJSON([]byte(`{"rules":{"no-var":bad}}`)); err == nil {
      t.Errorf("expected error for malformed rule scalar")
    }

    // configGlob escaped literal + multibyte UTF-8 rune matching.
    g := compileConfigGlob(`a\[b\]/[α-ω].ts`, '/')
    if !g.matches("a[b]/β.ts") || g.matches("a[b]/z.ts") {
      t.Errorf("unexpected glob match for escaped + unicode class")
    }
  })
}
