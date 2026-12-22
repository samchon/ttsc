package driver_test

import (
  "fmt"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverWithheldFindingsStopNoEmit verifies that a finding the driver
// withholds from its report neither stops an emit nor returns in the emit's own
// report.
//
// TypeScript-Go reports the unused type parameters of an overload and tsc does
// not. Its noEmitOnError gate counts them too, so an emit that trusts the gate
// writes nothing for a project whose check is clean (samchon/ttsc#2462).
//
//  1. Load a project under noEmitOnError and noUnusedParameters whose only
//     finding is on an overload, the same project with an unused type parameter
//     on an implementation, and the same project with a type its declarations
//     cannot express. The compiler looks for the last only when it has found
//     nothing else (samchon/ttsc#2756).
//  2. Emit each through every entry, with and without build information.
//  3. Require every output and no finding from the first, and from the others no
//     output but build information and exactly the real finding.
//  4. Require that the option still holds afterwards.
//  5. Build the first project four times, each from the last build information,
//     and require output only once: the record states the option as set and
//     leaves nothing pending.
//
// @evidence contracts/testing.md#behavioral-verification EmitAllRaw, EmitAll, EmitIncremental and EmitWithPluginTransformers with and without a transform run over real Programs; written names and returned findings are compared.
// @evidence contracts/testing.md#independent-expectations tsc accepts the first project and rejects the others with one finding each; the authored source and options determine the output names.
// @evidence contracts/testing.md#distinguishing-cases Each entry meets a withheld finding alone and beside a real one, on the plain and on the build-information lane, so an open gate and a closed one both fail.
// @evidence contracts/testing.md#execution-ownership Go test/driver calls the compiler library in process over a temporary project and writes no output.
func TestDriverWithheldFindingsStopNoEmit(t *testing.T) {
  const overload = "export function one<T>(input: unknown): string;\nexport function one(input: unknown): string { return String(input); }\n"
  keep := func(_ *shimprinter.EmitContext, file *shimast.SourceFile) *shimast.SourceFile { return file }
  for _, state := range []string{"", `"incremental":true,"tsBuildInfoFile":"dist/state.tsbuildinfo",`} {
    for _, project := range []struct {
      rejection string
      code      int32
    }{
      {"", 0},
      {"export function two<T>(): void {}\n", 6196},
      {"export const hidden = class { private field = 1; };\n", 4094},
    } {
      rejected := project.code != 0
      root := t.TempDir()
      writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{`+state+`"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"strict":true,"module":"commonjs","target":"es2020","outDir":"dist","declaration":true,"noUnusedParameters":true,"noEmitOnError":true},"files":["index.ts"]}`)
      writeProjectFile(t, root, "index.ts", overload+project.rejection)
      for _, entry := range []struct {
        name string
        emit func(*driver.Program, shimcompiler.WriteFile) ([]driver.Diagnostic, error)
      }{
        {"EmitAllRaw", func(prog *driver.Program, write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
          _, diagnostics, err := prog.EmitAllRaw(write)
          return diagnostics, err
        }},
        {"EmitAll", func(prog *driver.Program, write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
          _, diagnostics, err := prog.EmitAll(nil, write)
          return diagnostics, err
        }},
        {"EmitIncremental", func(prog *driver.Program, write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
          _, diagnostics, _, err := prog.EmitIncremental(nil, write)
          return diagnostics, err
        }},
        {"without a transform", func(prog *driver.Program, write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
          return prog.EmitWithPluginTransformers(nil, write)
        }},
        {"with a transform", func(prog *driver.Program, write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
          return prog.EmitWithPluginTransformer(keep, write)
        }},
      } {
        name := fmt.Sprintf("%s, build information %v, real finding %d", entry.name, state != "", project.code)
        prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
        if err != nil || len(diags) != 0 {
          t.Fatalf("%s: load: %v %#v", name, err, diags)
        }
        var written []string
        diagnostics, err := entry.emit(prog, func(file shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
          if base := filepath.Base(string(file)); base != "state.tsbuildinfo" {
            written = append(written, base)
          }
          return nil
        })
        slices.Sort(written)
        if rejected {
          if len(written) != 0 || len(diagnostics) != 1 || diagnostics[0].Code != project.code || diagnostics[0].Line != 3 {
            t.Errorf("%s: wrote %v and reported %v", name, written, diagnostics)
          }
        } else if err != nil || len(diagnostics) != 0 || !slices.Equal(written, []string{"index.d.ts", "index.js"}) {
          t.Errorf("%s: wrote %v and reported %v, %v", name, written, diagnostics, err)
        }
        if !prog.TSProgram.Options().NoEmitOnError.IsTrue() {
          t.Errorf("%s: the emit left noEmitOnError off", name)
        }
        if err := prog.Close(); err != nil {
          t.Fatal(err)
        }
      }
      if state == "" || rejected {
        continue
      }
      // Each fresh emit and every later build must leave a state from which an
      // unchanged project emits nothing.
      var record string
      for build, emits := range []bool{true, false, false, false} {
        prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
        if err != nil || len(diags) != 0 {
          t.Fatalf("build %d: load: %v %#v", build, err, diags)
        }
        var written, records []string
        write := func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
          if base := filepath.Base(string(file)); base == "state.tsbuildinfo" {
            records = append(records, text)
          } else {
            written = append(written, base)
          }
          return nil
        }
        var diagnostics []driver.Diagnostic
        if build == 0 {
          _, diagnostics, err = prog.EmitAll(nil, write)
        } else {
          _, diagnostics, _, err = prog.EmitIncremental([]byte(record), write)
        }
        if err != nil || len(diagnostics) != 0 || (len(written) != 0) != emits || len(records) > 1 {
          t.Errorf("build %d: wrote %v and %d records, reported %v, %v", build, written, len(records), diagnostics, err)
        }
        if len(records) != 0 {
          record = records[len(records)-1]
        }
        if !strings.Contains(record, `"noEmitOnError":true`) || strings.Contains(record, "affectedFilesPendingEmit") {
          t.Errorf("build %d: the state asks for another emit: %s", build, record)
        }
        if err := prog.Close(); err != nil {
          t.Fatal(err)
        }
      }
    }
  }
}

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
