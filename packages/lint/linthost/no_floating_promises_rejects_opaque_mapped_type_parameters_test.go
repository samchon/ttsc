package linthost

import (
  "testing"

  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// TestNoFloatingPromisesRejectsOpaqueMappedTypeParameters verifies generic
// candidate proofs fail closed when mapped-type inference is not observable
// through public properties or index infos.
//
// The callable case is separate because its call signature would otherwise
// enter the supported callback proof before the ordinary latent-type walk.
//
//  1. Declare a generic catch parameter that is a mapped type, alone and
//     intersected with a callback.
//  2. Assert its mapped part shows neither a property nor an index signature.
//  3. Assert both guards see the type parameter behind it and the signature
//     stays uncertain.
//
// @evidence contracts/testing.md#behavioral-verification Opaque mapped parameter shapes must remain uncertain rather than prove a safe generic return.
// @evidence contracts/testing.md#independent-expectations Authored plain and callable mapped fixtures must expose a mapped constituent with zero public properties/index infos, retain opaque and latent-type guards and yield uncertain applicability.
// @evidence contracts/testing.md#distinguishing-cases Plain object versus callable intersection exercises the distinct callback-proof entry; DetectsIndexValueTypeParameters supplies observable index/value boundaries.
// @evidence contracts/testing.md#execution-ownership TestNoFloatingPromisesRejectsOpaqueMappedTypeParameters asks the Checker of a program in memory for mapped shapes and calls the guards and floatingPromiseSignatureApplicability in the shared Go unit population; no compiler child, installation or native artifact build executes.
func TestNoFloatingPromisesRejectsOpaqueMappedTypeParameters(t *testing.T) {
  fixture := loadFloatingPromiseFixture(t, map[string]string{"main.ts": `interface PlainMappedCatch {
  catch<T = undefined>(value: { [K in keyof T]: T[K] }): T;
}
type MappedCallback<T> =
  ((reason: unknown) => undefined) & { [K in keyof T]: T[K] };
interface CallableMappedCatch {
  catch<T = undefined>(onRejected: MappedCallback<T>): T;
}
declare const plainMapped: PlainMappedCatch;
declare const plainValue: {};
declare const callableMapped: CallableMappedCatch;
declare const callableValue: ((reason: unknown) => undefined) & {};
plainMapped.catch(plainValue);
callableMapped.catch(callableValue);
`})
  checker := fixture.ctx.Checker
  for _, marker := range []string{"plainMapped.catch", "callableMapped.catch"} {
    call := fixture.callAt(marker)
    signature := fixture.signaturesOf(call, 1)[0]
    if len(signature.TypeParameters()) != 1 {
      t.Errorf("%s has %d type parameters, want one", marker, len(signature.TypeParameters()))
    }
    parameterType := floatingPromiseParameterType(checker, call, signature, 0)
    if parameterType == nil {
      t.Errorf("%s parameter has no type", marker)
      continue
    }
    opaquePart := mappedPartOf(parameterType)
    if opaquePart == nil {
      t.Errorf("%s parameter exposes no mapped constituent", marker)
      continue
    }
    if len(shimchecker.Checker_getPropertiesOfType(checker, opaquePart)) != 0 ||
      len(checker.GetIndexInfosOfType(opaquePart)) != 0 {
      t.Errorf("%s mapped constituent unexpectedly exposes a public member contract", marker)
    }
    if !floatingPromiseTypeContainsOpaqueMappedObject(checker, parameterType, nil) {
      t.Errorf("%s mapped constituent escaped the opaque-shape guard", marker)
    }
    if !floatingPromiseTypeContainsAnyTypeParameter(checker, parameterType, signature.TypeParameters(), call.Expression, nil) {
      t.Errorf("%s mapped constituent escaped the latent-type guard", marker)
    }
    if got := floatingPromiseSignatureApplicability(checker, call, signature); got != floatingPromiseCallUncertain {
      t.Errorf("%s applicability = %d, want uncertain", marker, got)
    }
  }
}

// mappedPartOf returns candidate when it is a mapped type, or else the first
// mapped type among its constituents.
func mappedPartOf(candidate *shimchecker.Type) *shimchecker.Type {
  if candidate.Flags()&shimchecker.TypeFlagsObject != 0 &&
    candidate.ObjectFlags()&(shimchecker.ObjectFlagsMapped|shimchecker.ObjectFlagsReverseMapped) != 0 {
    return candidate
  }
  if candidate.Flags()&shimchecker.TypeFlagsUnionOrIntersection != 0 {
    for _, part := range candidate.Types() {
      if found := mappedPartOf(part); found != nil {
        return found
      }
    }
  }
  return nil
}
