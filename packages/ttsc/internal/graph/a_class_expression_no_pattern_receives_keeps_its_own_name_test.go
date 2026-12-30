package graph

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestAClassExpressionNoPatternReceivesKeepsItsOwnName verifies only the class
// that a destructuring pattern receives takes its name from the pattern
// (samchon/ttsc#4050).
//
//  1. Write a named class expression as an argument, a return value and a property,
//     and in the places of a statement with a pattern that do not hand the class
//     itself to the pattern.
//  2. Require the name that the edge passes ask for its member: the class's own.
//  3. Require no node for that member, as nothing outside can name it.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program per row and its declarations are read, with the name that the build gives the member of the class.
// @evidence contracts/testing.md#independent-expectations The member's name is the literal Same.a, which 0.41.2 gives it by reading, and each list of declarations is written by hand.
// @evidence contracts/testing.md#distinguishing-cases A class that a call receives behind a pattern, and one that is the default of a name in the pattern, stand beside a pattern without receiving the class. The argument, the return value and both properties stand beside none.
// @evidence contracts/testing.md#execution-ownership Each Program is loaded and closed in this process, in the test's temporary directory.
func TestAClassExpressionNoPatternReceivesKeepsItsOwnName(t *testing.T) {
  const class = "class Same { static a(): void {} }"
  const pass = "function pass<T>(held: T): T { return held; }\n"
  for _, row := range []struct {
    name, text   string
    declarations []string
  }{
    {"an argument", pass + "pass(" + class + ");\n", []string{"pass"}},
    {"a return value", "function make() { return " + class + "; }\n", []string{"make"}},
    {"a property of an object", "const box = { held: " + class + " };\n", []string{"box", "box.held"}},
    {"a property of a class", "class Box { held = " + class + "; }\n", []string{"Box", "Box.held"}},
    {"an argument behind a pattern", pass + "const { a } = pass(" + class + ");\n", []string{"pass"}},
    {"a default in a pattern", "const { a = " + class + " } = {} as { a?: unknown };\n", []string{}},
  } {
    t.Run(row.name, func(t *testing.T) {
      fixture := buildSources(t, map[string]string{"main.ts": row.text})
      members := []string{}
      walkNodes(sourceFile(t, fixture.prog, "main.ts"), func(node *shimast.Node) bool {
        if node.Kind == shimast.KindMethodDeclaration {
          members = append(members, methodName(node.Symbol()))
        }
        return false
      })
      requireList(t, "members", members, []string{"Same.a"})
      requireList(t, "declarations", fixture.declarations(), row.declarations)
    })
  }
}
