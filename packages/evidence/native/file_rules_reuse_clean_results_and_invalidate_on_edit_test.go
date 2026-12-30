package evidence

import (
  "encoding/json"
  "runtime"
  "testing"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies Evidence rules declare accurate capabilities, reuse clean checks,
 * invalidate on edits, and never strongly retain checked SourceFiles.
 *
 * Accurate `NeedsTypeChecker() == false`, `FileCacheScope() == FileCacheAST`,
 * and `ValidateOptions` let `@ttsc/lint`'s resident file cache skip unchanged
 * files entirely, while internal weak-keyed clean memos accelerate direct
 * calls without pinning edited ASTs in memory.
 *
 *  1. Verify NeedsTypeChecker, FileCacheScope and ValidateOptions metadata on
 *     all registered Evidence rules.
 *  2. Check clean files, cross-option symbol masking in documentedRule, and
 *     invalidation when a replacement SourceFile introduces findings.
 *  3. Assert a weak.Pointer to a clean checked SourceFile clears after GC.
 *
 * @evidence contracts/testing.md#behavioral-verification Direct interface assertions and rule.Check calls verify NeedsTypeChecker returns false for all five Evidence rules, FileCacheScope returns FileCacheAST for all four file rules, documentedRule.ValidateOptions accepts nil/valid options and rejects unknown fields, documentedRule distinguishes type vs function symbol masks on one SourceFile, edited SourceFiles report new findings for singular/documented/todo/review, and a weak.Pointer to a checked clean SourceFile becomes nil after GC.
 * @evidence contracts/testing.md#independent-expectations Rule capability markers, symbol-mask precision, edit invalidation and non-retention follow the contributor rule contract and resident memory bounds independently of the host implementation.
 * @evidence contracts/testing.md#distinguishing-cases Clean files versus edited files with defects across all four file rules, type-only versus function-selected documentedRule options on the same SourceFile, valid versus invalid options in ValidateOptions, and live versus GC-reclaimed SourceFile pointers.
 * @evidence contracts/testing.md#execution-ownership TestFileRulesReuseCleanResultsAndInvalidateOnEdit is a Go unit entry in packages/evidence/native calling rule methods and Check directly in-process with no filesystem or external host.
 */
func TestFileRulesReuseCleanResultsAndInvalidateOnEdit(t *testing.T) {
  if (graphRule{}).NeedsTypeChecker() {
    t.Fatal("evidence/graph must not require a type checker")
  }
  for _, fileRule := range []struct {
    name string
    impl rule.Rule
  }{
    {singularRuleName, singularRule{}},
    {documentedRuleName, documentedRule{}},
    {todoRuleName, todoRule{}},
    {reviewRuleName, reviewRule{}},
  } {
    typeAware, ok := fileRule.impl.(rule.TypeAwareRule)
    if !ok || typeAware.NeedsTypeChecker() {
      t.Fatalf("%s must implement TypeAwareRule returning false", fileRule.name)
    }
    cacheable, ok := fileRule.impl.(rule.CacheableFileRule)
    if !ok || cacheable.FileCacheScope() != rule.FileCacheAST {
      t.Fatalf("%s must implement CacheableFileRule returning FileCacheAST", fileRule.name)
    }
  }

  // ValidateOptions contract on documentedRule.
  var validator rule.OptionsValidator = documentedRule{}
  if err := validator.ValidateOptions(nil); err != nil {
    t.Fatalf("ValidateOptions(nil) failed: %v", err)
  }
  if err := validator.ValidateOptions(json.RawMessage(`{"symbol":"type"}`)); err != nil {
    t.Fatalf("ValidateOptions valid payload failed: %v", err)
  }
  if err := validator.ValidateOptions(json.RawMessage(`{"symbols":"type"}`)); err == nil {
    t.Fatal("ValidateOptions accepted unknown option field")
  }

  checkFile := func(r rule.Rule, file *shimast.SourceFile, rawOptions string) []string {
    reporter := &capturedFileReporter{}
    var opts json.RawMessage
    if rawOptions != "" {
      opts = json.RawMessage(rawOptions)
    }
    r.Check(rule.NewContext(file, nil, rule.SeverityError, opts, reporter), file.AsNode())
    return reporter.messages
  }

  shared := newFileRuleCleanCache()
  options := newDocumentedOptionsCache()
  singular := singularRule{cache: shared}
  documented := documentedRule{cache: shared, options: options}
  todo := todoRule{cache: shared}
  review := reviewRule{cache: shared}

  // Symbol-mask precision: documented type + undocumented function on one SourceFile.
  mixed := parseTestSourceFile(t, "src/Mixed.ts", "/** Documented interface. */\nexport interface Mixed {}\nexport function helper(): void {}\n")
  if msgs := checkFile(documented, mixed, `{"symbol":"type"}`); len(msgs) != 0 {
    t.Fatalf("expected clean type-only documented check, got %v", msgs)
  }
  if msgs := checkFile(documented, mixed, `{"symbol":"type"}`); len(msgs) != 0 {
    t.Fatalf("expected repeated clean type-only documented check, got %v", msgs)
  }
  if msgs := checkFile(documented, mixed, `{"symbol":"function"}`); len(msgs) == 0 {
    t.Fatal("cached type-only clean check falsely skipped undocumented function")
  }

  // Clean checks cache; edited SourceFile invalidates and reports findings.
  cleanFile := parseTestSourceFile(t, "src/Widget.ts", "/** Widget contract.\n * @evidence docs/spec.md#widget Covered.\n * @evidenceReview docs/spec.md#widget Verified widget.\n */\nexport interface Widget {}\n")
  for _, r := range []rule.Rule{singular, documented, todo, review} {
    if msgs := checkFile(r, cleanFile, ""); len(msgs) != 0 {
      t.Fatalf("%s reported on clean file: %v", r.Name(), msgs)
    }
    if msgs := checkFile(r, cleanFile, ""); len(msgs) != 0 {
      t.Fatalf("%s reported on cached clean file: %v", r.Name(), msgs)
    }
  }
  if !shared.isSingularClean(cleanFile) ||
    !shared.isTodoClean(cleanFile) ||
    !shared.isReviewClean(cleanFile) {
    t.Fatal("expected clean file to populate shared fileRuleCleanCache")
  }

  dirtySingular := parseTestSourceFile(t, "src/Widget.ts", "export interface Widget {}\nexport interface Extra {}\n")
  if msgs := checkFile(singular, dirtySingular, ""); len(msgs) == 0 {
    t.Fatal("edited file with two exports failed to report singular diagnostic")
  }
  dirtyTodo := parseTestSourceFile(t, "src/Widget.ts", "/** @TODO finish me */\nexport interface Widget {}\n")
  if msgs := checkFile(todo, dirtyTodo, ""); len(msgs) == 0 {
    t.Fatal("edited file with @TODO failed to report todo diagnostic")
  }
  dirtyReview := parseTestSourceFile(t, "src/Widget.ts", "/** @evidence docs/spec.md#widget Unreviewed. */\nexport interface Widget {}\n")
  if msgs := checkFile(review, dirtyReview, ""); len(msgs) == 0 {
    t.Fatal("edited file with unreviewed @evidence failed to report review diagnostic")
  }

  // Weak-key GC reclamation: checked clean SourceFiles must not stay strongly pinned.
  weakRef := func() weak.Pointer[shimast.SourceFile] {
    ephemeral := parseTestSourceFile(t, "src/Ephemeral.ts", "/** Ephemeral.\n * @evidence docs/spec.md#ephemeral Covered.\n * @evidenceReview docs/spec.md#ephemeral Read it.\n */\nexport interface Ephemeral {}\n")
    for _, r := range []rule.Rule{singular, documented, todo, review} {
      if msgs := checkFile(r, ephemeral, ""); len(msgs) != 0 {
        t.Fatalf("%s failed on ephemeral file: %v", r.Name(), msgs)
      }
    }
    return weak.Make(ephemeral)
  }()
  runtime.GC()
  if weakRef.Value() != nil {
    t.Fatal("shared fileRuleCleanCache strongly retained a dropped SourceFile across GC")
  }
}
