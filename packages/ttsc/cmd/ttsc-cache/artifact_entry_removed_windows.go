package main

import (
  "errors"
  "io/fs"
  "os"
  "path/filepath"
  "runtime"
  "unsafe"

  "golang.org/x/sys/windows"
)

// artifactEntryRemoved recognizes an absent or delete-pending cache entry.
// Go's rooted open and stat can report both access denial and deletion as
// ERROR_ACCESS_DENIED. The native open distinguishes them without following
// a terminal reparse point. If parent is supplied, it owns the child's name.
//
// Only an ambiguous access error needs a native probe and, if necessary, a
// rooted parent open. The probe and any parent opened here close before return.
func artifactEntryRemoved(root *os.Root, parent *os.File, name string, err error) bool {
  if errors.Is(err, fs.ErrNotExist) {
    return true
  }
  status, probed := probeDeniedArtifactEntry(root, parent, name, err)
  if !probed {
    return false
  }
  return status == windows.STATUS_DELETE_PENDING || status == windows.STATUS_OBJECT_NAME_NOT_FOUND || status == windows.STATUS_NO_SUCH_FILE
}

// artifactEntryDeletePending recognizes a create refused only because a former
// entry of that name is still being deleted. An absent name means the denial
// belongs to the directory itself and will not clear by waiting.
func artifactEntryDeletePending(root *os.Root, name string, err error) bool {
  status, probed := probeDeniedArtifactEntry(root, nil, name, err)
  return probed && status == windows.STATUS_DELETE_PENDING
}

// probeDeniedArtifactEntry opens an access-denied entry natively and returns
// the open's status. It reports false when err is not ERROR_ACCESS_DENIED or
// the probe could not run; a missing parent reports the not-found status.
func probeDeniedArtifactEntry(root *os.Root, parent *os.File, name string, err error) (error, bool) {
  if !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
    return nil, false
  }
  if parent == nil {
    parent, err = root.Open(filepath.ToSlash(filepath.Dir(name)))
    if err != nil {
      if errors.Is(err, fs.ErrNotExist) {
        return windows.STATUS_OBJECT_NAME_NOT_FOUND, true
      }
      return nil, false
    }
    defer parent.Close()
  }
  child, err := windows.NewNTUnicodeString(filepath.Base(name))
  if err != nil {
    return nil, false
  }
  attributes := windows.OBJECT_ATTRIBUTES{
    RootDirectory: windows.Handle(parent.Fd()),
    ObjectName:    child,
    Attributes:    windows.OBJ_CASE_INSENSITIVE,
  }
  attributes.Length = uint32(unsafe.Sizeof(attributes))
  var handle windows.Handle
  err = windows.NtCreateFile(&handle, windows.SYNCHRONIZE, &attributes,
    &windows.IO_STATUS_BLOCK{}, nil, 0,
    windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
    windows.FILE_OPEN, windows.FILE_OPEN_REPARSE_POINT|windows.FILE_SYNCHRONOUS_IO_NONALERT, 0, 0)
  runtime.KeepAlive(parent)
  if err == nil {
    windows.CloseHandle(handle)
  }
  return err, true
}
