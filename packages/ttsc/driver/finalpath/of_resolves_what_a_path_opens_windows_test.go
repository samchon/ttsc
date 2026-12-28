package finalpath

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
  "golang.org/x/sys/windows"
)

// TestOfResolvesWhatAPathOpens verifies the entries name the opened object,
// and that a path which opens nothing is an error.
//
//  1. Name a file through a junction and in another letter case, and expect the
//     stored path from the path and from an open handle. A local path has no
//     other name for a record.
//  2. Name a directory whose path exceeds the first buffer.
//  3. Name a missing file, a text no path can hold and an invalid handle.
//
// @evidence contracts/testing.md#behavioral-verification Calls Of, OfHandle and Share on authored files and compares the returned paths and errors.
// @evidence contracts/testing.md#independent-expectations The fixture wrote each file under the expected name. os.SameFile confirms the base folder, whose own spelling the runner chose.
// @evidence contracts/testing.md#distinguishing-cases A junction, another letter case, a path longer than MAX_PATH, and three failures. TestLookupKeepsTheDriveOfANetworkShare owns the names of shares.
// @evidence contracts/testing.md#execution-ownership This Windows Go unit runs in-process and writes only below its own temporary tree.
func TestOfResolvesWhatAPathOpens(t *testing.T) {
  t.Parallel()
  temporary := t.TempDir()
  root, err := Of(temporary)
  if err != nil {
    t.Fatal(err)
  }
  named, namedErr := os.Stat(temporary)
  resolved, resolvedErr := os.Stat(root)
  if namedErr != nil || resolvedErr != nil || !os.SameFile(named, resolved) {
    t.Fatalf("%q lies at %q: %v %v", temporary, root, namedErr, resolvedErr)
  }
  stored := filepath.Join(root, "Stored")
  long := stored
  for len(long) < 2*windows.MAX_PATH {
    long = filepath.Join(long, strings.Repeat("d", 40))
  }
  if err := os.MkdirAll(long, 0o755); err != nil {
    t.Fatal(err)
  }
  file := filepath.Join(stored, "File.ts")
  if err := os.WriteFile(file, nil, 0o644); err != nil {
    t.Fatal(err)
  }
  link := filepath.Join(root, "link")
  if err := windowsjunction.Create(link, stored); err != nil {
    t.Fatal(err)
  }
  for asked, want := range map[string]string{
    file:                           file,
    filepath.Join(link, "file.TS"): file,
    link:                           stored,
    `\\?\` + long:                  long,
    `\\?\` + filepath.Join(stored, `File.ts`): file,
  } {
    if got, err := Of(asked); err != nil || got != want {
      t.Errorf("%q lies at %q, want %q: %v", asked, got, want, err)
    }
    if got := Share(want); got != want {
      t.Errorf("%q on a local drive is named %q", want, got)
    }
  }

  opened, err := os.Open(filepath.Join(link, "File.ts"))
  if err != nil {
    t.Fatal(err)
  }
  handle := windows.Handle(opened.Fd())
  if got, err := OfHandle(handle, filepath.Join(link, "File.ts")); err != nil || got != file {
    t.Errorf("the open file lies at %q, want %q: %v", got, file, err)
  }
  if err := opened.Close(); err != nil {
    t.Fatal(err)
  }
  if got, err := OfHandle(windows.InvalidHandle, file); err == nil {
    t.Errorf("no handle lies at %q", got)
  }
  for _, absent := range []string{filepath.Join(root, "absent"), "a\x00b"} {
    if got, err := Of(absent); err == nil {
      t.Errorf("%q lies at %q", absent, got)
    }
  }
}
