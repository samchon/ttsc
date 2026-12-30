package pathidentity

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "golang.org/x/sys/windows"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestLocationsExpandShortNames verifies that a folder with a short name of
// Windows gives a missing file its long place.
//
// The system expands the name of an existing file. For a missing one nothing
// answers but its folder, and an editor or TEMP can name that by its short name.
//
//  1. Ask Windows for the short name of a folder. Skip the unit on a volume that
//     makes none.
//  2. Ask for an existing and for a missing file below that name.
//  3. Ask for a missing file through a link whose target has the short name.
//
// @evidence contracts/testing.md#behavioral-verification Location answers for paths below a short name that Windows gave.
// @evidence contracts/testing.md#independent-expectations Windows makes the short name, and the test wrote the long one.
// @evidence contracts/testing.md#distinguishing-cases The files differ in existence alone, and the third path has the short name behind a link instead of in its own text.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over a temporary folder. Only Windows has such names.
func TestLocationsExpandShortNames(t *testing.T) {
  root, err := Physical(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  long := filepath.Join(root, "a folder with a long name")
  if err := os.Mkdir(long, 0o700); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(long, "a.ts"), nil, 0o600); err != nil {
    t.Fatal(err)
  }
  name, err := windows.UTF16PtrFromString(long)
  if err != nil {
    t.Fatal(err)
  }
  buffer := make([]uint16, windows.MAX_LONG_PATH)
  length, err := windows.GetShortPathName(name, &buffer[0], uint32(len(buffer)))
  if err != nil {
    t.Fatal(err)
  }
  short := windows.UTF16ToString(buffer[:length])
  if strings.EqualFold(filepath.Base(short), filepath.Base(long)) {
    t.Skip("the volume makes no short names")
  }
  link := filepath.Join(root, "link")
  if err := windowsjunction.Create(link, short); err != nil {
    t.Fatal(err)
  }
  for path, want := range map[string]string{
    filepath.Join(short, "a.ts"):        filepath.Join(long, "a.ts"),
    filepath.Join(short, "new", "b.ts"): filepath.Join(long, "new", "b.ts"),
    filepath.Join(link, "new", "b.ts"):  filepath.Join(long, "new", "b.ts"),
  } {
    if got := Location(path); got != want {
      t.Errorf("%s: %s, want %s", path, got, want)
    }
  }
}
