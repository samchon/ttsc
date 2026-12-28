//go:build linux

package watchhelper

import (
  "bytes"
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "strconv"
  "strings"
  "testing"

  "golang.org/x/sys/unix"
)

// A real kernel overflow: an instance nobody reads fills past
// fs.inotify.max_queued_events, the kernel drops the rest and queues one
// IN_Q_OVERFLOW event, and the helper's own read and decode report it.
//
// @evidence contracts/testing.md#behavioral-verification A real kernel overflow, created by filling an unread inotify instance past fs.inotify.max_queued_events, is reported by the helper's own drain and decode as an overflow response.
// @evidence contracts/testing.md#independent-expectations The kernel's queue limit is read from /proc and exceeded by one creation, so the overflow is produced by the kernel and not by the test's encoding.
// @evidence contracts/testing.md#distinguishing-cases Distinct file names fill an unread native queue through its configured limit and one extra creation; decoded output must contain an overflow response. No synthetic event is substituted and a large native limit is not a reason to skip this case. Exact overflow count and downstream invalidation are not asserted.
// @evidence contracts/testing.md#execution-ownership The Linux-only discoverable Go unit owns a real inotify descriptor and temporary directory, creates limit+1 distinct empty files before draining actual helper output, and defers native descriptor close. File and output populations scale with the configured queue limit; no separate test cap or kernel setting change is applied, and no child process or product host runs.
func TestReportsARealKernelOverflow(t *testing.T) {
  setting, err := os.ReadFile("/proc/sys/fs/inotify/max_queued_events")
  if err != nil {
    t.Fatalf("read the queue limit: %v", err)
  }
  limit, err := strconv.Atoi(strings.TrimSpace(string(setting)))
  if err != nil {
    t.Fatalf("parse the queue limit %q: %v", setting, err)
  }
  fd, err := unix.InotifyInit1(unix.IN_NONBLOCK | unix.IN_CLOEXEC)
  if err != nil {
    t.Fatal(err)
  }
  defer unix.Close(fd)
  root := t.TempDir()
  wd, err := unix.InotifyAddWatch(fd, root, watchMask)
  if err != nil {
    t.Fatal(err)
  }
  var out bytes.Buffer
  h := newHelper(fd, &out)
  h.watches[int32(wd)] = map[int64]struct{}{1: {}}
  h.descriptors[1] = int32(wd)
  // Each creation queues one event under its own name, so none coalesce.
  for index := 0; index <= limit; index++ {
    file, err := os.Create(filepath.Join(root, fmt.Sprintf("f%06d", index)))
    if err != nil {
      t.Fatal(err)
    }
    if err := file.Close(); err != nil {
      t.Fatal(err)
    }
  }
  if err := h.drain(); err != nil {
    t.Fatal(err)
  }
  h.out.Flush()
  overflowed := false
  for _, line := range bytes.Split(bytes.TrimSpace(out.Bytes()), []byte("\n")) {
    var response Response
    if err := json.Unmarshal(line, &response); err != nil {
      t.Fatal(err)
    }
    overflowed = overflowed || response.Overflow
  }
  if !overflowed {
    t.Fatalf("no overflow reported after %d creations", limit+1)
  }
}
