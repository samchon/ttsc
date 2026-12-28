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
//  1. Take the address of each public value, which only a variable has, and
//     require an initialized function behind it.
//  2. Check the exact scanner type and call it in standard language mode.
//
// @evidence contracts/testing.md#behavioral-verification Reads the values through the plugin import paths and calls scanner.IsIdentifierText.
// @evidence contracts/testing.md#independent-expectations The v0.41.2 facades supply the names and scanner signature. A digit can follow a letter but cannot start an identifier.
// @evidence contracts/testing.md#distinguishing-cases Rejects nil and non-function values and a different scanner type even if callable. A facade that declares one of them as a function does not compile here.
// @evidence contracts/testing.md#execution-ownership This driver Go unit uses local copies of public values and starts no process.
func TestReleasedFunctionVariables(t *testing.T) {
  for i, value := range []any{
    &compiler.GetOutputPathsFor,
    &compiler.NewCachedFSCompilerHost,
    &compiler.NewCompilerHost,
    &compiler.OutputPathsFor,
    &compiler.ResolveModuleName,
    &compiler.SourceFileForResolvedModule,
    &scanner.ComputePositionOfLineAndUTF16Character,
    &scanner.GetECMALineAndUTF16CharacterOfPosition,
    &scanner.GetECMAPositionOfLineAndUTF16Character,
    &scanner.IsIdentifierPartEx,
    &scanner.IsIdentifierText,
    &tsoptions.CommandLineRawOptions,
    &tsoptions.CreateDiagnosticAtReferenceSyntax,
    &tsoptions.CreateDiagnosticForNodeInSourceFile,
    &tsoptions.CreateDiagnosticForNodeInSourceFileOrCompilerDiagnostic,
    &tsoptions.GetContentMapperDiagnosticLocation,
    &tsoptions.GetContentMapperOptionDiagnosticLocation,
    &tsoptions.GetParsedCommandLineOfConfigFile,
    &tsoptions.GetParsedCommandLineOfConfigFilePath,
    &tsoptions.NewParsedCommandLine,
    &tsoptions.ParseBuildOptions,
    &tsoptions.ParseJsonSourceFileConfigFileContent,
    &tsoptions.ParseTypeAcquisition,
    &tsoptions.TargetToLibMap,
    &tsoptions.UnmarshalRawCompilerOptions,
  } {
    if v := reflect.ValueOf(value).Elem(); v.Kind() != reflect.Func || v.IsNil() {
      t.Fatalf("released variable %d is a %T, want a non-nil function", i, value)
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
