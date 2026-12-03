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
// @evidence contracts/common.md#principled-implementation The original absence sentinel or a raw native absence or deletion status establishes removal. Windows FileDispositionInformation marks an open entry for later deletion.
// @evidence contracts/common.md#clear-and-simple-design One classifier owns the native distinction for both accounting and preparation. It reuses the caller's open directory when present.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The DOS access denial alone never establishes removal. The native probe only opens the existing final name relative to the rooted directory.
// @evidence contracts/common.md#meaningful-documentation The comment states why the original error needs confirmation and identifies parent ownership.
// @evidence contracts/portability.md#os-neutral-implementation The Windows implementation uses a handle-relative NT name and preserves the raw status. The other implementation uses Go's filesystem sentinel.
// @evidence contracts/performance.md#efficient-algorithms Successful operations and confirmed absence require no new filesystem calls. A DOS access denial needs one native probe and at most one rooted parent open.
// @evidence contracts/performance.md#reuse-equivalent-work A supplied directory handle already identifies the required parent. The status belongs to this attempt and is never cached.
// @evidence contracts/performance.md#bound-retention-and-release-resources The function closes any probe handle and any parent it opens. The caller owns the supplied parent.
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
