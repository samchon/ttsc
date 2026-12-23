package linthost

import (
  "encoding/json"
  "path/filepath"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/lint/rule"
)

// TestJSDocTypesAreNotCodeToBuiltInRules verifies built-in rules judge the code
// of a JavaScript file, not the types its JSDoc comments state (#2302).
//
// The parser copies those types into ordinary nodes, and wraps an expression in
// an assertion for a JSDoc cast. Their positions lie inside the comments, so a
// finding there blames text that is no code, and a fix would rewrite it.
//
//  1. Load a JavaScript file whose only types stand in JSDoc comments, and the
//     same types written as TypeScript, into one Program. Lint both with rules
//     that visit a type, a declaration or an assertion.
//  2. In JavaScript, require only the finding of the code inside a cast and those
//     of a contributor rule, which still receives the copied types.
//  3. In TypeScript, require every rule to report.
//  4. Repeat with a rule that takes options and walks the file by itself.
//
// @evidence contracts/testing.md#behavioral-verification The real parser copies the comment types and the real Engine dispatches the registered rules with the Program's checker over both files; complete rule and line lists are compared.
// @evidence contracts/testing.md#independent-expectations JavaScript has no type annotation, so typescript-eslint, whose syntax tree holds none for a comment, reports none; the authored line of each annotation defines the TypeScript findings.
// @evidence contracts/testing.md#distinguishing-cases A copied parameter type, copied types read through their declaration, a cast wrapper and a copied type inside it stay silent, while the statement inside the cast, a contributor rule and the TypeScript spelling of every type report.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one two-file Program; the registry entry is removed and the Program closed afterwards, and no host or child process runs.
func TestJSDocTypesAreNotCodeToBuiltInRules(t *testing.T) {
  metadata, err := inspectContributor(anyTypeContributor{})
  if err != nil {
    t.Fatal(err)
  }
  registered.rules[metadata.name] = newContributorAdapter(metadata)
  t.Cleanup(func() { delete(registered.rules, metadata.name) })
  rules := RuleConfig{
    metadata.name:                        SeverityError,
    "no-debugger":                        SeverityError,
    "typescript/no-explicit-any":         SeverityError,
    "typescript/no-inferrable-types":     SeverityError,
    "typescript/prefer-as-const":         SeverityError,
    "typescript/prefer-return-this-type": SeverityError,
    "unicorn/prevent-abbreviations":      SeverityError,
  }
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "allowJs": true, "module": "esnext", "noEmit": true, "strict": true, "target": "ES2022" },
  "files": ["script.js", "typed.ts"]
}
`)
  writeFile(t, filepath.Join(root, "script.js"), `/** @param {any} value */
export function read(value) { return value; }
/** @type {number} */
export let count = 1;
/** @type {"on"} */
export let mode = "on";
export const cast = /** @type {"on"} */ ("on");
export class Chain {
  /** @returns {Chain} */
  next() { return this; }
}
export const wrapped = /** @type {any} */ (() => { debugger; });
/** @type {(err: Error) => void} */
export const handle = () => {};
`)
  writeFile(t, filepath.Join(root, "typed.ts"), `export function read(value: any) { return value; }
export let count: number = 1;
export let mode: "on" = "on";
export const cast = "on" as "on";
export class Chain {
  next(): Chain { return this; }
}
export const wrapped = (() => { debugger; }) as any;
export const handle: (err: Error) => void = () => {};
`)
  found := func(line int, name string) ruleExpectation {
    return ruleExpectation{Rule: name, Severity: SeverityError, Line: line}
  }
  expected := map[string][]ruleExpectation{
    "script.js": {
      found(1, metadata.name),
      found(12, metadata.name),
      found(12, "no-debugger"),
    },
    "typed.ts": {
      found(1, metadata.name),
      found(1, "typescript/no-explicit-any"),
      found(2, "typescript/no-inferrable-types"),
      found(3, "typescript/prefer-as-const"),
      found(4, "typescript/prefer-as-const"),
      found(6, "typescript/prefer-return-this-type"),
      found(8, metadata.name),
      found(8, "no-debugger"),
      found(8, "typescript/no-explicit-any"),
      found(9, "unicorn/prevent-abbreviations"),
    },
  }

  program, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{
    forceNoEmit:      true,
    needsRuleChecker: true,
  })
  if program != nil {
    defer program.close()
  }
  if err != nil || len(diagnostics) != 0 || program == nil {
    t.Fatalf("loadProgram: %v, diagnostics %+v", err, diagnostics)
  }
  engine := NewEngine(rules)
  engine.SetCurrentDirectory(root)
  findings := program.runLintCycle(engine)
  if err := validateSemanticRuleFindings(rules, findings); err != nil {
    t.Fatal(err)
  }
  byFile := map[*shimast.SourceFile][]*Finding{}
  for _, finding := range findings {
    byFile[finding.File] = append(byFile[finding.File], finding)
  }
  if len(byFile) != len(expected) {
    t.Fatalf("findings in %d files, want %d: %+v", len(byFile), len(expected), findings)
  }
  for file, found := range byFile {
    name := filepath.Base(string(file.FileName()))
    if actual := normalizeRuleFindings(file, found); !slices.Equal(actual, expected[name]) {
      t.Errorf("%s findings:\nwant %+v\ngot  %+v", name, expected[name], actual)
    }
  }

  // A rule that visits the file and walks by itself takes the same view.
  restricted, err := newRuleSnapshotEngine("typescript/no-restricted-types", json.RawMessage(`{"types":{"Foo":true}}`))
  if err != nil {
    t.Fatal(err)
  }
  for _, row := range []struct {
    name, source string
    kind         shimcore.ScriptKind
    want         int
  }{
    {"/virtual/script.js", "/** @type {Foo} */\nlet value;\n", shimcore.ScriptKindJS, 0},
    {"/virtual/typed.ts", "let value: Foo;\n", shimcore.ScriptKindTS, 1},
  } {
    file := shimparser.ParseSourceFile(shimast.SourceFileParseOptions{
      FileName: shimtspath.RootedFilePathFromAbsolute(row.name),
    }, row.source, row.kind)
    if found := restricted.Run([]*shimast.SourceFile{file}, nil); len(found) != row.want {
      t.Errorf("%s: %d restricted types, want %d", row.name, len(found), row.want)
    }
  }
}

type anyTypeContributor struct{}

func (anyTypeContributor) Name() string { return "demo/any-type" }

func (anyTypeContributor) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindAnyKeyword}
}

func (anyTypeContributor) Check(ctx *rule.Context, node *shimast.Node) {
  ctx.Report(node, "any")
}
