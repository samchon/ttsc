package graph

import (
  "slices"
  "testing"
)

// TestClosuresNeedANamedOwner verifies a function declared in a body is a node
// only where every function around it has a name.
//
// Two anonymous callbacks of one file can declare the same name. A node for
// either would carry the calls of both.
//
//  1. Declare functions in a function, in a callback, in a loop, in a
//     destructured binding and behind the wrappers of an initializer.
//  2. Require exactly the closures whose owners have names.
//  3. Require their calls, and none to the exported function that shares the
//     name of a hidden one.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program. Its closure nodes and call edges are compared as complete lists.
// @evidence contracts/testing.md#independent-expectations The names follow from the documented rule, owner before member, and every call is written in the fixture.
// @evidence contracts/testing.md#distinguishing-cases A function, a method and each transparent wrapper give a name. A callback and a destructuring give none, although an exported function has the hidden one's name.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestClosuresNeedANamedOwner(t *testing.T) {
  fixture := buildSources(t, map[string]string{"main.ts": `declare function each(run: () => void): void;
function leaf(): void {}
export function hidden(): void {}
export function outer(): void {
  const inner = () => { leaf(); };
  inner();
  each(() => {
    function hidden(): void {}
    hidden();
  });
  const { length } = function () {};
  void length;
  for (let next = () => {}; ; ) next();
}
export const cast = (function () {
  function deep(): void {}
  deep();
} as () => void) satisfies () => void;
export const asserted = <() => void>(function () {
  function deep(): void {}
  deep();
})!;
export const table = {
  run: () => {
    function deep(): void {}
    deep();
  },
};
`})
  closures := []string{}
  for id, node := range fixture.graph.Nodes {
    if node.Closure {
      closures = append(closures, fixture.name(id))
    }
  }
  slices.Sort(closures)
  requireList(t, "closures", closures, []string{"asserted.deep", "cast.deep", "outer.inner", "outer.next", "table.run.deep"})
  requireList(t, "calls", fixture.edges("calls"), []string{
    "asserted calls asserted.deep",
    "cast calls cast.deep",
    "outer calls each",
    "outer calls leaf",
    "outer calls outer.inner",
    "outer calls outer.next",
    "outer.inner calls leaf",
    "table calls table.run.deep",
    "table.run calls table.run.deep",
  })
}
