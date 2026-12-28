package finalpath

import (
  "errors"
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
//
// @evidence contracts/testing.md#behavioral-verification Calls the rename that Share runs, with a declared table in place of the native call, and compares its answers.
// @evidence contracts/testing.md#independent-expectations Each expected name is the authored share followed by the path below the drive, as Windows documents a final path.
// @evidence contracts/testing.md#distinguishing-cases A mapped folder and a mapped share, whose root ends with a separator, differ in the join. A local and an absent drive, a share and a relative path stay as they are.
// @evidence contracts/testing.md#execution-ownership This Go unit runs in-process on every platform and opens nothing. TestLookupKeepsTheDriveOfANetworkShare owns the opposite direction.
func TestShareNameRestoresTheNativeAnswer(t *testing.T) {
  t.Parallel()
  roots := map[string]string{
    `C:\`: `C:\`,
    `Y:\`: `\\localhost\D$\`,
    `Z:\`: `\\server\team\work`,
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
    got := shareName(path, func(root string) (string, error) {
      if answer, found := roots[root]; found {
        return answer, nil
      }
      return "", errors.New("no such drive")
    })
    if got != want {
      t.Errorf("%q is named %q, want %q", path, got, want)
    }
  }
}
