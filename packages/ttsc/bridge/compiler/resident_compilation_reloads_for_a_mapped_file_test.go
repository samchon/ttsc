package compiler_test

import (
  "fmt"
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationReloadsForAMappedFile verifies a project whose content
// mapper never runs, which is every one a resident compile serves.
//
// The compiler puts an empty file where the mapped one was. Its text on the
// disk is another, so neither a save nor a large batch may take that file for a
// source that was read.
//
//  1. Compile an import of a mapped file, which precedes every other source, and
//     require upstream's report that external code is off.
//  2. Rest the project, and require another Program and the same report.
//  3. Edit the mapped file, and require a reload.
//  4. Edit it with every other source, beyond what is replaced in place.
//
// @evidence contracts/testing.md#behavioral-verification The resident compile follows edits of a project that upstream's loader fills with stubs.
// @evidence contracts/testing.md#independent-expectations Every answer is compared with a new tsc over the same disk.
// @evidence contracts/testing.md#distinguishing-cases A save of a plain source keeps the Program, and one of the mapped file loads another.
// @evidence contracts/testing.md#execution-ownership Go unit over the resident fixture's disk in memory; no mapper is started.
func TestResidentCompilationReloadsForAMappedFile(t *testing.T) {
  const mapped = "/project/src/query.sql"
  p := newResidentProject(t, []string{"--noEmit"})
  p.disk.write("/project/tsconfig.json", `{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","strict":true,"skipLibCheck":true},"include":["src"],"contentMappers":[{"package":"sql-mapper","extensions":[".sql"]}]}`)
  p.disk.write("/project/node_modules/sql-mapper/package.json", `{"name":"sql-mapper","version":"1.0.0","typescript":{"contentMapper":{"exec":["mapper"]}}}`)
  p.disk.write(mapped, "name\n")
  p.disk.write("/project/src/a.ts", "import './query.sql';\nexport const a = 1;\n")
  paths := []string{mapped, "/project/src/a.ts"}
  for i := range 32 {
    path := fmt.Sprintf("/project/src/m%d.ts", i)
    p.disk.write(path, "export const m = 1;\n")
    paths = append(paths, path)
  }
  first := p.compile("first", ResidentChange{})
  if !strings.Contains(first.Output, "TS18068") || !slices.Contains(first.ProgramFiles, mapped) {
    t.Fatalf("expected a mapper that is off: %+v", first)
  }
  held := p.program()
  p.host.Rest()
  if p.program() == held {
    t.Error("rest kept the Program and its checkers")
  }
  p.disk.write("/project/src/a.ts", "import './query.sql';\nexport const a = 2;\n")
  if saved := p.compile("plain", ResidentChange{Complete: true, Paths: paths[1:2]}); saved.Loaded || saved.Output != first.Output {
    t.Errorf("a plain edit: %+v", saved)
  }
  p.disk.write(mapped, "title\n")
  if edited := p.compile("mapped", ResidentChange{Complete: true, Paths: paths[:1]}); !edited.Loaded || edited.Output != first.Output {
    t.Errorf("a mapped edit: %+v", edited)
  }
  p.disk.write(mapped, "author\n")
  for _, path := range paths[1:] {
    p.disk.write(path, strings.Replace(p.disk.files[path].text, "= ", "= 3", 1))
  }
  if batch := p.compile("batch", ResidentChange{Complete: true, Paths: paths}); !batch.Loaded || batch.Output != first.Output {
    t.Errorf("a batch: %+v", batch)
  }
}
