package graph

import (
  "strings"
  "testing"
)

// TestClosuresOfAClassPropertyHaveNodes verifies a function held by a property
// of a class is walked as a method and as one held by a property of an object
// (samchon/ttsc#4012).
//
//  1. Write one body as a method, as an object property and as a class property,
//     the latter also behind a wrapper and in a bound class.
//  2. Require the named closure of each, with its own call and the call that
//     reaches it.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program per form, and the complete lists of its closures and calls are read.
// @evidence contracts/testing.md#independent-expectations One body is written into every form, so one list with another owner is expected of each.
// @evidence contracts/testing.md#distinguishing-cases A method and an object property name their closures already. A class property did not, with a plain arrow, an asserted function expression and a class expression.
// @evidence contracts/testing.md#execution-ownership Each Program is loaded and closed in this process, in the test's temporary directory.
func TestClosuresOfAClassPropertyHaveNodes(t *testing.T) {
  const body = "{ const inner = () => work(); inner(); }"
  for _, form := range []struct{ name, outer, text string }{
    {"a method", "Box", "class Box { handler(): void " + body + " }"},
    {"an object property", "box", "const box = { handler: () => " + body + " };"},
    {"a class property", "Box", "class Box { handler = () => " + body + "; }"},
    {"an asserted function", "Box", "class Box { static handler = (function () " + body + ") as () => void; }"},
    {"a property of a bound class", "Box", "const Box = class { handler = () => " + body + "; };"},
  } {
    t.Run(form.name, func(t *testing.T) {
      fixture := buildSources(t, map[string]string{"main.ts": "declare function work(): void;\n" + form.text + "\n"})
      closures := []string{}
      for id, node := range fixture.graph.Nodes {
        if node.Closure {
          closures = append(closures, fixture.name(id))
        }
      }
      owner := form.outer + ".handler"
      requireList(t, "closures", closures, []string{owner + ".inner"})
      calls := []string{}
      for _, call := range fixture.edges("calls") {
        // The class or the object repeats the calls of its property.
        if strings.HasPrefix(call, owner) {
          calls = append(calls, call)
        }
      }
      requireList(t, "calls", calls, []string{
        owner + " calls " + owner + ".inner",
        owner + " calls work",
        owner + ".inner calls work",
      })
    })
  }
}
