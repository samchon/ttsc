package compiler_test

import (
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationTracksEachLinkRoot checks a missed file with
// three distinct member names in one project (#3435).
//
//  1. Include the original spelling, the parent-derived name and the target.
//  2. Miss the original lookup in both phases and count shared probes.
//  3. Restore the answer and ask about each member independently.
//  4. Redirect the leaf and check a unique basename without a parent lookup.
//
// @evidence contracts/testing.md#behavioral-verification A real Program supplies the member keys. Its resolver's miss recorder and member index run against an in-memory link chain.
// @evidence contracts/testing.md#independent-expectations Each authored path reaches the same file until the leaf changes. A config miss requires a reparse. The original spelling supplies a single existence answer.
// @evidence contracts/testing.md#distinguishing-cases A direct member and a directory alias coexist. An unrelated sibling and a redirected leaf must stay isolated. A unique basename cannot have another member behind its parent.
// @evidence contracts/testing.md#execution-ownership This Go unit owns the disk, compiler and lookup history.
func TestResidentCompilationTracksEachLinkRoot(t *testing.T) {
  const original = "/project/link/value.ts"
  const middle = "/project/src/value.ts"
  const target = "/project/shared/actual.ts"
  const sibling = "/project/src/other.ts"
  p := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  p.disk.write("/project/tsconfig.json", `{
    "compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler"},
    "files":["src/library.d.ts","link/value.ts","src/value.ts","shared/actual.ts","src/other.ts"]
  }`)
  p.disk.write(target, "export const value = 1;\n")
  p.disk.links = map[string]string{original: target, middle: target}
  result := p.host.Compile(ResidentChange{})
  for _, path := range []string{original, middle, target, sibling} {
    if result.Declined || result.Status != 0 || !slices.Contains(result.ProgramFiles, path) {
      t.Fatalf("expected root %s: %+v", path, result)
    }
  }
  disk := nestedFileLinkDisk{p.disk}
  disk.missing = original
  recorder := RecordMissedLookups(disk)
  file := tspath.RootedFilePathFromAbsolute(original)
  if recorder.FileExists(file) {
    t.Fatal("expected the original lookup to miss")
  }
  misses := recorder.Settle()
  graph := misses.Members(p.program(), disk)
  disk.asked = nil
  both := misses.MembersWithConfig(p.program(), disk, misses)
  if !slices.Equal(disk.asked, []string{"ask " + original, "resolve " + original, "resolve " + middle}) {
    t.Errorf("unexpected index probes: %v", disk.asked)
  }
  disk.asked = nil
  if both.Has(disk, middle, original, target, middle) || !slices.Equal(disk.asked, []string{"ask " + original}) {
    t.Errorf("hidden file probes: %v", disk.asked)
  }
  disk.missing = ""
  for _, key := range []tspath.PathKey{original, middle, target, sibling} {
    want := key != sibling
    if moved, config := graph.Recovered(disk, key); moved != want || config {
      t.Errorf("graph recovery for %s: moved=%v config=%v", key, moved, config)
    }
    if moved, config := both.Recovered(disk, key); moved != want || config != want {
      t.Errorf("config recovery for %s: moved=%v config=%v", key, moved, config)
    }
  }
  disk.links[original] = sibling
  redirected := misses.Members(p.program(), disk)
  if redirected.Has(disk, middle, target) || !redirected.Has(disk, sibling) || !redirected.Has(disk, original) {
    t.Error("redirected leaf retained an unrelated root or lost its destination")
  }
  disk.asked = nil
  unique := MissedLookups{Files: []tspath.RootedFilePath{tspath.RootedFilePathFromAbsolute(sibling)}}
  unique.Members(p.program(), disk)
  if !slices.Equal(disk.asked, []string{"ask " + sibling, "resolve " + sibling}) {
    t.Errorf("unique member probes: %v", disk.asked)
  }
}
