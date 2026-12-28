package driver_test

import (
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/test/contentmapper"
)

// TestLoadProgramRefusesContentMappersWithoutRunExternalCode verifies that a
// project declaring content mappers keeps the compiler's own gate: without
// `--runExternalCode` the driver reports TS18068 and starts no mapper.
//
// 1. Load the content-mapper project without forwarded flags.
// 2. Require the TS18068 config diagnostic and that no mapper starts.
//
// @evidence contracts/testing.md#behavioral-verification Calls LoadProgram without `--runExternalCode` and requires a TS18068 diagnostic and no mapper request.
// @evidence contracts/testing.md#independent-expectations TS18068 is the compiler's documented code for content mappers without the flag; a started mapper receives a request first.
// @evidence contracts/testing.md#distinguishing-cases A driver that starts mappers by itself, or drops the compiler's gate, starts one or omits TS18068.
// @evidence contracts/testing.md#execution-ownership The owning driver unit loads an in-process Program over a private temporary project and closes it when one is returned.
func TestLoadProgramRefusesContentMappersWithoutRunExternalCode(t *testing.T) {
  root := contentmapper.WriteProject(t)
  log := contentmapper.ServeColumn()

  program, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true, TsgoArgs: []string{}, StartContentMapper: log.Start})
  if err != nil {
    t.Fatal(err)
  }
  if program != nil {
    defer program.Close()
    diags = append(diags, program.Diagnostics()...)
  }
  refused := false
  for _, diagnostic := range diags {
    if diagnostic.Code == 18068 {
      refused = true
    }
  }
  if !refused {
    t.Fatalf("expected TS18068 without --runExternalCode: %#v", diags)
  }
  if methods := log.Methods(); methods != "" {
    t.Fatalf("a mapper ran without --runExternalCode: %s", methods)
  }
}
