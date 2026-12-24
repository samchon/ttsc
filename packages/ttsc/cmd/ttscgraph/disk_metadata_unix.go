//go:build linux || darwin

package main

import (
  "errors"
  "os"
  "strconv"
  "time"

  "golang.org/x/sys/unix"
)

// readDiskMetadata reads the metadata of the object path reaches, following
// links.
func readDiskMetadata(path string) diskMetadata {
  return statDiskMetadata(path, unix.Stat)
}

// readLinkMetadata reads the metadata of path itself, also when it is a link.
func readLinkMetadata(path string) diskMetadata {
  return statDiskMetadata(path, unix.Lstat)
}

func statDiskMetadata(path string, read func(string, *unix.Stat_t) error) diskMetadata {
  var stat unix.Stat_t
  if err := read(path, &stat); err != nil {
    if errors.Is(err, unix.ENOENT) || errors.Is(err, unix.ENOTDIR) {
      return diskMetadata{status: diskMissing}
    }
    return diskMetadata{status: diskUnknown}
  }
  status := diskOther
  switch uint32(stat.Mode) & unix.S_IFMT {
  case unix.S_IFREG:
    status = diskFile
  case unix.S_IFDIR:
    status = diskDirectory
  }
  return diskMetadata{
    status:   status,
    device:   uint64(stat.Dev),
    inode:    uint64(stat.Ino),
    links:    uint64(stat.Nlink),
    mode:     uint32(stat.Mode),
    size:     uint64(stat.Size),
    modified: stat.Mtim.Nano(),
    changed:  stat.Ctim.Nano(),
  }
}

// diskTime is a wall clock time as the stamps of diskMetadata count it.
func diskTime(at time.Time) int64 { return at.UnixNano() }

// clockOwnerSuffix separates users that share one temporary directory.
func clockOwnerSuffix() string {
  return "-" + strconv.Itoa(os.Getuid())
}

// ownsClockDirectory requires a real directory of this user that nobody else
// can write to.
func ownsClockDirectory(directory string) bool {
  var stat unix.Stat_t
  return unix.Lstat(directory, &stat) == nil &&
    uint32(stat.Mode)&unix.S_IFMT == unix.S_IFDIR &&
    int(stat.Uid) == os.Getuid() &&
    uint32(stat.Mode)&0o022 == 0
}
