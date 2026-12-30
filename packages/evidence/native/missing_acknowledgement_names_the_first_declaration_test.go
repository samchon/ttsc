package evidence

import (
  "testing"
)

/**
 * Verifies an obligation names the first declaration in its diagnostic.
 *
 * The complementary inventory unit tests read the inventory directly; this reads what a user
 * sees. A missing acknowledgement sends its reader to a line, and that line has
 * to be the identity's first declaration no matter which half was written
 * first.
 *
 *  1. Obligate a merged identity from a TypeScript claim, in both orders.
 *  2. Leave it unacknowledged.
 *  3. Assert the diagnostic points at line 2 either way.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule leaves a merged ISale uncited. Exactly one missing acknowledgement must name it at src/subject.ts:2, and its repair must offer both tags.
 * @evidence contracts/testing.md#independent-expectations Line 2 holds the first declaration of either authored source, so the expected location does not depend on which half comes first.
 * @evidence contracts/testing.md#distinguishing-cases The interface comes first in one source and the namespace in the other. A diagnostic that preferred one kind would name line 5 in one of them.
 * @evidence contracts/testing.md#execution-ownership TestMissingAcknowledgementNamesTheFirstDeclaration runs as a Go unit entry in the native package. runIndexRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestMissingAcknowledgementNamesTheFirstDeclaration(t *testing.T) {
  for name, source := range map[string]string{
    "interface first": `
export interface ISale {
  price: number;
}
export namespace ISale {
  export const version: string = "1";
}
`,
    "namespace first": `
export namespace ISale {
  export const version: string = "1";
}
export interface ISale {
  price: number;
}
`,
  } {
    t.Run(name, func(t *testing.T) {
      messages := runIndexRule(t, map[string]string{
        "src/claim.ts":   "export interface IClaim {}\n",
        "src/subject.ts": source,
      }, mergedIdentityReferenceConfig)
      if countProblemsContaining(messages, "Missing acknowledgement for 'ISale' (TypeScript type 'ISale' at src/subject.ts:2)") != 1 {
        t.Errorf("the obligation must name the first declaration's line, got:\n%v", messages)
      }
      assertProblemContains(t, messages, "with @evidence on a selected typescript host, building that artifact first when none does, or write @evidenceExclude on an eligible carrier when nothing here owes it.")
    })
  }
}
