package compiler_test

import (
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// The fixture disk follows one link. Give the directory its own answer
// while keeping the final destination of each leaf explicit.
type nestedFileLinkDisk struct{ *residentDisk }

func (d nestedFileLinkDisk) Realpath(name tspath.RootedPath) tspath.RootedPath {
  if name.AsString() == "/project/link" || name.AsString() == "/project/second" {
    return tspath.RootedPathFromAbsolute("/project/src")
  }
  return d.residentDisk.Realpath(name)
}

// TestResidentCompilationFollowsNestedFileLinks verifies that a visible
// leaf target does not hide a linked root behind a directory alias (#3398).
//
//  1. Load a root that links outside the project.
//  2. Miss it through a directory alias and index the two visible links.
//  3. Restore the missed spelling and ask about the logical root and sibling.
//  4. Redirect the leaf alone and require the new target to win.
//
// @evidence contracts/testing.md#behavioral-verification Members indexes misses against actual Program roots. Has rechecks the missed name before and after its return.
// @evidence contracts/testing.md#independent-expectations The two authored leaf routes initially share an external file. Only the logical root is selected in the project.
// @evidence contracts/testing.md#distinguishing-cases A redirected leaf must not invalidate its former member. Repeated misses share the leaf probe and distinct aliases share the member probe.
// @evidence contracts/testing.md#execution-ownership This Go unit uses a private compiler and disk. No native filesystem link is required.
func TestResidentCompilationFollowsNestedFileLinks(t *testing.T) {
  const root = "/project/src/value.ts"
  const other = "/project/src/other.ts"
  const alias = "/project/link/value.ts"
  const second = "/project/second/value.ts"
  const target = "/shared/actual.ts"
  p := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  p.disk.write("/project/tsconfig.json", `{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler"},"files":["src/library.d.ts","src/value.ts","src/other.ts"]}`)
  p.disk.write(target, "export const value = 1;")
  p.disk.links = map[string]string{root: target, alias: target}
  if result := p.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 || !slices.Contains(result.ProgramFiles, root) || slices.Contains(result.ProgramFiles, target) {
    t.Fatalf("expected only the logical root: %+v", result)
  }
  disk := nestedFileLinkDisk{p.disk}
  disk.missing = alias
  file := tspath.RootedFilePathFromAbsolute(alias)
  misses := MissedLookups{Files: []tspath.RootedFilePath{file, file}}
  disk.asked = nil
  members := misses.Members(p.program(), disk)
  if !slices.Equal(disk.asked, []string{"ask " + alias, "resolve " + alias, "resolve " + root}) {
    t.Errorf("nested probes: %v", disk.asked)
  }
  if members.Has(disk, root) {
    t.Error("the alias is still hidden")
  }
  disk.missing = ""
  if !members.Has(disk, root) || members.Has(disk, other) {
    t.Error("lost the member behind a nested file link")
  }
  disk.links[alias] = other
  redirected := misses.Members(p.program(), disk)
  if redirected.Has(disk, root) || !redirected.Has(disk, other) {
    t.Error("a different target inherited the parent's matching basename")
  }
  disk.links[second] = target
  misses.Files = append(misses.Files, tspath.RootedFilePathFromAbsolute(second))
  disk.asked = nil
  both := misses.Members(p.program(), disk)
  if !slices.Equal(disk.asked, []string{"ask " + alias, "resolve " + alias, "resolve " + root, "ask " + second, "resolve " + second}) {
    t.Errorf("shared root probes: %v", disk.asked)
  }
  if !both.Has(disk, root) || !both.Has(disk, other) {
    t.Error("distinct aliases lost their independent targets")
  }
}
