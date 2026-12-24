package linthost

import (
  "encoding/json"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestConfigLoaderProgramsCarryTheSharedEvaluation verifies both loader
// programs hold the whole shared evaluation and every input, and parse.
//
// The evaluation itself is an ordinary module that the test-lint unit cases
// call. What the host adds is text composition, where a placeholder that no
// longer matches would leave a program that runs without its input.
//
//  1. Require each placeholder once in the loader files.
//  2. Fill the TypeScript loader with POSIX and Windows inputs that hold a quote
//     and backslashes, and compose the program for plain Node.
//  3. Require the shared evaluation, every input and no placeholder, and parse
//     each program with its own grammar without a syntax diagnostic.
//
// @evidence contracts/testing.md#behavioral-verification Calls both program generators and parses the complete text a loader process would receive.
// @evidence contracts/testing.md#independent-expectations The placeholders are the substitution interface the descriptor factory shares. The TypeScript-Go parser judges syntax, and a malformed string proves that it reports an error.
// @evidence contracts/testing.md#distinguishing-cases Plain POSIX paths contrast with a Windows path that holds a quote and backslashes, and a TypeScript program with a CommonJS one.
// @evidence contracts/testing.md#execution-ownership Composes and parses text in the test process. What the programs answer belongs to test_lint_config_loaders_answer_through_their_private_file.
func TestConfigLoaderProgramsCarryTheSharedEvaluation(t *testing.T) {
  diagnostics := func(name, source string, kind shimcore.ScriptKind) int {
    parsed := shimparser.ParseSourceFile(
      shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute(name)},
      source,
      kind,
    )
    return len(parsed.Diagnostics())
  }
  if diagnostics("/virtual/malformed.js", "const value = \"unterminated\n", shimcore.ScriptKindJS) == 0 {
    t.Fatal("the parser accepted an unterminated string")
  }
  for _, placeholder := range []string{
    `"%CONFIG_IMPORT%"`,
    `"%CONFIG_OUTPUT%"`,
    `"%CONFIG_ROOT%"`,
    `["%CONFIG_CHAIN%"]`,
    `"%CONFIG_EVALUATION%";`,
  } {
    if count := strings.Count(typeScriptConfigLoaderText, placeholder); count != 1 {
      t.Fatalf("the loader file holds %s %d times, want once", placeholder, count)
    }
  }
  if count := strings.Count(scriptConfigLoaderText, `"%CONFIG_EVALUATION%";`); count != 1 {
    t.Fatalf("the script loader file holds the evaluation %d times, want once", count)
  }
  programs := map[string]string{"/virtual/script.js": scriptConfigLoaderSource()}
  for name, inputs := range map[string][]string{
    "/virtual/posix.ts":   {"file:///lint.config.ts", "/tmp/ttsc-lint/result.json", "/tmp/ttsc-lint"},
    "/virtual/windows.ts": {"file:///C:/project/lint.config.ts", `C:\project\quoted"result.json`, `C:\project`},
  } {
    literals := make([]string, len(inputs))
    for i, input := range inputs {
      literal, err := json.Marshal(input)
      if err != nil {
        t.Fatal(err)
      }
      literals[i] = string(literal)
    }
    source := typeScriptConfigLoaderSource(literals[0], literals[1], literals[2])
    for _, literal := range append(literals, "null") {
      if !strings.Contains(strings.Replace(source, configEvaluationText, "", 1), literal) {
        t.Fatalf("%s lost its input %s", name, literal)
      }
    }
    programs[name] = source
  }
  for name, source := range programs {
    if strings.Contains(source, "%CONFIG_") {
      t.Fatalf("%s keeps a placeholder", name)
    }
    if !strings.Contains(source, configEvaluationText) || configEvaluationText == "" {
      t.Fatalf("%s lacks the shared evaluation", name)
    }
    kind := shimcore.ScriptKindTS
    if strings.HasSuffix(name, ".js") {
      kind = shimcore.ScriptKindJS
    }
    if count := diagnostics(name, source, kind); count != 0 {
      t.Fatalf("%s has %d syntax diagnostics", name, count)
    }
  }
}
