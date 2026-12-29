package evidence

import (
  "slices"
  "sort"
  "strings"
  "testing"
)

/**
 * TestEvidenceSemanticGraphMaterializesAllCallableForms verifies graph materializes all callable forms.
 *
 * This unit alone owns the transferred declaration literals and their actual
 * parser and graph-rule assertions.
 *
 * 1. Materialize the unchanged original declaration and claim files.
 * 2. Evaluate the original claim and reference options.
 * 3. Require no finding, then append the original uncited declaration control and require exactly its literal finding.
 * 4. Remove all citations from the claim and require the exact complete set of all 11 callable obligations.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule evaluates the original graph with no findings, requires exactly the authored appended control, restores the source, then requires all 11 independently named callable obligations when all citations are removed.
 * @evidence contracts/testing.md#independent-expectations All 11 supported callable declaration identities are cited explicitly; the silent original fixture contrasts the original appended uncited declaration and a full uncited claim with an independently listed 11-item obligation set, so an empty or partial population cannot pass.
 * @evidence contracts/testing.md#distinguishing-cases Top-level declarations, arrows, expressions, instance/static methods and callable fields, plus namespace functions and arrows must all materialize and resolve.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticGraphMaterializesAllCallableForms is a selectable native Go unit entry. runIndexRule holds the authored modules in memory, parses them with the TypeScript parser shim and calls graphRule.Check in-process, three times (full fixture, original appended control, then uncited claim); independent named subcases preserve later observations after another subcase fails; no consumer install, native plugin build or product process is launched.
 */
func TestEvidenceSemanticGraphMaterializesAllCallableForms(t *testing.T) {
  files := map[string]string{
    "src/contracts.ts": "export function declared(): void {}\nexport const arrow = (): void => {};\nexport const expression = function (): void {};\n\nexport class Service {\n  public run(): void {}\n  public execute = (): void => {};\n  public callback!: () => void;\n  public static create(): Service { return new Service(); }\n  public static restore = function (): Service { return new Service(); };\n  public static provider?: () => Service;\n}\n\nexport namespace Orders {\n  export function open(): void {}\n  export const close = (): void => {};\n}\n",
    "src/claim.ts":     "import type { Orders, Service, arrow, declared, expression } from \"./contracts.js\";\n\n/**\n * @evidence {@link declared} Covers the exported function declaration.\n * @evidence {@link arrow} Covers the exported arrow function.\n * @evidence {@link expression} Covers the exported function expression.\n * @evidence {@link Service.prototype.run} Covers the public instance method.\n * @evidence {@link Service.prototype.execute} Covers the public function field.\n * @evidence {@link Service.prototype.callback} Covers the direct function-typed field.\n * @evidence {@link Service.create} Covers the public static method.\n * @evidence {@link Service.restore} Covers the public static function field.\n * @evidence {@link Service.provider} Covers the static function-typed field.\n * @evidence {@link Orders.open} Covers the namespace function.\n * @evidence {@link Orders.close} Covers the namespace arrow function.\n */\nexport interface IClaim {}\n",
  }
  config := "{\"claims\":[{\"type\":\"typescript\",\"files\":[\"src/claim.ts\"],\"symbol\":\"type\",\"reference\":{\"type\":\"typescript\",\"files\":[\"src/contracts.ts\"],\"symbol\":\"function\"}}]}"
  t.Run("original", func(t *testing.T) {
    messages := runIndexRule(t, files, config)
    if len(messages) != 0 {
      t.Fatalf("the complete original declaration fixture must have no finding: %v", messages)
    }
  })
  originalContracts := files["src/contracts.ts"]
  files["src/contracts.ts"] += "\nexport function boundaryCallableUncited(): void {}\n"
  t.Run("uncited_control", func(t *testing.T) {
    control := runIndexRule(t, files, config)
    if len(control) != 1 || !strings.Contains(control[0], "Missing acknowledgement for 'boundaryCallableUncited'") {
      t.Fatalf("the original uncited declaration control must be the only finding: %v", control)
    }
  })
  files["src/contracts.ts"] = originalContracts
  files["src/claim.ts"] = "export interface IClaim {}\n"
  t.Run("citations_removed", func(t *testing.T) {
    missing := runIndexRule(t, files, config)
    got := make([]string, 0, len(missing))
    for _, message := range missing {
      match := missingAcknowledgement.FindStringSubmatch(message)
      if match == nil {
        t.Fatalf("unexpected non-obligation diagnostic: %s", message)
      }
      got = append(got, match[1])
    }
    sort.Strings(got)
    want := []string{
      "Orders.close",
      "Orders.open",
      "Service.create",
      "Service.prototype.callback",
      "Service.prototype.execute",
      "Service.prototype.run",
      "Service.provider",
      "Service.restore",
      "arrow",
      "declared",
      "expression",
    }
    if !slices.Equal(got, want) {
      t.Fatalf("uncited claim owed %v, want %v", got, want)
    }
  })
}
