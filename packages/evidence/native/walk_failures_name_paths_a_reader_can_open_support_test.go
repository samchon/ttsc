package evidence

import (
  "os"
  "testing"
)

// unreadableDirectory makes one directory refuse to be listed, or skips the
// case when the platform or the user will not let it.
//
// POSIX drops the permission bits. Windows ignores those bits, so there the
// current user is denied the list-directory right on a directory the test owns,
// which needs no elevation. A process running as root ignores either form, so
// the state is verified rather than assumed. Each refusal says which one it
// was, because a lane that silently stopped denying would otherwise report
// these cases as passing while proving nothing.
//
// Permissions are restored before the test returns. `t.TempDir` removes its
// tree afterwards and cannot descend into a directory it may not read, and
// cleanups run in reverse order of registration, so this one runs first.
func unreadableDirectory(t *testing.T, directory string) {
  t.Helper()
  restore, err := denyListing(directory)
  if err != nil {
    t.Skipf("this platform refused to deny the listing, so the condition cannot be reproduced here: %v", err)
  }
  t.Cleanup(func() {
    if err := restore(); err != nil {
      t.Errorf("the permissions of %s were not restored: %v", directory, err)
    }
  })
  if _, err := os.ReadDir(directory); err == nil {
    t.Skip("this process may still list the directory after the denial, so the condition cannot be reproduced here")
  }
}
