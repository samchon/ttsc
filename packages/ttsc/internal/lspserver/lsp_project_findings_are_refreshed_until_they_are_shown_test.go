package lspserver

import (
  "bytes"
  "errors"
  "testing"
  "testing/synctest"
  "time"
)

// plainProjectSource answers every question about the project with one
// publication and counts the questions.
type plainProjectSource struct {
  NullPluginSource
  publication *LSPProjectDiagnostics
  asked       int
}

func (source *plainProjectSource) ProjectDiagnostics() *LSPProjectDiagnostics {
  source.asked++
  return source.publication
}

// updatedProjectSource answers for a document and tells that one producer
// published for the project with it.
type updatedProjectSource struct {
  stateSource
  updated string
}

func (source *updatedProjectSource) Diagnostics(LSPDocumentVersion) LSPDiagnosticsResult {
  return LSPDiagnosticsResult{
    Project:                 &LSPProjectDiagnostics{URI: stateConfig, Diagnostics: stateFindings},
    projectUpdatedProducers: map[string]struct{}{source.updated: {}},
  }
}

// TestLSPProjectFindingsAreRefreshedUntilTheyAreShown verifies when a refresh of
// the project's findings ends.
//
// A changed input of a rule makes the shown findings old. The refresh stays
// pending until an answer for the change reached the editor, because the next
// save or close starts a pending one again. One that ends too early keeps old
// findings on the screen, and one that never ends asks the plugins forever.
//
//  1. Schedule a refresh for a source without findings of a project, and for one
//     that names no owner. Require no pending work.
//  2. Refresh from a source that has no answer, one with an answer that the
//     editor refuses, and one whose answer is written. Require that only the
//     last one ends the work.
//  3. Let the answer of a document carry the findings of the awaited producer,
//     and those of another one.
//  4. End the session before the refresh starts, and require no question.
//
// @evidence contracts/testing.md#behavioral-verification The proxy keeps its refresh pending or ends it, the editor receives the findings of the last answer, and a session that ended asks nothing.
// @evidence contracts/testing.md#independent-expectations Whether work is pending and how often the source is asked are literals of each row.
// @evidence contracts/testing.md#distinguishing-cases The sources differ in having no answer, a refused one and a written one. The two documents differ only in the producer that they name.
// @evidence contracts/testing.md#execution-ownership The unit drives the real scheduler in a synctest bubble, so its delay costs no time. No plugin process or editor runs.
func TestLSPProjectFindingsAreRefreshedUntilTheyAreShown(t *testing.T) {
  all := projectDiagnosticOwnerScope{all: true}
  rule := projectDiagnosticOwnerScope{owners: map[string]struct{}{"rule": {}}}
  settle := func() {
    time.Sleep(time.Second)
    synctest.Wait()
  }

  for name, row := range map[string]struct {
    source PluginSource
    scope  projectDiagnosticOwnerScope
  }{
    "no findings of a project": {NullPluginSource{}, all},
    "no owner":                 {&plainProjectSource{}, projectDiagnosticOwnerScope{}},
  } {
    proxy := NewProxy(ProxyOptions{EditorOut: &bytes.Buffer{}, Source: row.source})
    proxy.scheduleProjectDiagnosticRefresh(row.scope)
    if proxy.projectDiagnosticRefreshPending || proxy.projectRefreshTimer != nil {
      t.Errorf("%s: a refresh is pending", name)
    }
    // A run that finds no pending work has nothing to ask.
    proxy.refreshProjectDiagnostics(0)
  }

  found := &LSPProjectDiagnostics{URI: stateConfig, Diagnostics: stateFindings}
  for name, row := range map[string]struct {
    publication *LSPProjectDiagnostics
    refuses     bool
    pending     bool
  }{
    "no answer":        {nil, false, true},
    "no address":       {&LSPProjectDiagnostics{}, false, true},
    "a refused answer": {found, true, true},
    "a written answer": {found, false, false},
  } {
    t.Run(name, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        editor := &refusingEditor{refuses: row.refuses}
        source := &plainProjectSource{publication: row.publication}
        proxy := NewProxy(ProxyOptions{EditorOut: editor, Source: source})
        defer proxy.stopProjectDiagnosticRefresh()
        proxy.scheduleProjectDiagnosticRefresh(all)
        settle()
        if source.asked != 1 || proxy.projectDiagnosticRefreshPending != row.pending {
          t.Errorf("the source was asked %d times and the refresh is pending: %t, want once and %t", source.asked, proxy.projectDiagnosticRefreshPending, row.pending)
        }
        if written := editor.Len() != 0; written == row.pending {
          t.Errorf("the editor received %q", editor.String())
        }
        select {
        case err := <-proxy.asyncErrCh:
          if !row.refuses || !errors.Is(err, errEditorRefused) {
            t.Errorf("the refresh reported %v", err)
          }
        default:
          if row.refuses {
            t.Error("the refused answer was not reported")
          }
        }
      })
    })
  }

  for updated, pending := range map[string]bool{"rule": false, "other": true} {
    t.Run("a document with the findings of "+updated, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        output := &bytes.Buffer{}
        proxy := NewProxy(ProxyOptions{EditorOut: output, Source: &updatedProjectSource{updated: updated}})
        defer proxy.stopProjectDiagnosticRefresh()
        proxy.scheduleProjectDiagnosticRefresh(rule)
        proxy.diagnosticsMu.Lock()
        project := proxy.projectDiagnosticGeneration
        document := proxy.nextDocumentDiagnosticLocked(stateDocument)
        proxy.diagnosticsMu.Unlock()
        proxy.publishMergedPluginDiagnostics(stateDocument, nil, false, document, project)
        if proxy.projectDiagnosticRefreshPending != pending || len(stateFrames(t, output)) != 1 {
          t.Errorf("the refresh is pending: %t, want %t, after the editor received %q", proxy.projectDiagnosticRefreshPending, pending, output)
        }
      })
    })
  }

  t.Run("an ended session", func(t *testing.T) {
    synctest.Test(t, func(t *testing.T) {
      source := &plainProjectSource{publication: found}
      proxy := NewProxy(ProxyOptions{EditorOut: &bytes.Buffer{}, Source: source})
      proxy.scheduleProjectDiagnosticRefresh(all)
      proxy.stopProjectDiagnosticRefresh()
      settle()
      if source.asked != 0 || proxy.projectDiagnosticRefreshPending || proxy.projectRefreshTimer != nil {
        t.Errorf("a session that ended asked its source %d times or kept its refresh", source.asked)
      }
    })
  })
}
