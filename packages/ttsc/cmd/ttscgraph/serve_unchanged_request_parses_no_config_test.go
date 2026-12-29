package main

import (
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeUnchangedRequestParsesNoConfig verifies a request over an unchanged
// project reads no config of a nested project reference, and that a change of
// one, or of what it extends, still reloads.
//
// The compiler keeps the parsed configs of direct references only. Every
// request parsed the deeper ones again, although it had just found their files
// unchanged (samchon/ttsc#3581).
//
//  1. Load a project whose reference has a reference of its own, and count what
//     the Program's file system reads from there on.
//  2. Send two unchanged requests: no config is read.
//  3. Take a file out of the config the nested one extends, and give it back in
//     the nested one: each request reloads with the files of that moment.
//
// @evidence contracts/testing.md#behavioral-verification The production session answers over real files, and a file system in front of the Program's own counts the reads of its configs.
// @evidence contracts/testing.md#independent-expectations No read follows from the config files being unchanged, and the reload from the authored edit.
// @evidence contracts/testing.md#distinguishing-cases A repeated request, an edited extended config and an edited nested config separate a kept config from a stale one.
// @evidence contracts/testing.md#execution-ownership One Go test function drives a session of this process over its own temporary project.
func TestServeUnchangedRequestParsesNoConfig(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true },
  "files": ["src/index.ts"],
  "references": [{ "path": "./middle" }]
}`)
  writeGraphFile(t, filepath.Join(root, "src", "index.ts"), "export const root = 1;\n")
  for name, references := range map[string]string{"middle": `[{ "path": "../leaf" }]`, "leaf": "[]"} {
    writeGraphFile(t, filepath.Join(root, name, "base.json"), `{ "files": ["index.ts", "other.ts"] }`)
    writeGraphFile(t, filepath.Join(root, name, "tsconfig.json"), `{
  "extends": "./base.json",
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "composite": true },
  "references": `+references+`
}`)
    writeGraphFile(t, filepath.Join(root, name, "index.ts"), "export const value = 1;\n")
    writeGraphFile(t, filepath.Join(root, name, "other.ts"), "export const other = 1;\n")
  }

  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  if _, _, _, err := snapshotGraphState(session); err != nil {
    t.Fatal(err)
  }

  program := session.compiler.Program()
  own := program.FS
  counted := &configReads{FS: own}
  program.FS = counted
  for range 2 {
    if _, mode, changed, err := snapshotGraphState(session); err != nil || mode != serveModeUnchanged || changed {
      t.Fatalf("an unchanged project answered mode:%q changed:%v error:%v", mode, changed, err)
    }
  }
  program.FS = own
  if len(counted.files) != 0 {
    t.Errorf("unchanged requests parsed configs again: %v", counted.files)
  }

  for _, edit := range []struct {
    file, text string
    other      bool
  }{
    {"base.json", `{ "files": ["index.ts"] }`, false},
    {"tsconfig.json", `{
  "extends": "./base.json",
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "composite": true },
  "files": ["index.ts", "other.ts"]
}`, true},
  } {
    writeGraphFile(t, filepath.Join(root, "leaf", edit.file), edit.text)
    dump, mode, changed, err := snapshotGraphState(session)
    if err != nil {
      t.Fatal(err)
    }
    if dump == nil || mode != serveModeReload || !changed {
      t.Fatalf("a changed leaf/%s answered dump:%v mode:%q changed:%v", edit.file, dump != nil, mode, changed)
    }
    if other := slices.ContainsFunc(dump.Provenance.Universe.Roots, func(entry graph.RootFile) bool {
      return strings.HasSuffix(entry.File, "leaf/other.ts")
    }); other != edit.other {
      t.Fatalf("after leaf/%s changed, the graph names leaf/other.ts: %v, want %v", edit.file, other, edit.other)
    }
  }
}

// configReads records the config files that are read through it.
type configReads struct {
  shimvfs.FS
  files []string
}

func (c *configReads) ReadFile(file shimtspath.RootedFilePath) (string, bool) {
  if strings.HasSuffix(string(file), ".json") {
    c.files = append(c.files, string(file))
  }
  return c.FS.ReadFile(file)
}
