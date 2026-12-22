package evidence

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestSwaggerEffectiveContractsExpireOperationReviews verifies the digest an
// operation arrives with decides whether its review still holds.
//
//  1. Review two operations under the digests of one answer.
//  2. Keep both reviews for an answer with the same digests.
//  3. Move one digest and require its review alone to expire.
//
// @evidence contracts/testing.md#behavioral-verification swaggerUnitsFromOutcome, newScopeIndex, materializeClaimStates and evaluateEvidenceGraph judge two reviewed operations. Unmoved digests stay silent, and a moved one reports Stale @evidenceReview for its own operation without naming the sibling.
// @evidence contracts/testing.md#independent-expectations The review tokens are taken from the first answer as fixture setup. Which digest moves is authored, so the accepted and the stale verdict follow from the input alone.
// @evidence contracts/testing.md#distinguishing-cases The unmoved answer lists the operations in the other order, which must not expire a review. The sibling of the moved operation shows that no document-wide value takes part.
// @evidence contracts/testing.md#execution-ownership Literal operations are evaluated in the Go test process and no normalizer runs. test_swagger_operation_digests_cover_effective_contracts proves which contract edits move a digest.
func TestSwaggerEffectiveContractsExpireOperationReviews(t *testing.T) {
  inventoryOf := func(operations ...swaggerOperation) *artifactInventory {
    t.Helper()
    inventory := &artifactInventory{Path: "api.json", Type: artifactSwagger}
    if problems := swaggerUnitsFromOutcome("api.json", inventory, swaggerDocumentOutcome{Operations: operations}); len(problems) != 0 || len(inventory.Units) != 2 {
      t.Fatalf("operation population: %v / %#v", problems, inventory)
    }
    return inventory
  }
  reviewed := swaggerOperation{Method: "get", Path: "/a", Digest: "one"}
  moved := swaggerOperation{Method: "get", Path: "/a", Digest: "two"}
  isolated := swaggerOperation{Method: "get", Path: "/isolated", Digest: "isolated"}

  tokens := map[string]string{}
  original := inventoryOf(reviewed, isolated)
  index := newScopeIndex(original.Units)
  for _, unit := range original.Units {
    tokens[unit.Target] = index.fingerprint(unit.ID)
  }
  config, problems := decodeGraphConfig(json.RawMessage(`{"claims":[{"type":"typescript","files":["src/ref.ts"],"symbol":"type","reference":{"type":"swagger","file":"api.json","requireReview":true}}]}`))
  if len(problems) != 0 {
    t.Fatal(problems)
  }
  judge := func(inventory *artifactInventory) string {
    host := parseTypeScriptInventory(t, "src/ref.ts", "/**\n * @evidence GET:/a Implements the operation.\n * @evidenceReview GET:/a #"+tokens["GET:/a"]+" Reviewed server and security.\n * @evidence GET:/isolated Implements the isolated operation.\n * @evidenceReview GET:/isolated #"+tokens["GET:/isolated"]+" Reviewed the independent override.\n */\nexport interface Ref {}")
    loader := newTypeScriptLoader("", map[string]*artifactInventory{"src/ref.ts": host})
    states, diagnostics := materializeClaimStates(anchoredGraph("", config), map[string]*artifactInventory{}, map[string]*artifactInventory{}, map[string]*artifactInventory{"api.json": inventory}, map[string]*artifactInventory{"src/ref.ts": host}, loader)
    return strings.Join(problemMessages(append(diagnostics, evaluateEvidenceGraph(states, loader)...)), "\n")
  }

  if messages := judge(inventoryOf(isolated, reviewed)); messages != "" {
    t.Errorf("unmoved digests must retain both reviews: %s", messages)
  }
  messages := judge(inventoryOf(moved, isolated))
  if !strings.Contains(messages, "Stale @evidenceReview for 'GET:/a'") {
    t.Errorf("a moved digest did not expire its review: %s", messages)
  }
  if strings.Contains(messages, "for 'GET:/isolated'") {
    t.Errorf("a moved digest expired its sibling's review: %s", messages)
  }
}
