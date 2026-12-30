package tspath

import "testing"

// TestRelativeSpecifiersFollowTheCasePolicy verifies a path between two files
// is found under the given case policy and spelled as a module specifier.
//
//  1. Relate files of one root, with equal and with differing case.
//  2. Refuse to relate files on two roots.
//  3. Spell each path as a specifier, with a leading dot where it lacks one.
//
// @evidence contracts/testing.md#behavioral-verification Calls both bridged functions and reads the path, the verdict and the specifier.
// @evidence contracts/testing.md#independent-expectations Every path and specifier is written in the table.
// @evidence contracts/testing.md#distinguishing-cases One pair of paths under both policies and one pair on two roots separate case folding from the root rule.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over text.
func TestRelativeSpecifiersFollowTheCasePolicy(t *testing.T) {
  for _, item := range []struct {
    policy          CaseSensitivity
    from, to        RootedFilePath
    path, specifier string
    related         bool
  }{
    {CaseSensitive, "/project/src/a.ts", "/project/src/b.ts", "b.ts", "./b.ts", true},
    {CaseSensitive, "/project/src/a.ts", "/project/lib/b.ts", "../lib/b.ts", "../lib/b.ts", true},
    {CaseSensitive, "/project/src/a.ts", "/project/SRC/b.ts", "../SRC/b.ts", "../SRC/b.ts", true},
    {CaseInsensitive, "/project/src/a.ts", "/project/SRC/b.ts", "b.ts", "./b.ts", true},
    {CaseSensitive, "c:/project/a.ts", "d:/project/b.ts", "", "", false},
  } {
    path, related := RelativePathFromFile(item.policy, item.from, item.to)
    if related != item.related || string(path) != item.path {
      t.Errorf("%s to %s: %q (related=%v), want %q", item.from, item.to, path, related, item.path)
    }
    if !related {
      continue
    }
    if specifier := RelativeModuleSpecifier(path); string(specifier) != item.specifier {
      t.Errorf("%q is imported as %q, want %q", path, specifier, item.specifier)
    }
  }
}
