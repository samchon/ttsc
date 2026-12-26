package compiler_test

import (
  "fmt"
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationSharesLinkedMisses checks both Program keys of
// one failed disk question (#3429).
//
//  1. Name a root through a link and directly. Include an unrelated root.
//  2. Hide a directory or file and count probes for each report order.
//  3. Restore the lookup and check both keys and the reload requirement.
//  4. Repeat with a directory whose destination appears only after indexing.
//
// @evidence contracts/testing.md#behavioral-verification A real resident Program supplies both roots. Has and Recovered ask the same disk that supplied the failed lookup.
// @evidence contracts/testing.md#independent-expectations The authored link joins two paths. A directory miss covers siblings under the target. A file miss covers only that file. Only a config miss requires reparsing.
// @evidence contracts/testing.md#distinguishing-cases A nested link puts both ancestors on one walk. Separate roots need two walks. Neither should repeat the probe. An unrelated root must never trigger a reload.
// @evidence contracts/testing.md#execution-ownership Each case owns a private compiler, in-memory disk, link table and probe log.
func TestResidentCompilationSharesLinkedMisses(t *testing.T) {
  for _, alias := range []string{"/project/linked", "/project/src/linked"} {
    t.Run(alias, func(t *testing.T) {
      p := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
      disk := p.disk
      const physical = tspath.PathKey("/project/src/value.ts")
      const sibling = tspath.PathKey("/project/src/other.ts")
      const outside = tspath.PathKey("/project/outside.ts")
      logical := tspath.PathKey(alias + "/value.ts")
      links := map[string]string{alias: "/project/src"}
      disk.links = links
      disk.write(string(outside), "export {};")
      disk.write("/project/tsconfig.json", fmt.Sprintf(`{
        "compilerOptions":{"noLib":true,"types":[]},
        "files":["src/library.d.ts","src/value.ts","src/other.ts","outside.ts",%q]
      }`, string(logical)))
      result := p.host.Compile(ResidentChange{})
      if result.Declined || result.Status != 0 || !slices.Contains(result.ProgramFiles, string(logical)) ||
        !slices.Contains(result.ProgramFiles, string(physical)) {
        t.Fatalf("expected both roots: %+v", result)
      }
      directory := tspath.RootedDirectoryPathFromAbsolute(alias)
      file := directory.ResolveFile("value.ts")
      for _, kind := range []string{"directory", "late", "file"} {
        recorder := RecordMissedLookups(disk)
        probe := "list " + alias
        if kind == "file" {
          probe = "ask " + file.AsString()
          disk.missing = file.AsString()
          if recorder.FileExists(file) {
            t.Fatal("hidden file answered")
          }
        } else {
          if kind == "late" {
            disk.links = nil
          }
          disk.missing = alias
          if recorder.DirectoryExists(directory) {
            t.Fatal("hidden directory answered")
          }
        }
        misses := recorder.Settle()
        graph := misses.Members(p.program(), disk)
        both := misses.MembersWithConfig(p.program(), disk, misses)
        for _, keys := range [][]tspath.PathKey{{logical}, {physical, logical, physical}, {logical, physical}} {
          disk.asked = nil
          if both.Has(disk, keys...) || !slices.Equal(disk.asked, []string{probe}) {
            t.Errorf("%s hidden lookup for %v: %v", kind, keys, disk.asked)
          }
        }
        disk.links, disk.missing = links, ""
        for _, key := range []tspath.PathKey{physical, logical, sibling, outside} {
          want := key == physical || key == logical || key == sibling && kind != "file"
          if moved, config := graph.Recovered(disk, key); moved != want || config {
            t.Errorf("%s graph recovery for %s: moved=%v config=%v, want %v false", kind, key, moved, config, want)
          }
          if moved, config := both.Recovered(disk, key); moved != want || config != want {
            t.Errorf("%s config recovery for %s: moved=%v config=%v, want %v %v", kind, key, moved, config, want, want)
          }
        }
      }
    })
  }
}
