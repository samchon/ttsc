package linthost

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestNoFloatingPromisesPreservesCandidateContextLiterals verifies a type
// cached under the canonical call cannot exclude an overload that would
// contextually type the same literal differently.
//
// Checker.IsContextSensitive intentionally tracks nested untyped functions,
// not every expression affected by contextual typing. Plain literals, wrapper
// expressions, callback return literals, and generic calls with contextual
// return inference must therefore remain uncertain in candidate proofs.
//
//  1. Write calls whose arguments take their type from the canonical signature,
//     and overloads that would type the same arguments in another way.
//  2. Assert the Checker classifies each argument as its row says.
//  3. Assert each overload stays uncertain for each call and none is selected.
//  4. Assert an ordinary type assertion proves its broad overload alone.
//
// @evidence contracts/testing.md#behavioral-verification Candidate selection must not accept evidence widened by another signature's context.
// @evidence contracts/testing.md#independent-expectations Ten authored literal/wrapper/const-context candidates require uncertainty and no selected signature; the ordinary asserted broad callback requires narrow-incompatible, broad-applicable and exact broad signature identity.
// @evidence contracts/testing.md#distinguishing-cases Array/object-return/template literals, generics, await/non-null wrappers and const assertions contrast with an ordinary explicit type assertion; original checker shape guards independently establish fixture context.
// @evidence contracts/testing.md#execution-ownership TestNoFloatingPromisesPreservesCandidateContextLiterals calls floatingPromiseSignatureApplicability and floatingPromiseApplicableSignature on a program in memory in the shared Go unit population; no compiler child, installation or native artifact build executes.
func TestNoFloatingPromisesPreservesCandidateContextLiterals(t *testing.T) {
  source := `interface ArrayCandidate {
  then(value: [1, 2], onRejected: () => void): Promise<void>;
  then(value: number[], onRejected: () => void): undefined;
}
interface GenericArrayCandidate {
  then<T = undefined>(value: [1, 2], onRejected: () => T): Promise<void>;
  then<T = undefined>(value: number[], onRejected: () => T): undefined;
}
interface CallbackCandidate {
  catch(onRejected: (reason: unknown) => { kind: "narrow" }): Promise<void>;
  catch(onRejected: (reason: unknown) => { kind: string }): undefined;
}
interface GenericCallbackCandidate {
  catch<T = undefined>(onRejected: (reason: unknown) => { kind: "narrow" }): Promise<void>;
  catch<T = undefined>(onRejected: (reason: unknown) => { kind: string }): undefined;
}
interface TemplateCandidate {
  then(value: __BACKTICK__item-${number}__BACKTICK__, onRejected: () => void): Promise<void>;
  then(value: string, onRejected: () => void): undefined;
}
interface GenericTemplateCandidate {
  then<T = undefined>(value: __BACKTICK__item-${number}__BACKTICK__, onRejected: () => T): Promise<void>;
  then<T = undefined>(value: string, onRejected: () => T): undefined;
}
interface ConstAssertionCandidate {
  then(value: { callback: (input: "narrow") => "narrow" }, onRejected: () => void): Promise<void>;
  then(value: { callback: (input: string) => string }, onRejected: () => void): undefined;
}
declare const arrayCandidate: ArrayCandidate;
declare const genericArrayCandidate: GenericArrayCandidate;
declare const callbackCandidate: CallbackCandidate;
declare const genericCallbackCandidate: GenericCallbackCandidate;
declare const templateCandidate: TemplateCandidate;
declare const genericTemplateCandidate: GenericTemplateCandidate;
declare const constAssertionCandidate: ConstAssertionCandidate;
arrayCandidate.then([1, 2], () => undefined);
genericArrayCandidate.then([1, 2], () => undefined);
callbackCandidate.catch((reason: unknown): { kind: "narrow" } => ({ kind: "narrow" }));
genericCallbackCandidate.catch((reason: unknown): { kind: "narrow" } => ({ kind: "narrow" }));
templateCandidate.then(__BACKTICK__item-${1 as number}__BACKTICK__, () => undefined);
genericTemplateCandidate.then(__BACKTICK__item-${1 as number}__BACKTICK__, () => undefined);
constAssertionCandidate.then({ callback: input => input } as const, () => undefined);
declare function contextualArray(value: number[], onRejected: () => undefined): void;
declare function contextualCallback(onRejected: (reason: unknown) => { kind: string }): void;
declare function contextualString(value: string, onRejected: () => undefined): void;
declare function contextualConstAssertion(
  value: { callback: (input: string) => string },
  onRejected: () => undefined,
): void;
declare function contextualValue<T>(): T;
contextualArray([1, 2], () => undefined);
contextualCallback((reason: unknown) => ({ kind: "narrow" }));
contextualConstAssertion({ callback: input => input } as const, () => undefined);
contextualConstAssertion(
  { callback: (input: string) => input } as { callback: (input: string) => string },
  () => undefined,
);
async function candidateContextWrappers(): Promise<void> {
  contextualArray(await [1, 2], () => undefined);
  contextualArray(([1, 2])!, () => undefined);
  contextualArray(contextualValue(), () => undefined);
  contextualString(__BACKTICK__item-${1 as number}__BACKTICK__, () => undefined);
}
`
  fixture := loadFloatingPromiseFixture(t, map[string]string{"main.ts": strings.ReplaceAll(source, "__BACKTICK__", "`")})
  ctx, checker := fixture.ctx, fixture.ctx.Checker

  // Each fixture call is what its row says it is.
  contextualArray := fixture.callAt("contextualArray([1, 2]")
  if checker.IsContextSensitive(contextualArray.Arguments.Nodes[0]) {
    t.Error("plain array literal unexpectedly uses the Checker's narrow context-sensitive classification")
  }
  if got := checker.TypeToString(checker.GetTypeAtLocation(contextualArray.Arguments.Nodes[0])); got != "number[]" {
    t.Errorf("canonical array type = %q, want number[]", got)
  }
  genericCall := fixture.callAt("contextualArray(contextualValue()")
  if got := checker.TypeToString(checker.GetTypeAtLocation(genericCall.Arguments.Nodes[0])); got != "number[]" {
    t.Errorf("canonical generic call returns %q, want the broad contextual number[]", got)
  }
  contextualCallback := fixture.callAt("contextualCallback((reason: unknown)")
  if checker.IsContextSensitive(contextualCallback.Arguments.Nodes[0]) {
    t.Error("annotated callback with a plain object return unexpectedly uses the narrow context-sensitive classification")
  }
  contextualConstAssertion := fixture.callAt("contextualConstAssertion({ callback")
  if !shimast.IsConstAssertion(contextualConstAssertion.Arguments.Nodes[0]) {
    t.Error("contextual const-assertion fixture is not an as-const assertion")
  }
  ordinaryAssertion := fixture.callAt("contextualConstAssertion(\n  { callback: (input: string)")
  if shimast.IsConstAssertion(ordinaryAssertion.Arguments.Nodes[0]) {
    t.Error("ordinary type assertion was classified as a const assertion")
  }

  for _, test := range []struct {
    name       string
    call       *shimast.CallExpression
    candidates string
  }{
    {"array", contextualArray, "arrayCandidate.then"},
    {"generic array", contextualArray, "genericArrayCandidate.then"},
    {"callback return", contextualCallback, "callbackCandidate.catch"},
    {"generic callback return", contextualCallback, "genericCallbackCandidate.catch"},
    {"await wrapper", fixture.callAt("contextualArray(await"), "arrayCandidate.then"},
    {"non-null wrapper", fixture.callAt("contextualArray(([1, 2])!"), "genericArrayCandidate.then"},
    {"generic call return", genericCall, "arrayCandidate.then"},
    {"template expression", fixture.callAt("contextualString(`item-${1 as number}`"), "templateCandidate.then"},
    {"generic template expression", fixture.callAt("contextualString(`item-${1 as number}`"), "genericTemplateCandidate.then"},
    {"const assertion", contextualConstAssertion, "constAssertionCandidate.then"},
  } {
    signatures := fixture.signaturesOf(fixture.callAt(test.candidates), 2)
    for index, signature := range signatures {
      if got := floatingPromiseSignatureApplicability(checker, test.call, signature); got != floatingPromiseCallUncertain {
        t.Errorf("%s candidate %d applicability = %d, want uncertain", test.name, index, got)
      }
    }
    if got := floatingPromiseApplicableSignature(ctx, test.call, signatures); got != nil {
      t.Errorf("%s selected a signature from candidate-contextual cached evidence", test.name)
    }
  }

  ordinarySignatures := fixture.signaturesOf(fixture.callAt("constAssertionCandidate.then"), 2)
  if got := floatingPromiseSignatureApplicability(checker, ordinaryAssertion, ordinarySignatures[0]); got != floatingPromiseCallIncompatible {
    t.Errorf("ordinary narrow-candidate applicability = %d, want incompatible", got)
  }
  if got := floatingPromiseSignatureApplicability(checker, ordinaryAssertion, ordinarySignatures[1]); got != floatingPromiseCallApplicable {
    t.Errorf("ordinary broad-candidate applicability = %d, want applicable", got)
  }
  if got := floatingPromiseApplicableSignature(ctx, ordinaryAssertion, ordinarySignatures); got != ordinarySignatures[1] {
    t.Error("ordinary type assertion did not select its proven broad candidate")
  }
}
