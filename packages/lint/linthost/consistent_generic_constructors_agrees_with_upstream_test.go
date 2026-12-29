package linthost

import (
  "slices"
  "testing"
)

// TestConsistentGenericConstructorsAgreesWithUpstream verifies that
// `typescript/consistent-generic-constructors` reports the type arguments of a
// new object that stand in the annotation alone.
//
// The rule once reported equal arguments on both sides, which upstream accepts,
// and passed the arguments that stand on the wrong side alone.
//
//  1. Report variables, properties and parameters.
//  2. Accept arguments at the constructor and on both sides, arrow functions, two
//     names and typed arrays.
//  3. Accept every annotation under `isolatedDeclarations`.
//
// @evidence contracts/testing.md#behavioral-verification The production cycle runs the rule over a loaded Program, and its reported texts are compared.
// @evidence contracts/testing.md#independent-expectations The test file of typescript-eslint 8.77.0 decides the rows.
// @evidence contracts/testing.md#distinguishing-cases Each reported declaration stands beside one that differs in a name, in its function, in the place of its arguments or in a compiler option.
// @evidence contracts/testing.md#execution-ownership Every row checks one file of a project that exists in memory, in the lint Go process.
func TestConsistentGenericConstructorsAgreesWithUpstream(t *testing.T) {
  const rule = "typescript/consistent-generic-constructors"
  for _, row := range []struct {
    source string
    want   []string
  }{
    {"const a = new Foo(), b = new Foo<1>(), c: Foo<1> = new Foo<1>(), d: Foo = new Foo<1>(), e: Bar<1> = new Foo(), f: Foo<1> = Foo(), g: x.Foo<1> = new Foo(), h: Foo<1> = new x.Foo(), i: Foo<1>[] = new Foo();", nil},
    {"const a = (b: Foo<1> = new Foo()) => {}; class C { constructor(private d: Foo<1> = new Foo()) {} } const [e = new Foo()] = [];", nil},
    {"const a: Float32Array<ArrayBufferLike> = new Float32Array(); export {};", nil},
    {"class Float32Array<T> {} const a: Float32Array<1> = new Float32Array(); export {};", []string{"a: Float32Array<1> = new Float32Array()"}},

    {"const a: Map<string, number> = new Map();", []string{"a: Map<string, number> = new Map()"}},
    {"const a: Foo<1> = new Foo;", []string{"a: Foo<1> = new Foo"}},
    {"const a: (Foo<1>) = (new Foo());", []string{"a: (Foo<1>) = (new Foo())"}},
    {"const a: /* b */ Foo/* c */ <1> = new Foo /* d */();", []string{"a: /* b */ Foo/* c */ <1> = new Foo /* d */()"}},
    {"class C { a: Foo<1> = new Foo(); [b]: Foo<1> = new Foo(); accessor c: Foo<1> = new Foo(); d(e: Foo<1> = new Foo()) {} }",
      []string{"a: Foo<1> = new Foo();", "[b]: Foo<1> = new Foo();", "accessor c: Foo<1> = new Foo();", "e: Foo<1> = new Foo()"}},
    {"function f({ a }: Foo<1> = new Foo()) {} const b = function ([c]: Foo<1> = new Foo()) {};",
      []string{"{ a }: Foo<1> = new Foo()", "[c]: Foo<1> = new Foo()"}},
    // The parser had to repair the end of this one.
    {"const a: Foo<1> = new Foo(", []string{"a: Foo<1> = new Foo("}},
  } {
    _, _, findings := runRuleFindingsSnapshot(t, rule, row.source, nil)
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%s reports %q, want %q", row.source, got, row.want)
    }
  }

  engine, err := newRuleSnapshotEngine(rule, nil)
  if err != nil {
    t.Fatal(err)
  }
  program, diagnostics, err := loadMemoryProgram(t, memoryProjectRoot(t), map[string]string{
    "tsconfig.json": `{"compilerOptions":{"isolatedDeclarations":true,"declaration":true,"target":"ES2022","types":[]},"files":["a.ts"]}`,
    "a.ts":          "export const a: Set<1> = new Set(), b = new Set<1>();\n",
  }, loadProgramOptions{forceNoEmit: true})
  if err != nil || len(diagnostics) != 0 || program == nil {
    t.Fatalf("load: diagnostics %v, error %v", diagnostics, err)
  }
  defer program.close()
  if findings := program.runLintCycle(engine); len(findings) != 0 {
    t.Errorf("isolatedDeclarations reports %+v, want nothing", findings)
  }
}
