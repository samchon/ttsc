package driver

import (
  "reflect"
  "testing"

  "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/scanner"
  "github.com/microsoft/typescript-go/shim/tsoptions"
)

// Verifies that plugins can use the v0.41.2 function variables (#3504).
//
//  1. Compare the address of each public value, which only a variable has, and
//     require an initialized function in it.
//  2. Check the exact scanner type and call it in standard language mode.
//
// @evidence contracts/testing.md#behavioral-verification Reads the values through the plugin import paths and calls scanner.IsIdentifierText.
// @evidence contracts/testing.md#independent-expectations The v0.41.2 facades supply the names and scanner signature. A digit can follow a letter but cannot start an identifier.
// @evidence contracts/testing.md#distinguishing-cases Rejects nil and non-function values and a different scanner type even if callable. A facade that declares one of them as a function does not compile here.
// @evidence contracts/testing.md#execution-ownership This driver Go unit uses local copies of public values and starts no process.
func TestReleasedFunctionVariables(t *testing.T) {
  for i, released := range []struct {
    // absent compares the address, which only a variable has. The comparison
    // does not compile for a function, and it is false for every variable.
    absent bool
    value  any
  }{
    {&compiler.GetOutputPathsFor == nil, compiler.GetOutputPathsFor},
    {&compiler.NewCachedFSCompilerHost == nil, compiler.NewCachedFSCompilerHost},
    {&compiler.NewCompilerHost == nil, compiler.NewCompilerHost},
    {&compiler.OutputPathsFor == nil, compiler.OutputPathsFor},
    {&compiler.ResolveModuleName == nil, compiler.ResolveModuleName},
    {&compiler.SourceFileForResolvedModule == nil, compiler.SourceFileForResolvedModule},
    {&scanner.ComputePositionOfLineAndUTF16Character == nil, scanner.ComputePositionOfLineAndUTF16Character},
    {&scanner.GetECMALineAndUTF16CharacterOfPosition == nil, scanner.GetECMALineAndUTF16CharacterOfPosition},
    {&scanner.GetECMAPositionOfLineAndUTF16Character == nil, scanner.GetECMAPositionOfLineAndUTF16Character},
    {&scanner.IsIdentifierPartEx == nil, scanner.IsIdentifierPartEx},
    {&scanner.IsIdentifierText == nil, scanner.IsIdentifierText},
    {&tsoptions.CommandLineRawOptions == nil, tsoptions.CommandLineRawOptions},
    {&tsoptions.CreateDiagnosticAtReferenceSyntax == nil, tsoptions.CreateDiagnosticAtReferenceSyntax},
    {&tsoptions.CreateDiagnosticForNodeInSourceFile == nil, tsoptions.CreateDiagnosticForNodeInSourceFile},
    {&tsoptions.CreateDiagnosticForNodeInSourceFileOrCompilerDiagnostic == nil, tsoptions.CreateDiagnosticForNodeInSourceFileOrCompilerDiagnostic},
    {&tsoptions.GetContentMapperDiagnosticLocation == nil, tsoptions.GetContentMapperDiagnosticLocation},
    {&tsoptions.GetContentMapperOptionDiagnosticLocation == nil, tsoptions.GetContentMapperOptionDiagnosticLocation},
    {&tsoptions.GetParsedCommandLineOfConfigFile == nil, tsoptions.GetParsedCommandLineOfConfigFile},
    {&tsoptions.GetParsedCommandLineOfConfigFilePath == nil, tsoptions.GetParsedCommandLineOfConfigFilePath},
    {&tsoptions.NewParsedCommandLine == nil, tsoptions.NewParsedCommandLine},
    {&tsoptions.ParseBuildOptions == nil, tsoptions.ParseBuildOptions},
    {&tsoptions.ParseJsonSourceFileConfigFileContent == nil, tsoptions.ParseJsonSourceFileConfigFileContent},
    {&tsoptions.ParseTypeAcquisition == nil, tsoptions.ParseTypeAcquisition},
    {&tsoptions.TargetToLibMap == nil, tsoptions.TargetToLibMap},
    {&tsoptions.UnmarshalRawCompilerOptions == nil, tsoptions.UnmarshalRawCompilerOptions},
  } {
    if v := reflect.ValueOf(released.value); released.absent || v.Kind() != reflect.Func || v.IsNil() {
      t.Fatalf("released variable %d is a %T, want a non-nil function", i, released.value)
    }
  }
  identifier := scanner.IsIdentifierText
  if got, want := reflect.TypeOf(identifier), reflect.TypeFor[func(string, core.LanguageVariant) bool](); got != want {
    t.Fatalf("scanner.IsIdentifierText has type %v, want %v", got, want)
  }
  if !identifier("a1", core.LanguageVariantStandard) || identifier("1a", core.LanguageVariantStandard) {
    t.Error("scanner lost the identifier start rule")
  }
}
