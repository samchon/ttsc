package linthost

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

var lspAbsentRule = declareFileRule(projectResultFileRuleTestDouble{name: "lsp-absent/format", scope: publicrule.FileCacheAST, format: true})

// TestLSPCommandsAnswerForADocumentTheProgramLacks verifies that a resident
// editor serves a command on a document that is no source of its Program, and
// keeps the Program.
//
// An editor fixes and formats every file of the workspace, a script beside the
// project too. The command lent its text to the Program, which then updated a
// file it did not hold. That panicked in the compiler: the user read of a nil
// pointer, and the next request loaded the whole project again.
//
//  1. Load a project whose source imports a document that is not saved yet.
//  2. Fix a file that no config selects, and require the reason.
//  3. Format the document that the import looks for, and require its edit.
//  4. After each command, require the Program from before it.
//
// @evidence contracts/testing.md#behavioral-verification The resident request handler answers both commands, and the Program it holds is compared.
// @evidence contracts/testing.md#independent-expectations The project selects one file, so the script has no finding. The rule of this test writes the inserted line.
// @evidence contracts/testing.md#distinguishing-cases The compiler never asked for the script and has looked for the document. A host that updated neither Program would refuse the document too, and one that rebuilt for both would replace what it holds.
// @evidence contracts/testing.md#execution-ownership The handler and the compiler run in this Go process on a temporary project.
func TestLSPCommandsAnswerForADocumentTheProgramLacks(t *testing.T) {
  root := t.TempDir()
  main := filepath.Join(root, "src", "main.ts")
  script := filepath.Join(root, "scripts", "build.ts")
  added := filepath.Join(root, "src", "added.ts")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true,"types":[],"module":"ESNext","moduleResolution":"Bundler"},"files":["src/main.ts"]}`)
  writeFile(t, main, "export { added } from \"./added\";\n")
  writeFile(t, script, "var built = 1;\n")
  seedLintRules(t, root, map[string]string{"no-var": "error", lspAbsentRule.name: "error"})
  lspAbsentRule.checks(t, func(ctx *publicrule.Context) {
    if !strings.HasPrefix(ctx.File.Text(), "// head\n") {
      ctx.ReportRangeFix(0, 1, "head", publicrule.TextEdit{Pos: 0, End: 0, Text: "// head\n"})
    }
  })

  editor := residentEditor(t, root)
  held := func() *program { return editor.resident.programs.entries[residentProgramKey(editor)] }
  if reply := sendEditorRequest(t, editor, serveLSPRequest{Verb: "lsp-diagnostics", URI: lintTestFileURI(t, main)}); reply.Code != 0 || held() == nil {
    t.Fatalf("load: %+v", reply)
  }
  loaded, generation := held(), held().tsProgram
  command := func(id, document string, request serveLSPRequest) serveLSPResponse {
    t.Helper()
    arguments, err := json.Marshal([]string{lintTestFileURI(t, document)})
    if err != nil {
      t.Fatal(err)
    }
    request.Verb, request.Command, request.ArgumentsJSON = "lsp-execute-command", id, string(arguments)
    reply := sendEditorRequest(t, editor, request)
    if held() != loaded || loaded.tsProgram != generation {
      t.Errorf("%s of %s replaced the Program of the editor", id, document)
    }
    return reply
  }

  if reply := command(commandLintFixAll, script, serveLSPRequest{}); reply.Code != 2 || !strings.Contains(reply.Error, " is not in the program") {
    t.Errorf("fixing a file no config selects: code %d with %q", reply.Code, reply.Error)
  }
  const text = "export const added = 1;\n"
  reply := command(commandFormatDocument, added, serveLSPRequest{HasContent: true, Content: text})
  var edit lspWorkspaceEdit
  if err := json.Unmarshal(reply.Result, &edit); err != nil || reply.Code != 0 {
    t.Fatalf("formatting a document that is not saved: code %d with %q", reply.Code, reply.Error)
  }
  if got := applyLSPWorkspaceEditForTest(t, text, edit.Changes[lintTestFileURI(t, added)]); got != "// head\n"+text {
    t.Errorf("formatting a document that is not saved gives %q", got)
  }
}
