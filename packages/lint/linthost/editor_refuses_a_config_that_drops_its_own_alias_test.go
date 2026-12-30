//go:build !js || !wasm

package linthost

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"
)

// TestEditorRefusesAConfigThatDropsItsOwnAlias verifies that the resident editor
// ends a request whose unsaved config has no stable Program.
//
// A buffer reaches the compiler under every name its Program knows. This config
// is a source of the Program under a linked name only while its saved text is
// read. The unsaved text drops it, so its Program does not know the name, reads
// the saved text again, and learns the name once more. A daemon that followed
// each change would never answer.
//
//  1. Extend a config through a linked directory. It lists itself as a source.
//  2. Send a buffer of it that keeps the entry, and require its option.
//  3. Send a buffer that drops the entry, and require the refusal.
//  4. Discard the buffer, and require the saved config again.
//
// @evidence contracts/testing.md#behavioral-verification The resident request handler answers each request, and the options of the Program it keeps are read.
// @evidence contracts/testing.md#independent-expectations Each buffer states its own strict option and its own list of files. The two lists alone decide whether the linked name stays known.
// @evidence contracts/testing.md#distinguishing-cases The buffers differ in one entry. A daemon that refused every linked config fails at the first one, and one that kept the failed state fails after the discard.
// @evidence contracts/testing.md#execution-ownership The handler and the compiler run in this Go process on a temporary project with one directory link or junction.
func TestEditorRefusesAConfigThatDropsItsOwnAlias(t *testing.T) {
  root := realProjectPath(t.TempDir())
  main := filepath.Join(root, "main.ts")
  base := filepath.Join(root, "real", "base.json")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"extends":"./alias/base.json","compilerOptions":{"noLib":true,"types":[],"module":"ESNext","moduleResolution":"Bundler","resolveJsonModule":true}}`)
  writeFile(t, main, "var a = 1;\n")
  writeFile(t, base, `{"files":["./base.json","../main.ts"]}`)
  linkWorkspaceDirectory(t, filepath.Join(root, "alias"), filepath.Dir(base))
  seedLintRules(t, root, map[string]string{"no-var": "error"})

  editor := residentEditor(t, root)
  for _, step := range []struct {
    name, buffer string
    strict       bool
    refusal      string
  }{
    {name: "saved config"},
    {name: "buffer that keeps the entry", buffer: `{"compilerOptions":{"strict":true},"files":["./base.json","../main.ts"]}`, strict: true},
    {name: "buffer that drops the entry", buffer: `{"compilerOptions":{"strict":true},"files":["../main.ts"]}`, refusal: "@ttsc/lint: editor buffers repeatedly changed project resolution"},
    {name: "discarded buffer"},
  } {
    request := serveLSPRequest{Verb: "lsp-diagnostics", URI: lintTestFileURI(t, main)}
    if step.buffer != "" {
      request.Overlays = []serveOverlay{{URI: lintTestFileURI(t, base), Text: step.buffer}}
    }
    reply := sendEditorRequest(t, editor, request)
    programs := editor.resident.programs.entries
    if step.refusal != "" {
      if reply.Code != 2 || !strings.Contains(reply.Error, step.refusal) || len(programs) != 0 {
        t.Errorf("%s: code %d, error %q and %d Programs, want 2 with %q and none", step.name, reply.Code, reply.Error, len(programs), step.refusal)
      }
      continue
    }
    var result lspDiagnosticsResult
    if err := json.Unmarshal(reply.Result, &result); err != nil || reply.Code != 0 || len(result.Document) != 1 {
      t.Errorf("%s: code %d, error %q and %s, want the no-var finding", step.name, reply.Code, reply.Error, reply.Result)
    }
    for _, prog := range programs {
      if got := prog.tsProgram.Options().Strict.IsTrue(); got != step.strict {
        t.Errorf("%s: strict is %t, want %t", step.name, got, step.strict)
      }
    }
  }
}
