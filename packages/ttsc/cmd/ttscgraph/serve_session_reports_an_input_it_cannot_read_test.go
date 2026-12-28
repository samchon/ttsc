package main

import (
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestServeSessionReportsAnInputItCannotRead verifies a request fails while an
// input of the project cannot be read, and the session goes on from its older
// state afterwards.
//
// A denied file is neither missing nor unchanged. Taking it for either would
// drop a source from the graph or confirm a graph of older text.
//
//  1. Deny the config, then a source, and ask. Require the denial with the path,
//     and an unchanged project once the file can be read.
//  2. Edit the source and deny it only after the compiler has the new text.
//     Require the denial, and a reload that has the edit.
//  3. Open a project whose reference is absent, and require the refusal. Open one
//     whose reference is malformed, and require the compiler's report. Repair that
//     reference, and require a reload without the report.
//  4. Ask for the shape of a source without a Program.
//
// @evidence contracts/testing.md#behavioral-verification Real sessions answer over a real project; the errors, the modes and the published names are read.
// @evidence contracts/testing.md#independent-expectations The denial is the test's own error, and each path is one the test wrote. A project that did not move is unchanged, and an edit is in the next graph. TypeScript 6306 is the compiler's report on a referenced project that is not composite.
// @evidence contracts/testing.md#distinguishing-cases A config and a source are read by different code, an edit is read a second time after it was applied, and an absent reference is refused while a malformed one is read and reported.
// @evidence contracts/testing.md#execution-ownership The sessions run in this process over a temporary folder. The denial replaces the witness's own reading operations, so it needs no permission of the host.
func TestServeSessionReportsAnInputItCannotRead(t *testing.T) {
  root := t.TempDir()
  source := filepath.Join(root, "src", "index.ts")
  options := `"compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs" }, "include": ["src"]`
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{ `+options+` }`)
  writeGraphFile(t, source, "export class BeforeEdit {}\n")
  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  if _, _, _, err := snapshotGraphState(session); err != nil {
    t.Fatal(err)
  }

  // deny refuses the file after it was read allowed times. Its metadata is
  // unknown, so no recorded hash stands for it.
  deny := func(name string, allowed int) {
    session.disk.metadata = func(path string) diskMetadata {
      if filepath.Base(path) == name {
        return diskMetadata{}
      }
      return readDiskMetadata(path)
    }
    session.disk.read = func(path string) ([]byte, error) {
      if filepath.Base(path) == name {
        if allowed == 0 {
          return nil, os.ErrPermission
        }
        allowed--
      }
      return os.ReadFile(path)
    }
  }
  permit := func() { session.disk.metadata, session.disk.read = readDiskMetadata, os.ReadFile }
  for _, name := range []string{"tsconfig.json", "index.ts"} {
    deny(name, 0)
    dump, _, _, err := snapshotGraphState(session)
    if dump != nil || !errors.Is(err, os.ErrPermission) || !strings.Contains(err.Error(), name) {
      t.Errorf("a denied %s gave %v", name, err)
    }
    permit()
    if dump, mode, changed, err := snapshotGraphState(session); err != nil || dump != nil || changed || mode != serveModeUnchanged {
      t.Errorf("after a denied %s: dump:%v mode:%q error:%v", name, dump != nil, mode, err)
    }
  }

  writeGraphFile(t, source, "export class AfterEdit {}\n")
  deny("index.ts", 1)
  if dump, _, _, err := snapshotGraphState(session); dump != nil || !errors.Is(err, os.ErrPermission) {
    t.Errorf("an edit that could not be recorded gave %v", err)
  }
  permit()
  dump, mode, _, err := snapshotGraphState(session)
  if err != nil || dump == nil || mode != serveModeReload || !hasDumpNode(*dump, "AfterEdit") || hasDumpNode(*dump, "BeforeEdit") {
    t.Errorf("after an edit that could not be recorded: dump:%v mode:%q error:%v", dump != nil, mode, err)
  }

  writeGraphFile(t, filepath.Join(root, "to-lost.json"), `{ `+options+`, "references": [{ "path": "./lost" }] }`)
  if broken, err := newGraphSession(root, "to-lost.json"); err == nil {
    _ = broken.Close()
    t.Error("a reference to nothing was accepted")
  } else if !strings.Contains(err.Error(), "lost") {
    t.Errorf("a reference to nothing gave %v", err)
  }

  reference := filepath.Join(root, "referenced.json")
  writeGraphFile(t, reference, "{ malformed")
  writeGraphFile(t, filepath.Join(root, "to-referenced.json"), `{ `+options+`, "references": [{ "path": "./referenced.json" }] }`)
  referencing, err := newGraphSession(root, "to-referenced.json")
  if err != nil {
    t.Fatal(err)
  }
  defer referencing.Close()
  reported := func(want string) bool {
    t.Helper()
    dump, mode, _, err := snapshotGraphState(referencing)
    if err != nil || dump == nil || mode != want {
      t.Fatalf("a malformed reference: dump:%v mode:%q error:%v, want %q", dump != nil, mode, err, want)
    }
    for _, diagnostic := range dump.Diagnostics {
      if diagnostic.Code == 6306 && diagnostic.File == "to-referenced.json" {
        return true
      }
    }
    return false
  }
  if !reported(serveModeInitial) {
    t.Error("a malformed reference is not reported")
  }
  writeGraphFile(t, reference, `{ "compilerOptions": { "composite": true }, "files": [] }`)
  if reported(serveModeReload) {
    t.Error("a repaired reference is still reported")
  }

  if shape := publicShape(&driver.Program{}, nil); shape != "" {
    t.Errorf("no source has the shape %q", shape)
  }
}
