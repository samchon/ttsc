package linthost

import "testing"

// TestFormatSortExportsPreservesValueInitializationOrder verifies that
// exported-first sorting preserves the order in which bindings initialize.
//
//  1. Parse CommonJS-compatible exports and two kinds of namespace members.
//  2. Assert zero findings where a setter could observe an uninitialized value.
//  3. Verify that an exported constant still moves past an erased type.
//
// @evidence contracts/testing.md#behavioral-verification The rule preserves source order when the exported declaration would run before the local constant. It still moves a public constant when the preceding declaration is erased.
// @evidence contracts/testing.md#independent-expectations The setters read the local constant directly or through a hoisted function. The original order initializes it before the setter sees it. The positive case uses a type alias with no runtime effect.
// @evidence contracts/testing.md#distinguishing-cases Covers a CommonJS export write, a namespace variable write and a namespace function assignment after a local constant. The adjacent type-only case requires an edit.
// @evidence contracts/testing.md#execution-ownership The Go entry exercises the owning formatter and edit applier in-process. The authored sources model TypeScript emit semantics and require no child compiler in this test.
func TestFormatSortExportsPreservesValueInitializationOrder(t *testing.T) {
  const rule = "format/sort-exports"
  assertRuleSkipsSource(t, rule, "export function read() { return local; }\n"+
    "Object.defineProperty(exports, \"value\", { set() { read(); } });\n"+
    "const local = 1;\n"+
    "export const value = 2;\n")
  assertRuleSkipsSource(t, rule, "function Model() {}\n"+
    "Object.defineProperty(Model, \"value\", { set() { Model.read(); } });\n"+
    "namespace Model {\n"+
    "  export function read() { return local; }\n"+
    "  const local = 1;\n"+
    "  export const value = 2;\n"+
    "}\n")
  assertRuleSkipsSource(t, rule, "function Model() {}\n"+
    "Object.defineProperty(Model, \"read\", { set(read) { read(); } });\n"+
    "namespace Model {\n"+
    "  const local = 1;\n"+
    "  export function read() { return local; }\n"+
    "}\n")
  assertFixSnapshot(t, rule, "type Value = number;\nexport const value: Value = 1;\n",
    "export const value: Value = 1;\ntype Value = number;\n")
}
