package driver

import (
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

func fileEmitProject(t *testing.T, buildInfo bool) (root, alpha, beta, gamma string) {
  t.Helper()
  root = newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  var state string
  if buildInfo {
    state = `"incremental":true,"tsBuildInfoFile":"dist/state.tsbuildinfo",`
  }
  write("tsconfig.json", `{"compilerOptions":{`+state+`"strict":true,"noEmitOnError":true,"types":[],"lib":["es2022"],"skipDefaultLibCheck":true,"target":"es2022","rootDir":"src","outDir":"dist"},"include":["src"]}`)
  alpha = write("src/alpha.ts", "export function run(): void { using held = null; }\n")
  beta = write("src/beta.ts", "export const beta: number = 'beta';\n")
  gamma = write("src/gamma.ts", "export const gamma = 42;\n")
  return root, alpha, beta, gamma
}

func expectEmitErrors(t *testing.T, label string, got []Diagnostic) {
  t.Helper()
  if len(got) == 1 && got[0].Code == 2318 {
    t.Errorf("%s lost TS2322 despite TS2318: %v", label, got)
  } else if len(got) != 2 || !containsCode(got, 2318) || !containsCode(got, 2322) {
    t.Errorf("%s expected TS2318 and TS2322, got %v", label, got)
  }
}

// Verifies that a file emit and a project check keep their own diagnostics (#3517).
//
//  1. Emit a file that needs a missing global type, a type error and a valid file.
//  2. Check or emit the project before and after the file requests on fresh programs.
//  3. Repeat the file requests and check both diagnostics and actual writes.
//  4. Exercise the declaration gate after filtering an overload diagnostic.
//
// @evidence contracts/testing.md#behavioral-verification The compiler runs its own emit gate on a resident project. Writers record the scripts and declarations that reach the host.
// @evidence contracts/testing.md#independent-expectations ES2022 lacks the disposable type required by using. A string cannot initialize a number. An exported anonymous class with a private member cannot appear in a declaration.
// @evidence contracts/testing.md#distinguishing-cases Reversing the order detects a global error crossing scopes in either direction. A good file must still emit beside a bad one. A withheld overload and a genuine declaration error require opposite outcomes.
// @evidence contracts/testing.md#execution-ownership The driver package runs TestFileEmitKeepsDiagnosticsSeparate in process and closes each memory session.
func TestFileEmitKeepsDiagnosticsSeparate(t *testing.T) {
  root, alpha, beta, gamma := fileEmitProject(t, false)

  for _, entry := range []string{"diagnostics", "resident", "whole", "raw", "plugin", "incremental"} {
    t.Run(entry, func(t *testing.T) {
      run := func(projectFirst bool) []int32 {
        t.Helper()
        session := openResidentSession(t, root, LoadProgramOptions{IncrementalDiagnostics: entry == "resident", SingleThreaded: true})
        defer session.Close()
        program := session.Program()
        var outputs []string
        writer := func(name shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
          outputs = append(outputs, filepath.Base(string(name)))
          if filepath.Base(string(name)) == "gamma.js" && !strings.Contains(text, "gamma = 42") {
            t.Errorf("wrong script for gamma: %q", text)
          }
          return nil
        }
        files := func() {
          t.Helper()
          for _, path := range []string{alpha, beta, gamma} {
            target := program.SourceFile(path)
            if target == nil {
              t.Fatalf("missing source %s", path)
            }
            outputs = nil
            result, got, err := program.EmitFile(nil, target, writer)
            if err != nil || result == nil {
              t.Fatalf("emit %s: %v", path, err)
            }
            switch path {
            case alpha:
              if !result.EmitSkipped || len(outputs) != 0 || len(got) != 1 || got[0].Code != 2318 {
                t.Errorf("alpha expected only TS2318, wrote %v and reported %v", outputs, got)
              }
            case beta:
              if !result.EmitSkipped || len(outputs) != 0 || len(got) != 1 || got[0].Code != 2322 {
                t.Errorf("beta lost its own type error: wrote %v and reported %v", outputs, got)
              }
            case gamma:
              if result.EmitSkipped && len(outputs) == 0 && len(got) == 1 && got[0].Code == 2318 {
                t.Errorf("valid file inherited TS2318: %v", got)
              } else if result.EmitSkipped || len(got) != 0 || !slices.Equal(outputs, []string{"gamma.js"}) {
                t.Errorf("project errors blocked a valid file: wrote %v and reported %v", outputs, got)
              }
            }
          }
        }
        if !projectFirst {
          files()
        }
        outputs = nil
        var got []Diagnostic
        var err error
        switch entry {
        case "diagnostics", "resident":
          got = program.Diagnostics()
        case "whole":
          _, got, err = program.EmitAll(nil, writer)
        case "raw":
          _, got, err = program.EmitAllRaw(writer)
        case "plugin":
          got, err = program.EmitWithPluginTransformers(nil, writer)
        case "incremental":
          _, got, _, err = program.EmitIncremental(nil, writer)
        }
        if (err != nil) != (entry == "plugin") || len(outputs) != 0 {
          t.Errorf("project gate (project first %v): wrote %v and reported %v, %v", projectFirst, outputs, got, err)
        }
        if projectFirst {
          expectEmitErrors(t, "project before file emits", got)
        } else {
          expectEmitErrors(t, "project after file emits", got)
        }
        files()
        if entry == "diagnostics" || entry == "resident" {
          expectEmitErrors(t, "repeated project report", program.Diagnostics())
        }
        var codes []int32
        for _, d := range got {
          codes = append(codes, d.Code)
        }
        return codes
      }
      fresh := run(true)
      if after := run(false); !slices.Equal(after, fresh) {
        t.Errorf("file emit changed the project diagnostics from %v to %v", fresh, after)
      }
    })
  }

  t.Run("declarations", func(t *testing.T) {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"strict":true,"module":"commonjs","target":"es2020","rootDir":"src","outDir":"dist","declaration":true,"noUnusedParameters":true,"noEmitOnError":true},"include":["src"]}`)
    const overload = "export function one<T>(input: unknown): string;\nexport function one(input: unknown): string { return String(input); }\n"
    good := write("src/good.ts", overload)
    bad := write("src/bad.ts", overload+"export const hidden = class { private field = 1; };\n")
    session := openResidentSession(t, root, LoadProgramOptions{})
    defer session.Close()
    program := session.Program()
    for _, path := range []string{bad, good} {
      var outputs []string
      _, got, err := program.EmitFile(nil, program.SourceFile(path), func(name shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
        outputs = append(outputs, filepath.Base(string(name)))
        return nil
      })
      if err != nil || !program.TSProgram.Options().NoEmitOnError.IsTrue() {
        t.Fatalf("declaration gate for %s: %v", path, err)
      }
      slices.Sort(outputs)
      if path == bad {
        if len(outputs) != 0 || len(got) != 1 || got[0].Code != 4094 {
          t.Errorf("unrepresentable declaration wrote %v and reported %v", outputs, got)
        }
      } else if len(got) != 0 || !slices.Equal(outputs, []string{"good.d.ts", "good.js"}) {
        t.Errorf("overload wrote %v and reported %v", outputs, got)
      }
    }
  })
}
