package linthost

import "testing"

// TestNoMisusedPromisesPassesAPlaceThatExpectsNoType verifies that
// `typescript/no-misused-promises` stays silent where a Promise-returning
// function meets no expected type.
//
// The checker has no contextual type for such a place. The rule once read the
// flags of the missing type, so an ordinary `return value;` ended it for the
// whole file.
//
//  1. Put one function at each place that can lack an expected type: a return, a
//     property, an argument and an attribute.
//  2. Require no finding, and no failure of the rule, in each source.
//  3. Give the same places a void type, and require one finding in each.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on a checked Program, and the helper refuses a result in which the rule failed.
// @evidence contracts/testing.md#independent-expectations The rule documents that it compares a function with the type that its place expects; a place that expects none cannot discard a Promise.
// @evidence contracts/testing.md#distinguishing-cases Every place without a type stands beside the same place with a void one.
// @evidence contracts/testing.md#execution-ownership Every row checks one text held in memory by the lint Go process.
func TestNoMisusedPromisesPassesAPlaceThatExpectsNoType(t *testing.T) {
  const rule = "typescript/no-misused-promises"
  const load = "declare const load: () => Promise<void>; type Run = () => void; declare const key: string; "
  for _, row := range []struct{ place, untyped, void string }{
    {"the return of a function", "function f() { return load; }", "function f(): Run { return load; }"},
    {"the return of a call", "function f(a: () => typeof load) { return a(); }", "function f(a: () => typeof load): Run { return a(); }"},
    {"the return of a method", "class A { b() { return (load); } }", "class A { b(): Run { return (load); } }"},
    {"the return of a callback", "const f = () => { return load; };", "const f: () => Run = () => { return load; };"},
    {"a shorthand property", "const a = { load };", "const a: { load: Run } = { load };"},
    {"a property", "const a = { b: load };", "const a: { b: Run } = { b: load };"},
    {"a computed property", "const a = { [key]: load };", "const a: Record<string, Run> = { [key]: load };"},
    {"a method", "const a = { async b() {} };", "const a: { b: Run } = { async b() {} };"},
    {"a property beyond the type", "const a: {} = { b: load };", "const a: { b?: Run } = { b: load };"},
    {"an argument beyond the parameters", "declare function f(): void; f(load);", "declare function f(a: Run): void; f(load);"},
    {"an argument beyond a rest tuple", "declare function f(...a: [number]): void; f(1, load);", "declare function f(...a: [number, Run]): void; f(1, load);"},
    {"an argument of an untyped call", "declare const f: any; f(load);", "declare const f: Run | ((a: Run) => void); f(load);"},
    {"an argument of an untyped constructor", "declare const A: any; new A(load);", "declare const A: new (a: Run) => {}; new A(load);"},
  } {
    if _, _, findings := runRuleFindingsSnapshot(t, rule, load+row.untyped, nil); len(findings) != 0 {
      t.Errorf("%s reports %d times without a type, want none: %s", row.place, len(findings), row.untyped)
    }
    if _, _, findings := runRuleFindingsSnapshot(t, rule, load+row.void, nil); len(findings) != 1 {
      t.Errorf("%s reports %d times with a void type, want once: %s", row.place, len(findings), row.void)
    }
  }

  const element = "declare namespace JSX { interface Element {} interface IntrinsicElements { a: { b: () => void }; [name: string]: any } } "
  for source, want := range map[string]int{
    "<x b={load} />;":             0,
    "<Missing b={load} />;":       0,
    "<a b={load} />;":             1,
    "<a b={load} c={load} d />;":  1,
    "<a b={async () => {}}></a>;": 1,
  } {
    if _, _, findings := runRuleFindingsSnapshotFile(t, rule, "main.tsx", element+load+source, nil); len(findings) != want {
      t.Errorf("%s reports %d times, want %d", source, len(findings), want)
    }
  }
}
