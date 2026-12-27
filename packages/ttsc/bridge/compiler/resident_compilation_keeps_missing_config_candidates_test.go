package compiler_test

import (
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationKeepsMissingConfigCandidates verifies that a graph
// rebuild keeps the missing base that selected a fallback config (#3396).
//
//  1. Hide the first extends candidate. Its target enables strict null checks.
//  2. Rebuild only the graph with the target as an old or a new member.
//  3. Restore the candidate and report the member with unchanged text.
//  4. Compare the reloaded diagnostics with a fresh compiler.
//
// @evidence contracts/testing.md#behavioral-verification Compile and Holds resolve the config and imports on the same resident disk.
// @evidence contracts/testing.md#independent-expectations Only strict null checks reject the null assignment. A fresh upstream command checks the diagnostics and file list after restoration.
// @evidence contracts/testing.md#distinguishing-cases An old member requires retention and a new one requires remapping. A still hidden alias and an independent copy allow reuse.
// @evidence contracts/testing.md#execution-ownership This Go unit owns the disk and runs the two compiler paths in process.
func TestResidentCompilationKeepsMissingConfigCandidates(t *testing.T) {
  const candidate = "/project/preset"
  const data = "/project/src/settings.json"
  const main = "/project/src/main.ts"
  const strict = `{"compilerOptions":{"strictNullChecks":true}}`
  const reader = `import "./copy.json"; export const n: number = null;`
  const settings = ` import "./settings.json";`
  for _, initial := range []string{reader + settings, reader} {
    p := newResidentProject(t, []string{"--noEmit"})
    p.disk.links = map[string]string{candidate: data}
    p.disk.missing = candidate
    p.disk.write("/project/tsconfig.json", `{"extends":"./preset","compilerOptions":{"noLib":true,"module":"esnext","moduleResolution":"bundler","types":[],"resolveJsonModule":true},"files":["src/library.d.ts","src/main.ts"]}`)
    p.disk.write("/project/preset.json", `{"compilerOptions":{"strictNullChecks":false}}`)
    p.disk.write(data, strict)
    p.disk.write("/project/src/copy.json", strict)
    p.disk.write("/project/src/new.ts", "export {};")
    p.disk.write(main, initial)
    if result := p.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 || slices.Contains(result.ProgramFiles, data) != (initial != reader) {
      t.Fatalf("initial members: %+v", result)
    }
    p.disk.write(main, reader+settings+` import "./new";`)
    if result := p.host.Compile(ResidentChange{Complete: true, Paths: []string{main}}); !result.Loaded || result.Status != 0 || !slices.Contains(result.ProgramFiles, data) {
      t.Fatalf("expected a new graph: %+v", result)
    }
    change := ResidentChange{Complete: true, Paths: []string{data}}
    if result := p.host.Compile(change); result.Loaded || result.Declined {
      t.Fatal("a still unavailable config candidate forced a reload")
    }
    p.disk.missing = ""
    if member, same := p.host.Holds(data); !member || same {
      t.Error("compiler lost the missing config candidate")
    }
    if member, same := p.host.Holds("/project/src/copy.json"); !member || !same {
      t.Error("an independent copy inherited the config miss")
    }
    if result := p.compile("restored config", change); !result.Loaded || !strings.Contains(result.Output, "TS2322") {
      t.Errorf("expected strict null checking: %+v", result)
    }
  }
}
