package linthost

import (
  "bytes"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestAPathWithoutACompilerRootIsRefused verifies that no way into the host hands
// the compiler a path that the compiler cannot root.
//
// Windows takes any character for a drive, and the compiler only a letter. So
// `1:\project` is absolute for the host and has no root for the compiler, whose
// constructor of rooted names panics on it.
//
//  1. Load a Program in such a folder, and take one as the folder of the compiler
//     arguments. Require the message of each.
//  2. Report such a source and such a manifest to a loaded Program.
//  3. Format such a document.
//
// @evidence contracts/testing.md#behavioral-verification The loader, the argument parser, the four questions of a loaded Program and the text formatter each get the path, and their answers are compared.
// @evidence contracts/testing.md#independent-expectations A drive is a letter for the compiler, so the authored digit has no root on any system. A Program cannot hold such a source, and package.json decides resolution by its name.
// @evidence contracts/testing.md#distinguishing-cases A source and a manifest in the same folder get opposite answers. A single change keeps the Program, and a batch asks for a load.
// @evidence contracts/testing.md#execution-ownership The functions run in this Go process and one Program loads a temporary project. The commands that Windows lets such a path into have their own test.
func TestAPathWithoutACompilerRootIsRefused(t *testing.T) {
  const folder, source, manifest = "1:/project", "1:/project/main.ts", "1:/project/package.json"

  loaded, _, err := loadProgram(folder, "tsconfig.json", loadProgramOptions{})
  if want := "loadProgram: cwd is not absolute: " + folder; loaded != nil || err == nil || err.Error() != want {
    t.Errorf("a Program in the folder: %v, want %q", err, want)
  }
  arguments, err := prepareCompilerArguments(folder, osvfs.FS(), []string{}, "")
  if want := "loadProgram: tsgo args cwd is not absolute: " + folder; arguments != nil || err == nil || err.Error() != want {
    t.Errorf("arguments of the folder: %v, want %q", err, want)
  }

  root := writeIncludedProject(t, map[string]string{"main.ts": "export const a = 1;\n"})
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  editor := residentEditor(t, root)
  document := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  if reply := sendEditorRequest(t, editor, serveLSPRequest{Verb: "lsp-diagnostics", URI: document}); reply.Code != 0 {
    t.Fatalf("load: %+v", reply)
  }
  p := editor.resident.programs.entries[residentProgramKey(editor)]
  if p == nil {
    t.Fatal("the editor holds no Program")
  }
  generation := p.tsProgram
  if p.decidesResolution(source) || !p.decidesResolution(manifest) {
    t.Error("only the manifest decides resolution")
  }
  if p.changedEditorDocument(source) {
    t.Error("the compiler looked for a name that it cannot root")
  }
  if !p.applyChange(source) || p.tsProgram != generation {
    t.Error("a change of the source moved the Program")
  }
  if _, _, ok := p.applyChangedSources([]string{source}, nil); ok || p.tsProgram != generation {
    t.Error("a report of the source needs a load")
  }

  var stderr bytes.Buffer
  edit, code := lspFormatText(&lspCommandOptions{cwd: folder, stderr: &stderr}, source, "const a = 1\n", NewEngine(RuleConfig{}))
  if want := "@ttsc/lint: LSP format target is not a rooted path: " + source + "\n"; edit != nil || code != 2 || stderr.String() != want {
    t.Errorf("formatting: edit %+v, code %d and %q, want none, 2 and %q", edit, code, stderr.String(), want)
  }
}
