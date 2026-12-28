package lspserver

import (
  "errors"
  "testing"
)

// TestLSPRefusedFramesEndTheNotificationThatWroteThem verifies that a
// notification whose own frame the editor did not take reports the failed write.
//
// The pump ends the session on that error. If it were lost, the editor would
// keep findings that the proxy believes it withdrew.
//
//  1. Show findings of a plugin for a document, and make the editor refuse
//     every later frame.
//  2. Open the document with other text than its file, or delete the file, which
//     both withdraw the findings.
//  3. Change a file that decides the plugin selection, which announces a restart.
//  4. Write findings of the project.
//  5. Require the error of the editor from each.
//
// @evidence contracts/testing.md#behavioral-verification Every step returns the error that the editor stream produced instead of its usual outcome.
// @evidence contracts/testing.md#independent-expectations The expected error is the sentinel of the refusing stream.
// @evidence contracts/testing.md#distinguishing-cases Each row reaches another frame: a withdrawal for an edited document, one for a deleted file, the restart notice, and the findings of a project.
// @evidence contracts/testing.md#execution-ownership The unit calls the real notification handler over a stream of its own that refuses. No editor process runs.
func TestLSPRefusedFramesEndTheNotificationThatWroteThem(t *testing.T) {
  const reload = "file:///project/lint.config.ts"
  watched := func(uri string, kind string) Envelope {
    return watchedFilesEnvelope(t, `{"changes":[{"uri":"`+uri+`","type":`+kind+`}]}`)
  }
  for name, env := range map[string]Envelope{
    "a document that opens edited": didOpenEnvelope(stateDocument, "edited"),
    "a deleted document":           watched(stateDocument, "3"),
    "a changed selection":          watched(reload, "2"),
  } {
    proxy := NewProxy(ProxyOptions{
      EditorOut: &refusingEditor{refuses: true},
      Source:    executableProjectInputSource{reloadURI: reload},
    })
    proxy.pluginDiagnostics[stateDocument] = cachedDiagnostics{diagnostics: marshalLSPDiagnostics(stateFindings)}
    if handled, err := proxy.handleEditorEnvelope(env, nil); handled || !errors.Is(err, errEditorRefused) {
      t.Errorf("%s: handled=%v err=%v, want the error of the editor", name, handled, err)
    }
  }

  proxy := NewProxy(ProxyOptions{EditorOut: &refusingEditor{refuses: true}})
  result, err := proxy.writeProjectDiagnosticsIfCurrent(&LSPProjectDiagnostics{URI: stateConfig, Diagnostics: stateFindings}, 0, true)
  if !errors.Is(err, errEditorRefused) || result.accepted || result.frameWritten {
    t.Errorf("findings of a project: %+v, %v; want the error of the editor", result, err)
  }
}
