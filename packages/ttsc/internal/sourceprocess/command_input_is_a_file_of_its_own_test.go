package sourceprocess

import (
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandInputIsAFileOfItsOwn verifies the file that a command reads as its
// standard input, and what is told when that file fails.
//
// The file lies in the private folder of the session and can hold the text of a
// project. It must not survive the command, and a command that could not read
// all of it must not look like one that did.
//
//  1. Open an absent input and one of three bytes. Read both, and require no file
//     after the cleanup, also when that runs twice.
//  2. Refuse a payload that is not base64 and a folder that does not exist.
//  3. Run a command in a missing folder: nothing starts.
//  4. Take the file away from a POSIX command and from a Windows target, and
//     require the failure in the record of each.
//
// @evidence contracts/testing.md#behavioral-verification The bytes that the file yields, the entries of the folder and the error code of each record.
// @evidence contracts/testing.md#independent-expectations The bytes are three literals beside their base64 text, and the codes are literals of the wire format.
// @evidence contracts/testing.md#distinguishing-cases An absent, a present, a malformed and a homeless input take the four routes. The two owners meet the same closed file.
// @evidence contracts/testing.md#execution-ownership The unit opens real files in a temporary folder and passes authored systems to the owners. No process starts.
func TestCommandInputIsAFileOfItsOwn(t *testing.T) {
  directory := t.TempDir()
  left := func(step string, want int) {
    t.Helper()
    if entries, err := os.ReadDir(directory); err != nil || len(entries) != want {
      t.Errorf("%s: the folder holds %v, %v", step, entries, err)
    }
  }
  for encoded, want := range map[string]string{"": "", "AP8K": "\x00\xff\n"} {
    file, cleanup, err := openInput(request{InputBase64: encoded}, directory)
    if err != nil {
      t.Fatal(err)
    }
    if data, err := io.ReadAll(file); err != nil || string(data) != want {
      t.Errorf("the input %q reads as %q, %v", encoded, data, err)
    }
    left("open", len(want)/3)
    if err := cleanup(); err != nil {
      t.Error(err)
    }
    left("closed", 0)
    if err := cleanup(); want != "" && err != nil {
      t.Errorf("a second cleanup: %v", err)
    }
  }
  if _, _, err := openInput(request{InputBase64: "%"}, directory); err == nil {
    t.Error("a payload that is not base64 was opened")
  }
  missing := filepath.Join(directory, "missing")
  if _, _, err := openInput(request{InputBase64: "AP8K"}, missing); !os.IsNotExist(err) {
    t.Errorf("a missing folder: %v", err)
  }

  starts := 0
  system := groupSystem{
    prepare: func() error { return nil },
    start: func(_ request, input *os.File, _, _ io.Writer) (*groupProcess, error) {
      starts++
      _ = input.Close()
      return nil, exec.ErrNotFound
    },
  }
  run := func(folder string) result {
    return ownGroup(request{InputBase64: "AP8K"}, folder, make(chan struct{}), io.Discard, io.Discard, system)
  }
  if value := run(missing); value.Error == nil || value.Error.Code != "EINVAL" || starts != 0 {
    t.Errorf("a missing folder: %d starts and %+v", starts, value.Error)
  }
  if value := run(directory); value.Error == nil || value.Error.Code != "EIO" || !strings.HasPrefix(value.Error.Message, "source process input cleanup failed: ") || starts != 1 {
    t.Errorf("a closed input of a group: %d starts and %+v", starts, value.Error)
  }

  target := t.TempDir()
  if err := os.WriteFile(filepath.Join(target, "request.json"), []byte(`{"version":1,"inputBase64":"AP8K"}`), 0o600); err != nil {
    t.Fatal(err)
  }
  exit := ownTarget([]string{"job", target}, strings.NewReader(string([]byte{jobStart, jobRun})), io.Discard, targetSystem{
    join: func(string) error { return nil },
    start: func(_ request, _ []string, input *os.File) (*suspendedTarget, error) {
      _ = input.Close()
      return &suspendedTarget{
        pid:      9,
        created:  func() (uint64, error) { return 42, nil },
        resume:   func() (uint32, error) { return 1, nil },
        wait:     func() error { return nil },
        exitCode: func() (uint32, error) { return 0, nil },
        close:    func() error { return nil },
      }, nil
    },
  })
  var value result
  if err := readResult(filepath.Join(target, "result.json"), &value); err != nil || exit != 0 || value.Error == nil || value.Error.Code != "EIO" || value.Status == nil || *value.Status != 0 {
    t.Errorf("a closed input of a target: exit %d, %+v, %v", exit, value, err)
  }
}
