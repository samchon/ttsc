package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestTypedRulesReadTheOptionsOfTheirProgram verifies a type-aware rule learns
// the compiler options that its checker works with.
//
// Whether `null` is a type of its own, or whether `a.b` may read an index
// signature, cannot be told from a type. A rule that guesses proposes code that
// does not compile.
//
//  1. Load one project per spelling of the two options.
//  2. Read them from a type-aware rule and from one without a checker.
//  3. Require the configured answer for the first and the default for the second.
//
// @evidence contracts/testing.md#behavioral-verification A lint cycle over a loaded Program hands the options to registered rules, which record what they read.
// @evidence contracts/testing.md#independent-expectations Each expected pair is what TypeScript documents for the authored compilerOptions.
// @evidence contracts/testing.md#distinguishing-cases An option by itself, by strict, against strict and left out stand side by side, and a rule without a checker reads none of them.
// @evidence contracts/testing.md#execution-ownership The Programs hold texts in memory; no command or project folder takes part.
func TestTypedRulesReadTheOptionsOfTheirProgram(t *testing.T) {
  type answers struct{ nulls, keys bool }
  for _, row := range []struct {
    options string
    want    answers
  }{
    {`"strict":true`, answers{nulls: true}},
    {`"strict":false`, answers{}},
    {`"strict":true,"strictNullChecks":false`, answers{}},
    {`"strict":false,"strictNullChecks":true,"noPropertyAccessFromIndexSignature":true`, answers{nulls: true, keys: true}},
    {`"noPropertyAccessFromIndexSignature":false`, answers{nulls: true}},
  } {
    read := map[bool]answers{}
    rule := func(name string, typed bool) *passRule {
      return &passRule{name: name, typed: typed, scope: publicrule.FileCacheNone, check: func(ctx *Context, _ *shimast.Node) {
        read[typed] = answers{ctx.compiler.strictNullChecks(), ctx.compiler.noPropertyAccessFromIndexSignature()}
      }}
    }
    engine := newPassRuleEngine(t, rule("test/typed", true), rule("test/untyped", false))
    // Both rules write one map.
    engine.SetSerial(true)
    program, diagnostics, err := loadMemoryProgram(t, memoryProjectRoot(t), map[string]string{
      "tsconfig.json": `{"compilerOptions":{` + row.options + `,"target":"ES2022","types":[]},"files":["a.ts"]}`,
      "a.ts":          "export {};\n",
    }, loadProgramOptions{forceNoEmit: true, needsRuleChecker: engine.needsStandalone})
    if err != nil || len(diagnostics) != 0 || program == nil {
      t.Fatalf("%s: load: diagnostics %v, error %v", row.options, diagnostics, err)
    }
    if findings := program.runLintCycle(engine); len(findings) != 0 {
      t.Fatalf("%s: unexpected findings %v", row.options, findings)
    }
    program.close()
    if got, ran := read[true]; !ran || got != row.want {
      t.Errorf("%s: the typed rule read %+v (ran %v), want %+v", row.options, got, ran, row.want)
    }
    if got, ran := read[false]; !ran || got != (answers{nulls: true}) {
      t.Errorf("%s: the untyped rule read %+v (ran %v), want the defaults", row.options, got, ran)
    }
  }
}
