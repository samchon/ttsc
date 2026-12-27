// gen_shims:hand-maintained

package core

import innercore "github.com/microsoft/TypeScript/tsc/internal/core"

// StringifyJson formats a value as JSON and returns the compiler encoder's
// error on failure.
//
// @evidence contracts/common.md#principled-implementation The compiler serializes once using the supplied prefix and indentation.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innercore.StringifyJson.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes StringifyJson in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func StringifyJson(input any, prefix string, indent string) (string, error) {
  return innercore.StringifyJson(input, prefix, indent)
}
