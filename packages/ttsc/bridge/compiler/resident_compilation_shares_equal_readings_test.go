package compiler_test

import (
  "fmt"
  "strings"
  "testing"
  "unsafe"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationSharesEqualReadings verifies that an unchanged
// notification batch borrows the program's text up to a config reload.
//
//  1. Compile 128 modules and replace every disk string with a distinct copy.
//  2. Report one genuine edit, all 128 modules and a configuration path.
//  3. Require the changed bytes and count duplicate backing strings.
//
// @evidence contracts/testing.md#behavioral-verification The resident update collects the readings it would lend to a config reload.
// @evidence contracts/testing.md#independent-expectations Each copy has equal contents and distinct storage. The changed export has a different value.
// @evidence contracts/testing.md#distinguishing-cases Keeping disk copies wastes storage. Reusing every original loses the edit. Dropping entries forces another read.
// @evidence contracts/testing.md#execution-ownership A private disk keeps all strings live. Pointer equality observes storage without mutation, timing or collection.
func TestResidentCompilationSharesEqualReadings(t *testing.T) {
  project := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  const original = "export const n = 1;\n"
  var names []string
  for i := range 128 {
    name := fmt.Sprintf("/project/src/n%d.ts", i)
    project.disk.write(name, original)
    names = append(names, name)
  }
  if result := project.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 {
    t.Fatalf("initial compile: %+v", result)
  }
  for _, name := range names {
    project.disk.write(name, strings.Clone(original))
  }
  edited := project.edit("src/value.ts", 1)
  batch := append([]string{edited}, names...)
  texts := ObservationsBeforeReload(project.host, append(batch, "/project/tsconfig.json"))
  if len(texts) != len(batch) || texts[edited] != residentSources["src/value.ts"][1] {
    t.Fatalf("held %d readings and edited text %q", len(texts), texts[edited])
  }
  copies := 0
  for _, name := range names {
    source := project.program().GetSourceFile(tspath.RootedFilePathFromAbsolute(name))
    if source == nil || texts[name] != original || unsafe.StringData(project.disk.files[name].text) == unsafe.StringData(source.Text()) {
      t.Fatalf("expected independent equal strings for %s", name)
    }
    if unsafe.StringData(texts[name]) != unsafe.StringData(source.Text()) {
      copies++
    }
  }
  if copies != 0 {
    t.Errorf("batch retained %d duplicate source strings", copies)
  }
}
