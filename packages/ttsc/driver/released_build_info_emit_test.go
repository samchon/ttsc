package driver

import (
  "context"
  "strings"
  "sync/atomic"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// Verifies that the released emit functions enforce noEmitOnError (#3503).
//
//  1. Bind both functions to the exact types a 0.41.2 caller can store.
//  2. Emit a valid assignment and a type error through each entry point.
//  3. Check script writes, the emit verdict and the reported error.
//
// @evidence contracts/testing.md#behavioral-verification Calls both public compiler facades with real Programs and observes writes through EmitOptions.
// @evidence contracts/testing.md#independent-expectations A boolean cannot initialize a number. With noEmitOnError only the number initializer can produce a script.
// @evidence contracts/testing.md#distinguishing-cases Each entry must emit the correct source and reject the other without a caller-supplied filter.
// @evidence contracts/testing.md#execution-ownership Each case closes its own in-process Session. The write callback records output without starting a process.
func TestReleasedBuildInfoEmit(t *testing.T) {
  var fresh func(context.Context, *compiler.Program, compiler.EmitOptions) *compiler.EmitResult = compiler.EmitFreshWithBuildInfo
  var restore func(context.Context, *compiler.Program, *tsoptions.ParsedCommandLine, []byte, compiler.EmitOptions) (*compiler.EmitResult, []*ast.Diagnostic, int) = compiler.EmitFromBuildInfo
  for _, entry := range []string{"fresh", "restore"} {
    for _, value := range []string{"1", "false"} {
      t.Run(entry+"/"+value, func(t *testing.T) {
        root := newMemoryProject(t)
        write := residentFixtureWriter(t, root)
        write("tsconfig.json", `{"compilerOptions":{"incremental":true,"noEmitOnError":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["a.ts"]}`)
        write("a.ts", "export const a: number = "+value+";")
        session := openResidentSession(t, root, LoadProgramOptions{})
        defer session.Close()
        program := session.Program()
        var script atomic.Bool
        options := compiler.EmitOptions{WriteFile: func(path tspath.RootedFilePath, text string, _ *compiler.WriteFileData) error {
          if strings.HasSuffix(string(path), "/a.js") && text != "" {
            script.Store(true)
          }
          return nil
        }}
        var result *compiler.EmitResult
        var diagnostics []*ast.Diagnostic
        if entry == "fresh" {
          result = fresh(t.Context(), program.TSProgram, options)
          diagnostics = result.Diagnostics
        } else {
          result, diagnostics, _ = restore(t.Context(), program.TSProgram, program.ParsedConfig, nil, options)
        }
        invalid := value == "false"
        if result.EmitSkipped != invalid || script.Load() == invalid {
          t.Errorf("skipped=%v wrote script=%v", result.EmitSkipped, script.Load())
        }
        if invalid && (len(diagnostics) != 1 || diagnostics[0].Code() != 2322) || !invalid && len(diagnostics) != 0 {
          t.Errorf("unexpected diagnostics: %v", diagnostics)
        }
      })
    }
  }
}
