package lspserver

import (
  "strings"
  "testing"
)

// TestNativeAnswersKeepEverySupportedShape verifies how the JSON of a sidecar
// becomes diagnostics and edits.
//
// A plugin answers diagnostics as a list, as the first protocol had it, or as an
// object that also carries findings of the project. An edit may hold changes by
// file alone. The host writes no versioned documentChanges, so an edit with them
// must be refused as a whole: applying the rest would write half of a change.
//
//  1. Decode the two shapes of diagnostics, and a cut text.
//  2. Decode edits with changes alone, with documentChanges and of a wrong type.
//
// @evidence contracts/testing.md#behavioral-verification decodeNativeDiagnostics and decodeNativeLSPWorkspaceEdit read authored answers, and the fields or the refusal are compared.
// @evidence contracts/testing.md#independent-expectations The JSON and the fields that it names stand side by side in the row.
// @evidence contracts/testing.md#distinguishing-cases The two shapes of diagnostics hold the same finding and differ in the project. A null documentChanges is absent, and an empty list is a request.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over text. No sidecar answers.
func TestNativeAnswersKeepEverySupportedShape(t *testing.T) {
  for _, row := range []struct{ body, project string }{
    {body: `[{"source":"ttsc/fake","code":"fake-rule","message":"marker"}]`},
    {
      body:    `{"document":[{"source":"ttsc/fake","code":"fake-rule","message":"marker"}],"project":{"uri":"file:///logical/tsconfig.json","diagnostics":[{"code":"project-rule","message":"project"}]}}`,
      project: "project-rule",
    },
  } {
    result, err := decodeNativeDiagnostics([]byte(row.body))
    if err != nil || len(result.Document) != 1 {
      t.Errorf("%s: %+v, %v", row.body, result, err)
      continue
    }
    if found := result.Document[0]; found.Source != "ttsc/fake" || found.Code != "fake-rule" || found.Message != "marker" {
      t.Errorf("%s: the finding is %+v", row.body, found)
    }
    if row.project == "" {
      if result.Project != nil {
        t.Errorf("%s: the project has %+v", row.body, result.Project)
      }
    } else if result.Project == nil || result.Project.URI != "file:///logical/tsconfig.json" || len(result.Project.Diagnostics) != 1 || result.Project.Diagnostics[0].Code != row.project {
      t.Errorf("%s: the project has %+v", row.body, result.Project)
    }
  }
  if result, err := decodeNativeDiagnostics([]byte(`{"document":`)); err == nil {
    t.Errorf("a cut answer gave %+v", result)
  }

  const file = "file:///tmp/a.ts"
  for _, row := range []struct{ body, reason string }{
    {body: `{"changes":{"file:///tmp/a.ts":[{"newText":"let"}]}}`},
    {body: `{"changes":{"file:///tmp/a.ts":[{"newText":"let"}]},"documentChanges":null}`},
    {body: `{"documentChanges":[]}`, reason: "returned unsupported WorkspaceEdit.documentChanges"},
    {body: `{"documentChanges":[{}]}`, reason: "returned unsupported WorkspaceEdit.documentChanges"},
    {body: `{"changes":`, reason: "returned invalid JSON"},
    {body: `{"changes":5}`, reason: "returned invalid WorkspaceEdit"},
  } {
    edit, err := decodeNativeLSPWorkspaceEdit(NativeLSPPluginEntry{Name: "literal"}, []byte(row.body))
    if row.reason != "" {
      if err == nil || !strings.Contains(err.Error(), row.reason) {
        t.Errorf("%s: %+v, %v, want a refusal with %q", row.body, edit, err, row.reason)
      }
      continue
    }
    if err != nil || edit == nil || len(edit.Changes) != 1 || len(edit.Changes[file]) != 1 || edit.Changes[file][0].NewText != "let" {
      t.Errorf("%s: %+v, %v", row.body, edit, err)
    }
  }
}
