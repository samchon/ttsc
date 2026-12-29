package linthost

import "testing"

// TestNoFloatingPromisesHonorsJavaScriptGenericDefaults verifies partial
// explicit type arguments use the Checker's JavaScript default substitution.
//
// A JSDoc empty-object default becomes any for a signature declared in
// JavaScript. Treating that signature as TypeScript would turn an uncertain
// return into a falsely safe concrete object.
//
//  1. Import unsafe-any and safe-undefined JSDoc method defaults into TypeScript.
//  2. Recover each JavaScript signature and fill its omitted type argument.
//  3. Assert only the JavaScript-any return remains conservatively unhandled.
//
// @evidence contracts/testing.md#behavioral-verification JavaScript generic defaults must preserve the checker-specific filled type and unhandled result.
// @evidence contracts/testing.md#independent-expectations The authored JSDoc defaults require filled any/unhandled=true for the uncertain class and undefined/unhandled=false for the safe class; both signatures must be applicable JavaScript signatures with two parameters.
// @evidence contracts/testing.md#distinguishing-cases Identical explicit catch<undefined> calls differ only by the second JSDoc default; the fixture validates this compiler-supported default policy.
// @evidence contracts/testing.md#execution-ownership TestNoFloatingPromisesHonorsJavaScriptGenericDefaults asks the Checker of a program in memory, which reads JavaScript too, for signatures, defaults and applicability in the shared Go unit population; no compiler child, installation or native artifact build executes.
func TestNoFloatingPromisesHonorsJavaScriptGenericDefaults(t *testing.T) {
  fixture := loadFloatingPromiseFixture(t, map[string]string{
    "main.ts": `import { JsSafeCatch, JsUncertainCatch } from "./js-catch";
declare const uncertain: JsUncertainCatch;
declare const safe: JsSafeCatch;
uncertain.catch<undefined>(() => undefined);
safe.catch<undefined>(() => undefined);
`,
    "js-catch.js": `export class JsUncertainCatch {
  /**
   * @template T
   * @template [U={}]
   * @param {() => T} onRejected
   * @returns {U}
   */
  catch(onRejected) {
    return /** @type {any} */ (onRejected());
  }
}

export class JsSafeCatch {
  /**
   * @template T
   * @template [U=undefined]
   * @param {() => T} onRejected
   * @returns {U}
   */
  catch(onRejected) {
    return /** @type {any} */ (onRejected());
  }
}
`,
  })
  checker := fixture.ctx.Checker
  for _, test := range []struct {
    marker        string
    filledDefault string
    unhandled     bool
  }{
    {marker: "uncertain.catch", filledDefault: "any", unhandled: true},
    {marker: "safe.catch", filledDefault: "undefined", unhandled: false},
  } {
    call := fixture.callAt(test.marker)
    signature := fixture.signaturesOf(call, 1)[0]
    if !floatingPromiseSignatureIsJavaScript(signature) {
      t.Errorf("%s signature was not recognized as JavaScript", test.marker)
    }
    if got := floatingPromiseSignatureApplicability(checker, call, signature); got != floatingPromiseCallApplicable {
      t.Errorf("%s applicability = %d, want applicable", test.marker, got)
    }
    typeParameters := signature.TypeParameters()
    if len(typeParameters) != 2 {
      t.Errorf("%s type parameters = %d, want two", test.marker, len(typeParameters))
      continue
    }
    inferred := floatingPromiseNakedReturnInferences(checker, call, signature, typeParameters[1], 1)
    if len(inferred) != 1 {
      t.Errorf("%s has %d filled defaults, want one", test.marker, len(inferred))
    } else if got := checker.TypeToString(inferred[0]); got != test.filledDefault {
      t.Errorf("%s filled default = %s, want %s", test.marker, got, test.filledDefault)
    }
    if got := floatingPromiseSignatureReturnIsUnhandled(
      fixture.ctx,
      call.AsNode(),
      call,
      signature,
      noFloatingPromisesOptions{},
    ); got != test.unhandled {
      t.Errorf("%s unhandled = %v, want %v", test.marker, got, test.unhandled)
    }
  }
}
