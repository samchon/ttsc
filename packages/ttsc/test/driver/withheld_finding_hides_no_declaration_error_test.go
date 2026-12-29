package driver_test

import (
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverWithheldFindingHidesNoDeclarationError verifies that a check under
// noEmit reports what the declarations of a project cannot express although the
// compiler also found an unused type parameter the driver withholds
// (samchon/ttsc#2756).
//
//  1. Load a project with one such parameter on an overload and one exported
//     class expression with a private member.
//  2. Ask for its diagnostics on the plain and on the resident path.
//  3. Require exactly TS4094 from both.
//
// @evidence contracts/testing.md#behavioral-verification Program.Diagnostics runs over a real Program on both paths and its findings are compared.
// @evidence contracts/testing.md#independent-expectations tsc reports TS4094 alone for the authored source.
// @evidence contracts/testing.md#distinguishing-cases The withheld finding stands in the same file, so a report filtered only afterwards is empty and fails.
// @evidence contracts/testing.md#execution-ownership Go test/driver calls the compiler library in process over a temporary project and writes no output.
func TestDriverWithheldFindingHidesNoDeclarationError(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"strict":true,"module":"commonjs","target":"es2020","declaration":true,"noUnusedParameters":true,"noEmit":true},"files":["index.ts"]}`)
  writeProjectFile(t, root, "index.ts", "export function one<T>(input: unknown): string;\nexport function one(input: unknown): string { return String(input); }\nexport const hidden = class { private field = 1; };\n")
  for _, resident := range []bool{false, true} {
    prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{IncrementalDiagnostics: resident})
    if err != nil || len(diags) != 0 {
      t.Fatalf("resident %v: load: %v %#v", resident, err, diags)
    }
    if diagnostics := prog.Diagnostics(); len(diagnostics) != 1 || diagnostics[0].Code != 4094 || diagnostics[0].Line != 3 {
      t.Errorf("resident %v: reported %v", resident, diagnostics)
    }
    if err := prog.Close(); err != nil {
      t.Fatal(err)
    }
  }
}
