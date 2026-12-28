package graph

import (
  "maps"
  "testing"
)

// TestClassesBehindPatternsKeepTheirMembersApart verifies two classes behind
// destructuring patterns never share the node of a member (samchon/ttsc#4050).
//
// A shared node shows one declaration, and a question about the other one gets
// its position and its documentation.
//
//  1. Write two such classes with a member of the same name into one file.
//  2. Require a node for each member, with the documentation written on it.
//  3. Swap the classes, move them, put them into a namespace and beside a type of
//     the same name, and require the same names.
//  4. Require no node where the pattern declares no name.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program per row, and the documentation of every node in the file is read.
// @evidence contracts/testing.md#independent-expectations The names and the documentation are written by hand from the row's text.
// @evidence contracts/testing.md#distinguishing-cases The swapped and moved row tells a name from an offset or an order of the build. A namespace, an interface with the name of the variable, two classes with one name of their own and patterns without a name each give another chance to share a node.
// @evidence contracts/testing.md#execution-ownership Each Program is loaded and closed in this process, in the test's temporary directory.
func TestClassesBehindPatternsKeepTheirMembersApart(t *testing.T) {
  // The compiler takes a comment on the line of the brace before it for no
  // documentation of the member, so each comment begins a line.
  const first = `export const { a } = class {
  /** The first. */
  static a(): void {}
};
`
  const second = `export const { a: b } = class {
  /** The second. */
  static a(): void {}
};
`
  apart := map[string]string{"{a}.a": "The first.", "{b}.a": "The second."}
  for _, row := range []struct {
    name, text string
    docs       map[string]string
  }{
    {"one after the other", first + second, apart},
    {"the other way round behind a statement", "void 0;\n" + second + first, apart},
    {
      "in a namespace",
      "export namespace Space {\n" + first + second + "}\n",
      map[string]string{"Space.{a}.a": "The first.", "Space.{b}.a": "The second."},
    },
    {
      "beside a type with the name of a variable",
      "export interface b {\n  /** The type's. */\n  a(): void;\n}\n" + first + second,
      map[string]string{"b": "", "b.a": "The type's.", "{a}.a": "The first.", "{b}.a": "The second."},
    },
    {
      "with one name of their own",
      `export const { a } = class Same {
  /** The first. */
  static a(): void {}
};
export const { a: b } = class Same {
  /** The second. */
  static a(): void {}
};
`,
      apart,
    },
    {
      "behind patterns without a name",
      `const {} = class {
  /** The first. */
  static a(): void {}
};
const {} = class {
  /** The second. */
  static a(): void {}
};
`,
      map[string]string{},
    },
  } {
    t.Run(row.name, func(t *testing.T) {
      fixture := buildSources(t, map[string]string{"main.ts": row.text})
      docs := map[string]string{}
      for _, node := range fixture.graph.Nodes {
        if node.Kind != NodeModule && !node.External {
          docs[node.Name] = node.Doc
        }
      }
      if !maps.Equal(docs, row.docs) {
        t.Errorf("documentation by name:\n got %q\nwant %q", docs, row.docs)
      }
    })
  }
}
