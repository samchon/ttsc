package linthost

import "testing"

// TestNoPromiseInFireEvent verifies testing-library no-promise-in-fire-event
// reports an async query passed to fireEvent without an await.
//
// Event helpers take the element itself, so the promise of a findBy query is no
// target. The rule once reported the awaited query instead.
//
//  1. Import fireEvent and screen and call fireEvent with a findBy query.
//  2. Run only the rule through the testing-library assertion helper.
//  3. Assert the exact finding, then that the awaited query and the synchronous
//     getBy form report nothing.
//
// @evidence contracts/testing.md#behavioral-verification The owning engine and Testing Library assertion helpers verify fireEvent with the promise of a findBy query is reported; exact normalized findings reject extra or missing results.
// @evidence contracts/testing.md#independent-expectations The documents of the upstream rule list the bare async query as incorrect and the awaited one as correct.
// @evidence contracts/testing.md#distinguishing-cases The awaited query and the synchronous getBy target both give an element and are asserted clean.
// @evidence contracts/testing.md#execution-ownership TestNoPromiseInFireEvent assertTestingLibraryFindings parses the source as TSX under a virtual component.test.tsx path and runs NewEngineWithResolver over it with only no-promise-in-fire-event enabled: the findBy source must yield one exact triple and the source with the awaited and the getBy target must yield none. No DOM runtime, installed consumer, native build or product child host runs.
func TestNoPromiseInFireEvent(t *testing.T) {
  source := `
import { fireEvent, screen } from "@testing-library/react";

async function testCase() {
  fireEvent.click(screen.findByRole("button"));
}
`
  assertTestingLibraryFindings(t, source, RuleConfig{
    "testing-library/no-promise-in-fire-event": SeverityError,
  }, []ruleExpectation{
    {Rule: "testing-library/no-promise-in-fire-event", Severity: SeverityError, Line: 5},
  })
  assertTestingLibraryFindings(t, "import { fireEvent, screen } from \"@testing-library/react\"; async function testCase() { fireEvent.click(await screen.findByRole(\"button\")); fireEvent.click(screen.getByRole(\"button\")); }\n", RuleConfig{
    "testing-library/no-promise-in-fire-event": SeverityError,
  }, nil)
}
