package driver

import (
  "reflect"
  "testing"

  "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/scanner"
  "github.com/microsoft/typescript-go/shim/tsoptions"
)

// Verifies that 0.41.2 function variables stay addressable (#3504).
//
//  1. Take the addresses published by the release and check initialization.
//  2. Call through the scanner variable with the newly public language mode.
//
// @evidence contracts/testing.md#behavioral-verification Reads each variable through the plugin import path and calls the scanner through a typed pointer.
// @evidence contracts/testing.md#independent-expectations The address list comes from the v0.41.2 facades. A digit can follow a letter but cannot start an identifier.
// @evidence contracts/testing.md#distinguishing-cases A function declaration still permits a call but rejects an address. The scanner must accept and reject the two spellings respectively.
// @evidence contracts/testing.md#execution-ownership This Go unit starts no process and never assigns to a package member.
func TestReleasedFunctionVariables(t *testing.T) {
  for i, pointer := range []any{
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
    if reflect.ValueOf(pointer).Elem().IsNil() {
      t.Errorf("released function variable %d is nil", i)
    }
  }
  var identifier *func(string, core.LanguageVariant) bool = &scanner.IsIdentifierText
  if !(*identifier)("a1", core.LanguageVariantStandard) || (*identifier)("1a", core.LanguageVariantStandard) {
    t.Error("scanner lost the identifier start rule")
  }
}
