// Package bridgetypes decides what a declaration of a bridge says about a type
// of the compiler. The generator of the facades and the audit of the bridges ask
// the same question, so a type that one of them can name is covered for the other.
package bridgetypes

import "go/types"

// Forwards reports whether export stands for every instance of the generic type
// that it is an alias of. target holds the type parameters of that type, and args
// what export hands to them. A type without parameters is always forwarded.
//
// The bridge must hand over its own parameters in order and accept every argument
// that the target allows. An alias of one instance, or one with a narrower
// constraint, does not name the whole type (samchon/ttsc#3557).
//
// @evidence contracts/common.md#principled-implementation Instantiating export with the parameters of the target lets the Go type checker compare the constraints, also those that name another parameter.
// @evidence contracts/common.md#clear-and-simple-design One rule serves the generator and the audit, which passed over different aliases before if only one of them was corrected.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Equal names or an equal number of parameters are no proof, and a constraint is not compared as text.
// @evidence contracts/common.md#meaningful-documentation The comment states the question, both conditions and the two aliases that fail them.
// @evidenceExclude contracts/portability.md#os-neutral-implementation It compares types and asks nothing of the system.
// @evidence contracts/performance.md#efficient-algorithms One pass over the parameters and one instantiation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each tool asks once for each alias.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func Forwards(export *types.Alias, target *types.TypeParamList, args *types.TypeList) bool {
  params := export.TypeParams()
  if params.Len() != args.Len() || params.Len() != target.Len() {
    return false
  }
  if params.Len() == 0 {
    return true
  }
  reverse := make([]types.Type, params.Len())
  for i := range params.Len() {
    if !types.Identical(params.At(i), args.At(i)) {
      return false
    }
    reverse[i] = target.At(i)
  }
  _, err := types.Instantiate(nil, export, reverse, true)
  return err == nil
}
