package compiler_test

import (
  "context"
  "fmt"
  "runtime"
  "testing"
  "weak"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
)

// TestResidentCompilationAnnouncesRetirement verifies Retired runs when the
// former generation has become garbage and before the next one needs its room,
// so one collection there frees all of it (#3063, #3440).
//
//  1. Check a project large enough to reload and hold its generation weakly.
//  2. Replace every checked source and collect inside the notice.
//  3. Inspect what is still reachable there and whether the next Program exists.
//  4. Leave one text equal, check the library or emit: the comparison needs the
//     former generation, so the notice follows it and still precedes the check.
//  5. Edit one source in place: no notice may come.
//
// @evidence contracts/testing.md#behavioral-verification The real compiler reloads in-memory sources. Weak pointers show reachability inside the notice, and a fresh command verifies each answer.
// @evidence contracts/testing.md#independent-expectations A replaced source and its checkers have no reader. The unchanged library is borrowed by the next Program, so its tree must survive.
// @evidence contracts/testing.md#distinguishing-cases A rested generation is retired too. An equal text, a checked library and a command that writes outputs keep the former generation until it was compared. An edit in place loads no Program.
// @evidence contracts/testing.md#execution-ownership A Go unit owns the resident host and its in-memory disk. No watch or child process runs.
func TestResidentCompilationAnnouncesRetirement(t *testing.T) {
  const plain = `"strict":true,"skipLibCheck":true`
  for _, row := range []struct {
    name, options string
    args          []string
    keep, rested  bool
    // early is true when nothing of the next Program exists yet.
    early bool
  }{
    {name: "every source", options: plain, args: []string{"--noEmit"}, early: true},
    {name: "after rest", options: plain, args: []string{"--noEmit"}, rested: true, early: true},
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
      retired, checked := 0, false
      p.options.Start = func(options *ResidentCompilationOptions, disk vfs.FS) ResidentProcess {
        return &checkNoticeProcess{ResidentProcess: command.Start(options, disk), checked: &checked}
      }
      p.options.Retired = func() {
        retired++
        if checked {
          t.Error("the next Program was checked beside the former")
        }
        if loaded := p.program() != nil; loaded == row.early {
          t.Errorf("the next Program was loaded: %v", loaded)
        }
        runtime.GC()
        if previous.Value() != nil {
          t.Error("the former Program is still reachable")
        }
        for index, tree := range trees {
          if kept := row.keep && index == 0; (tree.Value() != nil) != kept {
            t.Errorf("the tree of module %d is reachable: %v", index, !kept)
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
      checked = false
      if edit := p.compile("edit", ResidentChange{Complete: true, Paths: paths}); !edit.Loaded || edit.Parsed != len(edited) {
        t.Errorf("expected a reload of %d edits: %+v", len(edited), edit)
      }
      if retired != 1 {
        t.Errorf("%d notices, want 1", retired)
      }
      p.disk.write(paths[0], "export const n: number = 2;\n")
      if edit := p.compile("edit in place", ResidentChange{Complete: true, Paths: paths[:1]}); edit.Loaded {
        t.Errorf("expected an update: %+v", edit)
      }
      if retired != 1 {
        t.Error("an edit in place retired the Program it reuses")
      }
    })
  }
}

// checkNoticeProcess records when the command starts to check a Program.
type checkNoticeProcess struct {
  ResidentProcess
  checked *bool
}

func (p *checkNoticeProcess) Emit(ctx context.Context, emit ResidentEmit) (int, string) {
  *p.checked = true
  return p.ResidentProcess.Emit(ctx, emit)
}
