package linthost

import (
  "testing"

  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// TestNoFloatingPromisesPreservesContextualCallbackReturns verifies a callback
// type cached for the original call cannot exclude another overload candidate.
//
// A contextually typed literal return can widen under the original signature
// while remaining narrow under a candidate-specific signature. Reusing the
// widened return as intrinsic evidence would discard a possible unsafe overload.
//
//  1. Contextually widen a callback's literal return to string.
//  2. Compare it with generic and non-generic unsafe literal-return candidates.
//  3. Assert the mismatch remains uncertain and prevents selecting the safe twin.
//
// @evidence contracts/testing.md#behavioral-verification Literal callback return context must not silently discard a possibly applicable unsafe overload.
// @evidence contracts/testing.md#independent-expectations Authored plain/generic/constrained narrow candidates require uncertainty, their broad twins require applicability, and overall selection must remain nil; the actual original callback must return string.
// @evidence contracts/testing.md#distinguishing-cases The same literal-return callback is compared under plain, explicit-generic and constrained-generic candidate pairs, preserving independently checked contextual widening.
// @evidence contracts/testing.md#execution-ownership TestNoFloatingPromisesPreservesContextualCallbackReturns asks the Checker of a program in memory for the callback's return, and calls floatingPromiseSignatureApplicability and floatingPromiseApplicableSignature, in the shared Go unit population; no compiler child, installation or native artifact build executes.
func TestNoFloatingPromisesPreservesContextualCallbackReturns(t *testing.T) {
  fixture := loadFloatingPromiseFixture(t, map[string]string{"main.ts": `interface Candidate {
  catch(onRejected: () => "narrow"): Promise<void>;
  catch(onRejected: () => string): undefined;
}
interface GenericCandidate {
  catch<T>(onRejected: () => T): Promise<void>;
  catch<T>(onRejected: () => string): undefined;
}
interface ConstrainedCandidate {
  catch<T extends "narrow">(onRejected: () => T): Promise<void>;
  catch(onRejected: () => string): undefined;
}
declare const candidate: Candidate;
declare const genericCandidate: GenericCandidate;
declare const constrainedCandidate: ConstrainedCandidate;
declare function contextual(onRejected: () => string): void;
declare function genericContextual<T>(onRejected: () => string): void;
candidate.catch(() => "narrow");
genericCandidate.catch<"narrow">(() => "narrow");
constrainedCandidate.catch(() => "narrow");
contextual(() => "narrow");
genericContextual<"narrow">(() => "narrow");
`})
  ctx, checker := fixture.ctx, fixture.ctx.Checker

  // The canonical signature widens the literal that the callback returns.
  callback := fixture.callAt("contextual(()").Arguments.Nodes[0]
  written := checker.GetSignaturesOfType(checker.GetTypeAtLocation(callback), shimchecker.SignatureKindCall)
  if len(written) != 1 {
    t.Fatalf("original callback signatures = %d, want one", len(written))
  }
  if got := checker.TypeToString(checker.GetReturnTypeOfSignature(written[0])); got != "string" {
    t.Errorf("original callback returns %s, want string", got)
  }

  for _, test := range []struct{ call, candidates string }{
    {"contextual(()", "candidate.catch"},
    {`genericContextual<"narrow">`, "genericCandidate.catch"},
    {"contextual(()", "constrainedCandidate.catch"},
  } {
    call := fixture.callAt(test.call)
    if checker.IsContextSensitive(call.Arguments.Nodes[0]) {
      t.Errorf("%s: the callback unexpectedly uses the Checker's narrow context-sensitive classification", test.candidates)
    }
    signatures := fixture.signaturesOf(fixture.callAt(test.candidates), 2)
    if got := floatingPromiseSignatureApplicability(checker, call, signatures[0]); got != floatingPromiseCallUncertain {
      t.Errorf("%s: literal-return candidate applicability = %d, want uncertain", test.candidates, got)
    }
    if got := floatingPromiseSignatureApplicability(checker, call, signatures[1]); got != floatingPromiseCallApplicable {
      t.Errorf("%s: safe candidate applicability = %d, want applicable", test.candidates, got)
    }
    if got := floatingPromiseApplicableSignature(ctx, call, signatures); got != nil {
      t.Errorf("%s: safe overload selected after discarding a context-sensitive candidate", test.candidates)
    }
  }
}
