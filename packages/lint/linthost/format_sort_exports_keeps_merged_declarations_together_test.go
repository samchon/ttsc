package linthost

import "testing"

// TestFormatSortExportsKeepsMergedDeclarationsTogether verifies that
// exported-first sorting respects TypeScript declaration merging.
//
//  1. Parse overloads and same-name namespace, type and interface declarations.
//  2. Check they move together and retain member and overload order.
//  3. Verify runtime-bearing, separated and comment-pinned merges stay put.
//
// @evidence contracts/testing.md#behavioral-verification Exact output checks the stable partition and grouping of matching declaration names. Negative cases require zero findings where movement would split a runtime pair, move a detached comment or reorder separated declarations.
// @evidence contracts/testing.md#independent-expectations Literal expectations keep overloads and namespace partners in source order, preserve type members and place public groups before local groups.
// @evidence contracts/testing.md#distinguishing-cases Export aliases, a modifier and both export assignments make positive groups public. Class and enum namespaces, runtime namespace and function pairs, detached comments and separated namespaces and interfaces exercise distinct barriers.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the rule directly on TypeScript and observes the in-process edit applier.
func TestFormatSortExportsKeepsMergedDeclarationsTogether(t *testing.T) {
  const rule = "format/sort-exports"
  local := "type Local = string;\n"
  overloads := "function make(x: string): string;\n" +
    "function make(x: number): number;\n" +
    "function make(x: string | number) { return x; }\n" +
    "namespace make { export interface Info { z: string; a: string } }\n"
  shape := "interface Shape { z: string; a: string }\n" +
    "namespace Shape { export interface Info {} }\n"
  model := "type Model = string;\n" +
    "namespace Model { export interface Info {} }\n"
  public := "export const constant = (): number => 1;\n"
  exports := "export { Model, make as open, Shape };\n"
  assertFixSnapshot(t, rule, local+overloads+shape+model+public+exports, overloads+shape+model+public+local+exports)
  assertRuleSkipsSource(t, rule, overloads+shape+model+public+local+exports)

  for _, assignment := range []string{"export default make;\n", "export = make;\n"} {
    assertFixSnapshot(t, rule, local+overloads+assignment, overloads+local+assignment)
  }

  for _, tc := range []struct {
    name   string
    source string
  }{
    {
      "class and namespace",
      "class Model {}\nnamespace Model { export interface Props {} }\n" + public,
    },
    {
      "enum and namespace",
      "enum Kind { Z, A }\nnamespace Kind { export interface Info {} }\n" + public,
    },
    {
      "function and runtime namespace",
      local + "function task() {}\nnamespace task { export const token = run(); }\n" + public,
    },
    {
      "detached comment inside a merge",
      "interface Model {}\n// Namespace section.\n\nnamespace Model { export interface Info {} }\n" + public,
    },
    {
      "non-adjacent interfaces",
      "interface Model { z: string }\n" + public + "interface Model { a: string }\n",
    },
    {
      "non-adjacent namespaces",
      "namespace Model { export type First = string; }\n" + public +
        "namespace Model { export type Last = number; }\n",
    },
  } {
    t.Run(tc.name, func(t *testing.T) {
      assertRuleSkipsSource(t, rule, tc.source)
    })
  }
}
