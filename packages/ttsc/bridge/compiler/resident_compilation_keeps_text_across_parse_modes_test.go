package compiler_test

import (
  "strings"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationKeepsTextAcrossParseModes verifies that a new module
// detection mode reinterprets the text observed before a configuration reload.
//
//  1. Compile a numeric export under one mode and change the mode.
//  2. Report the source before the config, saving a string just after the read.
//  3. Require one read, the numeric text and the new mode in this generation.
//  4. Report the next save and require the numeric reader's type error.
//
// @evidence contracts/testing.md#behavioral-verification The resident compiler reloads the configuration on a disk counting reads and replacing the file after its first read.
// @evidence contracts/testing.md#independent-expectations Only the string conflicts with the reader's number annotation. The selected mode determines the Force flag.
// @evidence contracts/testing.md#distinguishing-cases Both mode transitions run with equal and changed bodies. Reusing the old tree or reading again fails different checks.
// @evidence contracts/testing.md#execution-ownership Every case owns an in-memory project. No watcher, native filesystem or child process is involved.
func TestResidentCompilationKeepsTextAcrossParseModes(t *testing.T) {
  for _, first := range []string{"legacy", "force"} {
    next := "legacy"
    if first == "legacy" {
      next = "force"
    }
    for version, name := range []string{"equal", "changed"} {
      t.Run(first+"-"+name, func(t *testing.T) {
        options := func(mode string) string {
          return `"strict":true,"moduleDetection":"` + mode + `"`
        }
        project := openResidentProject(t, []string{"--noEmit"}, options(first))
        initial := project.host.Compile(ResidentChange{})
        if initial.Declined || initial.Status != 0 {
          t.Fatalf("initial compile: %+v", initial)
        }
        value := project.edit("src/value.ts", version)
        path := tspath.RootedFilePathFromAbsolute(value)
        before := project.program().GetSourceFile(path)
        if before == nil || before.ParseOptions().ExternalModuleIndicatorOptions.Force != (first == "force") {
          t.Fatal("unexpected initial module detection")
        }
        config := project.configure(options(next))
        project.disk.asked = nil
        project.disk.overtaken = map[string]string{value: residentSources["src/value.ts"][2]}
        result := project.host.Compile(ResidentChange{Complete: true, Paths: []string{value, config}})
        project.disk.overtaken = nil
        reads := 0
        for _, action := range project.disk.asked {
          if action == "read "+value {
            reads++
          }
        }
        if reads != 1 {
          t.Errorf("changing module detection read the source %d times", reads)
        }
        if result.Declined || !result.Loaded || result.Status != 0 {
          t.Fatalf("mixed reload: %+v", result)
        }
        file := project.program().GetSourceFile(path)
        if file == nil || file == before || file.ParseOptions().ExternalModuleIndicatorOptions.Force != (next == "force") || file.Text() != residentSources["src/value.ts"][version] {
          t.Fatal("expected a fresh parse of the first observation with the new mode")
        }
        later := project.host.Compile(ResidentChange{Complete: true, Paths: []string{value}})
        if later.Declined || later.Status == 0 || strings.Count(later.Output, "TS2322") != 1 {
          t.Fatalf("next save: %+v", later)
        }
      })
    }
  }
}
