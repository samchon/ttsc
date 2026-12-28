package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRestoresInternalMembers verifies the first edit after a
// restart over build information that an emit wrote under stripInternal.
//
// The recorded signature is that of the written declaration, which lacks the
// internal member. The declaration before the edit and after it are then equal,
// although the readers inside the project see the member.
//
//  1. Emit an internal number, its reader and an unmarked source.
//  2. Start a new host on the same disk, and require a clean compile.
//  3. Turn the number into a string, and require the reader's error.
//  4. Turn it back, and require a clean compile.
//
// @evidence contracts/testing.md#behavioral-verification A second host restores what the first one wrote and answers an edit.
// @evidence contracts/testing.md#independent-expectations Assigning a string to a number is error 2322 whether or not the declaration names the member.
// @evidence contracts/testing.md#distinguishing-cases The written declaration of the edited source stays the same while its reader's answer changes both ways.
// @evidence contracts/testing.md#execution-ownership Go unit over the resident fixture's disk in memory; it starts no process.
func TestResidentCompilationRestoresInternalMembers(t *testing.T) {
  const marked, declaration = "/project/src/marked.ts", "/project/dist/marked.d.ts"
  const number, text = "/** @internal */\nexport const value = 1;\n", "/** @internal */\nexport const value = 'bad';\n"
  p := newResidentProject(t, nil)
  p.configure(`"strict":true,"stripInternal":true,"incremental":true`)
  p.edit("src/other.ts", 0)
  p.disk.write(marked, number)
  p.disk.write("/project/src/read.ts", "import { value } from './marked';\nexport const read: number = value;\n")
  if first := p.host.Compile(ResidentChange{}); first.Declined || first.Status != 0 {
    t.Fatalf("first: %+v", first)
  }
  stripped := p.disk.files[declaration].text
  if stripped == "" || strings.Contains(stripped, "value") {
    t.Fatalf("the declaration names the internal member: %q", stripped)
  }
  p.host = NewResidentCompilation(p.options)
  if restored := p.host.Compile(ResidentChange{}); restored.Declined || restored.Status != 0 {
    t.Fatalf("restored: %+v", restored)
  }
  change := ResidentChange{Complete: true, Paths: []string{marked}}
  p.disk.write(marked, text)
  if broken := p.host.Compile(change); broken.Declined || !strings.Contains(broken.Output, "TS2322") {
    t.Errorf("the reader missed the internal member: %+v", broken)
  }
  if p.disk.files[declaration].text != stripped {
    t.Errorf("another declaration: %q", p.disk.files[declaration].text)
  }
  p.disk.write(marked, number)
  if repaired := p.host.Compile(change); repaired.Declined || repaired.Status != 0 {
    t.Errorf("repaired: %+v", repaired)
  }
}
