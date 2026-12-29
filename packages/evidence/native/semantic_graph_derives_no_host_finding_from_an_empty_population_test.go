package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies cardinality derives nothing from a loaded document that holds no
 * selected unit.
 *
 * The population is reported as empty on its own. A finding per host on top of
 * it would ask each host to cite a unit that does not exist.
 *
 * 1. Select one TypeScript function and a Markdown document with no heading.
 * 2. Require exactly one Markdown unit per selected symbol.
 * 3. Require the empty population to be named without a finding for the host.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check reports that the Markdown h2 population is empty without deriving a singleEvidencePerSymbol finding on sell.
 * @evidence contracts/testing.md#independent-expectations The heading-free literal document has zero selected h2 units, so the named population failure is valid while the exactly-one host cardinality message is forbidden.
 * @evidence contracts/testing.md#distinguishing-cases A present document containing prose differs from an unreadable root and from a glob that matches no file; exactly one empty-population finding must be reported without any derived host cardinality finding.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticGraphDerivesNoHostFindingFromAnEmptyPopulation owns these assertions. runIndexRule parses sell and loads the prose document through the input reader, then calls graphRule.Check with singleEvidencePerSymbol enabled.
 */
func TestEvidenceSemanticGraphDerivesNoHostFindingFromAnEmptyPopulation(t *testing.T) {
  files := map[string]string{
    "docs/spec.md": "Prose with no heading the selector accepts.\n",
    "src/sale.ts":  "export function sell(): void {}\n",
  }
  messages := runIndexRule(t, files, "{\"claims\":[{\"type\":\"typescript\",\"files\":[\"src/**/*.ts\"],\"symbol\":\"function\",\"reference\":{\"type\":\"markdown\",\"files\":[\"docs/**\"],\"symbol\":\"h2\",\"singleEvidencePerSymbol\":true}}]}")
  if len(messages) != 1 || !strings.Contains(messages[0], "found no selected evidence units") {
    t.Fatalf("expected exactly one empty-population finding, got %d:\n%s", len(messages), strings.Join(messages, "\n"))
  }
  if countProblemsContaining(messages, "singleEvidencePerSymbol requires exactly 1") != 0 {
    t.Fatalf("an empty population was reported again for its host:\n%s", strings.Join(messages, "\n"))
  }
}
