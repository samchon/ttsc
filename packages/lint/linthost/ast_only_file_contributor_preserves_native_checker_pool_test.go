package linthost

import "testing"

// TestASTOnlyFileContributorPreservesNativeCheckerPool verifies that the
// project checker's lifetime does not force an AST-only file rule to share it.
//
// One checker for every file would end the parallel walk of the typed rules.
//
//  1. Enable a project rule, an AST-only contributor and a typed built-in rule.
//  2. Require a standalone checker for the project and the pool for the files.
//
// @evidence contracts/testing.md#behavioral-verification Actual rule resolution keeps the native file-checker pool eligible beside a standalone project checker.
// @evidence contracts/testing.md#independent-expectations The project rule declares the conservative default, the built-in needs types, and the external file rule explicitly needs none.
// @evidence contracts/testing.md#distinguishing-cases The three rule capabilities are enabled together rather than tested in separate engines.
// @evidence contracts/testing.md#execution-ownership The unit builds the real rule engine over a registry of its own. It checks pool admission, without claiming concurrent execution.
func TestASTOnlyFileContributorPreservesNativeCheckerPool(t *testing.T) {
  project := externalStateProjectRule{}
  file := &astOnlyCheckerObserver{}
  engine := fixtureRegistry(file).newEngine(RuleConfig{
    project.Name():              SeverityWarn,
    file.Name():                 SeverityWarn,
    "typescript/await-thenable": SeverityWarn,
  }, false)
  if !engine.needsStandalone || !engine.needsFileChecker || engine.needsStandaloneFileChecker {
    t.Fatalf("project standalone=%v, typed files=%v, file standalone=%v",
      engine.needsStandalone, engine.needsFileChecker, engine.needsStandaloneFileChecker)
  }
}
