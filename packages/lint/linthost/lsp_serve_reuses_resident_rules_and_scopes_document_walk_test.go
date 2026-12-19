package linthost

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"
)

// TestLSPServeReusesResidentRulesAndScopesDocumentWalk verifies that the
// resident lsp-serve daemon reuses its rule cache across lsp-diagnostics,
// lsp-code-actions, and lsp-project-diagnostics, invalidates when the config
// changes, and walks file rules only for the requested document.
//
//  1. Install resident Program and rule caches for a two-file project where
//     sibling.ts has a no-var violation and an unknown inline directive while
//     main.ts has a fixable no-var violation.
//  2. Dispatch lsp-diagnostics, lsp-code-actions (lint + format), and
//     lsp-project-diagnostics through handleServeLSPLine and require exactly
//     one rule load across all four verbs.
//  3. Verify runDocumentLintCycle for main.ts walks only main.ts (not
//     sibling.ts) by confirming sibling.ts's unknown directive is not collected.
//  4. Edit lint.config.json and verify lsp-diagnostics reloads rules and
//     reports the newly enabled diagnostic.
//
// @evidence contracts/testing.md#behavioral-verification Drives handleServeLSPLine and runDocumentLintCycle against a real two-file project, asserting rule load counts across all LSP read verbs, single-document walk isolation, and config-edit invalidation.
// @evidence contracts/testing.md#independent-expectations Authored var/console declarations, unknown directive comments, and config edits determine expected LSP diagnostics, actions, and exact rule load counts independently of cache internals.
// @evidence contracts/testing.md#distinguishing-cases Exercises lsp-diagnostics, lint-only and format-accepting lsp-code-actions, lsp-project-diagnostics, single-file scoping via an unvisited sibling's directive, and a live config edit.
// @evidence contracts/testing.md#execution-ownership Invokes handleServeLSPLine and program.runDocumentLintCycle in process with test-owned resident caches restored on cleanup.
func TestLSPServeReusesResidentRulesAndScopesDocumentWalk(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  root := seedLintProject(t, "import { sibling } from \"./sibling\";\nvar mainVal = sibling;\nconsole.log(mainVal);\n")
  mainFile := filepath.Join(root, "src", "main.ts")
  siblingFile := filepath.Join(root, "src", "sibling.ts")
  writeFile(t, siblingFile, "// eslint-disable-next-line sibling-only-unknown\nexport var sibling = 1;\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  manifest := lintManifest(t)

  previousRules, previousPrograms := residentRules, residentPrograms
  ruleCache := &residentRuleCache{}
  programCache := newResidentProgramCache()
  residentRules = ruleCache
  residentPrograms = programCache
  defer func() {
    programCache.invalidate()
    residentRules = previousRules
    residentPrograms = previousPrograms
  }()

  base := &lspCommandOptions{
    cwd:         root,
    tsconfig:    "tsconfig.json",
    pluginsJSON: manifest,
  }
  send := func(req serveLSPRequest) serveLSPResponse {
    t.Helper()
    raw, err := json.Marshal(req)
    if err != nil {
      t.Fatal(err)
    }
    var out bytes.Buffer
    if err := handleServeLSPLine(string(raw), base, json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    var resp serveLSPResponse
    if err := json.Unmarshal(bytes.TrimSpace(out.Bytes()), &resp); err != nil {
      t.Fatalf("decode reply %q: %v", out.String(), err)
    }
    if resp.Code != 0 {
      t.Fatalf("verb %q returned code %d", req.Verb, resp.Code)
    }
    return resp
  }

  mainURI := lintTestFileURI(t, mainFile)
  diagResp := send(serveLSPRequest{Verb: "lsp-diagnostics", URI: mainURI})
  var diag lspDiagnosticsResult
  if err := json.Unmarshal(diagResp.Result, &diag); err != nil {
    t.Fatal(err)
  }
  if len(diag.Document) != 1 || diag.Document[0].Code != "no-var" {
    t.Fatalf("lsp-diagnostics for main.ts = %#v, want 1 no-var", diag.Document)
  }

  // Both lint-only and format-accepting code-action requests plus
  // lsp-project-diagnostics must reuse the single cached rule load and return
  // the real fix-all code action payload for main.ts.
  assertFixAllAction := func(resp serveLSPResponse, label string) {
    t.Helper()
    var actions []lspCodeAction
    if err := json.Unmarshal(resp.Result, &actions); err != nil {
      t.Fatalf("%s decode actions %q: %v", label, string(resp.Result), err)
    }
    for _, action := range actions {
      if action.Kind != "source.fixAll.ttsc" {
        continue
      }
      if !action.IsPreferred || action.Command == nil || action.Command.Command != commandLintFixAll || len(action.Command.Arguments) != 1 {
        t.Fatalf("%s malformed source.fixAll.ttsc action = %#v", label, action)
      }
      var argURI string
      if err := json.Unmarshal(action.Command.Arguments[0], &argURI); err != nil || argURI != mainURI {
        t.Fatalf("%s source.fixAll.ttsc URI arg = %q (err=%v), want %q", label, argURI, err, mainURI)
      }
      return
    }
    t.Fatalf("%s missing source.fixAll.ttsc action in %#v", label, actions)
  }
  assertFixAllAction(
    send(serveLSPRequest{Verb: "lsp-code-actions", URI: mainURI, ContextJSON: `{"only":["source.fixAll.ttsc"]}`}),
    "lint-only lsp-code-actions",
  )
  assertFixAllAction(
    send(serveLSPRequest{Verb: "lsp-code-actions", URI: mainURI, ContextJSON: `{"only":["source.fixAll.ttsc","source.format"]}`}),
    "lint+format lsp-code-actions",
  )
  send(serveLSPRequest{Verb: "lsp-project-diagnostics"})
  if ruleCache.loads != 1 {
    t.Fatalf("lsp-serve rule loads across 4 verbs = %d, want 1", ruleCache.loads)
  }

  // Verify runDocumentLintCycle visits only main.ts and does not walk sibling.ts:
  // sibling.ts carries an unknown inline directive that would appear in
  // engine.UnknownRules() if sibling.ts were walked.
  rules, err := acquireRules(manifest, root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  engine := NewEngineWithResolver(rules)
  engine.SetCurrentDirectory(root)
  prog, _, closeProg, err := acquireProgram(base, engine.needsStandalone)
  if closeProg != nil {
    defer closeProg()
  }
  if err != nil {
    t.Fatal(err)
  }
  docFindings := prog.runDocumentLintCycle(engine, mainFile)
  if len(docFindings) != 1 || docFindings[0].Rule != "no-var" {
    t.Fatalf("runDocumentLintCycle(main.ts) findings = %#v, want 1 no-var", docFindings)
  }
  for _, unknown := range engine.UnknownRules() {
    if unknown == "sibling-only-unknown" {
      t.Fatalf("runDocumentLintCycle walked sibling.ts when asked for main.ts: unknown=%v", engine.UnknownRules())
    }
  }
  // matchingSourceFiles must not memoize arbitrary request target paths in
  // program.physicalPaths (only the Program's own SourceFiles are memoized).
  unrelatedTarget := filepath.Join(root, "src", "unrelated-request-target.ts")
  if matched := prog.matchingSourceFiles(prog.userSourceFiles(), unrelatedTarget); len(matched) != 0 {
    t.Fatalf("matchingSourceFiles(%q) = %#v, want empty", unrelatedTarget, matched)
  }
  if _, leaked := prog.physicalPaths.known(absoluteProjectPath(prog.cwd, unrelatedTarget)); leaked {
    t.Fatalf("matchingSourceFiles leaked arbitrary target %q into physicalPaths", unrelatedTarget)
  }

  // Editing lint.config.json must invalidate residentRules on the next request.
  seedLintRules(t, root, map[string]string{"no-console": "error"})
  updatedResp := send(serveLSPRequest{Verb: "lsp-diagnostics", URI: mainURI})
  var updated lspDiagnosticsResult
  if err := json.Unmarshal(updatedResp.Result, &updated); err != nil {
    t.Fatal(err)
  }
  if ruleCache.loads != 2 {
    t.Fatalf("rule loads after config edit = %d, want 2", ruleCache.loads)
  }
  if len(updated.Document) != 1 || updated.Document[0].Code != "no-console" || strings.Contains(string(updatedResp.Result), "no-var") {
    t.Fatalf("updated lsp-diagnostics = %#v, want 1 no-console", updated.Document)
  }
}
