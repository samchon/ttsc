package evidence

import (
  "encoding/json"
  "testing"
)

/**
 * Verifies an unknown reference key is still rejected.
 *
 * Adding two keys widens the accepted set, and a decoder that stopped checking
 * would let a typo like `packages` decode to the zero value and silently select
 * the local project instead.
 *
 *  1. Configure a misspelled key.
 *  2. Decode the configuration.
 *  3. Assert it is named as unknown.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual decodeGraphConfig and decoded native model are evaluated; this case asserts the packages misspelling remains an unknown-property failure instead of silently becoming a local reference.
 *
 * @evidence contracts/testing.md#independent-expectations The public property is package, never packages. The authored misspelling must yield an unknown-property diagnostic at its own path; this assertion does not check the offered-property list.
 *
 * @evidence contracts/testing.md#distinguishing-cases The packages misspelling remains an unknown-property failure instead of silently becoming a local reference.
 *
 * @evidence contracts/testing.md#execution-ownership TestEvidenceSemanticConfigurationStillRejectsUnknownReferenceKeys is a Go unit entry in the native test process; it decodes one in-memory JSON configuration with decodeGraphConfig, with no filesystem, package installation, artifact build or product host, and has a single case with no table.
 */
func TestEvidenceSemanticConfigurationStillRejectsUnknownReferenceKeys(t *testing.T) {
  _, problems := decodeGraphConfig(json.RawMessage(`{"claims":[{
    "type":"typescript",
    "files":["src/**"],
    "reference":{"type":"typescript","packages":"@org/api"}
  }]}`))
  assertProblemContains(t, problems, "at claims[0].reference.packages: unknown property")
}
