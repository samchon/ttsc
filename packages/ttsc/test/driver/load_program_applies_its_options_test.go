package driver_test

import (
  "io/fs"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimcore "github.com/microsoft/typescript-go/shim/core"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLoadProgramAppliesItsOptions verifies that each option of a load decides
// over the project's config, up to the files a default emit leaves on disk.
//
// The driver always checks with one checker, whatever pool a caller asks for,
// and a build hands its command line to the load instead of a compiler process.
// An option lost on the way still yields a working Program, so every row reads
// what the option decided.
//
//  1. Load one project with each option.
//  2. Read the resolved compiler options, or emit with the default writer and
//     list what stands on disk.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram resolves the options of every row and EmitAllRaw writes through the default writer into a directory that did not exist.
// @evidence contracts/testing.md#independent-expectations The config names bin, types and a build information file; the options of a row name what has to replace them.
// @evidence contracts/testing.md#distinguishing-cases A pool against one thread, no emit alone against no emit beside a forced one, another output directory, and a null reset against the same flags without it, one of them by its short name.
// @evidence contracts/testing.md#execution-ownership The driver unit loads each Program over its own temporary project in this process and closes it.
func TestLoadProgramAppliesItsOptions(t *testing.T) {
  for _, row := range []struct {
    name    string
    config  string
    options driver.LoadProgramOptions
    // outputs lists the emitted files; nil leaves the row without an emit.
    outputs []string
    check   func(options *shimcore.CompilerOptions) bool
  }{
    {
      name:    "a pool of checkers becomes one",
      options: driver.LoadProgramOptions{Checkers: 4},
      check: func(options *shimcore.CompilerOptions) bool {
        return options.Checkers != nil && *options.Checkers == 1
      },
    },
    {
      name:    "one thread stays",
      options: driver.LoadProgramOptions{SingleThreaded: true},
      check:   func(options *shimcore.CompilerOptions) bool { return options.SingleThreaded.IsTrue() },
    },
    {name: "no emit", options: driver.LoadProgramOptions{ForceNoEmit: true}, outputs: []string{}},
    {name: "a forced emit wins over no emit", options: driver.LoadProgramOptions{ForceNoEmit: true, ForceEmit: true}, outputs: []string{"bin/index.js"}},
    {
      name:    "a forced emit wins over declarations alone",
      config:  "types.json",
      options: driver.LoadProgramOptions{ForceEmit: true},
      check: func(options *shimcore.CompilerOptions) bool {
        return options.EmitDeclarationOnly.IsFalse() && options.Declaration.IsTrue()
      },
    },
    {name: "another output directory", options: driver.LoadProgramOptions{ForceEmit: true, OutDir: "custom/deep"}, outputs: []string{"custom/deep/index.js"}},
    {
      name:   "null clears what the config names",
      config: "declared.json",
      options: driver.LoadProgramOptions{TsgoArgs: []string{
        "--declaration", "false", "--declarationDir", "null", "--tsBuildInfoFile", "null", "--target", "null",
      }},
      check: func(options *shimcore.CompilerOptions) bool {
        return options.Declaration.IsFalse() && options.DeclarationDir == "" && options.TsBuildInfoFile == "" && options.Target == 0 && options.OutDir != ""
      },
    },
    {
      name:    "a flag beside it clears nothing",
      config:  "declared.json",
      options: driver.LoadProgramOptions{TsgoArgs: []string{"--declaration", "false", "-t", "es2019"}},
      check: func(options *shimcore.CompilerOptions) bool {
        // TypeScript publishes 6 as ScriptTarget.ES2019.
        return options.Declaration.IsFalse() && options.DeclarationDir != "" && options.TsBuildInfoFile != "" && options.Target == 6
      },
    },
  } {
    root := t.TempDir()
    writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"module":"commonjs","target":"es2020","outDir":"bin"},"files":["index.ts"]}`)
    writeProjectFile(t, root, "declared.json", `{"extends":"./tsconfig.json","compilerOptions":{"declaration":true,"declarationDir":"types","incremental":true,"tsBuildInfoFile":"build/app.tsbuildinfo"}}`)
    writeProjectFile(t, root, "types.json", `{"extends":"./tsconfig.json","compilerOptions":{"declaration":true,"emitDeclarationOnly":true}}`)
    writeProjectFile(t, root, "index.ts", "export const value = 1;\n")
    config := row.config
    if config == "" {
      config = "tsconfig.json"
    }
    program, diagnostics, err := driver.LoadProgram(root, config, row.options)
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("%s: load: %v %v", row.name, err, diagnostics)
    }
    t.Cleanup(func() { _ = program.Close() })
    if options := program.ParsedConfig.ParsedConfig.CompilerOptions; row.check != nil && !row.check(options) {
      t.Errorf("%s: resolved %+v", row.name, options)
    }
    if row.outputs == nil {
      continue
    }
    if _, diagnostics, err := program.EmitAllRaw(nil); err != nil || len(diagnostics) != 0 {
      t.Fatalf("%s: emit: %v %v", row.name, err, diagnostics)
    }
    outputs := []string{}
    if err := filepath.WalkDir(root, func(file string, entry fs.DirEntry, err error) error {
      if err != nil || entry.IsDir() || filepath.Dir(file) == root {
        return err
      }
      text, err := os.ReadFile(file)
      if err != nil {
        return err
      }
      if !strings.Contains(string(text), "exports.value = 1;") {
        t.Errorf("%s: %s holds %q", row.name, file, text)
      }
      relative, err := filepath.Rel(root, file)
      outputs = append(outputs, filepath.ToSlash(relative))
      return err
    }); err != nil {
      t.Fatal(err)
    }
    if !slices.Equal(outputs, row.outputs) {
      t.Errorf("%s: wrote %v, want %v", row.name, outputs, row.outputs)
    }
  }
}
