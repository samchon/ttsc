package driver

import (
  "bytes"
  "context"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// TestRestoredStateFollowsTheSpellingOfFileNames verifies a process that starts
// from build information answers as a cold load when a file was renamed only in
// letter case while no process ran, and still reuses results when none was
// (#2686).
//
// A message names the file of a module type. Where the filesystem ignores
// letter case, build information keys that file by its lower-cased path, so
// upstream finds the old file, the old text and the old message.
//
//  1. Answer a project once and write its build information.
//  2. Change the disk or the information as each row says. Where a row asks for
//     it, answer once more while a file has a syntax error, which ends the
//     report before anything is compared, and require that the information
//     stays as it was.
//  3. Restore a new Program from it and require a cold load's report and how many
//     files were checked.
//  4. Write and restore again without a change, and require that only a file
//     whose import reaches nothing is checked: the state follows the new names
//     from then on.
//
// @evidence contracts/testing.md#behavioral-verification Two generations pass their state only through WriteBuildInfo and LoadBuildInfo, and each report is compared with a cold load's.
// @evidence contracts/testing.md#independent-expectations The cold load is the oracle. Each count is the new files plus those whose import resolves elsewhere, or every file where a name changed that build information cannot show.
// @evidence contracts/testing.md#distinguishing-cases Both kinds of filesystem meet a renamed, an untouched and an added file; the information carries its record, lacks it as upstream's does, or carries a damaged one.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over an in-memory disk with Sessions that each row closes; no native binary starts.
func TestRestoredStateFollowsTheSpellingOfFileNames(t *testing.T) {
  t.Parallel()
  const (
    whole = -1
    value = "export const value = 1;\n"
    other = "export const other: number = \"other\";\n"
  )
  rename := func(root string) {
    memoryDisk(root).remove(root + "/src/value.ts")
    memoryDisk(root).write(root+"/src/Value.ts", value)
  }
  add := func(root string) { memoryDisk(root).write(root+"/src/added.ts", "export const added = 1;\n") }
  upstream := func(information []byte) []byte {
    document, _, _ := bytes.Cut(information, []byte{'\n'})
    return document
  }
  for _, c := range []struct {
    name    string
    folds   bool
    disk    func(root string)
    stored  func(information []byte) []byte
    refused bool
    // broken runs one more process after disk, while a file has a syntax error.
    broken  bool
    checked int
    // again is how many files a second restoration without a change checks:
    // those whose import reaches no file, which the information cannot prove.
    again int
  }{
    {name: "folding, renamed", folds: true, disk: rename, checked: whole},
    {name: "folding, renamed beside a syntax error", folds: true, disk: rename, broken: true, checked: whole},
    {name: "folding, untouched beside a syntax error", folds: true, broken: true, checked: 0},
    {name: "folding, untouched", folds: true, checked: 0},
    {name: "folding, added", folds: true, disk: add, checked: 1},
    {name: "folding, no record", folds: true, stored: upstream, checked: whole},
    {name: "folding, record of no name", folds: true, stored: func(information []byte) []byte {
      return append(upstream(information), '\n')
    }, checked: whole},
    {name: "folding, record that is no base64", folds: true, stored: func(information []byte) []byte {
      return append(information, '!')
    }, refused: true, checked: whole},
    {name: "folding, record cut within a name", folds: true, stored: func(information []byte) []byte {
      return append(upstream(information), "\nAAAA"...)
    }, refused: true, checked: whole},
    {name: "exact, renamed", disk: rename, checked: 2, again: 1},
    {name: "exact, renamed beside a syntax error", disk: rename, broken: true, checked: 2, again: 1},
    {name: "exact, untouched", checked: 0},
    {name: "exact, added", disk: add, checked: 1},
  } {
    t.Run(c.name, func(t *testing.T) {
      t.Parallel()
      root := newMemoryProject(t)
      memoryDisk(root).folds = c.folds
      write := residentFixtureWriter(t, root)
      write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"forceConsistentCasingInFileNames":false,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`)
      write("src/value.ts", value)
      write("src/reader.ts", "import * as value from \"./value\";\nexport const read: number = value;\n")
      write("src/other.ts", other)
      anchor := root + "/state.tsbuildinfo"

      // answer runs one process: it restores information, if any, and returns
      // what the next one starts from.
      answer := func(label string, information []byte, refused bool, want int) []byte {
        t.Helper()
        session := newIncrementalSession(t, root)
        defer func() { _ = session.Close() }()
        program := session.Program()
        if information != nil {
          restored := shimcompiler.ResidentDiagnostics{}
          if restored.LoadBuildInfo(program.ParsedConfig, program.TSProgram.Host(), anchor, information) == refused {
            t.Fatalf("%s: the information was refused: %v, want %v", label, !refused, refused)
          }
          program.incremental = restored
        }
        assertMatchesCold(t, root, label, program, program.Diagnostics())
        if want == whole {
          want = len(program.TSProgram.SourceFiles())
        }
        if checked := program.CheckedFiles(); checked != want {
          t.Fatalf("%s: checked %d files, want %d", label, checked, want)
        }
        next, err := program.incremental.WriteBuildInfo(context.Background(), anchor)
        if err != nil {
          t.Fatalf("%s: %v", label, err)
        }
        if next == nil {
          // Nothing differs from what it was restored from.
          return information
        }
        if recorded := bytes.IndexByte(next, '\n') >= 0; recorded != c.folds {
          t.Fatalf("%s: the information records names: %v, want %v", label, recorded, c.folds)
        }
        return next
      }

      information := answer("first", nil, false, whole)
      if len(information) == 0 {
        t.Fatal("the first answer left no build information")
      }
      if c.disk != nil {
        c.disk(root)
      }
      if c.broken {
        write("src/other.ts", "export const other: number = ;\n")
        if left := answer("broken", information, false, 0); !bytes.Equal(left, information) {
          t.Fatal("a process that compared nothing replaced the build information")
        }
        write("src/other.ts", other)
      }
      if c.stored != nil {
        information = c.stored(information)
      }
      information = answer("restored", information, c.refused, c.checked)
      answer("restored again", information, false, c.again)
    })
  }
}
