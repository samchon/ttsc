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
// the whole path, so the link has to be followed by hand. The compiler lookup
// keeps a path without a physical file as it is instead of losing it.
//
// 1. Load a JSON config through a linked directory, and require its physical path in the report.
// 2. Require the compiler lookup's variant to answer the same for a plain directory and to return a missing path unchanged.
//
// @evidence contracts/testing.md#behavioral-verification The production resolver reports the target file for a config read through a link. realpathIfPossible returns the physical spelling of an existing directory and a missing path verbatim.
// @evidence contracts/testing.md#independent-expectations filepath.EvalSymlinks on the target directory, which no link precedes, is the filesystem's own answer.
// @evidence contracts/testing.md#distinguishing-cases The linked spelling differs from the physical one, so reporting the input's own spelling fails.
// @evidence contracts/testing.md#execution-ownership Resolver and helper run in the Go test process on a real directory link, which is a junction on Windows. No evaluator or sidecar starts.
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
  config := filepath.Join(link, "banner.config.json")
  reported := map[string]*string{}
  if _, err := shared.BannerResolveBannerTextWithReporters(
    shared.ConfigLoaderEdge{}, map[string]any{"configFile": config}, root, "",
    nil, nil, func(file string, realpath *string) { reported[file] = realpath },
  ); err != nil {
    t.Fatal(err)
  }
  if got := reported[config]; len(reported) != 1 || got == nil || *got != want {
    t.Fatalf("physical host inputs = %v, want %q", reported, want)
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
