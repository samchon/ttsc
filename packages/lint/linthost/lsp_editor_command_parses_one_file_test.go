package linthost

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestLSPEditorCommandParsesOneFile verifies a warm fix command copies no
// project file, parses only the edited document on each pass, and restores
// the resident program when the cascade fails.
//
//  1. Fix no-var and prefer-const in a project with twenty other files.
//  2. Require zero copied files, zero full loads, and one parsed file per
//     writing pass. The disk text stays the original var declaration, and the
//     daemon holds the very generation the command borrowed (#2567).
//  3. Run a rule that never stops editing. The command fails and the resident
//     document is the original text again.
//  4. Run a rule whose edit gives the document a syntax error. The editor
//     receives no edit.
//  5. Enable a rule without a cache scope, whose command needs a temporary copy
//     of the project. The daemon loads the project's rules once around it.
//  6. Fix with a rule that reads types, whose checker returns with the borrowed
//     generation. Save the document while the same command runs again, and
//     require the saved text.
//
// @evidence contracts/testing.md#behavioral-verification Drives lsp-execute-command through the resident handler and counts copies, loads, and parsed files on the command work record, and rule loads on the resident memo.
// @evidence contracts/testing.md#independent-expectations The authored const cascade and the original source bytes decide the edit and the restored program text.
// @evidence contracts/testing.md#distinguishing-cases A converging two-pass fix is followed by a rule that edits on every pass. Twenty untouched files keep the parse count from tracking project size. The unscoped rule takes the copying path the others avoid.
// @evidence contracts/testing.md#execution-ownership Calls the resident command handler in process. No language-server process is started.
func TestLSPEditorCommandParsesOneFile(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  files := map[string]string{"main.ts": "var legacy = 1;\nexport {};\n"}
  for i := range 20 {
    files[filepath.Join("extra"+itoa(i)+".ts")] = "export const extra = " + itoa(i) + ";\n"
  }
  root := writeIncludedProject(t, files)
  seedLintRules(t, root, map[string]string{"no-var": "error", "prefer-const": "error"})
  installResidentEditor(t)
  work := &lspCommandWork{}
  previous := commandWork
  commandWork = work
  t.Cleanup(func() { commandWork = previous })

  base := &lspCommandOptions{cwd: root, tsconfig: "tsconfig.json", pluginsJSON: lintManifest(t)}
  main := filepath.Join(root, "src", "main.ts")
  uri := lintTestFileURI(t, main)
  // Warm the checker-bearing Program before the command. The command then
  // only updates the edited document.
  warmed := sendEditorRequest(t, base, serveLSPRequest{Verb: "lsp-diagnostics", URI: uri})
  if warmed.Code != 0 {
    t.Fatalf("warmup diagnostics code %d", warmed.Code)
  }
  resident, _, _, err := acquireProgram(base, false)
  if err != nil || resident == nil {
    t.Fatalf("resident program: %v", err)
  }
  warm := resident.tsProgram
  uriArg, _ := json.Marshal(uri)
  args, _ := json.Marshal([]json.RawMessage{uriArg})
  resp := sendEditorRequest(t, base, serveLSPRequest{
    Verb:          "lsp-execute-command",
    Command:       commandLintFixAll,
    ArgumentsJSON: string(args),
  })
  if resp.Code != 0 {
    t.Fatalf("fix command code %d", resp.Code)
  }
  var edit lspWorkspaceEdit
  if err := json.Unmarshal(resp.Result, &edit); err != nil {
    t.Fatal(err)
  }
  got := edit.Changes[uri]
  if len(got) != 1 || !strings.Contains(got[0].NewText, "const legacy = 1;") {
    t.Fatalf("edit = %#v, want const legacy", got)
  }
  if work.Copied != 0 || work.Loads != 0 {
    t.Fatalf("copied=%d loads=%d, want 0 and 0", work.Copied, work.Loads)
  }
  if len(work.Parsed) == 0 {
    t.Fatal("expected one parse count per writing pass")
  }
  for _, parsed := range work.Parsed {
    if parsed != 1 {
      t.Fatalf("parsed %v, want 1 per pass", work.Parsed)
    }
  }
  assertFileText(t, main, "var legacy = 1;\nexport {};\n")
  if resident.tsProgram != warm {
    t.Fatal("the command left another generation than the one it borrowed")
  }

  const looping = "editor-command/loop"
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name:  looping,
    scope: publicrule.FileCacheAST,
    check: func(ctx *publicrule.Context) {
      ctx.ReportRangeFix(0, 0, "loop", publicrule.TextEdit{Pos: 0, End: 0, Text: " "})
    },
  })
  seedLintRules(t, root, map[string]string{"no-var": "error", looping: "error"})
  *work = lspCommandWork{}
  failed := sendEditorRequest(t, base, serveLSPRequest{
    Verb:          "lsp-execute-command",
    Command:       commandLintFixAll,
    ArgumentsJSON: string(args),
  })
  if failed.Code == 0 {
    t.Fatal("a non-converging fix must fail")
  }
  acquired, _, _, err := acquireProgram(base, false)
  if err != nil || acquired == nil {
    t.Fatalf("resident program: %v", err)
  }
  file := acquired.findSourceFile(main)
  if file == nil || shimast.SourceFileInputText(file) != "var legacy = 1;\nexport {};\n" {
    t.Fatalf("resident text = %q, want the original var declaration", sourceText(file))
  }

  const breaking = "editor-command/breaking"
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name:  breaking,
    scope: publicrule.FileCacheAST,
    check: func(ctx *publicrule.Context) {
      if strings.HasPrefix(ctx.File.Text(), "var legacy") {
        ctx.ReportRangeFix(0, 0, "open", publicrule.TextEdit{Pos: 0, End: 0, Text: "("})
      }
    },
  })
  seedLintRules(t, root, map[string]string{breaking: "error"})
  if resp := sendEditorRequest(t, base, serveLSPRequest{
    Verb: "lsp-execute-command", Command: commandLintFixAll, ArgumentsJSON: string(args),
  }); resp.Code != 0 || strings.Contains(string(resp.Result), "newText") {
    t.Fatalf("a rule that breaks the document reached the editor: code=%d %s", resp.Code, resp.Result)
  }

  const unscoped = "editor-command/unscoped"
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{name: unscoped})
  seedLintRules(t, root, map[string]string{unscoped: "error"})
  *work = lspCommandWork{}
  loads := residentRules.loads
  for _, req := range []serveLSPRequest{
    {Verb: "lsp-diagnostics", URI: uri},
    {Verb: "lsp-execute-command", Command: commandLintFixAll, ArgumentsJSON: string(args)},
    {Verb: "lsp-diagnostics", URI: uri},
  } {
    if resp := sendEditorRequest(t, base, req); resp.Code != 0 {
      t.Fatalf("%s code %d: %s", req.Verb, resp.Code, resp.Error)
    }
  }
  if work.Copied == 0 || residentRules.loads != loads+1 {
    t.Fatalf("copied=%d rule loads=%d, want a copied project and 1 load", work.Copied, residentRules.loads-loads)
  }

  held, _, _, err := acquireProgram(base, false)
  if err != nil || held == nil {
    t.Fatalf("resident program: %v", err)
  }
  generation, checker := held.tsProgram, held.ruleChecker()
  // Each command gets a rule of its own, so none answers from kept findings.
  execute := func(name string, during func()) *program {
    t.Helper()
    installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
      name:             name,
      scope:            publicrule.FileCacheTypes,
      needsTypeChecker: true,
      check: func(ctx *publicrule.Context) {
        if ctx.Checker == nil {
          t.Errorf("%s got no checker", name)
        }
        if strings.HasPrefix(ctx.File.Text(), "var legacy") {
          during()
          ctx.ReportRangeFix(0, 3, "let", publicrule.TextEdit{Pos: 0, End: 3, Text: "let"})
        }
      },
    })
    seedLintRules(t, root, map[string]string{name: "error"})
    resp := sendEditorRequest(t, base, serveLSPRequest{
      Verb: "lsp-execute-command", Command: commandLintFixAll, ArgumentsJSON: string(args),
    })
    if resp.Code != 0 || !strings.Contains(string(resp.Result), "let legacy = 1;") {
      t.Fatalf("typed fix command: code=%d %s", resp.Code, resp.Result)
    }
    after, _, _, err := acquireProgram(base, false)
    if err != nil || after == nil {
      t.Fatalf("resident program: %v", err)
    }
    return after
  }
  if after := execute("editor-command/typed", func() {}); after.tsProgram != generation || after.checker != checker {
    t.Fatalf("the restored generation has the checker %p, want %p; same generation %t", after.checker, checker, after.tsProgram == generation)
  }
  const saved = "let saved = 2;\nexport {};\n"
  saving := execute("editor-command/saving", func() { writeFile(t, main, saved) })
  if text := sourceText(saving.findSourceFile(main)); text != saved {
    t.Fatalf("a save during the command left the resident text %q", text)
  }
}

func itoa(n int) string {
  if n == 0 {
    return "0"
  }
  var digits [4]byte
  i := len(digits)
  for n > 0 {
    i--
    digits[i] = byte('0' + n%10)
    n /= 10
  }
  return string(digits[i:])
}

func sourceText(file *shimast.SourceFile) string {
  if file == nil {
    return ""
  }
  return shimast.SourceFileInputText(file)
}
