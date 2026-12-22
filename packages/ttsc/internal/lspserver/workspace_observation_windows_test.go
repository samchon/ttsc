package lspserver

import (
  "encoding/base64"
  "os"
  "strconv"
  "testing"
  "unsafe"

  "golang.org/x/sys/windows"
)

// observeWorkspaceFile writes the wire observation of path as the launcher
// does, from what the operating system reports: a writable entry, its volume
// serial number, file index and change time. A directory carries physical
// instead of its times, and a link its target.
func observeWorkspaceFile(t *testing.T, path, kind, physical string) NativePluginWorkspaceFile {
  t.Helper()
  name, err := windows.UTF16PtrFromString(path)
  if err != nil {
    t.Fatal(err)
  }
  flags := uint32(windows.FILE_FLAG_BACKUP_SEMANTICS)
  if kind == "link" {
    flags |= windows.FILE_FLAG_OPEN_REPARSE_POINT
  }
  handle, err := windows.CreateFile(name, windows.FILE_READ_ATTRIBUTES,
    windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
    nil, windows.OPEN_EXISTING, flags, 0)
  if err != nil {
    t.Fatal(err)
  }
  defer windows.CloseHandle(handle)
  var info windows.ByHandleFileInformation
  if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
    t.Fatal(err)
  }
  mode := map[string]uint32{"stat": 0o100666, "directory": 0o040666, "link": 0o120666}[kind]
  wire := NativePluginWorkspaceFile{
    Path: base64.StdEncoding.EncodeToString([]byte(path)), Kind: kind, Mode: &mode,
    Device: strconv.FormatUint(uint64(info.VolumeSerialNumber), 10),
    Inode:  strconv.FormatUint(uint64(info.FileIndexHigh)<<32|uint64(info.FileIndexLow), 10),
  }
  if kind == "directory" {
    wire.Physical = base64.StdEncoding.EncodeToString([]byte(physical))
    return wire
  }
  var basic struct {
    creation, access, modified, changed int64
    attributes                          uint32
    _                                   uint32
  }
  if err := windows.GetFileInformationByHandleEx(handle, windows.FileBasicInfo,
    (*byte)(unsafe.Pointer(&basic)), uint32(unsafe.Sizeof(basic))); err != nil {
    t.Fatal(err)
  }
  wire.Modified = strconv.FormatInt(info.LastWriteTime.Nanoseconds(), 10)
  // File times count 100 ns from January 1601.
  wire.Changed = strconv.FormatInt((basic.changed-116444736000000000)*100, 10)
  if kind == "stat" {
    wire.Size = strconv.FormatUint(uint64(info.FileSizeHigh)<<32|uint64(info.FileSizeLow), 10)
    return wire
  }
  target, err := os.Readlink(path)
  if err != nil {
    t.Fatal(err)
  }
  wire.Target = base64.StdEncoding.EncodeToString([]byte(target))
  return wire
}
