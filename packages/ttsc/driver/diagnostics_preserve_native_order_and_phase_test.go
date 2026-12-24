package driver

import (
  "os"
  "path/filepath"
  "slices"
  "testing"
)

// TestDiagnosticsPreserveNativeOrderAndPhase verifies the shared Program
// gives native syntax and semantic diagnostics the correct scope and order.
//
// 1. Check bind and semantic failures together, without emitting artifacts.
// 2. Introduce a syntax failure and require its earlier phase to take precedence.
//
// @evidence contracts/testing.md#behavioral-verification Actual LoadProgram and its diagnostic method read authored native inputs. The results must retain native file/code order, and a fresh Program with invalid syntax must report that phase.
// @evidence contracts/testing.md#independent-expectations Redeclaring a block-scoped const yields two TS2451 reports; the incompatible assignment produces TS2322 and the missing initializer expression TS1109. Literal file and code sequences distinguish order and duplication.
// @evidence contracts/testing.md#distinguishing-cases A first Program reports bind plus semantic diagnostics. The independently edited syntax branch cannot return the earlier bind and semantic findings in its place.
// @evidence contracts/testing.md#execution-ownership This discoverable Go driver test runs in-process through the unmodified linked compiler on private sources. Caller-side launcher forwarding, exit status and publication are tested by the native build and actual boundary cases.
func TestDiagnosticsPreserveNativeOrderAndPhase(t *testing.T) {
  root := t.TempDir()
  write := func(name, contents string) {
    t.Helper()
    if err := os.WriteFile(filepath.Join(root, name), []byte(contents), 0o600); err != nil {
      t.Fatal(err)
    }
  }
  write("tsconfig.json", `{"compilerOptions":{"module":"commonjs","strict":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true,"noEmit":true},"files":["z.ts","a.ts"]}`)
  write("z.ts", `export const value: number = "bad";`)
  write("a.ts", "const duplicate = 1;\nconst duplicate = 2;\nexport {};\n")

  type finding struct {
    file string
    line int
    code int32
  }
  check := func(t *testing.T, diags []Diagnostic, want ...finding) {
    t.Helper()
    got := make([]finding, len(diags))
    for i, diag := range diags {
      got[i] = finding{filepath.Base(diag.File), diag.Line, diag.Code}
      if !diag.IsError() {
        t.Errorf("diagnostic did not block the build: %+v", diag)
      }
    }
    if !slices.Equal(got, want) {
      t.Fatalf("diagnostics = %v, want %v", got, want)
    }
  }
  load := func(t *testing.T) *Program {
    t.Helper()
    program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{TsgoArgs: []string{}})
    if err != nil || program == nil || len(diagnostics) != 0 {
      t.Fatalf("load program: %v, %v", err, diagnostics)
    }
    t.Cleanup(func() {
      if err := program.Close(); err != nil {
        t.Error(err)
      }
    })
    return program
  }
  t.Run("bind and semantic", func(t *testing.T) {
    check(t, load(t).Diagnostics(), finding{"a.ts", 1, 2451}, finding{"a.ts", 2, 2451}, finding{"z.ts", 1, 2322})
  })
  t.Run("syntax precedes later phases", func(t *testing.T) {
    write("a.ts", "export const broken = ;\n")
    check(t, load(t).Diagnostics(), finding{"a.ts", 1, 1109})
  })
}
