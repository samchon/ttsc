package configloaderscratch

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "runtime"
  "strconv"
  "strings"
  "sync"
)

// CreateOwnedTempDir creates a directory below base whose name tells that this
// process owns it. The caller removes it, but a killed process removes nothing;
// the name lets a later ttsc process collect what is left once the owner has
// certainly ended. The JavaScript side's OwnedTempDirectory reads the name back
// and is the only collector. The prefix must begin with ttsc- and end with a
// hyphen.
//
// The collector of another process table, such as another container, removes the
// directory a month after its last change. Nobody renews it here, because a
// host needs it only for one config load or one editor command.
//
// @evidence contracts/common.md#principled-implementation The owner is part of the one name MkdirTemp creates, so no moment exists in which the directory is there and its owner is unknown.
// @evidence contracts/common.md#clear-and-simple-design One allocator serves every native owner, and collection stays with its single JavaScript owner.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A process that cannot name its process table creates a plain directory, which nobody collects, instead of guessing an owner.
// @evidence contracts/common.md#meaningful-documentation The comment states the caller's duty, what the name is for and who reads it.
// @evidence contracts/portability.md#os-neutral-implementation The name uses letters, digits and hyphens only; ownerName carries the platform differences.
// @evidence contracts/performance.md#efficient-algorithms One directory creation beside a name computed once per process.
// @evidence contracts/performance.md#reuse-equivalent-work A process never changes its identity, so its part of the name is computed once.
// @evidence contracts/performance.md#bound-retention-and-release-resources The directory of a killed process lasts until a later run instead of for good.
func CreateOwnedTempDir(base, prefix string) (string, error) {
  return os.MkdirTemp(base, prefix+currentOwnerName())
}

// currentOwnerName is ownerName of the running process.
var currentOwnerName = sync.OnceValue(func() string {
  hostname, err := os.Hostname()
  if err != nil {
    return ""
  }
  return ownerName(runtime.GOOS, hostname, os.Getpid(), func(file string) (string, error) {
    text, err := os.ReadFile(file)
    return string(text), err
  }, os.Readlink)
})

// ownerName is the part of a directory's name that identifies a process:
// p<pid>-<table>-[<start>-]. The table is the start of the SHA-256 digest of
// the process table's name, and both follow ProcessIdentity on the JavaScript
// side. On Linux a table is one boot's pid namespace with its time namespace,
// and /proc also tells when the process started; elsewhere a host has one
// table. The result is empty when the table has no name.
func ownerName(goos, hostname string, pid int, read, link func(string) (string, error)) string {
  platform := goos
  if goos == "windows" {
    platform = "win32"
  }
  table, start := platform+"/"+strings.ToLower(hostname), ""
  if goos == "linux" {
    boot, err := read("/proc/sys/kernel/random/boot_id")
    if err != nil {
      return ""
    }
    pids, err := link("/proc/self/ns/pid")
    if err != nil {
      return ""
    }
    // A kernel without time namespaces has one time for all.
    time, _ := link("/proc/self/ns/time")
    table = strings.Join([]string{"linux", strings.TrimSpace(boot), pids, time}, "/")
    if record, err := read("/proc/self/stat"); err == nil {
      // The command name in parentheses can hold anything, so the fields are
      // counted from its end; the start is the 22nd of proc_pid_stat(5).
      fields := strings.Fields(record[strings.LastIndex(record, ")")+1:])
      if len(fields) > 19 {
        start = fields[19] + "-"
      }
    }
  }
  digest := sha256.Sum256([]byte(table))
  return "p" + strconv.Itoa(pid) + "-" + hex.EncodeToString(digest[:4]) + "-" + start
}
