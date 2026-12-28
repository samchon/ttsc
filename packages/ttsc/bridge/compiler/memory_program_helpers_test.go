package compiler

import (
  "testing"

  innercompiler "github.com/microsoft/TypeScript/tsc/internal/compiler"
  "github.com/microsoft/TypeScript/tsc/internal/tsoptions"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs"
)

// loadMemoryProgram loads the project of config from disk, whose default
// libraries are in /compiler. useSource reads a referenced project's sources
// rather than its outputs.
func loadMemoryProgram(t *testing.T, disk vfs.FS, config tspath.RootedFilePath, useSource bool) *Program {
  t.Helper()
  parsed, _ := tsoptions.GetParsedCommandLineOfConfigFile(config, nil, nil, tsoptions.NewDefaultParseConfigHost(disk), nil)
  if parsed == nil {
    t.Fatalf("no config at %s", config)
  }
  program, err := innercompiler.NewProgram(t.Context(), NewProgramOptions(parsed, innercompiler.NewCompilerHost(disk, "/compiler", nil, nil, nil), useSource))
  if err != nil {
    t.Fatal(err)
  }
  return program
}
