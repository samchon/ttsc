package evidence

import (
  "encoding/json"
  "slices"
  "strings"
  "testing"
)

/**
 * Verifies a checklist is refused beside each cardinality option it contradicts.
 *
 * These are unsatisfiable rather than merely redundant: a checklist wants every host to cite every unit, which `uniqueEvidence` forbids the moment a claim has two hosts and `singleEvidencePerSymbol` forbids the moment the population has two units. Reporting at decode matters because a one-host, one-unit graph satisfies all three by accident and would ship the contradiction until the second file arrived.
 *
 *  1. Pair the checklist with each cardinality option and with both at once.
 *  2. Decode each graph, disabled and enabled alike.
 *  3. Assert each contradiction is named on its own and both are named together.
 *
 * @evidence contracts/testing.md#behavioral-verification decodeGraphConfig refuses the checklist beside each option and beside both; the enabled and the disabled claim must return the same problems, which name each configured option and no absent one.
 *
 * @evidence contracts/testing.md#independent-expectations The documented per-host/per-item checklist obligation contradicts uniqueEvidence and singleEvidencePerSymbol. `disabled` removes a claim after decoding, so it cannot change a problem of the configuration. The texts are literals.
 *
 * @evidence contracts/testing.md#distinguishing-cases Each option alone, both together, and each of them enabled and disabled. The option that is not configured must stay unnamed.
 *
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticChecklistIsRefusedBesideTheCardinalityOptions is the selectable unit entry in packages/evidence/native, compiled beside its owning implementation in the shared Go unit process. It invokes decodeGraphConfig and its decoder/assertion helpers in process; its JSON artifact/package names are input strings and trigger no installation, artifact loader, native plugin build, or child process. Its local table variants remain owned by this entry.
 */
func TestEvidenceSemanticChecklistIsRefusedBesideTheCardinalityOptions(t *testing.T) {
  decode := func(t *testing.T, options string) []string {
    t.Helper()
    var collected []string
    for _, disabled := range []string{"false", "true"} {
      _, problems := decodeGraphConfig(json.RawMessage(`{"claims":[{
        "type":"typescript",
        "disabled":` + disabled + `,
        "files":["src/**"],
        "reference":{
          "type":"markdown",
          "files":["docs/**"],
          "checklist":true,
          ` + options + `
        }
      }]}`))
      if len(problems) == 0 {
        t.Fatalf("disabled=%s accepted a contradictory policy", disabled)
      }
      if collected != nil && !slices.Equal(collected, problems) {
        t.Fatalf("a disabled claim is judged differently:\n%s\nenabled:\n%s", strings.Join(problems, "\n"), strings.Join(collected, "\n"))
      }
      collected = problems
    }
    return collected
  }

  t.Run("uniqueEvidence", func(t *testing.T) {
    problems := decode(t, `"uniqueEvidence":true`)
    assertProblemContains(t, problems, "checklist and uniqueEvidence cannot both hold")
    if strings.Contains(strings.Join(problems, "\n"), "singleEvidencePerSymbol cannot") {
      t.Errorf("the unpaired option was reported:\n%s", strings.Join(problems, "\n"))
    }
  })
  t.Run("singleEvidencePerSymbol", func(t *testing.T) {
    problems := decode(t, `"singleEvidencePerSymbol":true`)
    assertProblemContains(t, problems, "checklist and singleEvidencePerSymbol cannot both hold")
    if strings.Contains(strings.Join(problems, "\n"), "uniqueEvidence cannot") {
      t.Errorf("the unpaired option was reported:\n%s", strings.Join(problems, "\n"))
    }
  })
  t.Run("both", func(t *testing.T) {
    problems := decode(t, `"uniqueEvidence":true,"singleEvidencePerSymbol":true`)
    assertProblemContains(t, problems, "checklist and uniqueEvidence cannot both hold")
    assertProblemContains(t, problems, "checklist and singleEvidencePerSymbol cannot both hold")
  })
}
