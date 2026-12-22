package linthost

import "testing"

// TestRuleCorpusUnicornPreferOptionalCatchBinding verifies
// unicorn/prefer-optional-catch-binding reports the seven authored catch bindings
// whose declared variables are never referenced, six names and one pattern.
//
// The rule resolves binding usage through the TypeScript checker, so this
// fixture pins the four cases the old name-allow-list plus raw-text scan
// missed — bindings named `err` and `exception`, a comment that spells the
// name, and a string literal that spells the name — alongside the canonical
// `e` case and a nested shadow that leaves the catch binding unused. Its
// negative twins are genuine references that must not report: `log(err)`, and
// `log(label)`, where the pattern also binds an unused name.
//
// 1. Load the annotated fixture and enable the named rule under default options.
// 2. Run the rule through the real Program/checker snapshot path.
// 3. Assert exactly the seven annotated catch bindings are reported.
//
// @evidence contracts/testing.md#behavioral-verification Actual checker-backed snapshots compare seven independently annotated catch-binding diagnostics, detecting name allow-lists or raw-text references instead of binding usage.
// @evidence contracts/testing.md#independent-expectations The supported unused-catch-binding policy and TypeScript lexical reference identity establish source-authored expected triples.
// @evidence contracts/testing.md#distinguishing-cases err/exception/error/e and a nested shadow remain unused despite comments or string spellings; an unused pattern reports; a genuine log(err) reference and a pattern with one used name stay clean.
// @evidence contracts/testing.md#execution-ownership TestRuleCorpusUnicornPreferOptionalCatchBinding owns this authored source matrix as one discoverable Go unit entry. The engine and checker-backed snapshot execute in the shared Go process with temporary fixtures; no installed consumer, native build or child product host runs.
func TestRuleCorpusUnicornPreferOptionalCatchBinding(t *testing.T) {
  source := "declare function f(): void;\ndeclare function g(): void;\ndeclare function log(value: unknown): void;\n\n// A binding named `err` is unused: the dropped two-name allow-list used to\n// miss every name other than `e`/`error`.\ntry {\n  f();\n  // expect: unicorn/prefer-optional-catch-binding error\n} catch (err) {\n  g();\n}\n\n// A binding named `exception` is also outside the old allow-list.\ntry {\n  f();\n  // expect: unicorn/prefer-optional-catch-binding error\n} catch (exception) {\n  g();\n}\n\n// A comment that spells the binding name is not a reference; the old raw-text\n// scan treated it as a use and stayed silent.\ntry {\n  f();\n  // expect: unicorn/prefer-optional-catch-binding error\n} catch (error) {\n  // swallow the error\n  g();\n}\n\n// A string literal containing the binding name is not a reference either.\ntry {\n  f();\n  // expect: unicorn/prefer-optional-catch-binding error\n} catch (error) {\n  g();\n  log(\"error\");\n}\n\n// The canonical `e` case from the original fixture still reports.\ntry {\n  f();\n  // expect: unicorn/prefer-optional-catch-binding error\n} catch (e) {\n  g();\n}\n\n// A nested shadow rebinds `error`; the inner references resolve to the inner\n// declaration, so the catch binding itself stays unused and is reported.\ntry {\n  f();\n  // expect: unicorn/prefer-optional-catch-binding error\n} catch (error) {\n  {\n    const error = 1;\n    log(error);\n  }\n}\n\n// A pattern whose names are all unused binds nothing the clause needs.\ntry {\n  f();\n  // expect: unicorn/prefer-optional-catch-binding error\n} catch ({ message, name: label }: any) {\n  g();\n}\n\n// Genuine use: `log(err)` references the binding, so nothing is reported.\ntry {\n  f();\n} catch (err) {\n  log(err);\n}\n\n// One used name of a pattern keeps the whole pattern.\ntry {\n  f();\n} catch ({ message, name: label }: any) {\n  log(label);\n}\n"

  expected := parseRuleExpectations(t, source)
  if len(expected) == 0 {
    t.Fatal("unicorn-prefer-optional-catch-binding.ts has no rule expectations")
  }
  _, _, findings := runRuleFindingsSnapshotFile(
    t,
    "unicorn/prefer-optional-catch-binding",
    "unicorn-prefer-optional-catch-binding.ts",
    source,
    nil,
  )
  if len(findings) != len(expected) {
    t.Fatalf("want %v, got %+v", expected, findings)
  }
  actual := normalizeRuleFindings(findings[0].File, findings)
  for index := range expected {
    if actual[index] != expected[index] {
      t.Fatalf(
        "[%d]: want %+v, got %+v; all findings=%+v",
        index,
        expected[index],
        actual[index],
        actual,
      )
    }
  }
}
