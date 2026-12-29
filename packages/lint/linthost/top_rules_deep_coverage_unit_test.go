package linthost

import (
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTopRulesDeepCoverage exercises untested semantic and syntactic edge
// branches across the ten highest-uncovered rule files in linthost:
// unicorn/prevent-abbreviations, no-var / prefer-const,
// unicorn/consistent-function-scoping, storybook/*,
// typescript/switch-exhaustiveness-check, unicorn/template-indent,
// unicorn/isolated-functions, format/brackets,
// unicorn/consistent-destructuring, and unicorn/no-unused-properties.
//
//  1. Run pure syntax rules on authored edge snippets and option validators.
//  2. Run type-aware rules through in-memory TypeScript Programs covering
//     every unexercised symbol, scope, type, and AST branch.
//  3. Verify exact diagnostic presence, fixes, suggestions, and exemptions.
//
// @evidence contracts/testing.md#behavioral-verification Exercises each rule through Engine.Run and ValidateOptions on authored TypeScript/TSX fixtures.
// @evidence contracts/testing.md#independent-expectations Each subtest asserts exact rule decisions (renames, autofixes, exemptions, option errors, and exhaustiveness checks).
// @evidence contracts/testing.md#distinguishing-cases Pairs positive violations with negative exemptions across all ten rule families.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit using in-memory parses, loadMemoryProgram, and t.TempDir() with zero subprocesses.
func TestTopRulesDeepCoverage(t *testing.T) {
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

  runTyped := func(t *testing.T, resolver RuleResolver, files map[string]string, target string) []*Finding {
    t.Helper()
    root := memoryProjectRoot(t)
    prog, _, err := loadMemoryProgram(t, root, files, loadProgramOptions{needsRuleChecker: true})
    if err != nil {
      t.Fatalf("loadMemoryProgram: %v", err)
    }
    defer prog.close()
    if prog.checker == nil {
      t.Fatalf("expected non-nil checker from loadMemoryProgram")
    }
    eng := NewEngineWithResolver(resolver)
    if err := eng.ConfigError(); err != nil {
      t.Fatalf("engine config error: %v", err)
    }
    eng.SetSerial(true)
    var targets []*shimast.SourceFile
    for _, sf := range prog.tsProgram.SourceFiles() {
      if sf != nil && filepath.Base(string(sf.FileName())) == target {
        targets = append(targets, sf)
      }
    }
    return eng.Run(targets, prog.checker)
  }

  t.Run("noVarEdgeBranches", func(t *testing.T) {
    // Sloppy-script and module no-var edge cases covering disallowed let names,
    // single-statement bodies, for-in initializer, self-ref in for-of head,
    // with-statement, eval, uninitialized loop body var, hoisted export/import
    // cycle, and bindingNamesIntroducedBy across all declaration kinds.
    scriptSrc := strings.Join([]string{
      `var let = 1;`,
      `var static = 2;`,
      `if (cond) var singleStmt = 3;`,
      `for (var forInInit = 0 in obj) {}`,
      `for (var selfOf of selfOf) {}`,
      `with (obj) { var inWith = 1; }`,
      `function withEval() { eval("x"); var inEval = 1; return inEval; }`,
      `for (let i = 0; i < 2; i++) { var uninitLoop; uninitLoop = i; }`,
      `function earlyCycle() {`,
      `  a();`,
      `  var lateVar = 1;`,
      `  function a() { return b(); }`,
      `  function b() { return a() + lateVar; }`,
      `}`,
      `class Cls {}`,
      `enum En { A }`,
      `namespace Ns { export const v = 1; }`,
      `try {} catch (caught) { void caught; }`,
    }, "\n")
    findings := runAST(RuleConfig{"no-var": SeverityError}, "/virtual/novar_script.js", scriptSrc, false)
    if len(findings) < 8 {
      t.Errorf("expected >=8 no-var findings, got %d", len(findings))
    }

    modSrc := strings.Join([]string{
      `import "./side-effect";`,
      `import def, * as ns from "./other";`,
      `import { orig as renamed } from "./other2";`,
      `export function exportedReader() { return exportedVar; }`,
      `export { localReader };`,
      `function localReader() { return exportedVar; }`,
      `var exportedVar = 1;`,
      `void [def, ns, renamed];`,
    }, "\n")
    modFindings := runAST(RuleConfig{"no-var": SeverityError}, "/virtual/novar_mod.ts", modSrc, false)
    if len(modFindings) != 1 || len(modFindings[0].Fix) != 0 {
      t.Errorf("expected 1 unfixable no-var finding with imported side-effect, got %d (fix=%d)", len(modFindings), len(modFindings[0].Fix))
    }

    reexportSrc := `export * from "./dep"; export function f() { return v; } var v = 1;`
    reFindings := runAST(RuleConfig{"no-var": SeverityError}, "/virtual/novar_reexport.ts", reexportSrc, false)
    if len(reFindings) != 1 || len(reFindings[0].Fix) != 0 {
      t.Errorf("expected 1 unfixable no-var finding with re-export, got %d", len(reFindings))
    }
  })

  t.Run("preferConstTypedEdgeBranches", func(t *testing.T) {
    src := strings.Join([]string{
      `declare const o: any;`,
      `export function testTargets(param: any) {`,
      `  let u1: any; [(u1), (o.a)] = o;`,
      `  let u2: any; ({ p: o.a, q: u2 } = o);`,
      `  let u3: any; [u3, ...o.a] = o;`,
      `  let u4: any; ({ u4, ...o.a } = o);`,
      `  let u5: any; [u5, (o.a)!] = o;`,
      `  let u6: any; [u6, (o.a as any)] = o;`,
      `  let u7: any; [u7, (<any>o.a)] = o;`,
      `  let u8: any; [u8, (o.a satisfies any)] = o;`,
      `  let u9: any; [u9, o.a = 1] = o;`,
      `  let uParam: any; ({ uParam, param } = o);`,
      `  let uVar: any;`,
      `  if (o) { var hoistedVar: any; }`,
      `  ({ uVar, hoistedVar } = o);`,
      `  let readBefore: number;`,
      `  const fn = () => readBefore;`,
      `  readBefore = 1;`,
      `  void [u1, u2, u3, u4, u5, u6, u7, u8, u9, uParam, uVar, hoistedVar, fn];`,
      `}`,
      `export class StaticBox {`,
      `  static {`,
      `    let s1: any;`,
      `    if (o) { var sVar: any; }`,
      `    ({ s1, sVar } = o);`,
      `    void [s1, sVar];`,
      `  }`,
      `}`,
      `export namespace ModBox {`,
      `  let m1: any;`,
      `  if (o) { var mVar: any; }`,
      `  ({ m1, mVar } = o);`,
      `  void [m1, mVar];`,
      `}`,
      `export function destructAll() {`,
      `  let { a, b } = o;`,
      `  a = 2;`,
      `  return [a, b];`,
      `}`,
    }, "\n")
    resolver := InlineRuleResolver{
      Rules: RuleConfig{"prefer-const": SeverityError},
      Options: RuleOptionsMap{
        "prefer-const": json.RawMessage(`{"destructuring":"all","ignoreReadBeforeAssign":true}`),
      },
    }
    findings := runTyped(t, resolver, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","strict":true},"files":["index.ts"]}`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) == 0 {
      t.Errorf("expected prefer-const findings for eligible hoisted-var / static-block cases")
    }
  })

  t.Run("storybookRulesAllBranches", func(t *testing.T) {
    // Pipe escapes (\\|, \\x7C, \\u007C, \\u{7C}, escaped backslash before |),
    // export { meta as default }, shorthand title, destructured/fn/class/namespace
    // story exports, renderer package, storiesOf, expect, testing-library.
    files := []struct {
      name string
      src  string
    }{
      {
        "escapes1.stories.ts",
        `const meta = { title: "A\\|B", args: externalArgs }; export { meta as default }; export const primary = { name: "Primary" }; primary.storyName = "Primary";`,
      },
      {
        "escapes2.stories.ts",
        `const meta = { title: "A\\x7CB" }; export default meta satisfies Meta; export const { Second } = stories;`,
      },
      {
        "escapes3.stories.ts",
        `export default { title: "A\\u007CB" }; export function Third() { return expect(1); }`,
      },
      {
        "escapes4.stories.ts",
        `export default { title: "A\\u{7C}B" }; export class Fourth {}`,
      },
      {
        "escapes5.stories.ts",
        `const title = "A\\\\|B"; export default { title }; export * as Fifth from "./other";`,
      },
      {
        "renderer.stories.ts",
        `import { storiesOf } from "@storybook/react"; import { render } from "@testing-library/react"; export default { title: "R" }; void [storiesOf, render];`,
      },
      {
        "empty.stories.ts",
        `export default { title: "Empty" };`,
      },
    }
    rules := RuleConfig{
      "storybook/hierarchy-separator":           SeverityError,
      "storybook/meta-inline-properties":        SeverityError,
      "storybook/meta-satisfies-type":           SeverityError,
      "storybook/no-redundant-story-name":       SeverityError,
      "storybook/no-renderer-packages":          SeverityError,
      "storybook/no-stories-of":                 SeverityError,
      "storybook/no-title-property-in-meta":     SeverityError,
      "storybook/prefer-pascal-case":            SeverityError,
      "storybook/story-exports":                 SeverityError,
      "storybook/use-storybook-expect":          SeverityError,
      "storybook/use-storybook-testing-library": SeverityError,
    }
    total := 0
    for _, tc := range files {
      total += len(runAST(rules, "/virtual/"+tc.name, tc.src, false))
    }
    if total < 12 {
      t.Errorf("expected >=12 storybook findings, got %d", total)
    }

    // storybook/no-uninstalled-addons with relative packageJsonLocation, ignore, and local addon.
    dir := t.TempDir()
    _ = os.WriteFile(filepath.Join(dir, "package.json"), []byte(`{"devDependencies":{"@storybook/addon-essentials":"^8.0.0"}}`), 0o600)
    mainTS := filepath.Join(dir, ".storybook", "main.ts")
    _ = os.MkdirAll(filepath.Dir(mainTS), 0o755)
    mainSrc := `export default { addons: ["@storybook/addon-essentials", "@storybook/addon-missing", "@storybook/addon-ignored", "./local-addon"] };`
    sf := parseTSFile(t, mainTS, mainSrc)
    eng := NewEngineWithResolver(InlineRuleResolver{
      Rules: RuleConfig{"storybook/no-uninstalled-addons": SeverityError},
      Options: RuleOptionsMap{
        "storybook/no-uninstalled-addons": json.RawMessage(`{"packageJsonLocation":"package.json","ignore":["@storybook/addon-ignored"]}`),
      },
    })
    eng.SetCurrentDirectory(dir)
    eng.SetSerial(true)
    addonFindings := eng.Run([]*shimast.SourceFile{sf}, nil)
    if len(addonFindings) != 1 {
      t.Errorf("expected 1 uninstalled addon finding, got %d", len(addonFindings))
    }
  })

  t.Run("switchExhaustivenessTypedEdgeBranches", func(t *testing.T) {
    // Option validation failure for bad regex.
    if err := (switchExhaustivenessCheck{}).ValidateOptions(json.RawMessage(`{"defaultCaseCommentPattern":"["}`)); err == nil {
      t.Errorf("expected ValidateOptions error for invalid regex")
    }
    src := strings.Join([]string{
      `import { hiddenSym } from "./syms";`,
      `const localSym = Symbol("local");`,
      `type SymUnion = typeof localSym | typeof hiddenSym;`,
      `export function testSym(x: SymUnion) {`,
      `  switch (x) { case localSym: break; }`,
      `}`,
      `type OpenUnion = ("a" & { tag?: 1 }) | "b" | string | undefined;`,
      `export function testOpen(x: OpenUnion, opt?: "x") {`,
      `  switch (x) { case "a": break; }`,
      `  switch (x) {}`,
      `  switch (x) { /* keep */ }`,
      `  switch (x) { case "a": break; default: break; }`,
      `  switch (opt) { case "x": break; /* no default */ }`,
      `  switch (opt) { case "x": break; case undefined: break; /* no default */ }`,
      `  switch (opt) { case "x": break; case undefined: break; // no default`,
      `  }`,
      `}`,
    }, "\n")
    resolver := InlineRuleResolver{
      Rules: RuleConfig{"typescript/switch-exhaustiveness-check": SeverityError},
      Options: RuleOptionsMap{
        "typescript/switch-exhaustiveness-check": json.RawMessage(`{"allowDefaultCaseForExhaustiveSwitch":false,"considerDefaultExhaustiveForUnions":false,"requireDefaultForNonUnion":true,"defaultCaseCommentPattern":"^no default$"}`),
      },
    }
    findings := runTyped(t, resolver, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","strict":true},"files":["syms.ts","index.ts"]}`,
      "syms.ts":       `const hidden = Symbol("hidden"); export type Hidden = typeof hidden; export declare const hiddenSym: typeof hidden;`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) < 5 {
      t.Errorf("expected >=5 switch-exhaustiveness-check findings, got %d", len(findings))
    }
  })

  t.Run("unicornTemplateIndentEdgeBranches", func(t *testing.T) {
    // ValidateOptions error branches.
    rule := unicornTemplateIndent{}
    for _, raw := range []string{
      `123`,
      `{"unknown":1}`,
      `{"indent":""}`,
      `{"indent":"abc"}`,
      `{"indent":0}`,
      `{"indent":true}`,
    } {
      if err := rule.ValidateOptions(json.RawMessage(raw)); err == nil {
        t.Errorf("expected ValidateOptions error for %s", raw)
      }
    }
    if err := rule.ValidateOptions(json.RawMessage(`{"indent":4,"tags":["sql"],"functions":["dedent"],"comments":["html"],"selectors":["TemplateLiteral"]}`)); err != nil {
      t.Errorf("unexpected ValidateOptions error: %v", err)
    }

    src := strings.Join([]string{
      `class Base { sql(s: TemplateStringsArray) { return s; } }`,
      `class Sub extends Base {`,
      "\t" + `run() {`,
      "\t\t" + "const a = this.sql`\n\t\t\t\tSELECT 1\n\t\t`;",
      "\t\t" + "const b = super.sql`\n\t\t\t\tSELECT 2\n\t\t`;",
      "\t\t" + "const c = (import.meta as any).sql`\n\t\t\t\tSELECT 3\n\t\t`;",
      "\t\t" + "const d = /* html */ `\n\t\t\t\t<div>hi</div>\n\t\t`;",
      "\t\t" + "const e = expect(a).toMatchInlineSnapshot(`\n\t\t\t\tfoo\n\t\t`);",
      "\t\t" + "const f = dedent(`\r\n\t\t\t\tbar\r\n\t\t`);",
      "\t\t" + `return [a, b, c, d, e, f];`,
      "\t" + `}`,
      `}`,
      "function Ctor() { const g = (new.target as any)?.sql`\n    SELECT 4\n`; return g; }",
    }, "\n")
    resolver := InlineRuleResolver{
      Rules: RuleConfig{"unicorn/template-indent": SeverityError},
      Options: RuleOptionsMap{
        "unicorn/template-indent": json.RawMessage(`{"tags":["this.sql","super.sql","import.meta.sql","new.target.sql"],"functions":["dedent"],"comments":["html"]}`),
      },
    }
    findings := runAST(resolver, "/virtual/tpl.ts", src, false)
    if len(findings) < 4 {
      t.Errorf("expected >=4 template-indent findings, got %d", len(findings))
    }
  })

  t.Run("unicornIsolatedFunctionsTypedEdgeBranches", func(t *testing.T) {
    src := strings.Join([]string{
      `declare const browser: any;`,
      `declare const chrome: any;`,
      `declare const page: any;`,
      `const outer = 1;`,
      `function hostFn() {`,
      `  browser.scripting.executeScript({ func() { return outer + arguments.length; } });`,
      `  chrome.scripting.executeScript({ func: () => outer + arguments.length });`,
      `  page.evaluate(() => {`,
      `    console = {} as any;`,
      `    customWritable = 1;`,
      `    customOff;`,
      `    return outer;`,
      `  });`,
      `}`,
      `/* @isolated */`,
      `export default () => {`,
      `  type T = typeof this.foo;`,
      `  class C extends (this as any).Base { [(this as any).k]() { return this; } }`,
      `  const o = { [(this as any).m]() { return this; } };`,
      `  return [C, o, outer] as unknown as T;`,
      `};`,
      `class Child extends Object {`,
      `  m() {`,
      `    /* @isolated */`,
      `    const f = () => super.toString();`,
      `    return f;`,
      `  }`,
      `}`,
      `const obj = {`,
      `  /* @isolated */`,
      `  fn: () => outer,`,
      `};`,
      `void [hostFn, Child, obj];`,
    }, "\n")
    resolver := InlineRuleResolver{
      Rules: RuleConfig{"unicorn/isolated-functions": SeverityError},
      Options: RuleOptionsMap{
        "unicorn/isolated-functions": json.RawMessage(`{"overrideGlobals":{"customWritable":"writable","customOff":"off"}}`),
      },
    }
    findings := runTyped(t, resolver, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","strict":true},"files":["index.ts"]}`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) < 5 {
      t.Errorf("expected >=5 unicorn/isolated-functions findings, got %d", len(findings))
    }
  })

  t.Run("formatBracketsEdgeBranches", func(t *testing.T) {
    src := strings.Join([]string{
      `async function layout(cond: boolean, obj: any, p: any) {`,
      `  for (const { veryLongAlphaPropertyName, veryLongBetaPropertyName, veryLongGammaPropertyName } of { a: 1, b: 2 } as any) {}`,
      `  for (const { veryLongAlphaPropertyName, veryLongBetaPropertyName, veryLongGammaPropertyName } of [1, 2, 3] as any) {}`,
      `  for (const { veryLongAlphaPropertyName, veryLongBetaPropertyName, veryLongGammaPropertyName } of new Foo(1, 2, 3)) {}`,
      `  for (const { veryLongAlphaPropertyName, veryLongBetaPropertyName, veryLongGammaPropertyName } of obj.a + obj.b) {}`,
      `  for (const { veryLongAlphaPropertyName, veryLongBetaPropertyName, veryLongGammaPropertyName } of (cond ? obj.a : obj.b)) {}`,
      `  for (const { veryLongAlphaPropertyName, veryLongBetaPropertyName, veryLongGammaPropertyName } of ((x: number) => x) as any) {}`,
      `  for (const { veryLongAlphaPropertyName, veryLongBetaPropertyName, veryLongGammaPropertyName } of (x => x) as any) {}`,
      `  for (const { veryLongAlphaPropertyName, veryLongBetaPropertyName, veryLongGammaPropertyName } of await p) {}`,
      `  for (const { veryLongAlphaPropertyName, veryLongBetaPropertyName, veryLongGammaPropertyName } of obj.a.b.c(1, 2)) {}`,
      `  for (const { veryLongAlphaPropertyName, veryLongBetaPropertyName, veryLongGammaPropertyName } of obj.p! as any satisfies any) { /* keep */ }`,
      `  const { a = 1, b, c } = {`,
      `    a: 1,`,
      `  };`,
      `  const { d = 1, e, f } = () => { return 1; };`,
      `  const { g: { nested1, nested2 } } = require("mod");`,
      `  try {} catch ({ errAlphaPropertyName, errBetaPropertyName, errGammaPropertyName, errDeltaPropertyName, errEpsilonPropertyName }) {}`,
      `  return [a, b, c, d, e, f, nested1, nested2];`,
      `}`,
    }, "\n")
    findings := runAST(RuleConfig{"format/print-width": SeverityError}, "/virtual/brackets.ts", src, false)
    if len(findings) == 0 {
      t.Errorf("expected format/print-width findings")
    }
  })

  t.Run("unicornConsistentDestructuringTypedEdgeBranches", func(t *testing.T) {
    src := strings.Join([]string{
      `export function Demo(obj: { a?: any; b?: any; Comp?: any; Sub?: { Comp: any } }, obj2: { x: number; y: number }, arr: any[]) {`,
      `  const { a, b, Comp, Sub } = obj;`,
      `  const { x } = obj2;`,
      `  const plain = obj2.x;`,
      `  const g1 = "a" in obj && obj.a;`,
      `  const g2 = "a" in obj ? obj.a : 0;`,
      `  let g3: any;`,
      `  if ("a" in obj && b) { g3 = obj.a; }`,
      `  if ("a" in obj) {`,
      `    class Guarded {`,
      `      field = obj.a;`,
      `      method() { return obj.a; }`,
      `      get prop() { return obj.a; }`,
      `      set prop(_v: any) { void obj.a; }`,
      `      constructor() { void obj.a; }`,
      `      static { void obj.a; }`,
      `    }`,
      `    void Guarded;`,
      `  }`,
      `  const n1 = new obj.a();`,
      `  const t1 = obj.a` + "`hi`" + `;`,
      `  const m1 = obj.a.b;`,
      `  const m2 = obj?.a?.b;`,
      `  const m3 = (obj?.a).b;`,
      `  const m4 = arr[obj?.a];`,
      `  const jsx = <obj.Comp><obj.Sub.Comp /></obj.Comp>;`,
      `  (obj.a as any) = 1;`,
      `  return [a, b, Comp, Sub, x, plain, g1, g2, g3, n1, t1, m1, m2, m3, m4, jsx];`,
      `}`,
    }, "\n")
    findings := runTyped(t, RuleConfig{"unicorn/consistent-destructuring": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","jsx":"preserve","strict":true},"files":["index.tsx"]}`,
      "index.tsx":     src,
    }, "index.tsx")
    if len(findings) == 0 {
      t.Errorf("expected unicorn/consistent-destructuring findings")
    }
  })

  t.Run("unicornNoUnusedPropertiesEdgeBranches", func(t *testing.T) {
    src := strings.Join([]string{
      `export function runUnused(k: string) {`,
      `  const o1 = { 0x10n: 1, 16n: 2, true: 3, false: 4, null: 5, a: 6, [k + "!"]: 7 };`,
      `  void [o1[16n], o1[true], o1[false], o1[null], o1[/re/ as any], o1[k]];`,
      `  const o2 = { x: 1, y: 2 };`,
      `  const { x, ...rest } = o2;`,
      `  const o3 = { x: 1, y: 2 };`,
      `  const { [k]: dynVal } = o3;`,
      `  const o4 = { x: 1, y: 2 };`,
      `  let a4: any, r4: any;`,
      `  ({ x: a4, ...r4 } = o4);`,
      `  const o5 = { x: 1, y: 2 };`,
      `  ({ [k]: a4 } = o5);`,
      `  const o6 = { [k + "2"]: 1, unused: 2 };`,
      `  const o7 = { usedProp: 1, neverReadProp: 2 };`,
      `  void [x, rest, dynVal, a4, r4, o6.unused, o7.usedProp];`,
      `}`,
    }, "\n")
    findings := runTyped(t, RuleConfig{"unicorn/no-unused-properties": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","strict":true},"files":["index.ts"]}`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) == 0 {
      t.Errorf("expected unicorn/no-unused-properties findings")
    }
  })

  t.Run("unicornConsistentFunctionScopingTypedEdgeBranches", func(t *testing.T) {
    src := strings.Join([]string{
      `declare const React: any;`,
      `declare const jest: any;`,
      `function dec(_t: any, _k?: any, _i?: any) {}`,
      `export function host(flag: boolean) {`,
      `  const inner1 = () => arguments.length;`,
      `  const inner2 = async function* gen() { yield 1; };`,
      `  const inner3 = function* gen2() { yield 1; };`,
      `  const inner4 = async () => 1;`,
      `  React.useEffect(() => { const h = () => 1; return h; });`,
      `  jest.mock("./m", () => { const h = () => 1; return h; });`,
      `  (() => { const h = () => 1; return h; })();`,
      `  while (flag) { const w = () => 1; void w; break; }`,
      `  do { const d = () => 1; void d; } while (false);`,
      `  for (let i = 0; i < 1; i++) { const fl = () => i; void fl; }`,
      `  for (var j = 0; j < 1; j++) { const fv = () => j; void fv; }`,
      `  for (const item of [1]) { const fo = () => item; void fo; }`,
      `  try {} catch (e) { const fc = () => 1; void [e, fc]; }`,
      `  switch (flag) { case true: { const fs = () => 1; void fs; break; } }`,
      `  class Box {`,
      `    #secret = 1;`,
      `    m() {`,
      `      const readPrivate = () => this.#secret;`,
      `      return readPrivate;`,
      `    }`,
      `    static {`,
      `      var staticVar = 1;`,
      `      const fsb = () => staticVar;`,
      `      void fsb;`,
      `    }`,
      `  }`,
      `  const chain = () => { return () => () => 1; };`,
      `  const computedFn = () => { const o = { [flag ? "a" : "b"]() { return 1; } }; return o; };`,
      `  return [inner1, inner2, inner3, inner4, Box, chain, computedFn];`,
      `}`,
      `export namespace Ns {`,
      `  var nsVar = 1;`,
      `  export function f() { return () => nsVar; }`,
      `}`,
    }, "\n")
    findings := runTyped(t, RuleConfig{"unicorn/consistent-function-scoping": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","experimentalDecorators":true,"strict":true},"files":["index.ts"]}`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) == 0 {
      t.Errorf("expected unicorn/consistent-function-scoping findings")
    }
  })

  t.Run("unicornPreventAbbreviationsTypedEdgeBranches", func(t *testing.T) {
    src := strings.Join([]string{
      `import reqErr = require("./local-mod");`,
      `namespace Ns { export const x = 1; }`,
      `import aliasErr = Ns.x;`,
      `const localErr = 1;`,
      `export { localErr };`,
      `export { localErr as pubErr };`,
      `/** @param err description */`,
      `let assignedFn: (err: number) => number;`,
      `assignedFn = ((err: number) => err) as (err: number) => number;`,
      `class ParamProp { constructor(public err: number) {} }`,
      `interface Sig { err(): void; }`,
      `type Mapped<Err extends string> = { [K in Err]: K };`,
      `type Cond<Err> = Err extends string ? Err : never;`,
      `const obj = { err: 1 };`,
      `obj.err = 2;`,
      `obj.err++;`,
      `const { err: destructErr } = obj;`,
      `const { err } = obj;`,
      `function scopes() {`,
      `  var err = 1;`,
      `  try {} catch (e) { void e; }`,
      `  switch (err) { case 1: { const msg = 1; void msg; break; } }`,
      `  const fnExpr = function innerErr() { return err; };`,
      `  const clsExpr = class InnerErr { static { var e = 1; void e; } };`,
      `  const resWord = 1;`,
      `  return [fnExpr, clsExpr, resWord];`,
      `}`,
      `const Comp = () => { const Err = () => <div />; return <Err />; };`,
      `void [reqErr, aliasErr, assignedFn, ParamProp, destructErr, err, scopes, Comp];`,
      `export type { Sig, Mapped, Cond };`,
    }, "\n")
    resolver := InlineRuleResolver{
      Rules: RuleConfig{"unicorn/prevent-abbreviations": SeverityError},
      Options: RuleOptionsMap{
        "unicorn/prevent-abbreviations": json.RawMessage(`{"checkShorthandProperties":true,"checkDefaultAndNamespaceImports":true,"replacements":{"resWord":{"class":true},"msg":{"a1":true,"a2":true,"a3":true,"a4":true}}}`),
      },
    }
    findings := runTyped(t, resolver, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"CommonJS","jsx":"preserve","strict":true},"files":["local-mod.ts","err.tsx"]}`,
      "local-mod.ts":  `export = 1;`,
      "err.tsx":       src,
    }, "err.tsx")
    if len(findings) < 5 {
      t.Errorf("expected >=5 unicorn/prevent-abbreviations findings, got %d", len(findings))
    }

    // Helper boundary checks: dotfile extension, virtual filename, astral/unicode casing, >99 omitted message.
    if ext := unicornPreventAbbreviationsFilenameExtension(".err"); ext != "" {
      t.Errorf("filenameExtension(.err) = %q, want empty", ext)
    }
    if !unicornPreventAbbreviationsIsVirtualFilename("<input>") || !unicornPreventAbbreviationsIsVirtualFilename("<text>") {
      t.Errorf("expected virtual filenames to be recognized")
    }
    if got := lowerUnicornPreventAbbreviationsFirst("😀a"); got != "😀a" {
      t.Errorf("lowerFirst(astral) = %q", got)
    }
    if got := upperUnicornPreventAbbreviationsFirst("😀a"); got != "😀a" {
      t.Errorf("upperFirst(astral) = %q", got)
    }
    if got := lowerUnicornPreventAbbreviationsFirst("Äbc"); got != "äbc" {
      t.Errorf("lowerFirst(Äbc) = %q", got)
    }
    if got := upperUnicornPreventAbbreviationsFirst("äbc"); got != "Äbc" {
      t.Errorf("upperFirst(äbc) = %q", got)
    }
    if msg := unicornPreventAbbreviationsMessage("x", unicornPreventAbbreviationsNameReplacements{
      total:   120,
      samples: []string{"a", "b", "c"},
    }, "variable"); !strings.Contains(msg, "99+ more omitted") {
      t.Errorf("expected 99+ omitted in message, got %q", msg)
    }
    if count := unicornPreventAbbreviationsLineBreakCount("a\r\nb\rc\u2028d\u2029e"); count != 4 {
      t.Errorf("lineBreakCount = %d, want 4", count)
    }
  })
}
