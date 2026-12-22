package linthost

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "sync/atomic"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// editorReuseProjectRule reports the text of notes.txt beside the project's
// config, and nothing while that file is missing.
type editorReuseProjectRule struct {
  name   string
  checks *atomic.Int64
}

func (r editorReuseProjectRule) Name() string { return r.name }

func (r editorReuseProjectRule) UsesProjectInputReader() bool { return true }

func (r editorReuseProjectRule) Hints(*publicrule.HintContext) []publicrule.Hint { return nil }

func (r editorReuseProjectRule) GraphNodes(*publicrule.GraphContext) []publicrule.GraphNode {
  return nil
}

func (r editorReuseProjectRule) Check(ctx *publicrule.ProjectContext) {
  r.checks.Add(1)
  if notes, err := ctx.Inputs.ReadFile(filepath.Join(ctx.Identity.LogicalProjectRoot, "notes.txt")); err == nil {
    ctx.Report(string(notes))
  }
}

func (r editorReuseProjectRule) ReuseProjectState(state any, changes publicrule.ProjectSourceChanges) (any, bool) {
  if len(changes.Replaced) > 0 || len(changes.Entered) > 0 || len(changes.Left) > 0 {
    return nil, false
  }
  return state, true
}

// TestLSPEditorDocumentReusesOneFileAndProjectResults verifies one editor
// request lints the requested document, reuses a project result that is still
// current, and still lets an unscoped contributor report from every file.
//
//  1. Serve two diagnostics requests for main.ts. A cache-scoped rule runs
//     once, the project rule's Check runs once, and the unscoped rule runs
//     on all three files both times. A code-action request that accepts lint
//     and format kinds, and a third diagnostics request, run neither again.
//  2. Edit sibling.ts. The project rule runs again and the document finding
//     stays main.ts's no-var diagnostic.
//  3. Create and rewrite the external file the project rule reads, reported as
//     an invalidation and as a changed external input. Each report runs the
//     rule again; the project-only verb, the hints of a save and the graph's
//     artifacts repeat that result without a run.
//  4. Send main.ts's unsaved text with the var removed. The diagnostic follows
//     the overlay, the file on disk still has var, and a repeat of that
//     overlay does not run the cache-scoped rule again.
//  5. Enable a contributor format rule and ask for every code action, before
//     and after an edit of the external file. Each request offers the lint fix
//     and runs the project rule once.
//
// @evidence contracts/testing.md#behavioral-verification Drives handleServeLSPLine on a three-file project and counts rule visits, project Checks, and the unsaved overlay against the returned diagnostics.
// @evidence contracts/testing.md#independent-expectations Visit counters, the authored no-var source, the sibling report string, the external file's text, and the overlay text define the expected counts and diagnostics.
// @evidence contracts/testing.md#distinguishing-cases Repeats an unchanged request, puts code actions between two diagnostics, edits a sibling, moves an external input under both reports, disables the project rule, and repeats an unsaved overlay. Each changes a different count.
// @evidence contracts/testing.md#execution-ownership Calls the resident request handler in process. No language-server process is started.
func TestLSPEditorDocumentReusesOneFileAndProjectResults(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")

  const (
    projectName = "editor-reuse/project"
    cachedName  = "editor-reuse/cached"
    openName    = "editor-reuse/open"
    layoutName  = "editor-reuse/layout"
    siblingNote = "sibling contributed"
  )
  var projectChecks, cachedVisits, openVisits atomic.Int64
  previous, existed := registeredProjectRules[projectName]
  registeredProjectRules[projectName] = projectRuleAdapter{
    inner:               editorReuseProjectRule{name: projectName, checks: &projectChecks},
    name:                projectName,
    declinesTypeChecker: true,
  }
  t.Cleanup(func() {
    if existed {
      registeredProjectRules[projectName] = previous
    } else {
      delete(registeredProjectRules, projectName)
    }
  })
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name:  cachedName,
    scope: publicrule.FileCacheAST,
    check: func(*publicrule.Context) { cachedVisits.Add(1) },
  })
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name: openName,
    check: func(ctx *publicrule.Context) {
      openVisits.Add(1)
      if strings.HasSuffix(string(ctx.File.FileName()), "sibling.ts") {
        ctx.ProjectResult(projectName).Report(siblingNote)
      }
    },
  })

  root := writeIncludedProject(t, map[string]string{
    "main.ts":    "export var main = 1;\n",
    "sibling.ts": "export const sibling = 1;\n",
    "other.ts":   "export const other = 1;\n",
  })
  seedLintRules(t, root, map[string]string{
    "no-var":    "error",
    projectName: "error",
    cachedName:  "error",
    openName:    "error",
  })
  installResidentEditor(t)
  base := &lspCommandOptions{cwd: root, tsconfig: "tsconfig.json", pluginsJSON: lintManifest(t)}
  mainFile := filepath.Join(root, "src", "main.ts")
  mainURI := lintTestFileURI(t, mainFile)
  siblingFile := filepath.Join(root, "src", "sibling.ts")

  diag := func(req serveLSPRequest) lspDiagnosticsResult {
    t.Helper()
    resp := sendEditorRequest(t, base, req)
    if resp.Code != 0 {
      t.Fatalf("verb %s code %d", req.Verb, resp.Code)
    }
    var parsed lspDiagnosticsResult
    if err := json.Unmarshal(resp.Result, &parsed); err != nil {
      t.Fatal(err)
    }
    return parsed
  }
  first := diag(serveLSPRequest{Verb: "lsp-diagnostics", URI: mainURI})
  second := diag(serveLSPRequest{Verb: "lsp-diagnostics", URI: mainURI})
  if cachedVisits.Load() != 1 || projectChecks.Load() != 1 || openVisits.Load() != 6 {
    t.Fatalf("unchanged requests: cached=%d project=%d open=%d, want 1, 1, 6", cachedVisits.Load(), projectChecks.Load(), openVisits.Load())
  }
  if len(first.Document) != 1 || first.Document[0].Code != "no-var" || len(second.Document) != 1 {
    t.Fatalf("document diagnostics = %#v then %#v, want one no-var each", first.Document, second.Document)
  }
  if first.Project == nil || len(first.Project.Diagnostics) != 1 || first.Project.Diagnostics[0].Message != siblingNote {
    t.Fatalf("project diagnostics = %#v, want %q once", first.Project, siblingNote)
  }

  offered := sendEditorRequest(t, base, serveLSPRequest{Verb: "lsp-code-actions", URI: mainURI})
  var actions []lspCodeAction
  if err := json.Unmarshal(offered.Result, &actions); err != nil || offered.Code != 0 {
    t.Fatalf("code actions: code=%d error=%v", offered.Code, err)
  }
  if got := actionCommandsForTest(actions); len(got) != 1 || got[0] != commandLintFixAll {
    t.Fatalf("code actions = %#v, want the lint fix alone", got)
  }
  diag(serveLSPRequest{Verb: "lsp-diagnostics", URI: mainURI})
  if cachedVisits.Load() != 1 || projectChecks.Load() != 1 {
    t.Fatalf("around code actions: cached=%d project=%d, want 1 and 1", cachedVisits.Load(), projectChecks.Load())
  }

  writeFile(t, siblingFile, "export const sibling = 2;\n")
  edited := diag(serveLSPRequest{Verb: "lsp-diagnostics", URI: mainURI, Changed: []string{lintTestFileURI(t, siblingFile)}})
  if projectChecks.Load() != 2 || cachedVisits.Load() != 1 {
    t.Fatalf("after sibling edit: project=%d cached=%d, want 2 and 1", projectChecks.Load(), cachedVisits.Load())
  }
  if len(edited.Document) != 1 || edited.Document[0].Code != "no-var" {
    t.Fatalf("edited document = %#v, want no-var", edited.Document)
  }

  notesFile := filepath.Join(root, "notes.txt")
  notesURI := lintTestFileURI(t, notesFile)
  for i, step := range []struct {
    text string
    req  serveLSPRequest
  }{
    {text: "first note", req: serveLSPRequest{Invalidate: true}},
    {text: "second note", req: serveLSPRequest{Changed: []string{notesURI}, External: []string{notesURI}}},
  } {
    writeFile(t, notesFile, step.text)
    step.req.Verb, step.req.URI = "lsp-diagnostics", mainURI
    moved := diag(step.req)
    if moved.Project == nil || len(moved.Project.Diagnostics) != 2 || !strings.Contains(moved.Project.Diagnostics[0].Message+moved.Project.Diagnostics[1].Message, step.text) {
      t.Fatalf("project diagnostics = %#v, want %q beside the sibling's", moved.Project, step.text)
    }
    if got, want := projectChecks.Load(), int64(3+i); got != want {
      t.Fatalf("%s: project checks = %d, want %d", step.text, got, want)
    }
  }
  resp := sendEditorRequest(t, base, serveLSPRequest{Verb: "lsp-project-diagnostics"})
  var alone lspProjectDiagnostics
  if err := json.Unmarshal(resp.Result, &alone); err != nil || resp.Code != 0 {
    t.Fatalf("project verb: code=%d error=%v", resp.Code, err)
  }
  if len(alone.Diagnostics) != 1 || alone.Diagnostics[0].Message != "second note" || projectChecks.Load() != 4 {
    t.Fatalf("project verb = %#v after %d checks, want the second note after 4", alone.Diagnostics, projectChecks.Load())
  }

  for _, verb := range []string{"lsp-hints", "graph-nodes", "lsp-project-diagnostics"} {
    if resp := sendEditorRequest(t, base, serveLSPRequest{Verb: verb}); resp.Code != 0 || projectChecks.Load() != 4 {
      t.Errorf("%s: code %d after %d checks, want 0 after 4", verb, resp.Code, projectChecks.Load())
    }
  }

  // The graph releases the Program after its artifacts (samchon/ttsc#2518). The
  // rules stay, and the next verb loads another Program for them.
  rules := residentRules
  _, generation, err := rules.acquire(base.pluginsJSON, base.cwd, base.tsconfig)
  if err != nil {
    t.Fatal(err)
  }
  for _, step := range []struct {
    req      serveLSPRequest
    programs int
  }{{serveLSPRequest{Invalidate: true}, 0}, {serveLSPRequest{Verb: "graph-nodes"}, 1}} {
    if resp := sendEditorRequest(t, base, step.req); resp.Code != 0 || len(residentPrograms.entries) != step.programs {
      t.Fatalf("request %+v: code %d with %d Programs, want 0 with %d", step.req, resp.Code, len(residentPrograms.entries), step.programs)
    }
  }
  if _, after, err := rules.acquire(base.pluginsJSON, base.cwd, base.tsconfig); err != nil || after != generation {
    t.Fatalf("the release evaluated the configuration again: generation %d after %d, error %v", after, generation, err)
  }

  seedLintRules(t, root, map[string]string{
    "no-var":    "error",
    projectName: "off",
    cachedName:  "error",
    openName:    "error",
  })
  openBefore := openVisits.Load()
  diag(serveLSPRequest{Verb: "lsp-diagnostics", URI: mainURI})
  if openVisits.Load()-openBefore != 1 {
    t.Fatalf("project rule off visited %d files, want 1", openVisits.Load()-openBefore)
  }

  overlay := "export const main = 1;\n"
  cachedBefore := cachedVisits.Load()
  overlaid := diag(serveLSPRequest{
    Verb:     "lsp-diagnostics",
    URI:      mainURI,
    Overlays: []serveOverlay{{URI: mainURI, Text: overlay}},
  })
  if len(overlaid.Document) != 0 {
    t.Fatalf("overlay diagnostics = %#v, want none", overlaid.Document)
  }
  assertFileText(t, mainFile, "export var main = 1;\n")
  repeated := diag(serveLSPRequest{
    Verb:     "lsp-diagnostics",
    URI:      mainURI,
    Overlays: []serveOverlay{{URI: mainURI, Text: overlay}},
  })
  if cachedVisits.Load() != cachedBefore+1 {
    t.Fatalf("overlay visits %d, want %d", cachedVisits.Load(), cachedBefore+1)
  }
  if len(repeated.Document) != 0 {
    t.Fatalf("repeated overlay diagnostics = %#v, want none", repeated.Document)
  }

  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{name: layoutName, format: true})
  seedLintRules(t, root, map[string]string{
    "no-var":    "error",
    projectName: "error",
    layoutName:  "error",
  })
  checked := projectChecks.Load()
  for i, req := range []serveLSPRequest{{}, {Changed: []string{notesURI}, External: []string{notesURI}}} {
    writeFile(t, notesFile, []string{"second note", "third note"}[i])
    req.Verb, req.URI = "lsp-code-actions", mainURI
    offered := sendEditorRequest(t, base, req)
    var actions []lspCodeAction
    if err := json.Unmarshal(offered.Result, &actions); err != nil || offered.Code != 0 {
      t.Fatalf("code actions beside a format contributor: code=%d error=%v", offered.Code, err)
    }
    if got := actionCommandsForTest(actions); len(got) != 1 || got[0] != commandLintFixAll {
      t.Errorf("code actions beside a format contributor = %#v, want the lint fix alone", got)
    }
    if got, want := projectChecks.Load()-checked, int64(1+i); got != want {
      t.Errorf("after %d requests beside a format contributor: project checks = %d, want %d", i+1, got, want)
    }
  }
}
