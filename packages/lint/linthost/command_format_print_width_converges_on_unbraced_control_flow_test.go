package linthost

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// TestCommandFormatPrintWidthConvergesOnUnbracedControlFlow verifies print-width
// convergence across unbraced control-flow layouts.
//
// Unbraced forms must converge while preserving their original tokens. Braced
// bodies remain independent layout boundaries, including blocks nested below
// an outer unbraced branch.
//
// 1. Seed condition/body calls in each unbraced control-flow form.
// 2. Format twice and require original tokens, fragments and stable output.
// 3. Require long calls in braced bodies and standalone calls to reflow.
//
// @evidence contracts/testing.md#behavioral-verification The command's formatter runs twice (printWidth 80) over nine sources, each an over-wide unbraced `if`, `else if`, `else`, `while`, `for(;;)`, `for-of`, `for-in`, `do-while` and `with` form, requiring that it settles, the condition fragment and the throw branch still present, and no edit in the second run; a final source at width 40 requires exactly five `standalone(` calls to be broken across lines with a stable second run.
// @evidence contracts/testing.md#independent-expectations Each pass compares token kinds and exact token text with the authored input, preserving control-flow keywords, operators, bindings, argument order and literal values; only a trailing comma immediately before a closing parenthesis is ignored in the braced fixture. A literal token table independently pins template heads/middles/tails across nested interpolation and following code; whitespace inside template tokens remains significant. The throw fragment independently preserves the exact interpolated template. The five broken-call count and second-pass equality are separate layout and convergence assertions, not the semantic oracle.
// @evidence contracts/testing.md#distinguishing-cases Separates nine unbraced control-flow forms from braced bodies and a standalone call that must reflow. Original-token equality rejects stable deletion or mutation of control-flow and call operands, while the broken-call count rejects complete abstention in the braced fixture. The template-token-oracle subcase preserves nested braces/templates and multiple interpolations, while distinguishing template data from following code trivia. No full canonical whitespace layout is asserted; these explicit-semicolon fixtures do not cover whitespace-sensitive automatic semicolon insertion.
// @evidence contracts/testing.md#execution-ownership This Go unit formats texts in memory; this entry also owns the named template-token-oracle scanner subcase.
func TestCommandFormatPrintWidthConvergesOnUnbracedControlFlow(t *testing.T) {
  type token struct {
    kind shimast.Kind
    text string
  }
  tokens := func(text string, allowTrailingComma bool) []token {
    scanner := shimscanner.NewScanner()
    scanner.SetText(text)
    scanner.SetSkipTrivia(true)
    var result []token
    braceDepth := 0
    var templateDepths []int
    for kind := scanner.Scan(); kind != shimast.KindEndOfFile; kind = scanner.Scan() {
      if kind == shimast.KindCloseBraceToken && len(templateDepths) > 0 &&
        braceDepth == templateDepths[len(templateDepths)-1] {
        kind = scanner.ReScanTemplateToken(false)
      }
      switch kind {
      case shimast.KindTemplateHead:
        templateDepths = append(templateDepths, braceDepth)
      case shimast.KindTemplateTail:
        templateDepths = templateDepths[:len(templateDepths)-1]
      case shimast.KindOpenBraceToken:
        braceDepth++
      case shimast.KindCloseBraceToken:
        braceDepth--
      }
      if allowTrailingComma && kind == shimast.KindCloseParenToken && len(result) > 0 && result[len(result)-1].kind == shimast.KindCommaToken {
        result = result[:len(result)-1]
      }
      result = append(result, token{kind: kind, text: scanner.TokenText()})
    }
    return result
  }
  requireOriginalTokens := func(t *testing.T, original, got string, allowTrailingComma bool) {
    t.Helper()
    wantTokens := tokens(original, allowTrailingComma)
    gotTokens := tokens(got, allowTrailingComma)
    if len(gotTokens) != len(wantTokens) {
      t.Fatalf("token count changed: want=%d got=%d output=%s", len(wantTokens), len(gotTokens), got)
    }
    for index, want := range wantTokens {
      if gotTokens[index] != want {
        t.Fatalf("token %d changed: want=%#v got=%#v output=%s", index, want, gotTokens[index], got)
      }
    }
  }
  t.Run("template-token-oracle", func(t *testing.T) {
    source := "`left ${ { key: `inner ${value}` } } middle ${other} right`; after();\n"
    expected := []token{
      {kind: shimast.KindTemplateHead, text: "`left ${"},
      {kind: shimast.KindOpenBraceToken, text: "{"},
      {kind: shimast.KindIdentifier, text: "key"},
      {kind: shimast.KindColonToken, text: ":"},
      {kind: shimast.KindTemplateHead, text: "`inner ${"},
      {kind: shimast.KindIdentifier, text: "value"},
      {kind: shimast.KindTemplateTail, text: "}`"},
      {kind: shimast.KindCloseBraceToken, text: "}"},
      {kind: shimast.KindTemplateMiddle, text: "} middle ${"},
      {kind: shimast.KindIdentifier, text: "other"},
      {kind: shimast.KindTemplateTail, text: "} right`"},
      {kind: shimast.KindSemicolonToken, text: ";"},
      {kind: shimast.KindIdentifier, text: "after"},
      {kind: shimast.KindOpenParenToken, text: "("},
      {kind: shimast.KindCloseParenToken, text: ")"},
      {kind: shimast.KindSemicolonToken, text: ";"},
    }
    actual := tokens(source, false)
    if len(actual) != len(expected) {
      t.Fatalf("template tokens: want=%+v got=%+v", expected, actual)
    }
    for index, want := range expected {
      if actual[index] != want {
        t.Fatalf("template token %d: want=%+v got=%+v", index, want, actual[index])
      }
    }
    requireOriginalTokens(t, source, strings.Replace(source, "; after", ";\nafter", 1), false)
  })
  condition := "!fs.existsSync(entry)"
  branch := "throw new Error(`Typia preparation entrypoint not found: ${entry}`);"
  sources := []string{
    "if (" + condition + ") " + branch + "\n",
    "if (ready) {} else if (" + condition + ") " + branch + "\n",
    "if (" + condition + ") {} else " + branch + "\n",
    "while (" + condition + ") " + branch + "\n",
    "for (; " + condition + "; ) " + branch + "\n",
    "for (const item of fs.existsSync(entry)) " + branch + "\n",
    "for (const item in fs.existsSync(entry)) " + branch + "\n",
    "do " + branch + " while (" + condition + ");\n",
    "with (fs.existsSync(entry)) " + branch + "\n",
  }
  // format settles the source at the width and requires that it stays so.
  format := func(width int, source string) string {
    t.Helper()
    rules, err := parseExternalConfigStore(map[string]any{"format": map[string]any{"printWidth": width}}, "/project")
    if err != nil {
      t.Fatal(err)
    }
    formatter := newMemoryFormatter(t, rules, "/project")
    got := formatInMemory(t, formatter, "/project/main.ts", source).text
    if again := formatInMemory(t, formatter, "/project/main.ts", got); again.edits != 0 {
      t.Fatalf("second format changed output: %s", again.text)
    }
    return got
  }
  for _, source := range sources {
    got := format(80, source)
    if !strings.Contains(got, "fs.existsSync(entry)") || !strings.Contains(got, branch) {
      t.Fatalf("unsupported fragments changed: %s", got)
    }
    requireOriginalTokens(t, source, got, false)
  }
  source := "if (ready) {\n  standalone(\"alpha\", \"bravo\", \"charlie\");\n}\n" +
    "if (ready) while (ready) {\n  standalone(\"alpha\", \"bravo\", \"charlie\");\n}\n" +
    "const formatted = standalone(\"alpha\", \"bravo\", \"charlie\");\n" +
    "if (standalone(\"alpha\", \"bravo\", \"charlie\")) {} else if (standalone(\"alpha\", \"bravo\", \"charlie\")) {}\n"
  got := format(40, source)
  if strings.Count(got, "standalone(\n") != 5 {
    t.Fatalf("calls did not reflow: %s", got)
  }
  requireOriginalTokens(t, source, got, true)
}
