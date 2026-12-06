package evidence

import (
  "encoding/json"
  "fmt"
  "strings"
  "testing"
)

/**
 * Verifies each prefix of a staged claim chain exposes exactly its own debts.
 *
 * 1. Declare uncited model, operation, test and package claims.
 * 2. Enable every prefix from none through all four claims.
 * 3. Require each enabled claim's exact targets and citation count findings.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule invokes the graph rule for five prefixes, including real package resolution through authored files. Exact claim indices, names and targets detect early reporting, hidden debts and reassignment.
 * @evidence contracts/testing.md#independent-expectations The authored requirement, declarations and two exported package accessors establish the target lists. The package claim requires one citation from the uncited test function.
 * @evidence contracts/testing.md#distinguishing-cases Zero proves disabled silence. Each prefix preserves earlier obligations. The last adds two unacknowledged accessors, one uncited host finding and a separate obligation to the same Markdown heading.
 * @evidence contracts/testing.md#execution-ownership This Go unit owns five subtests and calls the graph rule with prepared files. The installed consumer owns Prisma and SDK generation.
 */
func TestEvidenceSemanticStagedUnlockChainPreservesEveryIntermediateObligation(t *testing.T) {
  files := nestedAccessorPackage()
  files["docs/requirement.md"] = "## Requirement {#requirement}\n"
  files["src/model.ts"] = "export interface IModel {}\n"
  files["src/operation.ts"] = "export function operation(): void {}\n"
  files["src/journey.ts"] = "export function journey(): void {}\n"
  claims := []map[string]any{
    {"name": "model", "type": "typescript", "files": []string{"src/model.ts"}, "symbol": "type",
      "reference": map[string]any{"type": "markdown", "files": []string{"docs/requirement.md"}, "symbol": "h2"}},
    {"name": "operation", "type": "typescript", "files": []string{"src/operation.ts"}, "symbol": "function",
      "reference": map[string]any{"type": "typescript", "files": []string{"src/model.ts"}, "symbol": "type"}},
    {"name": "journey", "type": "typescript", "files": []string{"src/journey.ts"}, "symbol": "function",
      "reference": map[string]any{"type": "typescript", "files": []string{"src/operation.ts"}, "symbol": "function"}},
    {"name": "package", "type": "typescript", "files": []string{"src/journey.ts"}, "symbol": "function",
      "reference": []map[string]any{
        {"type": "markdown", "files": []string{"docs/requirement.md"}, "symbol": "h2"},
        {"type": "typescript", "package": "@org/api", "symbol": "function", "noEvidenceExclude": true, "singleEvidencePerSymbol": true},
      }},
  }
  targets := [][]string{
    {"docs/requirement.md#requirement"},
    {"IModel"},
    {"operation"},
    {"docs/requirement.md#requirement", "functional.health.get", "functional.reviews.erase"},
  }
  for enabled := 0; enabled <= len(claims); enabled++ {
    t.Run(fmt.Sprintf("enabled-%d", enabled), func(t *testing.T) {
      for index, claim := range claims {
        claim["disabled"] = index >= enabled
      }
      raw, err := json.Marshal(map[string]any{"claims": claims})
      if err != nil {
        t.Fatal(err)
      }
      messages := runIndexRule(t, files, string(raw))
      total := 0
      for index, claim := range claims[:enabled] {
        identity := fmt.Sprintf("Claim %d ('%s')", index+1, claim["name"])
        for _, target := range targets[index] {
          total++
          count := 0
          for _, message := range messages {
            if strings.Contains(message, identity) && strings.Contains(message, "Missing acknowledgement for '"+target+"'") {
              count++
            }
          }
          if count != 1 {
            t.Errorf("%s owes %q once, got %d: %v", identity, target, count, messages)
          }
        }
      }
      if enabled == len(claims) {
        total++
        assertProblemContains(t, messages, "Claim 4 ('package') reference 2 (typescript, symbols: function) cites 0 distinct selected evidence unit(s); singleEvidencePerSymbol requires exactly 1.")
      }
      if len(messages) != total {
        t.Errorf("want %d total diagnostics, got %v", total, messages)
      }
    })
  }
}
