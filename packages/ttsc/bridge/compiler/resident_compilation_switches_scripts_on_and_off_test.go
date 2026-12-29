package compiler_test

import (
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationSwitchesScriptsOnAndOff verifies outputs that a config
// asks for and withdraws before an error let anybody write them.
//
// Only the scripts are due while the declarations are already out. A queue that
// kept them would write scripts the config no longer asks for, and one that
// dropped more would forget the declaration of the repaired source.
//
//  1. Write the declarations of a project with an internal member.
//  2. Ask for scripts too, beside a type error that holds back every output.
//  3. Withdraw the scripts, and require the same error.
//  4. Repair the error, and require the declaration of that source alone.
//  5. Change the internal member, and require the error of its reader.
//
// @evidence contracts/testing.md#behavioral-verification The resident compile keeps its queue over three configs, and the writes on the disk are read.
// @evidence contracts/testing.md#independent-expectations Every answer and output is compared with a new tsc over the same disk.
// @evidence contracts/testing.md#distinguishing-cases The repaired source is due one declaration, and every other source nothing at all.
// @evidence contracts/testing.md#execution-ownership Go unit over the resident fixture's disk in memory; it starts no process.
func TestResidentCompilationSwitchesScriptsOnAndOff(t *testing.T) {
  const both = `"strict":true,"stripInternal":true,"noEmitOnError":true`
  const declarations = both + `,"emitDeclarationOnly":true`
  const marked = "/project/src/marked.ts"
  p := newResidentProject(t, nil)
  p.configure(declarations)
  p.edit("src/other.ts", 0)
  p.disk.write(marked, "/** @internal */\nexport const value = 1;\n")
  p.disk.write("/project/src/read.ts", "import { value } from './marked';\nexport const read: number = value;\n")
  if first := p.compile("declarations", ResidentChange{}); first.Status != 0 {
    t.Fatalf("unexpected errors: %q", first.Output)
  }
  blocked := p.compile("scripts", ResidentChange{Complete: true, Paths: []string{p.configure(both), p.edit("src/other.ts", 2)}})
  if !strings.Contains(blocked.Output, "TS2322") {
    t.Fatalf("missing type error: %q", blocked.Output)
  }
  if again := p.compile("declarations again", ResidentChange{Complete: true, Paths: []string{p.configure(declarations)}}); again.Output != blocked.Output {
    t.Errorf("another report without scripts: %q", again.Output)
  }
  if repaired := p.compile("repair", ResidentChange{Complete: true, Paths: []string{p.edit("src/other.ts", 0)}}); repaired.Status != 0 {
    t.Errorf("unexpected errors: %q", repaired.Output)
  }
  var written []string
  for _, action := range p.disk.asked {
    if name, ok := strings.CutPrefix(action, "write "); ok {
      written = append(written, name)
    }
  }
  if !slices.Equal(written, []string{"/project/dist/other.d.ts"}) {
    t.Errorf("wrote %v", written)
  }
  p.disk.write(marked, "/** @internal */\nexport const value = 'bad';\n")
  if moved := p.compile("internal member", ResidentChange{Complete: true, Paths: []string{marked}}); !strings.Contains(moved.Output, "TS2322") {
    t.Errorf("the reader missed the internal member: %q", moved.Output)
  }
}
