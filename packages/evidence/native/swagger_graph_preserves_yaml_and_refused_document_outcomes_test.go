package evidence

import "testing"

/**
 * Verifies the real Swagger normalizer's YAML and refusal results reach the graph.
 *
 *  1. Cover a Swagger 2 YAML POST operation with its canonical citation.
 *  2. Select an unsupported OpenAPI version with the same citation.
 *  3. Require the actual refusal category and source without an empty-population finding.
 *
 * @evidence contracts/testing.md#behavioral-verification The native graph rule invokes its built normalizer against both physical documents. The YAML citation passes. The other source reports api/openapi.json and the @typia/interface OpenApi.IDocument contract.
 * @evidence contracts/testing.md#independent-expectations The authored POST and its citation establish the successful graph. The unsupported version is deliberately outside the supported document contract.
 * @evidence contracts/testing.md#distinguishing-cases Valid YAML normalization and typed JSON refusal distinguish an actual rejected source from a clean or empty normalized graph.
 * @evidence contracts/testing.md#execution-ownership The Go unit drives the native graph rule and real Node parser bridge in a workspace-local fixture. No compiler or installed consumer starts.
 */
func TestSwaggerGraphPreservesYAMLAndRefusedDocumentOutcomes(t *testing.T) {
  root := swaggerBridgeRoot(t, "{}")
  const source = `/** @evidence POST:/members Creates a member. */
export interface IMemberCreation {}
`
  const yaml = `swagger: "2.0"
info:
  title: Members
  version: "1.0.0"
paths:
  /members:
    post:
      operationId: members.create
      responses:
        "201":
          description: Created
`
  const invalid = `{"openapi":"4.0.0","info":{"title":"Invalid","version":"1.0.0"},"paths":{}}`
  run := func(file string, text string) []string {
    return runIndexRuleAtRoot(t, root, map[string]string{
      "src/member.ts": source,
      file:            text,
    }, `{"claims":[{"type":"typescript","files":["src/member.ts"],"symbol":"type",
      "reference":{"type":"swagger","file":"`+file+`"}}]}`)
  }
  assertNoProblems(t, run("api/swagger.yaml", yaml))

  refused := run("api/openapi.json", invalid)
  assertProblemContains(t, refused, "api/openapi.json")
  assertProblemContains(t, refused, "@typia/interface OpenApi.IDocument")
  for _, unrelated := range []string{"materialized no selected evidence units", "Missing acknowledgement"} {
    if countProblemsContaining(refused, unrelated) != 0 {
      t.Fatalf("the normalizer refusal must retain its own category: %v", refused)
    }
  }
}
