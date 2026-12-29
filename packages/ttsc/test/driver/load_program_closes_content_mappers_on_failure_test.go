package driver_test

import (
  "io"
  "path/filepath"
  "strings"
  "sync/atomic"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/test/contentmapper"
)

type panicOnPathFS struct {
  vfs.FS
  trigger string
}

func (f panicOnPathFS) ReadFile(path shimtspath.RootedFilePath) (string, bool) {
  if strings.HasSuffix(string(path), f.trigger) {
    panic("simulated program construction abort")
  }
  return f.FS.ReadFile(path)
}

type trackedMapperConn struct {
  io.ReadWriteCloser
  closed *atomic.Int32
}

func (c *trackedMapperConn) Close() error {
  c.closed.Add(1)
  return c.ReadWriteCloser.Close()
}

// TestLoadProgramClosesContentMappersOnFailure verifies that LoadProgram closes
// any content-mapper ProjectHosts it created if program construction aborts
// before a Program takes ownership.
//
//  1. Configure a single-threaded project with a content-mapped SQL file before
//     a TypeScript file whose read aborts program construction.
//  2. Track mapper connection opens and closes via StartContentMapper.
//  3. Recover the simulated construction abort and require every opened mapper
//     connection to have been closed.
//
// @evidence contracts/testing.md#behavioral-verification Runs real LoadProgram over a temporary content-mapper project with a tracked connection and failing filesystem read.
// @evidence contracts/testing.md#independent-expectations Exact opened-equals-closed connection counts come directly from the resource ownership contract.
// @evidence contracts/testing.md#distinguishing-cases Ensures a mapper was actually started before the abort so a silent skip cannot satisfy the close check.
// @evidence contracts/testing.md#execution-ownership In-process Go unit test over t.TempDir using in-process contentmapper pipes and no subprocesses.
func TestLoadProgramClosesContentMappersOnFailure(t *testing.T) {
  root := contentmapper.WriteProject(t)
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"singleThreaded":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["index.ts"],"contentMappers":[{"package":"sql-mapper","extensions":[".sql"]}]}`)
  writeProjectFile(t, root, "abort.ts", "export const x = 1;\n")

  base := contentmapper.Serve(contentmapper.Mapper{
    Transform: func(_, content string) string {
      return "import \"./abort\";\n" + contentmapper.Query(content, "string")
    },
  })
  var opened, closed atomic.Int32
  start := func(command []string, dir string, stderr io.Writer) (io.ReadWriteCloser, error) {
    conn, err := base.Start(command, dir, stderr)
    if err != nil {
      return nil, err
    }
    opened.Add(1)
    return &trackedMapperConn{ReadWriteCloser: conn, closed: &closed}, nil
  }

  var recovered any
  func() {
    defer func() {
      recovered = recover()
    }()
    _, _, _ = driver.LoadProgram(root, filepath.Join(root, "tsconfig.json"), driver.LoadProgramOptions{
      TsgoArgs:           []string{"--runExternalCode"},
      StartContentMapper: start,
      FS:                 panicOnPathFS{FS: driver.DefaultFS(), trigger: "/abort.ts"},
    })
  }()

  if recovered == nil {
    t.Fatal("expected simulated program construction abort")
  }
  if opened.Load() == 0 {
    t.Fatal("content mapper was never started before construction aborted")
  }
  if closed.Load() != opened.Load() {
    t.Fatalf("content mapper leaked on load failure: opened=%d closed=%d", opened.Load(), closed.Load())
  }
}
