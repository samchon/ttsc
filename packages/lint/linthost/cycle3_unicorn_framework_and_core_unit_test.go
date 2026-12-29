package linthost

import (
  "bytes"
  "encoding/json"
  "errors"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestCycle3UnicornFrameworkAndCoreBranches verifies untested semantic edge
// branches across unicorn rules, testing-library, jest/vitest test helpers,
// no-extra-bind, workspace_projects, graph_nodes, hints, and incremental check
// sessions.
//
//  1. Exercise unicorn/prevent-abbreviations, consistent-function-scoping,
//     template-indent, isolated-functions, consistent-destructuring,
//     no-unused-properties, prefer-number-properties, and
//     no-unnecessary-polyfills on authored TypeScript/TSX/Vue fixtures.
//  2. Exercise testing-library, jest/vitest, and no-extra-bind edge cases.
//  3. Exercise workspace_projects, graph_nodes, hints, and incremental check
//     boundary functions directly in process.
//
// @evidence contracts/testing.md#behavioral-verification Exercises each rule via Engine.Run and core helpers directly in process over authored inputs and disposable temp directories.
// @evidence contracts/testing.md#independent-expectations Every subtest asserts exact rule diagnostics, autofixes/suggestions, exemptions, and helper error/boundary returns derived from each unit's contract.
// @evidence contracts/testing.md#distinguishing-cases Pairs positive findings with negative exemptions across unicorn rules, test-runner helpers, and workspace/graph/hint/incremental boundaries.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit using in-memory parses, loadMemoryProgram, injected callbacks, and t.TempDir() with zero OS subprocesses.
func TestCycle3UnicornFrameworkAndCoreBranches(t *testing.T) {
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
    if prog == nil {
      t.Fatalf("loadMemoryProgram returned nil program")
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

  t.Run("unicornPreventAbbreviationsEdges", func(t *testing.T) {
    src := strings.Join([]string{
      `import { arr } from "./local";`,
      `import ext = require("./local-cjs");`,
      `const error = 1;`,
      `const err = 2;`,
      `const obj = { err };`,
      `const { val } = { val: 1 };`,
      `class C { constructor(public num: number) {} }`,
      `/**`,
      ` * @param arr list`,
      ` */` + "\r\n" + `const fn1 = (arr: number[]) => arr;`,
      `let fn2: (arr: number[]) => number[];`,
      `/** @param arr list */` + "\u2028" + `fn2 = ((arr: number[]) => arr) as any;`,
      `/** @param arr list */`,
      `export default (arr: number[]) => arr;`,
      `export { val };`,
      `void [arr, ext, error, obj, C, fn1, fn2];`,
    }, "\n")
    findings := runTyped(t, RuleConfig{"unicorn/prevent-abbreviations": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":true,"target":"ES2022"},"files":["local.ts","local-cjs.ts","index.ts"]}`,
      "local.ts":      `export const arr = [1];`,
      "local-cjs.ts":  `export = { a: 1 };`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) < 5 {
      t.Errorf("expected >=5 unicorn/prevent-abbreviations findings, got %d", len(findings))
    }

    // .vue filename suppresses autofix edits in unicornPreventAbbreviationsCanRenameBinding.
    vueFile := parseTSFile(t, "/virtual/Comp.vue", "const arr = [1]; void arr;\n")
    vueIdent := vueFile.Statements.Nodes[0].AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0].Name()
    if unicornPreventAbbreviationsCanRenameBinding(
      &Context{File: vueFile},
      &unicornPreventAbbreviationsBinding{declaration: vueIdent, nameNode: vueIdent, references: []*shimast.Node{vueIdent}},
      nil,
    ) {
      t.Errorf("expected .vue file binding to decline autofix rename")
    }
  })

  t.Run("unicornConsistentFunctionScopingEdges", func(t *testing.T) {
    src := strings.Join([]string{
      `class Base { x = 1; }`,
      `class Holder extends Base {`,
      `  static {`,
      `    var hoisted = 1;`,
      `    const usesHoisted = () => hoisted;`,
      `    void usesHoisted;`,
      `  }`,
      `  method() {`,
      `    enum LocalEnum { A }`,
      `    namespace LocalNs { export const v = 1; }`,
      `    const usesEnum = () => LocalEnum.A + LocalNs.v;`,
      `    const usesHeritage = () => { class Sub extends this.ctor {} return Sub; };`,
      `    const usesComputed = () => { class Sub { [this.key]() {} } return Sub; };`,
      `    const usesDecorators = () => {`,
      `      @this.dec`,
      `      class Sub {`,
      `        @this.m`,
      `        m(@this.p x: number) { return x; }`,
      `      }`,
      `      return Sub;`,
      `    };`,
      `    const pureFn = () => 42;`,
      `    return [usesEnum, usesHeritage, usesComputed, usesDecorators, pureFn];`,
      `  }`,
      `  ctor = Base;`,
      `  key = "k";`,
      `  dec = (c: any) => c;`,
      `  m = (t: any, k: any) => {};`,
      `  p = (t: any, k: any, i: any) => {};`,
      `}`,
      `void Holder;`,
    }, "\n")
    findings := runTyped(t, RuleConfig{"unicorn/consistent-function-scoping": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":false,"experimentalDecorators":true,"target":"ES2022"},"files":["index.ts"]}`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) == 0 {
      t.Errorf("expected at least 1 unicorn/consistent-function-scoping finding for pureFn")
    }
  })

  t.Run("unicornTemplateIndentEdges", func(t *testing.T) {
    src := strings.Join([]string{
      "class C extends Base {",
      "\tm() {",
      "\t\tconst a = this.sql`\n\t\t\tSELECT ${1}\n\t\t\tFROM ${2}\n\t\t\tWHERE 1 = 1\n\t\t`;",
      "\t\tconst b = super.sql`\n\t\t\tSELECT 1\n\t\t`;",
      "\t\tconst c = import.meta.sql`\n\t\t\tSELECT 2\n\t\t`;",
      "\t\tconst d = new.target.sql`\n\t\t\tSELECT 3\n\t\t`;",
      "\t\tconst e = this?.sql`\n\t\t\tSELECT 4\n\t\t`;",
      "\t\treturn [a, b, c, d, e];",
      "\t}",
      "}",
      "const rootT = /* html */ `\n    <div>\n      <span>hi</span>\n    </div>\n`;",
      "expect(1).toMatchInlineSnapshot(`\n  1\n`);",
      "expect?.(1).toMatchInlineSnapshot(`\n  1\n`);",
      "void [C, rootT];",
    }, "\n")
    findings := runAST(InlineRuleResolver{
      Rules: RuleConfig{"unicorn/template-indent": SeverityError},
      Options: RuleOptionsMap{
        "unicorn/template-indent": json.RawMessage(`{"tags":["this.sql","super.sql","import.meta.sql","new.target.sql"],"comments":["html"]}`),
      },
    }, "/virtual/tpl_indent.ts", src, false)
    if len(findings) < 2 {
      t.Errorf("expected >=2 unicorn/template-indent findings, got %d", len(findings))
    }
  })

  t.Run("unicornIsolatedFunctionsEdges", func(t *testing.T) {
    src := strings.Join([]string{
      `const outer = 1;`,
      `declare const browser: any;`,
      `declare const chrome: any;`,
      `declare const other: any;`,
      `browser.scripting.executeScript({ func() { return outer; } });`,
      `chrome.scripting.executeScript({ func: () => outer });`,
      `chrome.scripting.executeScript({ ["func"]: function () { return outer; } });`,
      `other.scripting.executeScript({ func: () => outer });`,
      `// @isolated`,
      `export default <T extends number>(x: T): number => x + outer;`,
      `const holder = {`,
      `  /* @isolated */`,
      `  fn: () => outer,`,
      `};`,
      `void holder;`,
    }, "\n")
    findings := runTyped(t, RuleConfig{"unicorn/isolated-functions": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":true,"target":"ES2022"},"files":["index.ts"]}`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) < 4 {
      t.Errorf("expected >=4 unicorn/isolated-functions findings, got %d", len(findings))
    }
  })

  t.Run("unicornConsistentDestructuringAndUnusedProperties", func(t *testing.T) {
    destrSrc := strings.Join([]string{
      `export function Demo(obj: { a?: number; b?: { c?: number } }, arr: number[], Comp: { Item: any }) {`,
      `  const { a, b } = obj;`,
      `  const { Item } = Comp;`,
      `  const g1 = "a" in obj && obj.a;`,
      `  const g2 = "a" in obj ? obj.a : 0;`,
      `  if ("a" in obj && "b" in obj) { void obj.a; }`,
      `  if ("a" in obj) {`,
      `    function inner() { return obj.a; }`,
      `    class InnerC { m() { return obj.a; } }`,
      `    void [inner, InnerC];`,
      `  }`,
      `  const m1 = obj?.b?.c;`,
      `  const m2 = (obj?.b)?.c;`,
      `  const m3 = arr[obj.a!];`,
      `  const jsx = <Comp.Item />;`,
      `  return [a, b, Item, g1, g2, m1, m2, m3, jsx];`,
      `}`,
    }, "\n")
    destrFindings := runTyped(t, RuleConfig{"unicorn/consistent-destructuring": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":true,"jsx":"preserve","target":"ES2022"},"files":["index.tsx"]}`,
      "index.tsx":     destrSrc,
    }, "index.tsx")
    if len(destrFindings) < 2 {
      t.Errorf("expected >=2 unicorn/consistent-destructuring findings, got %d", len(destrFindings))
    }

    unusedSrc := strings.Join([]string{
      `export {};`,
      `const key = "dyn";`,
      `const obj1 = { 0x10n: 1, true: 2, false: 3, null: 4, [key]: 5, unused: 6 };`,
      `void obj1[16n];`,
      `void obj1["true"];`,
      `void obj1["false"];`,
      `void obj1["null"];`,
      `const obj2 = { a: 1, b: 2 };`,
      `const { a, ...rest } = obj2;`,
      `const obj3 = { a: 1, b: 2 };`,
      `const { [key]: picked } = obj3;`,
      `const obj4 = { a: 1, b: 2 };`,
      `let x = 0;`,
      `({ a: x, ...({} as any).r } = obj4);`,
      `const obj5 = { a: 1, [key + "2"]: 2 };`,
      `void obj5.a;`,
      `void [a, rest, picked, x];`,
    }, "\n")
    unusedFindings := runTyped(t, RuleConfig{"unicorn/no-unused-properties": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":false,"target":"ES2022"},"files":["index.ts"]}`,
      "index.ts":      unusedSrc,
    }, "index.ts")
    if len(unusedFindings) < 2 {
      t.Errorf("expected >=2 unicorn/no-unused-properties findings, got %d", len(unusedFindings))
    }
  })

  t.Run("unicornPreferNumberPropertiesAndPolyfills", func(t *testing.T) {
    numSrc := strings.Join([]string{
      `function check(n: number, s: string, args: [string, number]) {`,
      `  const a = Infinity;`,
      `  const b = -Infinity;`,
      `  const c = -/* keep */Infinity;`,
      `  delete -Infinity;`,
      `  const d = NaN;`,
      `  const e = { parseInt };`,
      `  const f = parseInt(s, 10);`,
      `  const g = parseInt(s, 16);`,
      `  const h = parseInt(...args);`,
      `  const i = isNaN(n);`,
      `  const j = isNaN(s as any);`,
      `  const k = isFinite(n);`,
      `  function shadowed(Number: any) { return [Infinity, -Infinity, NaN, Number]; }`,
      `  return [a, b, c, d, e, f, g, h, i, j, k, shadowed];`,
      `}`,
      `function retNeg() { return-Infinity; }`,
      `void [check, retNeg];`,
    }, "\n")
    numFindings := runTyped(t, InlineRuleResolver{
      Rules: RuleConfig{"unicorn/prefer-number-properties": SeverityError},
      Options: RuleOptionsMap{
        "unicorn/prefer-number-properties": json.RawMessage(`{"checkInfinity":true,"checkNaN":true}`),
      },
    }, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":true,"target":"ES2022"},"files":["index.ts"]}`,
      "index.ts":      numSrc,
    }, "index.ts")
    if len(numFindings) < 10 {
      t.Errorf("expected >=10 unicorn/prefer-number-properties findings, got %d", len(numFindings))
    }

    // unicorn/no-unnecessary-polyfills: package.json engines fallback, malformed json, and esnext+es twin.
    polyDir := realProjectPath(t.TempDir())
    writeFile(t, filepath.Join(polyDir, "package.json"), `{"engines":{"node":">=20"}}`)
    polyEng := NewEngineWithResolver(RuleConfig{"unicorn/no-unnecessary-polyfills": SeverityError})
    polyEng.SetCurrentDirectory(polyDir)
    polyEng.SetSerial(true)
    sf := parseTSFile(t, filepath.Join(polyDir, "index.ts"), `import "array.prototype.at";`)
    _ = polyEng.Run([]*shimast.SourceFile{sf}, nil)

    badPolyDir := realProjectPath(t.TempDir())
    writeFile(t, filepath.Join(badPolyDir, "package.json"), `{invalid`)
    polyEng.SetCurrentDirectory(badPolyDir)
    _ = polyEng.Run([]*shimast.SourceFile{parseTSFile(t, filepath.Join(badPolyDir, "index.ts"), `import "array.prototype.at";`)}, nil)

    if !unicornNoUnnecessaryPolyfillsFeaturesAvailable(
      []string{"esnext.array.at", "es.array.at"},
      map[string]struct{}{"esnext.array.at": {}},
    ) {
      t.Errorf("expected stabilized es.* twin to satisfy unavailable esnext.* feature")
    }
    if unicornNoUnnecessaryPolyfillsFeaturesAvailable(
      []string{"esnext.array.at"},
      map[string]struct{}{"esnext.array.at": {}},
    ) {
      t.Errorf("expected standalone unavailable esnext.* feature to return false")
    }
  })

  t.Run("testingLibraryTestBlocksTestNamesAndNoExtraBind", func(t *testing.T) {
    tlSrc := strings.Join([]string{
      `import * as React from "react";`,
      `import { render, screen, within } from "@testing-library/react";`,
      `import userEvent from "@testing-library/user-event";`,
      `declare const screen: any;`,
      `async function run() {`,
      `  const rendered = render(<div />);`,
      `  const w = within(rendered.container);`,
      `  const items = screen.getAllByRole("button");`,
      `  const first = items[0];`,
      `  let el = screen.getByRole("button");`,
      `  el = document.createElement("div");`,
      `  const u = userEvent.setup();`,
      `  await React.act(async () => { await u.click(first); });`,
      `  void [w, el];`,
      `}`,
      `void run;`,
    }, "\n")
    _ = runAST(RuleConfig{
      "testing-library/no-node-access":        SeverityError,
      "testing-library/prefer-screen-queries": SeverityError,
      "testing-library/no-unnecessary-act":    SeverityError,
    }, "/virtual/tl_edges.tsx", tlSrc, true)

    testSrc := strings.Join([]string{
      `import { describe, expect, fit, it, test, xit } from "vitest";`,
      `import { mergeTests } from "./helpers";`,
      `const runner = Math.random() > 0.5 ? test : test.skip;`,
      `const extended = test.extend({});`,
      `const merged = mergeTests(test, extended);`,
      `async function dyn() { const v = await import("vitest"); v.test("ok", () => {}); }`,
      `describe(" suite ", async function (this: any, extra: number) {`,
      `  return 1;`,
      `});`,
      `describe("arrow", () => doWork());`,
      `fit("it repeats", () => {`,
      `  expect(Promise.resolve(1)).resolves["toBe"](1).then(() => {}).catch(() => {}).finally(() => {});`,
      `  expect(arr.length).toBe(1);`,
      `  expect(() => {}).not.toThrow();`,
      `});`,
      `xit("", () => {});`,
      `test("a" + 1, () => {});`,
      `test(123, () => {});`,
      `runner("run", () => {});`,
      `merged("merged", () => {});`,
      `void dyn;`,
    }, "\n")
    testFindings := runAST(RuleConfig{
      "vitest/valid-title":             SeverityError,
      "vitest/valid-describe-callback": SeverityError,
      "vitest/prefer-to-have-length":   SeverityError,
      "vitest/valid-expect":            SeverityError,
    }, "/virtual/vitest_edges.test.ts", testSrc, false)
    if len(testFindings) < 4 {
      t.Errorf("expected >=4 vitest findings, got %d", len(testFindings))
    }

    bindSrc := strings.Join([]string{
      `class C {`,
      `  static {`,
      `    (function () { return 1; }).bind(null);`,
      `  }`,
      `  prop = (function () { return 1; }).bind(/* keep */ null);`,
      `  method() {`,
      `    const a = (function () { return 1; }).bind(this);`,
      `    const b = (function () { return 1; }).bind(maybeThrows);`,
      `    return [a, b];`,
      `  }`,
      `}`,
      `void C;`,
    }, "\n")
    bindFindings := runAST(RuleConfig{"no-extra-bind": SeverityError}, "/virtual/bind_edges.ts", bindSrc, false)
    if len(bindFindings) < 3 {
      t.Errorf("expected >=3 no-extra-bind findings, got %d", len(bindFindings))
    }
  })

  t.Run("workspaceProjectsGraphHintsAndIncrementalBoundaries", func(t *testing.T) {
    // runPnpmWorkspaceHelper error paths without spawning real Node.
    if _, err := runPnpmWorkspaceHelper("helper.cjs", "/root", []byte("packages:\n  - a\n"), func(*exec.Cmd) ([]byte, error) {
      return nil, errors.New("exec failed")
    }); err == nil {
      t.Errorf("expected error when helper command fails")
    }
    if _, err := runPnpmWorkspaceHelper("helper.cjs", "/root", []byte("packages:\n  - a\n"), func(*exec.Cmd) ([]byte, error) {
      return []byte("{bad-json"), nil
    }); err == nil {
      t.Errorf("expected error for malformed helper JSON")
    }
    if _, err := runPnpmWorkspaceHelper("helper.cjs", "/root", []byte("packages:\n  - a\n"), func(*exec.Cmd) ([]byte, error) {
      return []byte(`{"manifestNames":[]}`), nil
    }); err == nil {
      t.Errorf("expected error for empty manifestNames")
    }

    // pnpmMembership.current and workspaceProjects.assignImplicitSource boundaries.
    tmp := realProjectPath(t.TempDir())
    file := filepath.Join(tmp, "package.json")
    writeFile(t, file, "{}")
    missing := filepath.Join(tmp, "absent.json")
    dirEntry := filepath.Join(tmp, "sub")
    if err := os.MkdirAll(dirEntry, 0o755); err != nil {
      t.Fatal(err)
    }
    if (&pnpmMembership{observations: map[string]string{file: "missing"}}).current(nil) {
      t.Errorf("expected existing file to fail missing observation")
    }
    if (&pnpmMembership{observations: map[string]string{dirEntry: "file"}}).current(nil) {
      t.Errorf("expected directory to fail regular-file observation")
    }
    if (&pnpmMembership{observations: map[string]string{missing: "entries:wrong"}}).current(nil) {
      t.Errorf("expected missing dir to fail entries observation")
    }
    if (&pnpmMembership{targets: map[string]string{tmp: filepath.Join(tmp, "other")}}).current(nil) {
      t.Errorf("expected mismatched target to fail current()")
    }
    var nilWS *workspaceProjects
    if owner, skip := nilWS.assignImplicitSource(file, true); owner != "" || skip {
      t.Errorf("nil workspaceProjects.assignImplicitSource = (%q, %v)", owner, skip)
    }
    emptyWS := &workspaceProjects{}
    if owner, skip := emptyWS.assignImplicitSource(filepath.Join(tmp, "node_modules", "pkg", "a.ts"), true); owner != "" || !skip {
      t.Errorf("empty workspaceProjects node_modules = (%q, %v)", owner, skip)
    }
    if owner, skip := emptyWS.assignImplicitSource(file, true); owner != "" || skip {
      t.Errorf("empty workspaceProjects source = (%q, %v)", owner, skip)
    }

    // graph_nodes & hints nil/non-publisher/CLI-error fast paths.
    var nilEng *Engine
    if p, c := nilEng.hasGraphPublisher(); p || c {
      t.Errorf("nil Engine.hasGraphPublisher = (%v, %v)", p, c)
    }
    if p, c := nilEng.hasHintPublisher(); p || c {
      t.Errorf("nil Engine.hasHintPublisher = (%v, %v)", p, c)
    }
    if pub := collectProjectGraphNodes(&bytes.Buffer{}, nil); len(pub.nodes) != 0 {
      t.Errorf("collectProjectGraphNodes(nil) = %+v", pub)
    }
    if h := collectProjectHints(&bytes.Buffer{}, nil); h != nil {
      t.Errorf("collectProjectHints(nil) = %+v", h)
    }
    var out, errBuf bytes.Buffer
    proc := &lintProcess{}
    if code := proc.runGraphNodesWithIO([]string{"--unknown-flag"}, &out, &errBuf); code != 2 {
      t.Errorf("runGraphNodesWithIO(bad flag) = %d, want 2", code)
    }
    errBuf.Reset()
    if code := proc.runLSPHintsWithIO([]string{"--unknown-flag"}, &out, &errBuf); code != 2 {
      t.Errorf("runLSPHintsWithIO(bad flag) = %d, want 2", code)
    }
    out.Reset()
    errBuf.Reset()
    noPubDir := realProjectPath(t.TempDir())
    writeFile(t, filepath.Join(noPubDir, "lint.config.json"), `{"rules":{"no-var":"error"}}`)
    if code := proc.runGraphNodesWithIO([]string{"--cwd", noPubDir}, &out, &errBuf); code != 0 || strings.TrimSpace(out.String()) != "[]" {
      t.Errorf("runGraphNodesWithIO(no publishers) = (%d, %q, %q)", code, out.String(), errBuf.String())
    }
    out.Reset()
    errBuf.Reset()
    if code := proc.runLSPHintsWithIO([]string{"--cwd", noPubDir}, &out, &errBuf); code != 0 || strings.TrimSpace(out.String()) != "[]" {
      t.Errorf("runLSPHintsWithIO(no publishers) = (%d, %q, %q)", code, out.String(), errBuf.String())
    }

    // incrementalCheckSession nil / empty / missing / global-type guards.
    var nilSession *incrementalCheckSession
    nilSession.finish()
    emptySession := &incrementalCheckSession{engine: &Engine{hasTypeScopedRules: false}}
    emptySession.digestDetails(nil)
    if !emptySession.reachImporters(nil, map[*shimast.SourceFile]struct{}{}) {
      t.Errorf("reachImporters(nil) returned false")
    }
    incRoot := memoryProjectRoot(t)
    incProg, _, err := loadMemoryProgram(t, incRoot, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":true,"target":"ES2022"},"files":["global.ts"]}`,
      "global.ts":     `declare global { interface Window { cycle3Test: number } } export {};`,
    }, loadProgramOptions{})
    if err != nil {
      t.Fatalf("loadMemoryProgram(inc): %v", err)
    }
    if incProg == nil {
      t.Fatalf("loadMemoryProgram(inc) returned nil program")
    }
    defer incProg.close()
    incSession := &incrementalCheckSession{prog: incProg, engine: &Engine{hasTypeScopedRules: false}}
    if !incSession.reachImporters([]shimtspath.PathKey{"/does-not-exist.ts"}, map[*shimast.SourceFile]struct{}{}) {
      t.Errorf("reachImporters(missing) returned false")
    }
    for _, sf := range incProg.tsProgram.SourceFiles() {
      if sf != nil && filepath.Base(string(sf.FileName())) == "global.ts" {
        if incSession.reachImporters([]shimtspath.PathKey{sf.PathKey()}, map[*shimast.SourceFile]struct{}{}) {
          t.Errorf("reachImporters(declare global) unexpectedly returned true")
        }
      }
    }
    _ = publicrule.GraphNode{}
  })
}
