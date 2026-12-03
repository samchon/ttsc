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
  if !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
    return false
  }
  if parent == nil {
    parent, err = root.Open(filepath.ToSlash(filepath.Dir(name)))
    if err != nil {
      return errors.Is(err, fs.ErrNotExist)
    }
    defer parent.Close()
  }
  child, err := windows.NewNTUnicodeString(filepath.Base(name))
  if err != nil {
    return false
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
  return err == windows.STATUS_DELETE_PENDING || err == windows.STATUS_OBJECT_NAME_NOT_FOUND || err == windows.STATUS_NO_SUCH_FILE
}
