package evidence

import "testing"

/**
 * Verifies options of another JSON type are refused with one message.
 *
 * A value that decodes to nothing would restore the default selection, and the
 * author would believe that the written one applies.
 *
 * 1. Give evidence/documented an array, a string and null as its options.
 * 2. Require one diagnostic that names the rule and the object it expects.
 *
 * @evidence contracts/testing.md#behavioral-verification runDocumentedRule decodes each value and reports it, and no value may report the undocumented export instead.
 * @evidence contracts/testing.md#independent-expectations Options are one object by the published type, so the message is a literal.
 * @evidence contracts/testing.md#distinguishing-cases An array and a string fail to decode into the options, while null decodes and leaves them empty.
 * @evidence contracts/testing.md#execution-ownership TestDocumentedRefusesOptionsThatAreNoObject is a Go unit entry that parses one source in process.
 */
func TestDocumentedRefusesOptionsThatAreNoObject(t *testing.T) {
  for _, options := range []string{`[]`, `"type"`, `null`} {
    assertReported(t, runDocumentedRule(t, "src/parse.ts", "export function parse(): void {}\n", options),
      "Invalid evidence/documented configuration: expected an ITtscEvidenceDocumentedConfig object")
  }
}
