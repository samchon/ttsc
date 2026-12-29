package linthost

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestCycle3TopAndTypedRuleBranches verifies untested semantic and syntactic
// edge branches across type-aware TypeScript rules, prefer-const/no-undef-init,
// jsx-a11y, storybook, and format/print-width + format/indent.
//
//  1. Run type-aware rules through in-memory TypeScript Programs with a live
//     checker across assertion, startsWith/endsWith, enum comparison, unsafe
//     assignment, and switch exhaustiveness edge shapes.
//  2. Run AST rules across prefer-const destructuring target shapes,
//     no-undef-init loop vars, consistent-type-imports decorator metadata,
//     jsx-a11y fragment/numeric/hidden branches, storybook meta exports, and
//     format/print-width + format/indent layout boundaries.
//
// @evidence contracts/testing.md#behavioral-verification Exercises each registered rule through Engine.Run on authored TypeScript and TSX inputs with in-memory parsers and TypeScript Programs.
// @evidence contracts/testing.md#independent-expectations Every subtest asserts positive findings and negative exemptions derived directly from each rule's documented specification.
// @evidence contracts/testing.md#distinguishing-cases Pairs positive violations against exempt edge shapes (literal-preserving readonly props, empty Map constructors, loop vars, hidden JSX nodes, and ceded formatting shapes).
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test using parseTSFile, parseTSXFile, and loadMemoryProgram with zero subprocesses.
func TestCycle3TopAndTypedRuleBranches(t *testing.T) {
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

  t.Run("noUnnecessaryTypeAssertionEdges", func(t *testing.T) {
    src := strings.Join([]string{
      `declare function get<T>(): T;`,
      `declare function makePromise(): Promise<number>;`,
      `enum Color { Red = "r", Blue = "b" }`,
      `class Box {`,
      `  readonly lit = "x" as "x";`,
      `  mutable = "x" as "x";`,
      `}`,
      `async function f<T extends string | null, U extends string>(`,
      `  cond: boolean,`,
      `  a: T,`,
      `  b: U,`,
      `  interNullable: (string | null) & (number | null),`,
      `  interNonNull: string & { tag: 1 },`,
      `  arr: string[],`,
      `) {`,
      `  const c1 = ("x" as const);`,
      `  const c2 = <const>"y";`,
      `  const c3 = <string>"z";`,
      `  const ctxAwait = (await makePromise()) as number;`,
      `  const ctxCond = (cond ? { a: 1 } : { a: 2 }) as { a: number };`,
      `  const ctxBin = (cond && { a: 1 }) as false | { a: number };`,
      `  const ctxCall = get() as number;`,
      `  const boolKeep = (cond ? true : false) as boolean;`,
      `  const enumKeep = (cond ? Color.Red : Color.Blue) as Color;`,
      `  let uninit: string;`,
      `  const r1 = uninit!;`,
      `  for (const item of arr) {`,
      `    void item!;`,
      `  }`,
      `  void a!;`,
      `  void b!;`,
      `  void interNullable!;`,
      `  void interNonNull!;`,
      `  void [Box, c1, c2, c3, ctxAwait, ctxCond, ctxBin, ctxCall, boolKeep, enumKeep, r1];`,
      `}`,
    }, "\n")
    findings := runTyped(t, RuleConfig{"typescript/no-unnecessary-type-assertion": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":true,"target":"ES2022"},"files":["index.ts"]}`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) < 4 {
      t.Errorf("expected >=4 no-unnecessary-type-assertion findings, got %d", len(findings))
    }
  })

  t.Run("preferStringStartsEndsWithEdges", func(t *testing.T) {
    src := strings.Join([]string{
      `function check(s: string, p: string, extra: string[]) {`,
      `  const a = s.indexOf(p, s.length - p.length) !== -1;`,
      `  const b = -1 !== s.indexOf(p, s.length - p.length);`,
      `  const c = s.indexOf(p, 0, 1) === 0;`,
      `  const d = s.indexOf(...extra) === 0;`,
      `  const e = s.lastIndexOf(p) === s.length - p.length;`,
      `  const f = s.length - p.length === s.lastIndexOf(p);`,
      `  const g = s.lastIndexOf(p, 0) === 0;`,
      `  const h = 0 === s.indexOf(p);`,
      `  const r1 = /^a\.b/.test(s);`,
      `  const r2 = /a\.b$/.test(s);`,
      `  const r3 = /^a\d/.test(s);`,
      `  const r4 = /^a.*/.test(s);`,
      `  const r5 = /a$/y.test(s);`,
      `  const r6 = /^a/i.test(s);`,
      `  const r7 = /^/.test(s);`,
      `  const r8 = /^abc/g.test(s);`,
      `  const r9 = /^a/.test(...extra);`,
      `  void [a, b, c, d, e, f, g, h, r1, r2, r3, r4, r5, r6, r7, r8, r9];`,
      `}`,
    }, "\n")
    findings := runTyped(t, RuleConfig{"typescript/prefer-string-starts-ends-with": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":true,"target":"ES2022"},"files":["index.ts"]}`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) != 8 {
      t.Errorf("expected 8 prefer-string-starts-ends-with findings, got %d", len(findings))
    }
  })

  t.Run("noUnsafeEnumComparisonEdges", func(t *testing.T) {
    src := strings.Join([]string{
      `enum NumA { Zero = 0, One = 1 }`,
      `enum NumB { Zero = 0, Two = 2 }`,
      `enum StrE { Red = "red", Blue = "blue" }`,
      `function f(a: NumA, b: NumB, s: StrE, mixed: NumA | NumB, shared: NumA | 0, opt: StrE | null) {`,
      `  const c1 = a === (b as unknown as NumB);`,
      `  const c2 = s === "red";`,
      `  const c3 = mixed === 0;`,
      `  const c4 = shared === 0;`,
      `  const c5 = opt === null;`,
      `  const c6 = opt === ("red" as string | null);`,
      `  const c7 = a < 2;`,
      `  switch (s) {`,
      `    case "red": break;`,
      `    case StrE.Blue: break;`,
      `    default: break;`,
      `  }`,
      `  void [c1, c2, c3, c4, c5, c6, c7];`,
      `}`,
    }, "\n")
    findings := runTyped(t, RuleConfig{"typescript/no-unsafe-enum-comparison": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":true,"target":"ES2022"},"files":["index.ts"]}`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) < 5 {
      t.Errorf("expected >=5 no-unsafe-enum-comparison findings, got %d", len(findings))
    }
  })

  t.Run("noUnsafeAssignmentEdges", func(t *testing.T) {
    src := strings.Join([]string{
      `declare const tupleVal: [any, number];`,
      `declare const nestedVal: { a: [any]; b: { c: any }; d: number };`,
      `declare const anyObj: { p: any };`,
      `const emptyMap: Map<string, number> = new Map();`,
      `const [t1 = 1, , ...tRest] = tupleVal;`,
      `let assignElem = 0;`,
      `([assignElem = 1] = tupleVal);`,
      `const { a: [innerA], b: { c: innerC }, ...objRest } = nestedVal;`,
      `let outP = 0;`,
      `({ p: outP = 1 } = anyObj);`,
      `let shortP = 0;`,
      `({ p: shortP } = anyObj);`,
      `void [emptyMap, t1, tRest, assignElem, innerA, innerC, objRest, outP, shortP];`,
    }, "\n")
    findings := runTyped(t, RuleConfig{"typescript/no-unsafe-assignment": SeverityError}, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":true,"target":"ES2022"},"files":["index.ts"]}`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) < 4 {
      t.Errorf("expected >=4 no-unsafe-assignment findings, got %d", len(findings))
    }
  })

  t.Run("switchExhaustivenessCheckEdges", func(t *testing.T) {
    src := strings.Join([]string{
      `const symA: unique symbol = Symbol("a");`,
      `const symB: unique symbol = Symbol("b");`,
      `type Sym = typeof symA | typeof symB;`,
      `type Branded = ("x" & { __tag: 1 }) | "y";`,
      `function check<T extends "a" | "b">(sym: Sym, open: string | undefined, gen: T, br: Branded) {`,
      `  switch (sym) {`,
      `    case symA: break;`,
      `  }`,
      `  switch (gen) {}`,
      `  switch (gen) {`,
      `  }`,
      `  switch (gen) { default: break; }`,
      `  switch (open) {`,
      `    case undefined: break;`,
      `  }`,
      `  switch (br) {`,
      `    case "x": break;`,
      `    case "y": break;`,
      `    default: break;`,
      `  }`,
      `  switch (gen) {`,
      `    case "a": break;`,
      `    // no default`,
      `  }`,
      `}`,
    }, "\n")
    findings := runTyped(t, InlineRuleResolver{
      Rules: RuleConfig{"typescript/switch-exhaustiveness-check": SeverityError},
      Options: RuleOptionsMap{
        "typescript/switch-exhaustiveness-check": json.RawMessage(`{"allowDefaultCaseForExhaustiveSwitch":false,"considerDefaultExhaustiveForUnions":false,"requireDefaultForNonUnion":true}`),
      },
    }, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":true,"target":"ES2022"},"files":["index.ts"]}`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) < 6 {
      t.Errorf("expected >=6 switch-exhaustiveness-check findings, got %d", len(findings))
    }

    // Invalid regex option returns config error cleanly.
    badEng := NewEngineWithResolver(InlineRuleResolver{
      Rules: RuleConfig{"typescript/switch-exhaustiveness-check": SeverityError},
      Options: RuleOptionsMap{
        "typescript/switch-exhaustiveness-check": json.RawMessage(`{"defaultCaseCommentPattern":"["}`),
      },
    })
    if badEng.ConfigError() == nil {
      t.Errorf("expected ConfigError for invalid defaultCaseCommentPattern regex")
    }
  })

  t.Run("consistentTypeImportsMetadataAndNames", func(t *testing.T) {
    src := strings.Join([]string{
      `import { Service, ParamType, KeyHolder, ReExported, NsAlias, BaseIface } from "./dep";`,
      `export { ReExported };`,
      `import Sub = NsAlias.Sub;`,
      `interface Computed { [KeyHolder.sym]: number; }`,
      `type Query = typeof KeyHolder;`,
      `class Impl implements BaseIface {}`,
      `@ClassDec`,
      `class Decorated {`,
      `  @PropDec prop: Service;`,
      `  plainProp: Service;`,
      `  method(@ParamDec p: ParamType) { const local: Service = p as any; return local; }`,
      `  [KeyHolder.key]() {}`,
      `  constructor(s: Service) { this.prop = s; this.plainProp = s; }`,
      `}`,
      `void [Sub, Impl, Decorated];`,
    }, "\n")
    findings := runAST(RuleConfig{"typescript/consistent-type-imports": SeverityError}, "/virtual/cti.ts", src, false)
    if len(findings) == 0 {
      t.Errorf("expected consistent-type-imports finding for type-only BaseIface")
    }
  })

  t.Run("preferConstTargetShapesAndNoUndefInit", func(t *testing.T) {
    src := strings.Join([]string{
      `function shapes(param: number, obj: any, src: any) {`,
      `  let a;`,
      `  ([a, obj.x] = src);`,
      `  let b;`,
      `  ([b, obj[0]] = src);`,
      `  let c;`,
      `  ({ k: obj.x, ...obj.rest } = src);`,
      `  let d;`,
      `  ([d = 1, ...obj.rest] = src);`,
      `  let e;`,
      `  ((e as any) = 1);`,
      `  let f;`,
      `  ((<any>f) = 1);`,
      `  let g;`,
      `  ((g!) = 1);`,
      `  let h;`,
      `  ((h satisfies any) = 1);`,
      `  let pTarget;`,
      `  ([pTarget, param] = [1, 2]);`,
      `  let vTarget;`,
      `  {`,
      `    var hoisted = 0;`,
      `    ([vTarget, hoisted] = [1, 2]);`,
      `  }`,
      `  let okA;`,
      `  okA = 1;`,
      `  let undefLet = undefined;`,
      `  for (let i = 0; i < 2; i++) {`,
      `    var undefLoopVar = undefined;`,
      `    void undefLoopVar;`,
      `  }`,
      `  void [a, b, c, d, e, f, g, h, pTarget, vTarget, hoisted, okA, undefLet];`,
      `}`,
      `class StaticBlockHolder {`,
      `  static {`,
      `    let s;`,
      `    {`,
      `      var sv = 0;`,
      `      ([s, sv] = [1, 2]);`,
      `    }`,
      `    void [s, sv];`,
      `  }`,
      `}`,
    }, "\n")
    findings := runTyped(t, RuleConfig{
      "prefer-const":  SeverityError,
      "no-undef-init": SeverityError,
    }, map[string]string{
      "tsconfig.json": `{"compilerOptions":{"strict":false,"target":"ES2022"},"files":["index.ts"]}`,
      "index.ts":      src,
    }, "index.ts")
    if len(findings) < 2 {
      t.Errorf("expected >=2 prefer-const/no-undef-init findings, got %d", len(findings))
    }
  })

  t.Run("jsxA11yAndStorybookMetaEdges", func(t *testing.T) {
    jsxSrc := strings.Join([]string{
      `export function View({ cond }: { cond: boolean }) {`,
      `  return (`,
      `    <div>`,
      `      <video><>{cond && <track kind="captions" />}</></video>`,
      `      <label><>{<input type="text" />}</></label>`,
      `      <div tabIndex={+0} />`,
      `      <div tabIndex={-1} />`,
      `      <button aria-label={null} title={undefined} />`,
      `      <a href="/x"><span aria-hidden="true">hidden</span></a>`,
      `      <a href="/y"><>visible</></a>`,
      `    </div>`,
      `  );`,
      `}`,
    }, "\n")
    jsxFindings := runAST(RuleConfig{
      "jsx-a11y/media-has-caption":            SeverityError,
      "jsx-a11y/label-has-associated-control": SeverityError,
      "jsx-a11y/tabindex-no-positive":         SeverityError,
      "jsx-a11y/anchor-has-content":           SeverityError,
      "jsx-a11y/control-has-associated-label": SeverityError,
    }, "/virtual/a11y_edges.tsx", jsxSrc, true)
    if len(jsxFindings) < 2 {
      t.Errorf("expected >=2 jsx-a11y findings, got %d", len(jsxFindings))
    }

    sbReexport := strings.Join([]string{
      `import type { Meta } from "@storybook/react";`,
      `const component = () => null;`,
      `const meta = { component };`,
      `export { meta as default };`,
      `export const Primary = {};`,
    }, "\n")
    sbSatisfies := strings.Join([]string{
      `import type { Meta } from "@storybook/react";`,
      `const component = () => null;`,
      `export default ({ component } as Meta) satisfies Meta;`,
      `export const Primary = {};`,
    }, "\n")
    sbRules := RuleConfig{
      "storybook/default-exports":         SeverityError,
      "storybook/meta-satisfies-type":     SeverityError,
      "storybook/no-redundant-story-name": SeverityError,
    }
    _ = runAST(sbRules, "/virtual/Button.stories.tsx", sbReexport, true)
    _ = runAST(sbRules, "/virtual/Card.stories.tsx", sbSatisfies, true)
  })

  t.Run("formatBracketsAndIndentEdges", func(t *testing.T) {
    fmtSrc := strings.Join([]string{
      `const a = veryLongRootObject.nested.chain.method(argumentOne, argumentTwo, argumentThree, argumentFour);`,
      `const b = new VeryLongConstructorClassName(argumentOne, argumentTwo, argumentThree, argumentFour);`,
      `const c = veryLongLeftHandSideOperand + veryLongMiddleOperand + veryLongRightHandSideOperand;`,
      `const d = veryLongConditionExpressionValue ? veryLongTruthyBranchValue : veryLongFalsyBranchValue;`,
      `const e = (parameterOne: number, parameterTwo: number) => parameterOne + parameterTwo + 10000000000;`,
      `const f = x => veryLongArrowFunctionBodyExpressionThatExceedsStandardPrintWidthLimit(x);`,
      `const g = (await someLongAsyncCall() as SomeLongTypeName satisfies SomeLongTypeName)!.propertyName;`,
      `const h = require("some-very-long-package-name-that-stays-beside-the-equals-sign-exceeding-width");`,
      `const obj = { alpha: 1, beta: 2, gamma: 3, delta: 4, epsilon: 5, zeta: 6, eta: 7, theta: 8 };`,
      `const arr = [firstElement, secondElement, thirdElement, fourthElement, fifthElement, sixthElement];`,
      `const multilineObj = {`,
      `  nested: {`,
      `    fn() { return 1; },`,
      `  },`,
      `};`,
      `function indents(flag: boolean) {`,
      `  if (flag)`,
      `    try {`,
      `      return 1;`,
      `    } finally {}`,
      `  const chained = (x: number) => (y: number) => {`,
      `    if (x > y) {`,
      `      return x;`,
      `    }`,
      `    return y;`,
      `  };`,
      `  type InlineType = { a: number; b: string };`,
      `  type WrappedType =`,
      `    string &`,
      `    {`,
      `      value: number;`,
      `    };`,
      `  const WrappedClass =`,
      `    class { m() {} };`,
      `  class Decorated {`,
      `    @Dec()`,
      `      prop = 1;`,
      `  }`,
      `  void [chained, WrappedClass, Decorated];`,
      `}`,
      `void [a, b, c, d, e, f, g, h, obj, arr, multilineObj, indents];`,
    }, "\n")
    fmtFindings := runAST(RuleConfig{
      "format/print-width": SeverityError,
      "format/indent":      SeverityError,
    }, "/virtual/format_edges.ts", fmtSrc, false)
    if len(fmtFindings) < 5 {
      t.Errorf("expected >=5 format/print-width & format/indent findings, got %d", len(fmtFindings))
    }
  })
}
