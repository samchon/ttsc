package configloaderscratch

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "os"
  "path/filepath"
  "regexp"
  "strconv"
  "testing"
)

// TestCreateOwnedTempDirNamesItsProcess verifies that a native temporary
// directory names its owner the way the JavaScript collector reads it.
//
// A killed host left directories nobody could attribute, so they stayed for
// good. The collector judges only a name with a pid, its process table and,
// where the system tells it, a start; a wrong table or start would make a live
// owner look gone or a dead one look foreign.
//
//  1. Name a process on every platform, with every /proc answer that can fail.
//  2. Create a directory and compare its name with the collector's pattern.
//
// @evidence contracts/testing.md#behavioral-verification The naming function answers for supplied platforms and /proc contents, and the allocator creates a real directory.
// @evidence contracts/testing.md#independent-expectations The process tables are written out as the JavaScript side's ProcessIdentity spells them, and the pattern is the one its collector uses.
// @evidence contracts/testing.md#distinguishing-cases Three platforms, a command name with spaces and parentheses, a kernel without time namespaces, a hidden and a short stat record, a hidden boot id and a hidden pid namespace each decide a different name.
// @evidence contracts/testing.md#execution-ownership The unit runs in process, supplies every platform fact as a value and creates one directory in its own fixture folder.
func TestCreateOwnedTempDirNamesItsProcess(t *testing.T) {
  const boot, pids, times, stat = "/proc/sys/kernel/random/boot_id", "/proc/self/ns/pid", "/proc/self/ns/time", "/proc/self/stat"
  proc := map[string]string{
    boot:  "b007\n",
    pids:  "pid:[1]",
    times: "time:[2]",
    // The 22nd field is the start.
    stat: "7 (a) b (c) S 1 7 7 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 9 0 98765 1000 10\n",
  }
  table := func(name string) string {
    digest := sha256.Sum256([]byte(name))
    return hex.EncodeToString(digest[:])[:8]
  }
  for _, row := range []struct {
    name, goos string
    hidden     string
    want       string
  }{
    {"windows", "windows", "", "p7-" + table("win32/host") + "-"},
    {"macOS", "darwin", "", "p7-" + table("darwin/host") + "-"},
    {"linux", "linux", "", "p7-" + table("linux/b007/pid:[1]/time:[2]") + "-98765-"},
    {"no time namespace", "linux", times, "p7-" + table("linux/b007/pid:[1]/") + "-98765-"},
    {"no stat record", "linux", stat, "p7-" + table("linux/b007/pid:[1]/time:[2]") + "-"},
    {"no boot id", "linux", boot, ""},
    {"no pid namespace", "linux", pids, ""},
  } {
    answer := func(file string) (string, error) {
      if row.goos != "linux" {
        t.Errorf("%s: read %s", row.name, file)
      }
      if text, ok := proc[file]; ok && file != row.hidden {
        return text, nil
      }
      return "", errors.New("hidden")
    }
    if got := ownerName(row.goos, "Host", 7, answer, answer); got != row.want {
      t.Errorf("%s: the owner is named %q, want %q", row.name, got, row.want)
    }
  }

  // A record that ends right before the start names none.
  proc[stat] = "7 (a) S 1 7 7 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 9 0\n"
  short := func(file string) (string, error) { return proc[file], nil }
  if got, want := ownerName("linux", "Host", 7, short, short), "p7-"+table("linux/b007/pid:[1]/time:[2]")+"-"; got != want {
    t.Errorf("a short stat record: the owner is named %q, want %q", got, want)
  }

  base := t.TempDir()
  directory, err := CreateOwnedTempDir(base, "ttsc-owned-")
  if err != nil {
    t.Fatal(err)
  }
  if info, err := os.Stat(directory); err != nil || !info.IsDir() || filepath.Dir(directory) != base {
    t.Fatalf("the directory is %q: %v, %v", directory, info, err)
  }
  name := regexp.MustCompile(`^ttsc-owned-p` + strconv.Itoa(os.Getpid()) + `-[0-9a-f]{8}-(?:\d+-)?[0-9A-Za-z]{1,10}$`)
  if !name.MatchString(filepath.Base(directory)) {
    t.Fatalf("the directory is named %q", filepath.Base(directory))
  }
}
