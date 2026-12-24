package linthost

import (
  "reflect"
  "testing"
)

// TestNullnessRulesClaimNothingWithoutStrictNullChecks verifies the rules that
// call a check needless stay silent where the types leave out `null`.
//
// Without `strictNullChecks`, a value of the type `{ a: 1 }` or `boolean` may be
// `null` or `undefined`, and no type says so. Advice to delete its check would
// break the code. What the syntax alone proves stays true under every option.
//
//  1. Write one file that tests an object, an object literal and a boolean.
//  2. Load it once with the option and twice without it.
//  3. Compare the texts that each rule reports.
//
// @evidence contracts/testing.md#behavioral-verification A lint cycle over a loaded Program runs each registered rule with the options of that Program.
// @evidence contracts/testing.md#independent-expectations TypeScript documents that `null` is left out of a type without the option; no expectation is read from the rule.
// @evidence contracts/testing.md#distinguishing-cases The same text is reported or silent by the option alone, and the object literal is reported under both.
// @evidence contracts/testing.md#execution-ownership The Programs hold texts in memory; no command or project folder takes part.
func TestNullnessRulesClaimNothingWithoutStrictNullChecks(t *testing.T) {
  runBesideOthers(t)

  const source = "declare const box: { a: 1 }, flag: boolean;\nif (box) {}\nif ({}) {}\nflag === true;\nexport {};\n"
  const condition, compare = "typescript/no-unnecessary-condition", "typescript/no-unnecessary-boolean-literal-compare"
  for _, row := range []struct {
    options string
    want    map[string][]string
  }{
    {`"strict":true`, map[string][]string{condition: {"box", "{}"}, compare: {"flag === true"}}},
    {`"strict":true,"strictNullChecks":false`, map[string][]string{condition: {"{}"}}},
    {`"strict":false`, map[string][]string{condition: {"{}"}}},
  } {
    for _, rule := range []string{condition, compare} {
      engine, err := newRuleSnapshotEngine(rule, nil)
      if err != nil {
        t.Fatal(err)
      }
      program, diagnostics, err := loadMemoryProgram(t, memoryProjectRoot(t), map[string]string{
        "tsconfig.json": `{"compilerOptions":{` + row.options + `,"target":"ES2022","types":[]},"files":["a.ts"]}`,
        "a.ts":          source,
      }, loadProgramOptions{forceNoEmit: true, needsRuleChecker: engine.needsStandalone})
      if err != nil || len(diagnostics) != 0 || program == nil {
        t.Fatalf("%s: load: diagnostics %v, error %v", row.options, diagnostics, err)
      }
      var got []string
      for _, finding := range program.runLintCycle(engine) {
        got = append(got, source[finding.Pos:finding.End])
      }
      program.close()
      if !reflect.DeepEqual(got, row.want[rule]) {
        t.Errorf("%s with %s reports %q, want %q", rule, row.options, got, row.want[rule])
      }
    }
  }
}
