package compiler_test

import (
  "context"
  "strings"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/vfs"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
)

// TestResidentCompilationSkipsUnusedScriptHistory verifies that a fixed
// check-only command can skip script tracking during a real type change (#3289).
//
//  1. Break the reader of an exported number and repair it.
//  2. Count moved declarations before the command releases its private keys.
//  3. Enable build information on a reload and repeat the edit.
//
// @evidence contracts/testing.md#behavioral-verification A process wrapping the real command inspects the compiler after upstream checks the files and before the reply releases the keys.
// @evidence contracts/testing.md#independent-expectations A string breaks the number assignment in every mode. Only a fixed check without build information has no recipient for pending script writes.
// @evidence contracts/testing.md#distinguishing-cases The same edit reaches an emitting command, a fixed check and checks controlled by a config or a response file. Reloading can enable persistent output.
// @evidence contracts/testing.md#execution-ownership Each resident host and its fresh command oracle share only the fixture's in-memory inputs.
func TestResidentCompilationSkipsUnusedScriptHistory(t *testing.T) {
  for _, mode := range []struct {
    name    string
    args    []string
    options string
    fixed   bool
  }{
    {"fixed", []string{"--noEmit"}, "", true},
    {"emit", []string{"--noEmit", "false"}, "", false},
    {"config", nil, `,"noEmit":true`, false},
    {"response", []string{"@/project/args.txt"}, "", false},
    {"incremental", []string{"--noEmit"}, `,"incremental":true`, false},
  } {
    t.Run(mode.name, func(t *testing.T) {
      const strict = `"strict":true,"declaration":false`
      project := openResidentProject(t, mode.args, strict+mode.options)
      if mode.name == "response" {
        project.disk.write("/project/args.txt", "--noEmit")
      }
      moved := -1
      project.options.Start = func(options *ResidentCompilationOptions, disk vfs.FS) ResidentProcess {
        return observedResidentCommand{command.Start(options, disk), func() {
          _, moved = RetainedCompilationPaths(project.host)
        }}
      }
      project.host = NewResidentCompilation(project.options)
      project.compile("initial", ResidentChange{})
      change := ResidentChange{Complete: true, Paths: []string{"/project/src/value.ts"}}
      edit := func(variant int, fixed bool) {
        t.Helper()
        project.edit("src/value.ts", variant)
        moved = -1
        result := project.compile("changed type", change)
        if result.Checked != 2 || strings.Contains(result.Output, "TS2322") != (variant == 2) {
          t.Fatalf("wrong semantic check: %+v", result)
        }
        if fixed && moved != 0 {
          t.Errorf("fixed check-only command tracked a moved declaration: %d", moved)
        } else if !fixed && moved != 1 {
          t.Errorf("expected the changed export for script scheduling, got %d keys", moved)
        }
      }
      edit(2, mode.fixed)
      edit(0, mode.fixed)
      if mode.fixed {
        project.configure(strict + `,"incremental":true`)
        project.edit("src/value.ts", 1)
        project.compile("enable build information", ResidentChange{Invalidate: true})
        edit(2, false)
        project.buildInformation()
      }
    })
  }
}

// observedResidentCommand observes the actual command before Compile returns.
type observedResidentCommand struct {
  ResidentProcess
  observe func()
}

func (p observedResidentCommand) Emit(ctx context.Context, emit ResidentEmit) (int, string) {
  status, output := p.ResidentProcess.Emit(ctx, emit)
  p.observe()
  return status, output
}
