//go:build windows

package linthost

import (
  "os"
  "path/filepath"
  "syscall"
)

// leadsElsewhere reports whether the last name of path is a link, or is spelled
// otherwise than its directory entry, as after a rename that changes only the
// letter case. pathidentity.Location answers with another path in both cases.
// One question to the directory entry settles both.
func leadsElsewhere(path string) bool {
  if name, err := syscall.UTF16PtrFromString(path); err == nil {
    var entry syscall.Win32finddata
    if found, err := syscall.FindFirstFile(name, &entry); err == nil {
      _ = syscall.FindClose(found)
      if syscall.UTF16ToString(entry.FileName[:]) != filepath.Base(path) {
        return true
      }
      if entry.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        return false
      }
    }
  }
  // A volume root has no entry, and not every reparse point is a link.
  _, err := os.Readlink(path)
  return err == nil
}
