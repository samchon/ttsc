package evidence

import (
  "reflect"
  "strings"
  "testing"
)

/**
 * Verifies how the native side reads what the Prisma schema loader wrote.
 *
 * The loader runs in another process, so its answer is text until this side
 * decodes it. A field dropped here changes every fingerprint or citation of a
 * schema, and an answer that fits no request must never read like a schema
 * without models.
 *
 *  1. Decode a parsed set and require its documentation and digests unchanged.
 *  2. Decode a rejected set and require its message and digest.
 *  3. Require a contract failure for zero sets, two sets and a foreign identity.
 *  4. Require the reason of an answer that is not JSON.
 *
 * @evidence contracts/testing.md#behavioral-verification normalizePrismaSet and prismaOutcomeOf turn a literal answer into one outcome. A parsed set keeps the model's and the field's documentation, symbol and digest, and a rejection its located message and digest. Five foreign answers name the reinstallation, and truncated output reports invalid JSON.
 * @evidence contracts/testing.md#independent-expectations The JSON text and the expected Go literal are both written by hand from the loader's documented shape, so a renamed member on this side breaks the comparison.
 * @evidence contracts/testing.md#distinguishing-cases A documentation with a line break and an empty one, a parsed and a rejected set, and each foreign answer differ in one member from an accepted one.
 * @evidence contracts/testing.md#execution-ownership The answer is supplied as text and decoded in the Go test process. No Node process starts; test-evidence owns what the loader answers, and TestEvidenceBridge what the process is asked.
 */
func TestPrismaLoaderAnswersBecomeOneSchemaOutcome(t *testing.T) {
  outcomeOf := func(answer string) (prismaSetOutcome, string) {
    t.Helper()
    result, err := normalizePrismaSet(answering(answer), "", nil, nil)
    if err != nil {
      t.Fatalf("%s: %v", answer, err)
    }
    return prismaOutcomeOf(result)
  }

  parsed, problem := outcomeOf(`{"documents":[{"id":"schema","digest":"set","models":[
    {"name":"Extra","documentation":"An extra row.\n@evidence docs/spec.md#extra It is stored here.","digest":"model",
     "fields":[{"name":"id","symbol":"column","documentation":"","digest":"field"}]}]}],"problems":[]}`)
  want := prismaSetOutcome{digest: "set", Models: []prismaModel{{
    Name:          "Extra",
    Documentation: "An extra row.\n@evidence docs/spec.md#extra It is stored here.",
    Digest:        "model",
    Fields:        []prismaField{{Name: "id", Symbol: "column", Digest: "field"}},
  }}}
  if problem != "" || !reflect.DeepEqual(parsed, want) {
    t.Errorf("parsed set: %#v %q, want %#v", parsed, problem, want)
  }

  rejected, problem := outcomeOf(`{"documents":[],"problems":[{"id":"schema","message":"prisma/schema.prisma:7 is invalid","digest":"set"}]}`)
  want = prismaSetOutcome{Rejected: true, Problem: "prisma/schema.prisma:7 is invalid", digest: "set"}
  if problem != "" || !reflect.DeepEqual(rejected, want) {
    t.Errorf("rejected set: %#v %q, want %#v", rejected, problem, want)
  }

  for answer, reason := range map[string]string{
    `{}`: "answered 0 schema sets",
    `{"documents":[{"id":"schema"},{"id":"schema"}]}`:              "answered 2 schema sets",
    `{"documents":[{"id":"schema"}],"problems":[{"id":"schema"}]}`: "answered 2 schema sets",
    `{"documents":[{"id":"other"}]}`:                               "returned an unconfigured schema set 'other'",
    `{"problems":[{"id":"other"}]}`:                                "rejected an unconfigured schema set 'other'",
  } {
    outcome, problem := outcomeOf(answer)
    if !strings.Contains(problem, reason) || !strings.Contains(problem, "Reinstall @ttsc/evidence") {
      t.Errorf("%s: problem = %q, want %q and the remedy", answer, problem, reason)
    }
    if !reflect.DeepEqual(outcome, prismaSetOutcome{}) {
      t.Errorf("%s: a foreign answer left %#v", answer, outcome)
    }
  }

  if _, err := normalizePrismaSet(answering(`{"documents":[`), "", nil, nil); err == nil ||
    !strings.Contains(err.Error(), "Prisma schema loader returned invalid JSON: ") {
    t.Errorf("truncated output: %v", err)
  }
}
