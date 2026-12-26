package compiler_test

import (
  "fmt"
  "runtime"
  "testing"
  "weak"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationAnnouncesRetirement verifies Retired runs when the
// former generation has become garbage and before its replacement is parsed, so
// one collection there frees all of it (#3063).
//
//  1. Check a project large enough to reload and hold its generation weakly.
//  2. Replace every checked source and collect inside the notice.
//  3. Inspect what is still reachable there and what was parsed by then.
//  4. Leave one text equal, check the library or emit: no notice may come.
//
// @evidence contracts/testing.md#behavioral-verification The real compiler reloads in-memory sources. Weak pointers show reachability inside the notice, and a fresh command verifies each answer.
// @evidence contracts/testing.md#independent-expectations A replaced source and its checkers have no reader. The unchanged library is borrowed by the next Program, so its tree must survive.
// @evidence contracts/testing.md#distinguishing-cases A rested generation is retired too. An equal text, a checked library and a command that writes outputs keep the former generation for the comparison.
// @evidence contracts/testing.md#execution-ownership A Go unit owns the resident host and its in-memory disk. No watch or child process runs.
func TestResidentCompilationAnnouncesRetirement(t *testing.T) {
  const plain = `"strict":true,"skipLibCheck":true`
  for _, row := range []struct {
    name, options string
    args          []string
    keep, rested  bool
    retires       int
  }{
    {name: "every source", options: plain, args: []string{"--noEmit"}, retires: 1},
    {name: "after rest", options: plain, args: []string{"--noEmit"}, rested: true, retires: 1},
    {name: "equal text", options: plain, args: []string{"--noEmit"}, keep: true},
    {name: "checked library", options: `"strict":true`, args: []string{"--noEmit"}},
    {name: "emitting", options: plain},
  } {
    t.Run(row.name, func(t *testing.T) {
      p := newResidentProject(t, row.args)
      p.configure(row.options)
      var previous weak.Pointer[Program]
      var trees []weak.Pointer[ast.SourceFile]
      var lent weak.Pointer[ast.SourceFile]
      retired := 0
      p.options.Retired = func() {
        retired++
        runtime.GC()
        if previous.Value() != nil {
          t.Error("the former Program is still reachable")
        }
        for index, tree := range trees {
          if tree.Value() != nil {
            t.Errorf("the replaced tree of module %d is still reachable", index)
          }
        }
        if lent.Value() == nil {
          t.Error("lost the library the next Program borrows")
        }
      }
      p.host = NewResidentCompilation(p.options)
      paths := make([]string, 34)
      for index := range paths {
        paths[index] = fmt.Sprintf("/project/src/m%d.ts", index)
        p.disk.write(paths[index], "export const n: number = 0;\n")
      }
      p.compile("first", ResidentChange{})
      if retired != 0 {
        t.Fatal("the first load retired a generation")
      }
      if row.rested {
        p.host.Rest()
      }
      previous = weak.Make(p.program())
      source := func(name string) weak.Pointer[ast.SourceFile] {
        file := p.program().GetSourceFile(tspath.RootedFilePathFromAbsolute(name))
        if file == nil {
          t.Fatalf("missing source %s", name)
        }
        return weak.Make(file)
      }
      lent = source("/project/src/library.d.ts")
      for _, path := range paths {
        trees = append(trees, source(path))
      }
      edited := paths
      if row.keep {
        edited = paths[1:]
      }
      for _, path := range edited {
        p.disk.write(path, "export const n: number = 1;\n")
      }
      if edit := p.compile("edit", ResidentChange{Complete: true, Paths: paths}); !edit.Loaded || edit.Parsed != len(edited) {
        t.Errorf("expected a reload of %d edits: %+v", len(edited), edit)
      }
      if retired != row.retires {
        t.Errorf("%d notices, want %d", retired, row.retires)
      }
    })
  }
}
