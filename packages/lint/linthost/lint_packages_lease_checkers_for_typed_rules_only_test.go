package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// leaseObservingConfig resolves each file's rules through a function of the
// case.
type leaseObservingConfig struct {
  RuleConfig
  resolve func(fileName string) ResolvedRuleConfig
}

func (c leaseObservingConfig) ResolveRules(fileName string) ResolvedRuleConfig {
  return c.resolve(fileName)
}

// TestLintPackagesLeaseCheckersForTypedRulesOnly verifies a file holds its
// checker while its type-aware rules run and at no other time (#2172).
//
// Every rule of a file once ran under the lease as soon as one of them needed
// types, so the number of checkers bounded all lint work.
//
//  1. Lint four files with a syntax rule and a type-aware rule on one worker.
//  2. Require the lease during the type-aware rule, and none during the syntax
//     rule or while rules are resolved.
//  3. Require no lease for a file that turns the type-aware rule off, and none
//     for an engine without one.
//
// @evidence contracts/testing.md#behavioral-verification Registered rules observe a counting checker pool from inside the engine's own walks.
// @evidence contracts/testing.md#independent-expectations The pool counts leases itself, and the expected count is the authored number of files that enable the typed rule.
// @evidence contracts/testing.md#distinguishing-cases A typed rule, a syntax rule, a file with the typed rule off and an engine without typed rules differ only in need for types.
// @evidence contracts/testing.md#execution-ownership Parsed virtual files and zero-value checkers on one worker need no Program or process.
func TestLintPackagesLeaseCheckersForTypedRulesOnly(t *testing.T) {
  files := passFiles(t, "lease", 4, "export const value = 1;\n")
  pool := newLeasePool(2, files)
  untyped := string(files[3].FileName())
  syntax := &passRule{name: "test/lease-syntax", kinds: []shimast.Kind{shimast.KindIdentifier}, check: func(ctx *Context, _ *shimast.Node) {
    if pool.held.Load() != 0 || ctx.Checker != nil {
      t.Errorf("%s: a syntax rule ran under a lease", ctx.File.FileName())
    }
  }}
  typedRuns := 0
  typed := &passRule{name: "test/lease-typed", typed: true, check: func(ctx *Context, _ *shimast.Node) {
    typedRuns++
    if pool.held.Load() != 1 || ctx.Checker != pool.checkers[pool.owners[ctx.File]] {
      t.Errorf("%s: a typed rule ran without its file's checker", ctx.File.FileName())
    }
  }}
  registry := newPassRuleEngine(t, syntax, typed).registry
  enabled := RuleConfig{syntax.name: SeverityError, typed.name: SeverityError}
  engine := registry.newEngine(leaseObservingConfig{RuleConfig: enabled, resolve: func(fileName string) ResolvedRuleConfig {
    if pool.held.Load() != 0 {
      t.Errorf("%s: rules were resolved under a lease", fileName)
    }
    rules := RuleConfig{syntax.name: SeverityError, typed.name: SeverityError}
    if fileName == untyped {
      rules[typed.name] = SeverityOff
    }
    return ResolvedRuleConfig{Rules: rules}
  }}, false)
  run := func(engine *Engine) {
    lintPackages([]*packageLint{{
      engine: engine, files: files, checkers: pool.fileCheckers(), affected: allFilesAffected(), cycle: &cycleMemo{},
    }}, 1)
  }
  run(engine)
  if got := pool.leases.Load(); got != 3 || typedRuns != 3 {
    t.Fatalf("took %d leases for %d typed runs, want 3 of each", got, typedRuns)
  }
  run(registry.newEngine(RuleConfig{syntax.name: SeverityError}, false))
  if got := pool.leases.Load(); got != 3 {
    t.Fatalf("syntax rules took %d leases", got-3)
  }
}
