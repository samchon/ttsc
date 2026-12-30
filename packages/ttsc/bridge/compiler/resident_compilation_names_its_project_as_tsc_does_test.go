package compiler_test

import (
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  innervfs "github.com/microsoft/TypeScript/tsc/internal/vfs"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationNamesItsProjectAsTscDoes verifies how the command finds
// its config, and what it does with a path or a config it cannot use.
//
// A report of a relative path names no file for certain. A config that is there
// and cannot be read, or that asks for a trace, is a command for tsc.
//
//  1. Name the project by its directory, and edit a source of it.
//  2. Report the edit under a relative path, and require a whole reload, also of
//     the build information.
//  3. Have the config ask for a trace, and refuse its text. Both compiles are
//     declined, and the readable config compiles again.
//
// @evidence contracts/testing.md#behavioral-verification The resident compile reads its arguments and config through upstream's parsers.
// @evidence contracts/testing.md#independent-expectations Every compile that answers is compared with a new tsc over the same disk.
// @evidence contracts/testing.md#distinguishing-cases The same edit is reported under an absolute and a relative path, and the same config with and without the trace.
// @evidence contracts/testing.md#execution-ownership Go unit over the resident fixture's disk in memory; it starts no process.
func TestResidentCompilationNamesItsProjectAsTscDoes(t *testing.T) {
  p := openResidentProject(t, nil, `"strict":true,"incremental":true`)
  disk := &closedDisk{residentDisk: p.disk}
  p.options.Args = []string{"-p", "/project"}
  p.options.FS = disk
  p.host = NewResidentCompilation(p.options)
  if first := p.compile("directory", ResidentChange{}); first.Status != 0 {
    t.Fatalf("a project named by its directory: %+v", first)
  }
  if edited := p.compile("absolute", ResidentChange{Complete: true, Paths: []string{p.edit("src/value.ts", 1)}}); edited.Loaded {
    t.Error("an absolute path loaded the project again")
  }
  p.edit("src/value.ts", 2)
  if edited := p.compile("relative", ResidentChange{Complete: true, Paths: []string{"src/value.ts"}}); !edited.Loaded || edited.Status == 0 {
    t.Errorf("a relative path: %+v", edited)
  }
  const config = "/project/tsconfig.json"
  change := ResidentChange{Complete: true, Paths: []string{config}}
  text := p.disk.files[config].text
  p.configure(`"strict":true,"incremental":true,"traceResolution":true`)
  if result := p.host.Compile(change); !result.Declined || result.Output != "" {
    t.Errorf("a config that asks for a trace: %+v", result)
  }
  p.disk.write(config, text)
  disk.closed = config
  if result := p.host.Compile(change); !result.Declined || result.Output != "" {
    t.Errorf("a config that cannot be read: %+v", result)
  }
  disk.closed = ""
  p.compile("readable", change)
}

// closedDisk lists one file that it lets nobody read.
type closedDisk struct {
  *residentDisk
  closed string
}

var _ innervfs.FS = (*closedDisk)(nil)

func (d *closedDisk) ReadFile(name tspath.RootedFilePath) (string, bool) {
  if string(name) == d.closed {
    return "", false
  }
  return d.residentDisk.ReadFile(name)
}
