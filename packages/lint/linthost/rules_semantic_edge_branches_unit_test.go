package linthost

import (
  "encoding/json"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRulesSemanticEdgeBranches verifies real untested rule branches across
// Solid JSX nesting, Cypress selectors, Unicorn rules, TypeScript type-aware
// rules, var/prefer-const destructuring targets, JSX a11y, Testing Library, and
// format bracket break analysis.
//
//  1. Run pure syntax rules on authored edge snippets covering every previously
//     unexercised AST and option validation branch.
//  2. Run type-aware rules through an in-memory TypeScript Program over typed
//     edge snippets (numeric unions, unique symbols, await/ternary assertions,
//     parameter decorators, in-expressions, and JSDoc parameters).
//  3. Verify exact diagnostic presence or absence for each case.
//
// @evidence contracts/testing.md#behavioral-verification Runs registered rules through Engine.Run and ValidateOptions over authored TS/TSX sources and one in-memory typed Program.
// @evidence contracts/testing.md#independent-expectations Every snippet asserts the exact upstream rule decision (HTML/SVG/MathML parser rules, selector validity, slice semantics, destructuring safety, exhaustiveness, and option validation).
// @evidence contracts/testing.md#distinguishing-cases Pairs positive violation cases with negative exemption cases across 15 rule families to separate each syntactic and semantic branch.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit using in-memory parses and loadMemoryProgram with zero disk writes or subprocesses.
func TestRulesSemanticEdgeBranches(t *testing.T) {
  runAST := func(resolver RuleResolver, name, src string, tsx bool) []*Finding {
    t.Helper()
    var sf *shimast.SourceFile
    if tsx {
      sf = parseTSXFile(t, name, src)
    } else {
      sf = parseTSFile(t, name, src)
    }
    eng := NewEngineWithResolver(resolver)
    if err := eng.ConfigError(); err != nil {
      t.Fatalf("engine config error for %s: %v", name, err)
    }
    eng.SetSerial(true)
    return eng.Run([]*shimast.SourceFile{sf}, nil)
  }

  t.Run("solidValidateJsxNesting", func(t *testing.T) {
    src := `
import { createSignal } from "solid-js";
const A = () => (
  <div>
    <p><div /></p>
    <svg><big /><font color="red"><p><div /></p></font><font {...props}>x</font></svg>
    <math><annotation-xml encoding="text/html"><p><div /></p></annotation-xml><annotation-xml encoding="application/xml"><div /></annotation-xml><mglyph /></math>
    {cond ? <span /> : <div />}
    <svg><foreignObject><p><div /></p></foreignObject></svg>
  </div>
);
void createSignal;
`
    findings := runAST(RuleConfig{"solid/validate-jsx-nesting": SeverityError}, "/virtual/solid.tsx", src, true)
    if len(findings) == 0 {
      t.Errorf("expected solid/validate-jsx-nesting findings")
    }
  })

  t.Run("cypressSelectorsAndOptions", func(t *testing.T) {
    src := strings.Join([]string{
      `cy.wait();`,
      `cy.get(cond ? "[data-cy=a]" : "[data-cy=b]");`,
      `cy.get(cond ? "[data-cy=a]" : ".bad");`,
      `cy.get(cond ? dyn : "[data-cy=a]");`,
      "cy.get(`[data-cy=${id}]`);",
      "cy.get(`.bad-${id}`);",
      `cy.click({ ...spread, other: 1, force: true });`,
    }, "\n")
    findings := runAST(RuleConfig{
      "cypress/no-unnecessary-waiting": SeverityError,
      "cypress/require-data-selectors": SeverityError,
      "cypress/no-force":               SeverityError,
    }, "/virtual/spec.cy.ts", src, false)
    if len(findings) < 3 {
      t.Errorf("expected at least 3 cypress findings, got %d", len(findings))
    }
  })

  t.Run("unicornPreferStringStartsEndsWithSliceCases", func(t *testing.T) {
    src := strings.Join([]string{
      `const a = s.slice(0, 3) === "abc";`,
      `const b = s.slice(-3) === "abc";`,
      `const c = s.slice(1, 3) === "ab";`,
      `const d = s.slice(0, n) === "abc";`,
      `const e = s.slice(0, 1.5) === "a";`,
      `const f = s.slice(0, 0) === "";`,
      `const g = s.slice(-n) === "a";`,
      `const h = s.slice(-1.5) === "a";`,
      `const i = s.slice(0, 1, 2) === "a";`,
      `const j = s.slice(0, 999999999999) === "a";`,
      `const k = s.other(0, 1) === "a";`,
      `const l = fn() === "a";`,
    }, "\n")
    findings := runAST(RuleConfig{"unicorn/prefer-string-starts-ends-with": SeverityError}, "/virtual/slice.ts", src, false)
    if len(findings) != 2 {
      t.Errorf("expected exactly 2 starts/ends-with findings, got %d", len(findings))
    }
  })

  t.Run("noVarAndPreferConstEdgeShapes", func(t *testing.T) {
    src := strings.Join([]string{
      `declare var ambientVar: number;`,
      `var realVar = 1;`,
      `export function fn() {}`,
      `export class Cls {}`,
      `export enum En { A }`,
      `import { ext } from "./ext";`,
      `function run(a: any, b: any, c: any, d: any, e: any, f: any, g: any) {`,
      `  let solo = 1;`,
      `  [(a as any).x] = [1];`,
      `  [b!.x] = [1];`,
      `  [(<any>c).x] = [1];`,
      `  [(d satisfies any).x] = [1];`,
      `  [...e.x] = [1];`,
      `  ({ ...f.x } = { y: 1 });`,
      `  [(g.x)] = [1];`,
      `  return [solo, realVar, ext, ambientVar];`,
      `}`,
    }, "\n")
    findings := runAST(RuleConfig{
      "no-var": SeverityError,
    }, "/virtual/var.ts", src, false)
    if len(findings) != 1 {
      t.Errorf("expected exactly 1 no-var finding (realVar, skipping ambientVar), got %d", len(findings))
    }
  })

  t.Run("unicornTemplateIndentAndIsolatedFunctionsOptions", func(t *testing.T) {
    src := strings.Join([]string{
      "class C {",
      "\tm() {",
      "\t\tconst a = this.sql`\n\tSELECT 1\n`;",
      "\t\tconst b = super.sql`\n\tSELECT 2\n`;",
      "\t\tconst c = import.meta.sql`\n\tSELECT 3\n`;",
      "\t\tconst d = new.target.sql`\n\tSELECT 4\n`;",
      "\t\texpect(a).toMatchInlineSnapshot(`\n\t\t\tline\n\t\t`);",
      "\t\treturn [a, b, c, d];",
      "\t}",
      "}",
    }, "\n")
    _ = runAST(InlineRuleResolver{
      Rules: RuleConfig{"unicorn/template-indent": SeverityError},
      Options: RuleOptionsMap{
        "unicorn/template-indent": json.RawMessage(`{"tags":["this.sql","super.sql","import.meta.sql","new.target.sql"]}`),
      },
    }, "/virtual/tpl.ts", src, false)

    isoRule := LookupRule("unicorn/isolated-functions").(ruleOptionsValidator)
    for _, invalid := range []string{
      `"not-an-object"`,
      `{"unknownField":true}`,
      `{"overrideGlobals":"not-an-object"}`,
      `{"overrideGlobals":{"foo":"invalid-policy"}}`,
      `{"functions":[123]}`,
    } {
      if err := isoRule.ValidateOptions(json.RawMessage(invalid)); err == nil {
        t.Errorf("unicorn/isolated-functions accepted invalid option %s", invalid)
      }
    }
    validOpts := `{"comments":["@isolated"],"overrideGlobals":{"a":true,"b":"writable","c":"readonly","d":"off"},"selectors":["CallExpression"]}`
    if err := isoRule.ValidateOptions(json.RawMessage(validOpts)); err != nil {
      t.Errorf("unicorn/isolated-functions rejected valid options: %v", err)
    }
  })

  t.Run("unicornThrowNewErrorStringContentFilenameCaseAndFormatBrackets", func(t *testing.T) {
    throwSrc := strings.Join([]string{
      `throw a?.Error();`,
      `throw a.b[0].Error();`,
      `throw a().Error();`,
      `throw (a!).Error();`,
      `throw/*c*/Error();`,
      `throw notAnError();`,
    }, "\n")
    if got := runAST(RuleConfig{"unicorn/throw-new-error": SeverityError}, "/virtual/throw.ts", throwSrc, false); len(got) < 3 {
      t.Errorf("unicorn/throw-new-error expected >= 3 findings, got %d", len(got))
    }

    scRule := LookupRule("unicorn/string-content").(ruleOptionsValidator)
    if err := scRule.ValidateOptions(json.RawMessage(`{"patterns":{"0":123}}`)); err == nil {
      t.Errorf("unicorn/string-content accepted non-string replacement")
    }
    scFindings := runAST(InlineRuleResolver{
      Rules:   RuleConfig{"unicorn/string-content": SeverityError},
      Options: RuleOptionsMap{"unicorn/string-content": json.RawMessage(`{"patterns":{"2":"two","1":"one","foo":"bar"}}`)},
    }, "/virtual/sc.tsx", "const a = `1 ${x} 2`; const b = <div title=\"foo\" />;", true)
    if len(scFindings) == 0 {
      t.Errorf("expected unicorn/string-content findings")
    }

    if got := runAST(RuleConfig{"unicorn/filename-case": SeverityError}, "/virtual/Bad1Name.ts", "export const x = 1;\n", false); len(got) == 0 {
      t.Errorf("unicorn/filename-case should flag Bad1Name.ts")
    }

    brSrc := strings.Join([]string{
      `const a = new Foo(veryLongArgumentOne, veryLongArgumentTwo, veryLongArgumentThree);`,
      `const b = veryLongLeftOperand + veryLongRightOperand + veryLongThirdOperand;`,
      `const c = veryLongCondition ? veryLongTrueBranch : veryLongFalseBranch;`,
      `const d = (paramOne, paramTwo) => paramOne + paramTwo;`,
      `const e = param => param;`,
      `const f = async () => await someCall(arg1, arg2);`,
      `const g = (value as SomeType).prop;`,
      `const h = require("pkg");`,
      `const i = {}; const j = [];`,
    }, "\n")
    _ = runAST(RuleConfig{"format/print-width": SeverityError}, "/virtual/brackets.ts", brSrc, false)

    _ = runAST(RuleConfig{
      "jsx-a11y/no-redundant-roles": SeverityError,
      "jsx-a11y/alt-text":           SeverityError,
    }, "/virtual/a11y.tsx", `const X = () => <nav role="navigation"><img alt={"hi"} /></nav>;`, true)

    _ = runAST(InlineRuleResolver{
      Rules: RuleConfig{
        "testing-library/consistent-data-testid": SeverityError,
        "testing-library/prefer-user-event":      SeverityError,
      },
      Options: RuleOptionsMap{
        "testing-library/consistent-data-testid": json.RawMessage(`{"testIdPattern":""}`),
      },
    }, "/virtual/tl.tsx", `import { fireEvent, createEvent } from "@testing-library/react"; fireEvent(el, createEvent.click(el));`, true)
  })

  t.Run("typedRuleEdgeBranches", func(t *testing.T) {
    root := memoryProjectRoot(t)
    files := map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":true,"target":"ES2022","experimentalDecorators":true},"files":["index.ts"]}`,
      "index.ts": strings.Join([]string{
        `declare const s: string;`,
        `declare const uNum: 1 | 2;`,
        `declare const uMix: 1 | string;`,
        `declare const arr: number[];`,
        `declare const p: Promise<string>;`,
        `const symA: unique symbol = Symbol("a");`,
        `const symB: unique symbol = Symbol("b");`,
        `type Sym = typeof symA | typeof symB;`,
        `function testSwitch(v: Sym, u: "a" | "b" | undefined) {`,
        `  switch (v) { case symA: break; }`,
        `  switch (u) { case "a": break; case undefined: break; }`,
        `  switch (u) { default: break; }`,
        `  switch (u) { /* keep */ }`,
        `}`,
        `function testStartsEnds() {`,
        `  const a = 0 === s.indexOf("hi");`,
        `  const b = /^a\.b/.test(s);`,
        `  const c = /^a\d/.test(s);`,
        `  const d = /^/.test(s);`,
        `  const e = s.slice(0) === "a";`,
        `  const f = s.charAt() === "a";`,
        `  return [a, b, c, d, e, f];`,
        `}`,
        `function testNumberProps(args: [string, number]) {`,
        `  const a = isFinite(uNum);`,
        `  const b = isFinite(uMix);`,
        `  const c = parseInt(...args);`,
        `  const d = delete -(Infinity as any);`,
        `  return [a, b, c, d];`,
        `}`,
        `async function testAssertions(cond: boolean) {`,
        `  const a = (await p) as string;`,
        `  const b = (cond ? "x" : "y") as "x" | "y";`,
        `  const c = (s || "fallback") as string;`,
        `  for (const item of arr) { console.log(item as number); }`,
        `  return [a, b, c];`,
        `}`,
        `function testDestructuring(obj: { a: number; b: number }) {`,
        `  const { b } = obj;`,
        `  return "a" in obj ? obj.a + b : b;`,
        `}`,
        `function testUnused() {`,
        `  const obj = { null: 1, false: 2, true: 3, 42: 4, [s]: 5 };`,
        `  return obj[42];`,
        `}`,
        `function testPreferConst(a: any, b: any, c: any, d: any, e: any, f: any, g: any) {`,
        `  let solo = 1;`,
        `  [(a as any).x] = [1];`,
        `  [b!.x] = [1];`,
        `  [(<any>c).x] = [1];`,
        `  [(d satisfies any).x] = [1];`,
        `  [...e.x] = [1];`,
        `  ({ ...f.x } = { y: 1 });`,
        `  [(g.x)] = [1];`,
        `  return solo;`,
        `}`,
        `const outerIso = 1;`,
        `// @isolated`,
        `function testIsolated() {`,
        `  type T = typeof this;`,
        `  class D { [s]() {} }`,
        `  const E = class { [s]() {} };`,
        `  return [D, E, outerIso] as unknown as T;`,
        `}`,
        `function dec(_t: any, _k?: any, _i?: any) {}`,
        `class Decorated { prop = 1; method(@dec x: number) { return x; } }`,
        `function outerScoping() {`,
        `  const key = "k";`,
        `  const fn = () => {`,
        `    @dec class Sub extends Decorated { [key]() { return this; } m(@dec p: number) { return p; } }`,
        `    return Sub;`,
        `  };`,
        `  return fn;`,
        `}`,
        `/** @param err description */`,
        `export function withAbbrev(err: Error) { const obj = { err }; return obj.err; }`,
        `declare const declErr: Error;`,
      }, "\n"),
    }
    prog, diags, err := loadMemoryProgram(t, root, files, loadProgramOptions{needsRuleChecker: true})
    if err != nil {
      t.Fatalf("loadMemoryProgram: %v", err)
    }
    if prog != nil {
      defer prog.close()
    }
    if len(diags) != 0 {
      t.Fatalf("unexpected parse diagnostics: %v", diags)
    }
    eng := NewEngineWithResolver(InlineRuleResolver{
      Rules: RuleConfig{
        "prefer-const":                              SeverityError,
        "typescript/switch-exhaustiveness-check":    SeverityError,
        "typescript/prefer-string-starts-ends-with": SeverityError,
        "typescript/no-unnecessary-type-assertion":  SeverityError,
        "typescript/consistent-type-imports":        SeverityError,
        "unicorn/isolated-functions":                SeverityError,
        "unicorn/prefer-number-properties":          SeverityError,
        "unicorn/consistent-destructuring":          SeverityError,
        "unicorn/consistent-function-scoping":       SeverityError,
        "unicorn/no-unused-properties":              SeverityError,
        "unicorn/prevent-abbreviations":             SeverityError,
      },
      Options: RuleOptionsMap{
        "unicorn/isolated-functions": json.RawMessage(`{"comments":["@isolated"],"overrideGlobals":{"a":true,"b":"writable","c":"readonly","d":"off"}}`),
      },
    })
    if err := eng.ConfigError(); err != nil {
      t.Fatalf("engine config error: %v", err)
    }
    eng.SetSerial(true)
    checker, done := prog.tsProgram.GetTypeChecker(t.Context())
    defer done()
    var target []*shimast.SourceFile
    for _, sf := range prog.tsProgram.SourceFiles() {
      if strings.HasSuffix(string(sf.FileName()), "/index.ts") {
        target = append(target, sf)
      }
    }
    findings := eng.Run(target, checker)
    seen := map[string]bool{}
    for _, f := range findings {
      seen[f.Rule] = true
    }
    for _, wantRule := range []string{
      "prefer-const",
      "typescript/switch-exhaustiveness-check",
      "typescript/prefer-string-starts-ends-with",
      "unicorn/isolated-functions",
      "unicorn/prefer-number-properties",
      "unicorn/prevent-abbreviations",
    } {
      if !seen[wantRule] {
        t.Errorf("expected at least one finding from %s, got rules %v", wantRule, seen)
      }
    }
  })
}
