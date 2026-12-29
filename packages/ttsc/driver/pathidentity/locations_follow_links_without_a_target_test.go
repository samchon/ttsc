package pathidentity

import (
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestLocationsFollowLinksWithoutATarget verifies the place of a path in each
// state that a link can leave it in.
//
// A file can be declared before it exists. The place of the declaration must
// then be the one that the file gets when it is made, or a watcher takes the new
// file for a stranger (samchon/ttsc#3884).
//
//  1. Ask through a link for an existing file and for a missing one.
//  2. Ask for a link without a target, for a chain of two and for a file below.
//  3. Ask for links that lead to each other, below them and below a file: the
//     path itself is the only stable answer.
//  4. Ask with a link whose text has a parent step behind another link. Windows
//     keeps no such text in a junction.
//
// @evidence contracts/testing.md#behavioral-verification Location answers for authored files and links of the running system.
// @evidence contracts/testing.md#independent-expectations The physical temporary folder is asked of the system once, and each answer adds names that the test wrote.
// @evidence contracts/testing.md#distinguishing-cases The rows differ in the existence of the target, in the number of links and in whether they end. A resolver that joins the text of a link fails at the parent step alone.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over a temporary folder. The links are junctions on Windows, which need no privilege.
func TestLocationsFollowLinksWithoutATarget(t *testing.T) {
  root, err := Physical(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  in := func(names ...string) string { return filepath.Join(append([]string{root}, names...)...) }
  if err := os.MkdirAll(in("target", "sub"), 0o700); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(in("target", "a.ts"), nil, 0o600); err != nil {
    t.Fatal(err)
  }
  create := os.Symlink
  if runtime.GOOS == "windows" {
    create = func(target, link string) error { return windowsjunction.Create(link, target) }
  }
  type row struct{ path, want string }
  rows := []row{
    {in("target", "a.ts"), in("target", "a.ts")},
    {in("plain", "a.ts"), in("target", "a.ts")},
    {in("plain", "new", "b.ts"), in("target", "new", "b.ts")},
    {in("dangling"), in("gone")},
    {in("dangling", "b.ts"), in("gone", "b.ts")},
    {in("chain"), in("gone")},
    {in("chain", "b.ts"), in("gone", "b.ts")},
    {in("target", "a.ts", "below"), in("target", "a.ts", "below")},
  }
  for link, target := range map[string]string{
    "plain": "target", "dangling": "gone", "chain": "dangling",
    "self": "self", "one": "two", "two": "three", "three": "one",
  } {
    if err := create(in(target), in(link)); err != nil {
      t.Fatal(err)
    }
  }
  for _, circle := range []string{"self", "one", "two", "three"} {
    rows = append(rows, row{in(circle), in(circle)}, row{in(circle, "a.ts"), in(circle, "a.ts")})
  }
  if runtime.GOOS != "windows" {
    for link, target := range map[string]string{"pivot": "target/sub", "step": "pivot/../b.ts"} {
      if err := os.Symlink(target, in(link)); err != nil {
        t.Fatal(err)
      }
    }
    rows = append(rows, row{in("step"), in("target", "b.ts")})
  }
  for _, row := range rows {
    if got := Location(row.path); got != row.want {
      t.Errorf("%s: %s, want %s", row.path, got, row.want)
    }
  }
}
