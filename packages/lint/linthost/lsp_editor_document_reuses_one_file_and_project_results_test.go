package linthost

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "sync/atomic"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

type editorReuseProjectRule struct {
  name   string
  checks *atomic.Int64
}

func (r editorReuseProjectRule) Name() string { return r.name }

func (r editorReuseProjectRule) UsesProjectInputReader() bool { return true }

func (r editorReuseProjectRule) Check(_ *publicrule.ProjectContext) {
  r.checks.Add(1)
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
//     on all three files both times.
//  2. Edit sibling.ts. The project rule runs again and the document finding
//     stays main.ts's no-var diagnostic.
//  3. Send main.ts's unsaved text with the var removed. The diagnostic follows
//     the overlay, the file on disk still has var, and a repeat of that
//     overlay does not run the cache-scoped rule again.
//
// @evidence contracts/testing.md#behavioral-verification Drives handleServeLSPLine on a three-file project and counts rule visits, project Checks, and the unsaved overlay against the returned diagnostics.
// @evidence contracts/testing.md#independent-expectations Visit counters, the authored no-var source, the sibling report string, and the overlay text define the expected counts and diagnostics.
// @evidence contracts/testing.md#distinguishing-cases Repeats an unchanged request, edits a sibling, disables the project rule, and repeats an unsaved overlay. Each changes a different count.
// @evidence contracts/testing.md#execution-ownership Calls the resident request handler in process. No language-server process is started.
func TestLSPEditorDocumentReusesOneFileAndProjectResults(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")

  const (
    projectName = "editor-reuse/project"
    cachedName  = "editor-reuse/cached"
    openName    = "editor-reuse/open"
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

  writeFile(t, siblingFile, "export const sibling = 2;\n")
  edited := diag(serveLSPRequest{Verb: "lsp-diagnostics", URI: mainURI, Changed: []string{lintTestFileURI(t, siblingFile)}})
  if projectChecks.Load() != 2 || cachedVisits.Load() != 1 {
    t.Fatalf("after sibling edit: project=%d cached=%d, want 2 and 1", projectChecks.Load(), cachedVisits.Load())
  }
  if len(edited.Document) != 1 || edited.Document[0].Code != "no-var" {
    t.Fatalf("edited document = %#v, want no-var", edited.Document)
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
}
