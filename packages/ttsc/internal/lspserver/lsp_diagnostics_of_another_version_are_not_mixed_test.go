package lspserver

import (
  "bytes"
  "fmt"
  "testing"
)

// TestLSPDiagnosticsOfAnotherVersionAreNotMixed verifies which versions of a
// document may share one publication.
//
// A publication replaces all findings of its document. Findings that a plugin
// made for one version, beside those of the compiler for another, point at text
// that has moved.
//
//  1. Publish findings of the compiler for version 3.
//  2. Write findings of a plugin for version 2, for version 3 and for no
//     version. Require that only the first ones are dropped.
//  3. Edit the document, publish without a version for it and for the
//     configuration of the project, and require that only the configuration's
//     findings are remembered.
//
// @evidence contracts/testing.md#behavioral-verification The proxy writes a frame for a plugin answer of the same or no version, and remembers an unversioned publication only for a file whose text the edit did not touch.
// @evidence contracts/testing.md#independent-expectations The expected decisions are literals of each row.
// @evidence contracts/testing.md#distinguishing-cases The three answers differ only in the version. The two publications without a version differ only in the file.
// @evidence contracts/testing.md#execution-ownership The unit calls the real publication handlers of the proxy with authored frames. No compiler, plugin or editor runs.
func TestLSPDiagnosticsOfAnotherVersionAreNotMixed(t *testing.T) {
  output := &bytes.Buffer{}
  proxy := NewProxy(ProxyOptions{EditorOut: output})
  publish := func(uri string, version string) {
    t.Helper()
    body := fmt.Sprintf(`{"jsonrpc":"2.0","method":"textDocument/publishDiagnostics","params":{"uri":%q%s,"diagnostics":[{"message":"compiler"}]}}`, uri, version)
    if _, err := proxy.passUpstreamDiagnostics(mustParseEnvelope(t, body), []byte(body)); err != nil {
      t.Fatal(err)
    }
  }
  publish(stateDocument, `,"version":3`)
  older, same := 2, 3
  for _, row := range []struct {
    name    string
    version *int
    written bool
  }{{"an older version", &older, false}, {"the same version", &same, true}, {"no version", nil, true}} {
    output.Reset()
    generation, _ := proxy.nextDiagnosticsGenerations(stateDocument)
    if err := proxy.writePluginDiagnosticsIfCurrent(stateDocument, row.version, false, generation, stateFindings); err != nil {
      t.Fatal(err)
    }
    if written := output.Len() != 0; written != row.written {
      t.Errorf("findings for %s were written: %t, want %t", row.name, written, row.written)
    }
  }

  if _, err := proxy.writeProjectDiagnosticsIfCurrent(&LSPProjectDiagnostics{URI: stateConfig}, proxy.projectDiagnosticGeneration, true); err != nil {
    t.Fatal(err)
  }
  for _, uri := range []string{stateDocument, stateConfig} {
    if _, err := proxy.handleEditorEnvelope(didOpenEnvelope(uri, "edited"), nil); err != nil {
      t.Fatal(err)
    }
    delete(proxy.upstreamDiagnostics, uri)
    publish(uri, "")
    _, remembered := proxy.upstreamDiagnostics[uri]
    if want := uri == stateConfig; remembered != want {
      t.Errorf("findings without a version for the edited %s were remembered: %t, want %t", uri, remembered, want)
    }
  }
}
