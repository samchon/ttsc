package evidence

import (
  "testing"
)

/**
 * Verifies exclusions can leave a TypeScript claim with zero matched paths.
 *
 * This is the benchmark controller boundary: `HealthController.ts` is a real
 * exported controller but is intentionally outside the evidence claim. Once
 * that exact exclusion removes the only path, its references must not load.
 *
 *  1. Match all controller files and exclude exactly `HealthController.ts`.
 *  2. Supply HealthController as the only controller and an unreadable reference.
 *  3. Assert the resulting healthy zero-path claim is inactive and silent.
 *  4. Remove the exclusion and assert the reference is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule judges a claim whose only controller is excluded and must report nothing. Without the exclusion the same claim must report the root `missing-docs` of its reference.
 * @evidence contracts/testing.md#independent-expectations Once the exclusion removes the only path, the claim owes nothing and its reference must not load. The reference names a root that does not exist, so loading it is visible.
 * @evidence contracts/testing.md#distinguishing-cases The two runs differ in the exclusion alone, so a glob that matches no controller cannot pass.
 * @evidence contracts/testing.md#execution-ownership TestTypeScriptClaimWithOnlyExcludedHealthControllerIsInactive runs as a Go unit entry in the native package. runIndexRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestTypeScriptClaimWithOnlyExcludedHealthControllerIsInactive(t *testing.T) {
  check := func(excluded string) []string {
    t.Helper()
    return runIndexRule(t, map[string]string{
      "src/controllers/HealthController.ts": `
export class HealthController {
  public get(): string {
    return "ok";
  }
}
`,
    }, `{"claims":[{
      "type":"typescript",
      "files":["src/controllers/**/*.ts"`+excluded+`],
      "symbol":"function",
      "reference":{
        "type":"markdown",
        "root":"missing-docs",
        "files":["**/*.md"],
        "symbol":"h2"
      }
    }]}`)
  }
  assertNoProblems(t, check(`,"!src/controllers/HealthController.ts"`))
  assertProblemContains(t, check(""), "missing-docs")
}
