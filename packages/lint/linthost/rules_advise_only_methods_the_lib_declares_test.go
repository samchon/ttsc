package linthost

import (
  "path"
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRulesAdviseOnlyMethodsTheLibDeclares verifies a rule that advises a
// built-in method stays silent where the `lib` of the project has none.
//
// `includes`, `find` and `startsWith` are younger than `indexOf` and `filter`.
// A project with an older `lib` cannot take the advice. Two small libraries
// declare the methods crosswise, so each rule is silent under one of them for
// no other reason than the missing method.
//
//  1. Write a library with one advised method per type, and a file with every pattern.
//  2. Load both in memory without the default library.
//  3. Compare the reported texts, then repeat with the other methods.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on a file of a real Program and returns its findings.
// @evidence contracts/testing.md#independent-expectations The authored library decides which advice can be taken; no expectation is read from the rule.
// @evidence contracts/testing.md#distinguishing-cases The same file is reported or silent by one declared method alone.
// @evidence contracts/testing.md#execution-ownership Two Programs of two short texts in memory; no command, compiler process or project folder takes part.
func TestRulesAdviseOnlyMethodsTheLibDeclares(t *testing.T) {
  runBesideOthers(t)

  const library = "interface Boolean {} interface CallableFunction {} interface Function {} interface IArguments {}\n" +
    "interface NewableFunction {} interface Number {} interface Object {} interface RegExp {}\n" +
    "interface Array<T> { length: number; [n: number]: T; indexOf(x: T): number; filter(f: (x: T) => unknown): T[]; }\n" +
    "interface String { length: number; indexOf(x: string): number; }\n"
  const source = "declare const list: string[], text: string;\n" +
    "list.indexOf('a') !== -1;\ntext.indexOf('a') !== -1;\ntext.indexOf('a') === 0;\nlist.filter((x) => x)[0];\nexport {};\n"
  rules := []string{"typescript/prefer-includes", "typescript/prefer-find", "typescript/prefer-string-starts-ends-with"}

  for _, row := range []struct {
    declared string
    want     map[string][]string
  }{
    {
      declared: "interface Array<T> { includes(x: T): boolean; } interface String { startsWith(x: string): boolean; }",
      want: map[string][]string{
        "typescript/prefer-includes":                {"list.indexOf('a') !== -1"},
        "typescript/prefer-string-starts-ends-with": {"text.indexOf('a') === 0"},
      },
    },
    {
      declared: "interface Array<T> { find(f: (x: T) => unknown): T | undefined; } interface String { includes(x: string): boolean; }",
      want: map[string][]string{
        "typescript/prefer-includes": {"text.indexOf('a') !== -1"},
        "typescript/prefer-find":     {"list.filter((x) => x)[0]"},
      },
    },
  } {
    program, diagnostics, err := loadMemoryProgram(t, memoryProjectRoot(t), map[string]string{
      "lib.d.ts":      library + row.declared,
      "main.ts":       source,
      "tsconfig.json": `{"compilerOptions":{"noLib":true,"strict":true,"types":[]},"files":["lib.d.ts","main.ts"]}`,
    }, loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
    if program != nil {
      defer program.close()
    }
    if err != nil || len(diagnostics) != 0 || program == nil || program.checker == nil {
      t.Fatalf("load: program %v, diagnostics %v, error %v", program != nil, diagnostics, err)
    }
    for _, file := range program.userSourceFiles() {
      if path.Base(string(file.FileName())) != "main.ts" {
        continue
      }
      for _, rule := range rules {
        engine, err := newRuleSnapshotEngine(rule, nil)
        if err != nil {
          t.Fatal(err)
        }
        var got []string
        for _, finding := range engine.Run([]*shimast.SourceFile{file}, program.checker) {
          got = append(got, file.Text()[finding.Pos:finding.End])
        }
        if !reflect.DeepEqual(got, row.want[rule]) {
          t.Errorf("%s with %q reports %q, want %q", rule, row.declared, got, row.want[rule])
        }
      }
    }
  }
}
