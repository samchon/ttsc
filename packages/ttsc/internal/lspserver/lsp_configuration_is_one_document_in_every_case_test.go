package lspserver

import (
  "bytes"
  "io"
  "os"
  "path/filepath"
  "testing"
)

// TestLSPConfigurationIsOneDocumentInEveryCase verifies that the file system
// decides whether two spellings of a configuration are one document.
//
// TypeScript-Go may name a file by other letters than the editor. Where the
// file system takes both for one file, the findings of the compiler and those
// of the project belong together. Where it does not, they are two files, and
// joining them would show one file's findings in the other
// (samchon/ttsc#2927).
//
//  1. Write one configuration, and ask the file system whether its name in
//     capitals finds it too.
//  2. Publish a finding of the project for it, then an empty list of the compiler
//     under the capitals.
//  3. Require the finding under the project's address where the names are one,
//     and the compiler's own frame where they are two.
//  4. Delete the configuration, and require the same address for the compiler's
//     last frame.
//
// @evidence contracts/testing.md#behavioral-verification The real proxy writes both publications, and the address and messages of the frames that reach the editor are compared.
// @evidence contracts/testing.md#independent-expectations Opening the file under the other name states the platform's answer without the comparison under test.
// @evidence contracts/testing.md#distinguishing-cases Hosts that fold case and hosts that do not expect opposite frames, and the deleted file can no longer be compared.
// @evidence contracts/testing.md#execution-ownership In-package Go unit on one owned temporary file with in-memory streams; no editor, server or plugin process starts.
func TestLSPConfigurationIsOneDocumentInEveryCase(t *testing.T) {
  folder := t.TempDir()
  file, capitals := filepath.Join(folder, "tsconfig.json"), filepath.Join(folder, "TSCONFIG.JSON")
  if err := os.WriteFile(file, []byte("{}"), 0o644); err != nil {
    t.Fatal(err)
  }
  _, err := os.ReadFile(capitals)
  one := err == nil

  output := &bytes.Buffer{}
  proxy := NewProxy(ProxyOptions{EditorOut: output, UpstreamIn: io.Discard})
  if result, err := proxy.writeProjectDiagnosticsIfCurrent(&LSPProjectDiagnostics{URI: testFileURI(file), Diagnostics: stateFindings}, 0, false); err != nil || !result.frameWritten {
    t.Fatalf("the finding of the project was not written: %v", err)
  }
  clearing := string(proxy.publishDiagnosticsBody(testFileURI(capitals), nil, nil))
  publish := func(when string) {
    t.Helper()
    output.Reset()
    if _, err := proxy.passUpstreamDiagnostics(mustParseEnvelope(t, clearing), []byte(clearing)); err != nil {
      t.Fatal(err)
    }
    _, body, err := NewFrameReader(bytes.NewReader(output.Bytes())).Read()
    if err != nil {
      t.Fatal(err)
    }
    published := decodePublishedDiagnostics(t, body)
    if one && (published.URI != testFileURI(file) || len(published.Diagnostics) != 1 || published.Diagnostics[0].Message != stateFindings[0].Message) {
      t.Errorf("%s, the finding of the project was lost: %s", when, body)
    }
    if !one && string(body) != clearing {
      t.Errorf("%s, another file's publication was changed: %s", when, body)
    }
  }
  publish("beside the file")
  if err := os.Remove(file); err != nil {
    t.Fatal(err)
  }
  publish("after the file")
}
