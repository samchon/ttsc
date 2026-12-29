//go:build windows

package lspserver

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// TestLSPProjectInputsBelowAMissingDirectory verifies that names below a
// directory that does not exist follow the letter case of its parent.
//
// An input can be declared before its directory is made, or outlive it. The
// host kept the case of every name below such a directory, so the deletion of
// `Rules\A.json`, reported as `rules\a.json`, missed its declaration.
//
//  1. Take the keys of two spellings below a missing directory of an ordinary
//     parent, and require one key.
//  2. Do the same below a parent that tells names apart by letter case, and
//     require two.
//
// @evidence contracts/testing.md#behavioral-verification The keys are taken below real directories of both kinds.
// @evidence contracts/testing.md#independent-expectations Windows gives a new directory the flag of its parent, which decides whether the two spellings can name one file.
// @evidence contracts/testing.md#distinguishing-cases The same names stand below both kinds of parent, one and two levels deep and in a pattern.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over two temporary directories. The flag is a property of Windows directories, and a volume that refuses it skips.
func TestLSPProjectInputsBelowAMissingDirectory(t *testing.T) {
  ordinary, sensitive := t.TempDir(), t.TempDir()
  if pathidentity.CaseIn(ordinary) != pathidentity.CaseIgnored {
    t.Skip("the temporary directory tells names apart by letter case")
  }
  enableProjectInputCaseSensitivity(t, sensitive)
  for _, row := range []struct{ left, right string }{
    {`Rules\A.json`, `rules\a.JSON`},
    {`Rules\Below\A.json`, `RULES\below\a.json`},
    {`rules\Below\A.json`, `rules\below\A.json`},
    {`Rules\**\*.JSON`, `rules\**\*.json`},
  } {
    if left, right := pathidentity.Key(filepath.Join(ordinary, row.left)), pathidentity.Key(filepath.Join(ordinary, row.right)); left != right {
      t.Errorf("one place has the keys %s and %s", left, right)
    }
    if left, right := pathidentity.Key(filepath.Join(sensitive, row.left)), pathidentity.Key(filepath.Join(sensitive, row.right)); left == right {
      t.Errorf("%s and %s share the key %s", row.left, row.right, left)
    }
  }
}
