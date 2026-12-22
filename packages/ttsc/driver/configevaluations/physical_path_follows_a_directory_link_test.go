package configevaluations

import (
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestPhysicalPathFollowsADirectoryLink verifies the physical identity of a
// config input, which must be the file Node's realpath names.
//
//  1. Put a file behind a linked directory.
//  2. Require its physical path through the link and directly.
//  3. Require the same of the directory itself, whose path ends at the link.
//  4. Require no path for a file missing behind the link.
//
// @evidence contracts/testing.md#behavioral-verification PhysicalPath returns the target file for an input read through a link and nil for a missing one.
// @evidence contracts/testing.md#independent-expectations filepath.EvalSymlinks on the target directory, which no link precedes, is the filesystem's own answer.
// @evidence contracts/testing.md#distinguishing-cases The linked spelling differs from the physical one, so returning the input fails. A missing file behind a link follows the link once and must then end without an answer.
// @evidence contracts/testing.md#execution-ownership The function runs in the Go test process on a real directory link, which is a junction on Windows.
func TestPhysicalPathFollowsADirectoryLink(t *testing.T) {
  root := t.TempDir()
  target, link := filepath.Join(root, "target"), filepath.Join(root, "link")
  if err := os.Mkdir(target, 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(target, "input"), nil, 0o644); err != nil {
    t.Fatal(err)
  }
  create := os.Symlink
  if runtime.GOOS == "windows" {
    create = func(target, link string) error { return windowsjunction.Create(link, target) }
  }
  if err := create(target, link); err != nil {
    t.Fatal(err)
  }
  physical, err := filepath.EvalSymlinks(target)
  if err != nil {
    t.Fatal(err)
  }

  want := filepath.Join(physical, "input")
  for _, directory := range []string{link, target} {
    if got := PhysicalPath(filepath.Join(directory, "input")); got == nil || *got != want {
      t.Errorf("physical path below %s = %v, want %q", directory, got, want)
    }
  }
  for _, directory := range []string{link, target} {
    if got := PhysicalPath(directory); got == nil || *got != physical {
      t.Errorf("physical path of %s = %v, want %q", directory, got, physical)
    }
  }
  if got := PhysicalPath(filepath.Join(link, "missing")); got != nil {
    t.Errorf("physical path of a missing file = %q", *got)
  }
}
