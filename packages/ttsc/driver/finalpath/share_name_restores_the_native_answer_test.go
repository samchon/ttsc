package finalpath

import (
  "errors"
  "fmt"
  "slices"
  "testing"
)

// TestShareNameRestoresTheNativeAnswer verifies a path kept on a mapped drive
// gets back the name that Windows and Node give it (samchon/ttsc#3717).
//
// Node records a plugin's inputs under the share. The driver compared them with
// paths on the drive, so no kept config evaluation on such a drive was current.
//
//  1. Declare the answers for the roots of a mapped, a local and an absent drive.
//  2. Name paths on each, a drive's root, a share and a relative path.
//  3. Name many paths on the local drive and expect no lookup, then two on the
//     mapped drive and expect one each, since a drive can be mapped anew.
//
// @evidence contracts/testing.md#behavioral-verification Calls the rename that Share runs, with a declared table in place of the native call, and compares its answers.
// @evidence contracts/testing.md#independent-expectations Each expected name is the authored share followed by the path below the drive, as Windows documents a final path.
// @evidence contracts/testing.md#distinguishing-cases A mapped folder and a mapped share, whose root ends with a separator, differ in the join. A local and an absent drive, a share and a relative path stay as they are. A lookup of the local root would leave every name right, so only the count of lookups finds it.
// @evidence contracts/testing.md#execution-ownership This Go unit runs in-process on every platform and opens nothing. TestLookupKeepsTheDriveOfANetworkShare owns the opposite direction.
func TestShareNameRestoresTheNativeAnswer(t *testing.T) {
  t.Parallel()
  roots := map[string]string{
    `C:\`: `C:\`,
    `Y:\`: `\\localhost\D$\`,
    `Z:\`: `\\server\team\work`,
  }
  var lookups []string
  mapped := func(root string) bool { return root != `C:\` }
  native := func(root string) (string, error) {
    lookups = append(lookups, root)
    if answer, found := roots[root]; found {
      return answer, nil
    }
    return "", errors.New("no such drive")
  }
  for path, want := range map[string]string{
    `Z:\project\a.ts`:      `\\server\team\work\project\a.ts`,
    `Z:\`:                  `\\server\team\work`,
    `Y:\project\a.ts`:      `\\localhost\D$\project\a.ts`,
    `Y:\`:                  `\\localhost\D$\`,
    `C:\project\a.ts`:      `C:\project\a.ts`,
    `X:\project\a.ts`:      `X:\project\a.ts`,
    `\\server\team\work\a`: `\\server\team\work\a`,
    `project\a.ts`:         `project\a.ts`,
  } {
    if got := shareName(path, mapped, native); got != want {
      t.Errorf("%q is named %q, want %q", path, got, want)
    }
  }

  lookups = nil
  for index := range 1000 {
    shareName(fmt.Sprintf(`C:\project\input-%d.ts`, index), mapped, native)
  }
  if len(lookups) != 0 {
    t.Errorf("1000 inputs on a local drive cost %d lookups", len(lookups))
  }
  shareName(`Z:\project\a.ts`, mapped, native)
  shareName(`Z:\project\b.ts`, mapped, native)
  if want := []string{`Z:\`, `Z:\`}; !slices.Equal(lookups, want) {
    t.Errorf("two inputs on a mapped drive looked up %q, want %q", lookups, want)
  }
}
