package lspserver

import (
  "bytes"
  "encoding/json"
  "io"
  "maps"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestLSPConfigurationMovesWithTheAddressOfItsProject verifies that the findings
// of the compiler follow the project when its address changes.
//
// The editor may open one configuration again under another spelling, and ttsc
// then publishes the project there. A spelling of the compiler that still led to
// the old address would list the file twice, or take the findings of the project
// off the screen with the next frame of the compiler (samchon/ttsc#2927).
//
//  1. Show a finding of the project and one of the compiler under one address.
//  2. Publish the project under a second spelling and back under the first,
//     each time followed by a frame of the compiler under a third spelling.
//  3. Let another configuration take the project over, and delete the first one.
//  4. After every step, require the exact lists that an editor comparing text
//     would hold, the last of which has lost the deleted file.
//
// @evidence contracts/testing.md#behavioral-verification The real proxy writes every publication, and what the frames leave on the editor's screen is compared address by address.
// @evidence contracts/testing.md#independent-expectations The authored lists follow from the rule that one file is shown once with the findings of both sources; percent escapes name the same path by the URI specification.
// @evidence contracts/testing.md#distinguishing-cases A spelling recorded for the first address is used after the move and after the way back, and the clearing of a deleted file must reach the address it was shown under while another project is current.
// @evidence contracts/testing.md#execution-ownership In-package Go unit on two owned temporary files with in-memory streams; no editor, server or plugin process starts.
func TestLSPConfigurationMovesWithTheAddressOfItsProject(t *testing.T) {
  folder := t.TempDir()
  file, other := filepath.Join(folder, "tsconfig.json"), filepath.Join(folder, "tsconfig.other.json")
  for _, path := range []string{file, other} {
    if err := os.WriteFile(path, []byte("{}"), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  first := testFileURI(file)
  second := strings.TrimSuffix(first, "tsconfig.json") + "%74sconfig.json"
  upstream := strings.TrimSuffix(first, "tsconfig.json") + "t%73config.json"

  output := &bytes.Buffer{}
  proxy := NewProxy(ProxyOptions{EditorOut: output, UpstreamIn: io.Discard})
  screen := map[string]string{}
  show := func(when string, want map[string]string) {
    t.Helper()
    frames := NewFrameReader(bytes.NewReader(output.Bytes()))
    for {
      _, body, err := frames.Read()
      if err != nil {
        break // The buffer holds no further frame.
      }
      published := decodePublishedDiagnostics(t, body)
      var messages []string
      for _, diagnostic := range published.Diagnostics {
        messages = append(messages, diagnostic.Message)
      }
      if screen[published.URI] = strings.Join(messages, " "); len(messages) == 0 {
        delete(screen, published.URI)
      }
    }
    output.Reset()
    if !maps.Equal(screen, want) {
      t.Errorf("%s, the editor shows %v, want %v", when, screen, want)
    }
  }
  project := func(uri string) {
    t.Helper()
    // Every frame of the compiler revokes the answers asked for before it.
    _, generation := proxy.nextDiagnosticsGenerations(uri)
    if result, err := proxy.writeProjectDiagnosticsIfCurrent(&LSPProjectDiagnostics{URI: uri, Diagnostics: stateFindings}, generation, false); err != nil || !result.frameWritten {
      t.Fatalf("the finding of the project was not written: %+v, %v", result, err)
    }
  }
  compiler := func(uri string, diagnostics ...json.RawMessage) {
    t.Helper()
    body := proxy.publishDiagnosticsBody(uri, nil, diagnostics)
    if _, err := proxy.passUpstreamDiagnostics(mustParseEnvelope(t, string(body)), body); err != nil {
      t.Fatal(err)
    }
  }
  finding := json.RawMessage(`{"message":"compiler"}`)

  project(first)
  compiler(upstream, finding)
  show("under the first address", map[string]string{first: "compiler found"})

  project(second)
  show("after the move", map[string]string{second: "compiler found"})
  compiler(upstream, finding)
  show("with a frame after the move", map[string]string{second: "compiler found"})
  compiler(first, finding)
  show("with a frame under the first address", map[string]string{second: "compiler found"})

  project(first)
  compiler(upstream, finding)
  show("after the way back", map[string]string{first: "compiler found"})
  compiler(first, finding)
  show("with a frame under the address itself", map[string]string{first: "compiler found"})

  project(testFileURI(other))
  show("beside another project", map[string]string{first: "compiler", testFileURI(other): "found"})
  if err := os.Remove(file); err != nil {
    t.Fatal(err)
  }
  compiler(upstream)
  show("after the file", map[string]string{testFileURI(other): "found"})
}
