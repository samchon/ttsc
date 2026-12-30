package linthost

import "testing"

// TestNoFloatingPromisesDetectsIndexValueTypeParameters verifies the conservative
// generic proof traverses the public index contract exposed by the Checker.
//
// A generic index signature retains its method type parameter in the value
// type. Treating the apparent object shape as concrete would let unresolved
// candidate inference escape the conservative proof.
//
//  1. Declare a generic catch parameter with an index value of T.
//  2. Recover the method signature and its original parameter type.
//  3. Assert the latent-type-parameter scan detects T through the index value.
//
// @evidence contracts/testing.md#behavioral-verification Index-signature latent type detection must inspect values rather than only keys.
// @evidence contracts/testing.md#independent-expectations The authored generic catch signature must retain T in its index value and enclosing parameter, while the string key must not contain T.
// @evidence contracts/testing.md#distinguishing-cases A concrete string key is the negative control beside generic T value in the same actual index info.
// @evidence contracts/testing.md#execution-ownership TestNoFloatingPromisesDetectsIndexValueTypeParameters asks the Checker of a program in memory for the index and its types, and calls floatingPromiseTypeContainsAnyTypeParameter, in the shared Go unit population; no compiler child, installation or native artifact build executes.
func TestNoFloatingPromisesDetectsIndexValueTypeParameters(t *testing.T) {
  fixture := loadFloatingPromiseFixture(t, map[string]string{"main.ts": `interface IndexedCatch {
  catch<T>(value: { [key: string]: T }): undefined;
}
declare const indexed: IndexedCatch;
indexed.catch({});
`})
  checker := fixture.ctx.Checker
  call := fixture.callAt("indexed.catch")
  signature := fixture.signaturesOf(call, 1)[0]
  if len(signature.TypeParameters()) != 1 {
    t.Fatalf("the signature has %d type parameters, want one", len(signature.TypeParameters()))
  }
  parameterType := floatingPromiseParameterType(checker, call, signature, 0)
  if parameterType == nil {
    t.Fatal("indexed-value parameter has no type")
  }
  indexInfos := checker.GetIndexInfosOfType(parameterType)
  if len(indexInfos) != 1 {
    t.Fatalf("the parameter has %d index signatures, want one", len(indexInfos))
  }
  if floatingPromiseTypeContainsAnyTypeParameter(checker, indexInfos[0].KeyType(), signature.TypeParameters(), call.Expression, nil) {
    t.Error("string index key unexpectedly retains a type parameter")
  }
  if !floatingPromiseTypeContainsAnyTypeParameter(checker, indexInfos[0].ValueType(), signature.TypeParameters(), call.Expression, nil) {
    t.Error("index value does not retain the method type parameter")
  }
  if !floatingPromiseTypeContainsAnyTypeParameter(checker, parameterType, signature.TypeParameters(), call.Expression, nil) {
    t.Error("the parameter lost the method type parameter of its index value")
  }
}
