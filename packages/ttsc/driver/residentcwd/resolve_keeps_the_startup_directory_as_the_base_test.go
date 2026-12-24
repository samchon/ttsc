package residentcwd

import (
  "errors"
  "path/filepath"
  "runtime"
  "testing"
)

// TestResolveKeepsTheStartupDirectoryAsTheBase verifies which directory a
// resident process enters for a request.
//
// The process already moved to the directory of an earlier project. A request
// resolved from there compiles another project than a process started for it
// would.
//
//  1. Resolve empty, absolute and relative requests and compare the whole path,
//     parent segments included.
//  2. On Windows, resolve requests that name only a drive or only a root, and
//     require the native lookup to start from the startup directory.
//
// @evidence contracts/testing.md#behavioral-verification Calls the resolver the resident hosts call for each request.
// @evidence contracts/testing.md#independent-expectations Each path is written out beside its request.
// @evidence contracts/testing.md#distinguishing-cases A volume root as startup, a parent segment behind a possible link, the startup drive in another letter case, another drive and a refused return to startup differ.
// @evidence contracts/testing.md#execution-ownership In-package Go unit without files, processes or a change of the working directory.
func TestResolveKeepsTheStartupDirectoryAsTheBase(t *testing.T) {
  t.Parallel()
  type request struct{ startup, requested, want string }
  requests := []request{
    {"/work", "", "/work"},
    {"/work", "/other", "/other"},
    {"/work", "sub", "/work/sub"},
    {"/work", "link/../sub", "/work/link/../sub"},
    {"/", "sub", "/sub"},
    {"/work", "C:sub", "/work/C:sub"},
  }
  if runtime.GOOS == "windows" {
    requests = []request{
      {`C:\work`, "", `C:\work`},
      {`C:\work`, `D:\other`, `D:\other`},
      {`C:\work`, `\\server\share\other`, `\\server\share\other`},
      {`C:\work`, "sub", `C:\work\sub`},
      {`C:\work`, `link\..\sub`, `C:\work\link\..\sub`},
      {`C:\`, "sub", `C:\sub`},
      {`C:\work`, `\top`, `C:\top`},
      {`C:\work`, "/top", "C:/top"},
      {`C:\work`, "c:sub", `C:\work\sub`},
      {`C:\work`, "C:", `C:\work`},
    }
  }
  for _, row := range requests {
    got, err := Resolve(row.startup, row.requested, func() error {
      t.Errorf("%q from %q entered the startup directory", row.requested, row.startup)
      return nil
    })
    if err != nil || got != row.want {
      t.Errorf("%q from %q = %q, %v; want %q", row.requested, row.startup, got, err, row.want)
    }
  }
  if runtime.GOOS != "windows" {
    return
  }
  entered := 0
  want, err := filepath.Abs("D:sub")
  if err != nil {
    t.Fatal(err)
  }
  if got, err := Resolve(`C:\work`, "D:sub", func() error { entered++; return nil }); err != nil || got != want || entered != 1 {
    t.Errorf("another drive = %q, %v after %d entries; want %q", got, err, entered, want)
  }
  refusal := errors.New("refused")
  if got, err := Resolve(`C:\work`, "D:sub", func() error { return refusal }); !errors.Is(err, refusal) || got != "" {
    t.Errorf("a refused return = %q, %v", got, err)
  }
}
