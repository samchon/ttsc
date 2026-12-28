package linthost

import (
  "encoding/json"
  "slices"
  "testing"
)

// TestConsistentGenericConstructorsAgreesWithUpstream verifies that
// `typescript/consistent-generic-constructors` moves the type arguments of a new
// object to the side that its option prefers.
//
// The rule once reported equal arguments on both sides, which upstream accepts,
// and passed the arguments that stand on the wrong side alone.
//
//  1. Report variables, properties and parameters, and apply the fixes.
//  2. Accept arrow functions, two names, typed arrays and arguments on both sides.
//  3. Set the option, refuse another value, and ask for `isolatedDeclarations`.
//
// @evidence contracts/testing.md#behavioral-verification The production cycle runs the rule over a loaded Program with each option, and its reported texts and the fixed sources are compared.
// @evidence contracts/testing.md#independent-expectations The test file of typescript-eslint 8.77.0 decides the rows, their fixed texts included.
// @evidence contracts/testing.md#distinguishing-cases Each reported declaration stands beside one that differs in a name, in its function, in the option or in a compiler option.
// @evidence contracts/testing.md#execution-ownership Every row checks one file of a project that exists in memory, in the lint Go process.
func TestConsistentGenericConstructorsAgreesWithUpstream(t *testing.T) {
  const rule = "typescript/consistent-generic-constructors"
  const annotation = `"type-annotation"`
  // Each row gives the reported texts and the source after the fixes, which is
  // empty when they change nothing.
  for _, row := range []struct {
    options, source string
    want            []string
    fixed           string
  }{
    {"", "const a = new Foo(), b = new Foo<1>(), c: Foo<1> = new Foo<1>(), d: Foo = new Foo<1>(), e: Bar<1> = new Foo(), f: Foo<1> = Foo(), g: x.Foo<1> = new Foo(), h: Foo<1> = new x.Foo(), i: Foo<1>[] = new Foo();", nil, ""},
    {"", "const a = (b: Foo<1> = new Foo()) => {}; class C { constructor(private d: Foo<1> = new Foo()) {} } const [e = new Foo()] = [];", nil, ""},
    {"", "const a: Float32Array<ArrayBufferLike> = new Float32Array(); export {};", nil, ""},
    {"", "class Float32Array<T> {} const a: Float32Array<1> = new Float32Array(); export {};", []string{"a: Float32Array<1> = new Float32Array()"}, "class Float32Array<T> {} const a = new Float32Array<1>(); export {};"},

    {"", "const a: Map<string, number> = new Map();", []string{"a: Map<string, number> = new Map()"}, "const a = new Map<string, number>();"},
    {"", "const a: Map< string, number > = new Map ();", []string{"a: Map< string, number > = new Map ()"}, "const a = new Map< string, number > ();"},
    {"", "const a: Foo<1> = new Foo;", []string{"a: Foo<1> = new Foo"}, "const a = new Foo<1>();"},
    {"", "const a: (Foo<1>) = (new Foo());", []string{"a: (Foo<1>) = (new Foo())"}, "const a = (new Foo<1>());"},
    {"", "const a: /* b */ Foo/* c */ <1> = new Foo /* d */();", []string{"a: /* b */ Foo/* c */ <1> = new Foo /* d */()"}, "const a = new Foo/* b *//* c */<1> /* d */();"},
    {"", "const a: // b\n  Foo<1> = new Foo();", []string{"a: // b\n  Foo<1> = new Foo()"}, "const a = new Foo// b\n<1>();"},
    {"", "const a: // b\r  Foo<1> = new Foo();", []string{"a: // b\r  Foo<1> = new Foo()"}, "const a = new Foo// b\n<1>();"},
    {"", "const a: // b\u2028  Foo<1> = new Foo();", []string{"a: // b\u2028  Foo<1> = new Foo()"}, "const a = new Foo// b\n<1>();"},
    {"", "class C { a: Foo<1> = new Foo(); [b]: Foo<1> = new Foo(); accessor c: Foo<1> = new Foo(); d(e: Foo<1> = new Foo()) {} }",
      []string{"a: Foo<1> = new Foo();", "[b]: Foo<1> = new Foo();", "accessor c: Foo<1> = new Foo();", "e: Foo<1> = new Foo()"},
      "class C { a = new Foo<1>(); [b] = new Foo<1>(); accessor c = new Foo<1>(); d(e = new Foo<1>()) {} }"},
    {`"constructor"`, "function f({ a }: Foo<1> = new Foo()) {} const b = function ([c]: Foo<1> = new Foo()) {};",
      []string{"{ a }: Foo<1> = new Foo()", "[c]: Foo<1> = new Foo()"}, "function f({ a } = new Foo<1>()) {} const b = function ([c] = new Foo<1>()) {};"},
    // The parser had to repair the end of this one.
    {"", "const a: Foo<1> = new Foo(", []string{"a: Foo<1> = new Foo("}, ""},

    {annotation, "const a = new Foo(), b: Foo<1> = new Foo(), c: Foo<1> = new Foo<1>(), d: Foo = new Foo<1>(), e = Foo<1>(), f = new (class C<T> {})<1>(); const [g = new Foo<1>()] = []; const h = (i = new Foo<1>()) => {};", nil, ""},
    {annotation, "const a = new Map <string, number> ();", []string{"a = new Map <string, number> ()"}, "const a: Map<string, number> = new Map  ();"},
    {annotation, "const a = new Foo</* b */ 1, /* c */ 2 /* > */>();", []string{"a = new Foo</* b */ 1, /* c */ 2 /* > */>()"}, "const a: Foo</* b */ 1, /* c */ 2 /* > */> = new Foo();"},
    {annotation, "class C { a = new Foo<1>(); [a + b] = new Foo<1>(); c? = new Foo<1>(); d({ e } = new Foo<1>()) {} }",
      []string{"a = new Foo<1>();", "[a + b] = new Foo<1>();", "c? = new Foo<1>();", "{ e } = new Foo<1>()"},
      "class C { a: Foo<1> = new Foo(); [a + b]: Foo<1> = new Foo(); c?: Foo<1> = new Foo(); d({ e }: Foo<1> = new Foo()) {} }"},
  } {
    var options json.RawMessage
    if row.options != "" {
      options = json.RawMessage(row.options)
    }
    _, _, findings := runRuleFindingsSnapshot(t, rule, row.source, options)
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%s with %q reports %q, want %q", row.source, row.options, got, row.want)
    }
    want := row.fixed
    if want == "" {
      want = row.source
    }
    if fixed, _ := applyFindingFixesToText(row.source, findings); fixed != want {
      t.Errorf("%s with %q becomes %q, want %q", row.source, row.options, fixed, want)
    }
  }

  for options, reports := range map[string]int{annotation: 1, `"constructor"`: 0} {
    engine, err := newRuleSnapshotEngine(rule, json.RawMessage(options))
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
    if findings := program.runLintCycle(engine); len(findings) != reports {
      t.Errorf("isolatedDeclarations with %s reports %+v, want %d", options, findings, reports)
    }
    program.close()
  }
  for _, options := range []string{`"annotation"`, `null`, `["constructor"]`, `{"side":"constructor"}`} {
    if _, err := newRuleSnapshotEngine(rule, json.RawMessage(options)); err == nil {
      t.Errorf("the options %s must be refused", options)
    }
  }
}
