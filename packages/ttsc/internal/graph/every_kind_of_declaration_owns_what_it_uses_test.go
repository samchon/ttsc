package graph

import (
  "fmt"
  "slices"
  "strings"
  "testing"
)

// TestEveryKindOfDeclarationOwnsWhatItUses verifies each kind of statement has
// the nodes, the edges and the facts of what it declares, at the top of a file
// and inside a namespace.
//
//  1. Write one statement of each kind that the graph models, with a use in every
//     part of it that has a node.
//  2. Require the complete lists of declarations, edges, decorators and literal
//     sets.
//  3. Write the statement into a namespace, and require the same lists under the
//     name of the namespace.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program per row, and the complete lists of its declarations, calls, bases, type references, decorators and literal sets are read.
// @evidence contracts/testing.md#independent-expectations Each list is written by hand from the names and uses that the row's text holds.
// @evidence contracts/testing.md#distinguishing-cases The rows cover the statements one by one, so a list that misses a kind, a member or a closure fails in the row of that kind. The namespace repeats every row where only the owner's name may differ. A method keeps its uses from its class, while a property shares them.
// @evidence contracts/testing.md#execution-ownership Each Program is loaded and closed in this process, in the test's temporary directory.
func TestEveryKindOfDeclarationOwnsWhatItUses(t *testing.T) {
  // The sign $ stands for the names in front: none, or those of the namespace.
  for _, statement := range []struct {
    name, text                                string
    declarations, edges, decorators, literals []string
  }{
    {
      name:         "a function with a closure",
      text:         "function outer(): void { function inner(): void { work(); } inner(); }",
      declarations: []string{"$outer", "$outer.inner"},
      edges:        []string{"$outer calls $outer.inner", "$outer calls work", "$outer.inner calls work"},
    },
    {
      name:         "a class",
      text:         "@mark() class Box<T extends Made> extends Base { @mark() field = work(); run(): void { work(); } }",
      declarations: []string{"$Box", "$Box.field", "$Box.run"},
      edges: []string{
        "$Box calls work", "$Box.field calls work", "$Box.run calls work",
        "$Box extends Base", "$Box type_ref Made",
      },
      decorators: []string{"$Box @mark", "$Box.field @mark"},
    },
    {
      name:         "a class held by a variable",
      text:         "const Bound = (@mark() class extends Base { field = work(); @mark() run(): void { work(); } });",
      declarations: []string{"$Bound", "$Bound.field", "$Bound.run"},
      edges: []string{
        "$Bound calls work", "$Bound.field calls work", "$Bound.run calls work",
        "$Bound extends Base",
      },
      decorators: []string{"$Bound @mark", "$Bound.run @mark"},
    },
    {
      name:         "an interface",
      text:         "interface Shape extends Root { size: Made; scale(by: Made): void }",
      declarations: []string{"$Shape", "$Shape.scale", "$Shape.size"},
      edges: []string{
        "$Shape extends Root", "$Shape type_ref Made", "$Shape type_ref Root",
        "$Shape.scale type_ref Made", "$Shape.size type_ref Made",
      },
    },
    {
      name:         "an alias of an object type",
      text:         "type Shape = { size: Made };",
      declarations: []string{"$Shape", "$Shape.size"},
      edges:        []string{"$Shape type_ref Made", "$Shape.size type_ref Made"},
    },
    {
      name:         "an alias of literals",
      text:         `type Side = "left" | "right";`,
      declarations: []string{"$Side"},
      literals:     []string{"$Side 2"},
    },
    {
      name:         "an enum of literals",
      text:         `enum Side { Left = "left", Right = "right" }`,
      declarations: []string{"$Side"},
      literals:     []string{"$Side 2"},
    },
    {
      name:         "an enum with a computed member",
      text:         "enum Level { Low = value() }",
      declarations: []string{"$Level"},
      edges:        []string{"$Level calls value"},
    },
    {
      name: "an object",
      text: "const box = { size: value(), nested: { run(): void { const inner = () => work(); inner(); } } };",
      declarations: []string{
        "$box", "$box.nested", "$box.nested.run", "$box.nested.run.inner", "$box.size",
      },
      edges: []string{
        "$box calls $box.nested.run.inner", "$box calls value", "$box calls work",
        "$box.nested calls $box.nested.run.inner", "$box.nested calls work",
        "$box.nested.run calls $box.nested.run.inner", "$box.nested.run calls work",
        "$box.nested.run.inner calls work",
        "$box.size calls value",
      },
    },
    {
      name:         "a function held by a variable",
      text:         "const run = (): void => { const inner = () => work(); inner(); };",
      declarations: []string{"$run", "$run.inner"},
      edges:        []string{"$run calls $run.inner", "$run calls work", "$run.inner calls work"},
    },
    {
      name:  "a pattern",
      text:  "const { size } = make();",
      edges: []string{"main.ts calls make"},
    },
    {
      name:  "a statement that declares nothing",
      text:  "work();",
      edges: []string{"main.ts calls work"},
    },
  } {
    for _, place := range []struct{ name, prefix, format string }{
      {"at the top", "", "%s\n"},
      {"in a namespace", "Space.", "export namespace Space {\n%s\n}\n"},
    } {
      t.Run(statement.name+" "+place.name, func(t *testing.T) {
        fixture := buildSources(t, map[string]string{
          "globals.ts": `declare function work(): void;
declare function value(): number;
declare function mark(): any;
declare function make(): { size: number };
declare class Base {}
interface Root {}
interface Made { size: number }
`,
          "main.ts": fmt.Sprintf(place.format, statement.text),
        })
        main := string(sourceFile(t, fixture.prog, "main.ts").FileName())
        declarations, decorators, literals := []string{}, []string{}, []string{}
        for id, node := range fixture.graph.Nodes {
          if node.File != main || node.Kind == NodeModule {
            continue
          }
          declarations = append(declarations, fixture.name(id))
          if len(node.Literals) != 0 {
            literals = append(literals, fmt.Sprintf("%s %d", node.Name, len(node.Literals)))
          }
        }
        for _, decorator := range fixture.graph.Decorators {
          decorators = append(decorators, fixture.name(decorator.Target)+" @"+decorator.Name)
        }
        for _, list := range []struct {
          what      string
          got, want []string
        }{
          {"declarations", declarations, statement.declarations},
          {"edges", fixture.edges("calls", "extends", "type_ref"), statement.edges},
          {"decorators", decorators, statement.decorators},
          {"literals", literals, statement.literals},
        } {
          want := make([]string, len(list.want))
          for index, line := range list.want {
            want[index] = strings.ReplaceAll(line, "$", place.prefix)
          }
          slices.Sort(want)
          slices.Sort(list.got)
          requireList(t, list.what, list.got, want)
        }
      })
    }
  }
}
