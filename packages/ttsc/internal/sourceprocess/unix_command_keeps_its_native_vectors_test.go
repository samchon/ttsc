//go:build !windows

package sourceprocess

import (
  "bytes"
  "io"
  "os"
  "reflect"
  "syscall"
  "testing"
)

// TestUnixCommandKeepsItsNativeVectors verifies the last step before exec and
// the first after wait on POSIX.
//
//  1. Require the arguments, argv0, directory, environment, streams and the own
//     process group of a command.
//  2. Read wait statuses of an exit and of signals.
//
// @evidence contracts/testing.md#behavioral-verification groupCommand and unixExit are the functions that startGroupProcess is made of.
// @evidence contracts/testing.md#independent-expectations Wait statuses are the literal encodings of POSIX.
// @evidence contracts/testing.md#distinguishing-cases A given argv0 replaces only the first argument; status 9 and signal 9 differ.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; it starts no process.
func TestUnixCommandKeepsItsNativeVectors(t *testing.T) {
  argv0 := "custom"
  var out, stderr bytes.Buffer
  req := request{Command: "/bin/tool", Args: []string{"", "$(a)"}, Cwd: "/work", Env: map[string]string{"B": "", "A": "1"}}
  for _, first := range []*string{nil, &argv0} {
    req.Argv0 = first
    want := []string{"/bin/tool", "", "$(a)"}
    if first != nil {
      want[0] = argv0
    }
    cmd := groupCommand(req, os.Stdin, &out, &stderr)
    if cmd.Path != "/bin/tool" || !reflect.DeepEqual(cmd.Args, want) || cmd.Dir != "/work" || !reflect.DeepEqual(cmd.Env, []string{"A=1", "B="}) {
      t.Errorf("command %q %q in %q with %q", cmd.Path, cmd.Args, cmd.Dir, cmd.Env)
    }
    if cmd.Stdin != io.Reader(os.Stdin) || cmd.Stdout != io.Writer(&out) || cmd.Stderr != io.Writer(&stderr) || cmd.SysProcAttr == nil || !cmd.SysProcAttr.Setpgid {
      t.Error("the streams or the process group changed")
    }
  }
  for _, row := range []struct {
    status syscall.WaitStatus
    code   int
    signal string
  }{{0, 0, ""}, {7 << 8, 7, ""}, {9 << 8, 9, ""}, {9, 0, "SIGKILL"}, {15, 0, "SIGTERM"}} {
    exit := unixExit(row.status)
    if row.signal == "" {
      if exit.signal != nil || exit.status == nil || *exit.status != row.code {
        t.Errorf("status %#x reads as %+v", row.status, exit)
      }
    } else if exit.status != nil || exit.signal == nil || *exit.signal != row.signal {
      t.Errorf("status %#x reads as %+v", row.status, exit)
    }
  }
}
