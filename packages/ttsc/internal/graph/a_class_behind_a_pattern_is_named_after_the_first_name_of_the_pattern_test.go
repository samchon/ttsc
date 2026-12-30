package graph

import (
  "testing"
)

// TestAClassBehindAPatternIsNamedAfterTheFirstNameOfThePattern verifies what the
// members of a single class behind a destructuring pattern answer to
// (samchon/ttsc#4050).
//
// The pattern is no symbol and the class may have no name, so the first name
// that the pattern declares stands for the class, in braces.
//
//  1. Write a class with each kind of member behind a pattern.
//  2. Require the name of every declaration, the closure in a method included.
//  3. Require the uses that the module makes of the members through the pattern.
//  4. Repeat it for a nested pattern, one with a hole and a wrapped class.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program per row, and the complete lists of its declarations, calls and accesses are read.
// @evidence contracts/testing.md#independent-expectations Each list is written by hand from the names and uses that the row's text holds.
// @evidence contracts/testing.md#distinguishing-cases A pattern with two names, a name behind a nested pattern, one behind a hole and a class in parentheses each reach the owner another way. A method, a property, a constructor, a parameter property and a closure each take their name from it.
// @evidence contracts/testing.md#execution-ownership Each Program is loaded and closed in this process, in the test's temporary directory.
func TestAClassBehindAPatternIsNamedAfterTheFirstNameOfThePattern(t *testing.T) {
  for _, row := range []struct {
    name, text          string
    declarations, edges []string
  }{
    {
      name: "two names",
      text: `const { make, size: width } = class {
  static size = 1;
  static make(): void { function inner(): void {} inner(); }
  constructor(readonly id: number) {}
};
`,
      declarations: []string{
        "{make}.__constructor", "{make}.id", "{make}.make", "{make}.make.inner", "{make}.size",
      },
      edges: []string{
        "main.ts accesses {make}.make", "main.ts accesses {make}.size",
        "main.ts calls {make}.make.inner",
      },
    },
    {
      name:         "a nested pattern",
      text:         "const { box: { depth } } = class { static box = { depth: 1 }; };\n",
      declarations: []string{"{depth}.box"},
      edges:        []string{"main.ts accesses {depth}.box"},
    },
    {
      name:         "a hole and a wrapped class",
      text:         "const [, second] = (class { static make(): void {} } as any);\n",
      declarations: []string{"{second}.make"},
      edges:        []string{},
    },
  } {
    t.Run(row.name, func(t *testing.T) {
      fixture := buildSources(t, map[string]string{"main.ts": row.text})
      requireList(t, "declarations", fixture.declarations(), row.declarations)
      requireList(t, "edges", fixture.edges("accesses", "calls"), row.edges)
    })
  }
}
