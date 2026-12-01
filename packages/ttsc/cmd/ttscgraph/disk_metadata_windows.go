//go:build windows

package main

import (
  "errors"
  "path/filepath"
  "strings"
  "unsafe"

  "golang.org/x/sys/windows"
)

// readDiskMetadata reads the metadata of the object path reaches, following
// links. os.FileInfo carries no ChangeTime on Windows, and an ordinary write
// cannot restore it, so the opened handle supplies it.
func readDiskMetadata(path string) diskMetadata {
  pointer, err := windows.UTF16PtrFromString(extendedPath(path))
  if err != nil {
    return diskMetadata{status: diskMissing}
  }
  handle, err := windows.CreateFile(
    pointer,
    windows.FILE_READ_ATTRIBUTES,
    windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
    nil,
    windows.OPEN_EXISTING,
    windows.FILE_FLAG_BACKUP_SEMANTICS,
    0,
  )
  if err != nil {
    if errors.Is(err, windows.ERROR_FILE_NOT_FOUND) ||
      errors.Is(err, windows.ERROR_PATH_NOT_FOUND) ||
      errors.Is(err, windows.ERROR_INVALID_NAME) {
      return diskMetadata{status: diskMissing}
    }
    return diskMetadata{status: diskUnknown}
  }
  defer windows.CloseHandle(handle)
  var info windows.ByHandleFileInformation
  if windows.GetFileInformationByHandle(handle, &info) != nil {
    return diskMetadata{status: diskUnknown}
  }
  var basic struct {
    creation, access, modified, changed int64
    attributes                          uint32
    _                                   uint32
  }
  if windows.GetFileInformationByHandleEx(
    handle,
    windows.FileBasicInfo,
    (*byte)(unsafe.Pointer(&basic)),
    uint32(unsafe.Sizeof(basic)),
  ) != nil {
    return diskMetadata{status: diskUnknown}
  }
  status := diskFile
  if info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0 {
    status = diskDirectory
  }
  return diskMetadata{
    status:   status,
    device:   uint64(info.VolumeSerialNumber),
    inode:    uint64(info.FileIndexHigh)<<32 | uint64(info.FileIndexLow),
    links:    uint64(info.NumberOfLinks),
    mode:     info.FileAttributes,
    size:     uint64(info.FileSizeHigh)<<32 | uint64(info.FileSizeLow),
    modified: basic.modified,
    changed:  basic.changed,
  }
}

// extendedPath is the extended-length form of a path too long for an ordinary
// call. The call would otherwise depend on the host's long path support and
// report an existing file as missing, where os.ReadFile extends the path too.
func extendedPath(path string) string {
  const limit = 248 // a directory's limit, the shortest one
  if len(path) < limit || !filepath.IsAbs(path) ||
    strings.HasPrefix(path, `\\?\`) || strings.HasPrefix(path, `\\.\`) {
    return path
  }
  cleaned := filepath.Clean(path)
  if rest, unc := strings.CutPrefix(cleaned, `\\`); unc {
    return `\\?\UNC\` + rest
  }
  return `\\?\` + cleaned
}

// clockOwnerSuffix is empty where the temporary directory belongs to one user.
func clockOwnerSuffix() string { return "" }

// ownsClockDirectory requires a real directory rather than a link.
func ownsClockDirectory(directory string) bool {
  pointer, err := windows.UTF16PtrFromString(directory)
  if err != nil {
    return false
  }
  attributes, err := windows.GetFileAttributes(pointer)
  return err == nil &&
    attributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0 &&
    attributes&windows.FILE_ATTRIBUTE_REPARSE_POINT == 0
}
