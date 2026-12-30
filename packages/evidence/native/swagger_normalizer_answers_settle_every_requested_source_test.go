package evidence

import (
  "reflect"
  "strings"
  "testing"
)

/**
 * Verifies one normalizer answer settles each requested Swagger source once.
 *
 * The normalizer runs in another process, so its answer is text until this side
 * decodes it. A source it refused, forgot or answered twice must be reported,
 * because each of them would otherwise read like a document that owes nothing.
 *
 *  1. Decode one answer with a document, a rejection, a repeated and two foreign sources.
 *  2. Require the operation and its digest, and a diagnostic for every other entry.
 *  3. Require each settled source to be remembered under the digest it came with.
 *  4. Require the reason of an answer that is not JSON.
 *
 * @evidence contracts/testing.md#behavioral-verification normalizeSwaggerSources and settleSwaggerAnswer give the good source its POST unit with the operation digest, and mark the refused and the forgotten source as failed. Six diagnostics name the refusal with its source and the OpenApi.IDocument contract, the repeated, both foreign and the forgotten source. The cache then answers the two settled digests.
 * @evidence contracts/testing.md#independent-expectations The answer is hand-written JSON and every expected text names a source or an entry of it. The refusal carries no missing-coverage or empty-population finding, since a refused document has its own category.
 * @evidence contracts/testing.md#distinguishing-cases The good source stays free of problems beside every bad one. The repeated answer carries another operation, which must not be added. A digest left out by the normalizer is remembered nowhere.
 * @evidence contracts/testing.md#execution-ownership The answer is supplied as text and settled in the Go test process with an isolated cache. No Node process starts; test-evidence owns what the normalizer answers, and TestEvidenceBridge what the process is asked.
 */
func TestSwaggerNormalizerAnswersSettleEveryRequestedSource(t *testing.T) {
  pending := []string{"good.json", "conflict.json", "refused.json", "unread.json", "forgotten.json"}
  config := swaggerCacheConfig(t, pending...)
  memory := newEvidenceMemory()
  inventories := map[string]*artifactInventory{}
  for _, source := range pending {
    inventories[source] = &artifactInventory{Path: source, Type: artifactSwagger}
  }
  result, err := normalizeSwaggerSources(answering(`{"documents":[
    {"source":"good.json","digest":"good","operations":[{"method":"post","path":"/members","digest":"operation"}]},
    {"source":"good.json","digest":"again","operations":[{"method":"get","path":"/again","digest":"again"}]},
    {"source":"conflict.json","digest":"conflict","operations":[{"method":"get","path":"/conflict","digest":"conflict-op"}]},
    {"source":"foreign.json","digest":"foreign","operations":[]}
  ],"problems":[
    {"source":"conflict.json","digest":"conflict-bad","message":"late conflict failure"},
    {"source":"refused.json","digest":"refused","message":"version 4.0.0 is not supported"},
    {"source":"refused.json","digest":"refused-again","message":"second refusal"},
    {"source":"unread.json","digest":"","message":"no such file"},
    {"source":"stranger.json","digest":"stranger","message":"unknown"}
  ]}`), "", nil, nil)
  if err != nil {
    t.Fatal(err)
  }

  problems := problemMessages(settleSwaggerAnswer("", config, evidenceSession{memory: memory}, inventories, pending, result))
  for _, expected := range []string{
    "returned source 'good.json' more than once",
    "returned source 'conflict.json' more than once",
    "returned source 'refused.json' more than once",
    "returned an unconfigured source 'foreign.json'",
    "could not normalize Swagger source 'refused.json' to @typia/interface OpenApi.IDocument: version 4.0.0 is not supported",
    "could not normalize Swagger source 'unread.json'",
    "rejected an unconfigured source 'stranger.json'",
    "returned no result for 'forgotten.json'",
  } {
    if count := countProblemsContaining(problems, expected); count != 1 {
      t.Errorf("%q was reported %d times in %v", expected, count, problems)
    }
  }
  if len(problems) != 8 {
    t.Errorf("want one diagnostic for each bad entry, got %v", problems)
  }

  good := inventories["good.json"]
  if len(good.Units) != 1 || good.Units[0].Target != "POST:/members" || good.Units[0].Digest != "operation" || good.LoadFailed || len(good.Problems) != 0 {
    t.Errorf("the good source must keep its first answer alone: %#v", good)
  }
  conflict := inventories["conflict.json"]
  if len(conflict.Units) != 1 || conflict.Units[0].Target != "GET:/conflict" || conflict.LoadFailed || len(conflict.Problems) != 0 {
    t.Errorf("a source answered as both document and problem must keep its first answer alone: %#v", conflict)
  }
  for _, source := range pending[2:] {
    if inventory := inventories[source]; !inventory.LoadFailed || len(inventory.Units) != 0 || len(inventory.Problems) != 1 {
      t.Errorf("%s must be a failed inventory: %#v", source, inventory)
    }
  }

  documents := memory.documents
  if outcome, hit := documents.lookup("good"); !hit ||
    !reflect.DeepEqual(outcome.Operations, []swaggerOperation{{Method: "post", Path: "/members", Digest: "operation"}}) {
    t.Errorf("the good answer was remembered as %#v, %v", outcome, hit)
  }
  if outcome, hit := documents.lookup("conflict"); !hit || outcome.Rejected ||
    !reflect.DeepEqual(outcome.Operations, []swaggerOperation{{Method: "get", Path: "/conflict", Digest: "conflict-op"}}) {
    t.Errorf("the conflict source must keep its first settled answer: %#v, %v", outcome, hit)
  }
  if outcome, hit := documents.lookup("refused"); !hit || !outcome.Rejected || outcome.Problem != "version 4.0.0 is not supported" {
    t.Errorf("the refusal was remembered as %#v, %v", outcome, hit)
  }
  if len(documents.entries) != 3 {
    t.Errorf("only settled digests may be remembered: %v", documents.order)
  }

  if _, err := normalizeSwaggerSources(answering(`not json`), "", nil, nil); err == nil ||
    !strings.Contains(err.Error(), "Swagger normalizer returned invalid JSON: ") {
    t.Errorf("malformed output: %v", err)
  }
}
