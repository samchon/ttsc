package banner_test

import (
  "os"
  "path/filepath"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestPhysicalHostInputFollowsADirectoryLink verifies the physical identity a
// JSON config is reported with, which must be the file Node's realpath names.
//
// Windows opens files below a junction although filepath.EvalSymlinks may refuse
// the whole path, so the helper follows the link itself. A path without a
// physical file has no identity to report, while the compiler lookup keeps such
// a path as it is instead of losing it.
//
// 1. Put a config behind a linked directory.
// 2. Require its physical path, and none for a file missing behind the link.
// 3. Require the compiler lookup's variant to answer the same for a plain directory and to return the missing path unchanged.
//
// @evidence contracts/testing.md#behavioral-verification physicalHostInput returns the target file for a config read through a link and nil for a missing one. realpathIfPossible returns the physical spelling of an existing directory and a missing path verbatim.
// @evidence contracts/testing.md#independent-expectations filepath.EvalSymlinks on the target directory, which no link precedes, is the filesystem's own answer.
// @evidence contracts/testing.md#distinguishing-cases The linked spelling differs from the physical one, so returning the input fails. A missing file behind a link follows the link once and must then end without an answer.
// @evidence contracts/testing.md#execution-ownership Both helpers run in the Go test process on a real directory link, which is a junction on Windows. No evaluator or sidecar starts.
func TestPhysicalHostInputFollowsADirectoryLink(t *testing.T) {
  root := t.TempDir()
  target := filepath.Join(root, "target")
  shared.WriteFile(t, filepath.Join(target, "banner.config.json"), `{"text":"safe"}`)
  link := filepath.Join(root, "link")
  linkDirectory(t, target, link)
  physical, err := filepath.EvalSymlinks(target)
  if err != nil {
    t.Fatal(err)
  }

  want := filepath.Join(physical, "banner.config.json")
  if got := bannerPhysicalHostInput(filepath.Join(link, "banner.config.json")); got == nil || filepath.Clean(*got) != want {
    t.Fatalf("physical host input = %v, want %q", got, want)
  }
  if got := bannerPhysicalHostInput(filepath.Join(link, "missing.json")); got != nil {
    t.Fatalf("physical host input of a missing file = %q", *got)
  }
  if got := shared.BannerRealpathIfPossible(target); got != physical {
    t.Fatalf("realpathIfPossible = %q, want %q", got, physical)
  }
  missing := filepath.Join(root, "no-such-directory", "package.json")
  if _, err := os.Stat(missing); !os.IsNotExist(err) {
    t.Fatal(err)
  }
  if got := shared.BannerRealpathIfPossible(missing); got != missing {
    t.Fatalf("realpathIfPossible = %q, want the missing path %q back", got, missing)
  }
}
