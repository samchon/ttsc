//go:build linux || darwin

package lspserver

import (
  "encoding/base64"
  "os"
  "strconv"
  "testing"

  "golang.org/x/sys/unix"
)

// observeWorkspaceFile writes the wire observation of path as the launcher
// does, from what the operating system reports. A directory carries physical
// instead of its times, and a link its target.
func observeWorkspaceFile(t *testing.T, path, kind, physical string) NativePluginWorkspaceFile {
  t.Helper()
  read := unix.Stat
  if kind == "link" {
    read = unix.Lstat
  }
  var stat unix.Stat_t
  if err := read(path, &stat); err != nil {
    t.Fatal(err)
  }
  mode := uint32(stat.Mode)
  wire := NativePluginWorkspaceFile{
    Path: base64.StdEncoding.EncodeToString([]byte(path)), Kind: kind, Mode: &mode,
    Device: strconv.FormatUint(uint64(stat.Dev), 10), Inode: strconv.FormatUint(stat.Ino, 10),
  }
  if kind == "directory" {
    wire.Physical = base64.StdEncoding.EncodeToString([]byte(physical))
    return wire
  }
  wire.Modified = strconv.FormatInt(stat.Mtim.Nano(), 10)
  wire.Changed = strconv.FormatInt(stat.Ctim.Nano(), 10)
  if kind == "stat" {
    wire.Size = strconv.FormatInt(stat.Size, 10)
    return wire
  }
  target, err := os.Readlink(path)
  if err != nil {
    t.Fatal(err)
  }
  wire.Target = base64.StdEncoding.EncodeToString([]byte(target))
  return wire
}
