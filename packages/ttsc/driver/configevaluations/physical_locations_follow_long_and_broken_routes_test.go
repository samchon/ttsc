//go:build !windows

package configevaluations

import (
  "fmt"
  "os"
  "path/filepath"
  "slices"
  "testing"
)

// TestPhysicalLocationsFollowLongAndBrokenRoutes verifies the walk over links
// where the filesystem alone does not name every step.
//
//  1. Follow a link whose target leaves a linked folder by a parent step and
//     then meets another link. Require that second link among the locations,
//     since replacing it changes the read.
//  2. Follow a chain of 600 links, more than the walk and one resolution of
//     Go take together. Require an end without a physical path, as the
//     walk is bounded, and one for its last link.
//
// @evidence contracts/testing.md#behavioral-verification The visited locations contain the authored link, and the bounded walk returns no path.
// @evidence contracts/testing.md#independent-expectations The links and their real folders are made by the test, so each location is known.
// @evidence contracts/testing.md#distinguishing-cases The second link can only be found from the target of the first one. The start and the end of the chain differ in the number of links alone.
// @evidence contracts/testing.md#execution-ownership The unit calls the real walk over symbolic links in a temporary folder. Junctions on Windows cannot name a parent step.
func TestPhysicalLocationsFollowLongAndBrokenRoutes(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  must := func(err error) {
    t.Helper()
    if err != nil {
      t.Fatal(err)
    }
  }
  other := filepath.Join(root, "other")
  must(os.MkdirAll(filepath.Join(other, "sub"), 0o755))
  must(os.Mkdir(filepath.Join(other, "real"), 0o755))
  target := filepath.Join(other, "real", "data.ts")
  must(os.WriteFile(target, nil, 0o644))
  must(os.Symlink(filepath.Join(other, "sub"), filepath.Join(root, "pivot")))
  must(os.Symlink("real", filepath.Join(other, "inner")))
  must(os.Symlink("pivot/../inner/data.ts", filepath.Join(root, "outer")))
  var visited []string
  VisitPhysicalLocations(filepath.Join(root, "outer"), func(path string) { visited = append(visited, path) })
  for _, want := range []string{filepath.Join(root, "pivot"), filepath.Join(other, "inner"), target} {
    if !slices.Contains(visited, want) {
      t.Errorf("%s is missing in %q", want, visited)
    }
  }

  const links = 600
  chain := func(index int) string { return filepath.Join(root, fmt.Sprintf("chain-%d", index)) }
  must(os.WriteFile(chain(links), nil, 0o644))
  for index := range links {
    must(os.Symlink(filepath.Base(chain(index+1)), chain(index)))
  }
  if got := PhysicalPath(chain(0)); got != nil {
    t.Errorf("a chain of %d links ends at %s", links, *got)
  }
  if got := PhysicalPath(chain(links - 1)); got == nil || *got != chain(links) {
    t.Errorf("one link ends at %v", got)
  }
}
