package compiler_test

import (
  "maps"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationDeclinesWhatIsNoBuild verifies the resident compile
// leaves a command it does not serve to tsc, without a word or a write of its
// own.
//
// The caller runs tsc after a refusal. An answer given halfway would print or
// write twice.
//
//  1. Give commands that print, trace or name no config: each is declined and
//     writes nothing.
//  2. Take the config of a running host away: the compiles are declined, and the
//     host goes on once the config is back.
//
// @evidence contracts/testing.md#behavioral-verification The actual ResidentCompilation receives each command line; its refusal, output and disk are observed.
// @evidence contracts/testing.md#independent-expectations The declined commands are those whose effect is no build of one config.
// @evidence contracts/testing.md#distinguishing-cases Printing, tracing, watching, an unknown option, a file argument, and configs that are missing from the start and for a while.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationDeclinesWhatIsNoBuild(t *testing.T) {
  for _, args := range [][]string{
    {"--showConfig"},
    {"--listFilesOnly"},
    {"--traceResolution"},
    {"--generateTrace", "trace"},
    {"--version"},
    {"--help"},
    {"--init"},
    {"--watch"},
    {"--noSuchOption"},
    {"src/value.ts"},
    {"-p", "missing.json"},
  } {
    project := openResidentProject(t, args, `"strict":true`)
    before := maps.Clone(project.disk.files)
    result := NewResidentCompilation(project.options).Compile(ResidentChange{})
    if !result.Declined || result.Output != "" || !maps.Equal(before, project.disk.files) {
      t.Errorf("%v: %+v", args, result)
    }
  }

  project := openResidentProject(t, nil, `"strict":true`)
  project.compile("first", ResidentChange{})
  config := "/project/tsconfig.json"
  text := project.disk.files[config].text
  delete(project.disk.files, config)
  if result := project.host.Compile(ResidentChange{Complete: true, Paths: []string{config}}); !result.Declined {
    t.Errorf("a missing config: %+v", result)
  }
  edited := project.edit("src/value.ts", 2)
  if result := project.host.Compile(ResidentChange{Complete: true, Paths: []string{edited}}); !result.Declined {
    t.Errorf("a config that is still missing: %+v", result)
  }
  project.disk.write(config, text)
  project.compile("restored", ResidentChange{Complete: true, Paths: []string{config}})
}
