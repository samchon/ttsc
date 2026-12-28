package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "slices"
  "testing"
)

// TestCheckObservationsRecordDirectoryLinks verifies a check states which
// listed directories are links, because a link decides which files the project
// has.
//
// A stored check is reused while every listing answers as before. A directory
// that became a link to its neighbor kept its name, so the stored result went
// on counting a file that TypeScript no longer takes.
//
//  1. Check a project whose only file in one directory is excluded.
//  2. Replace that directory by a link to its neighbor and check again.
//  3. Compare the listing of both runs, the recorded links and the file count.
//
// @evidence contracts/testing.md#behavioral-verification The check command writes the record that the launcher compares with the disk before it reuses a result.
// @evidence contracts/testing.md#independent-expectations The case makes the link itself. TypeScript walks a directory once, and the link comes first in the listing, so the neighbor gives its file under the name of the link, which the configuration excludes.
// @evidence contracts/testing.md#distinguishing-cases Both runs list the same names. The first knows of no link, which its record states instead of leaving the member out, and the second names one.
// @evidence contracts/testing.md#execution-ownership The unit owns its temporary project and runs the host in-process with buffers; no child process starts.
func TestCheckObservationsRecordDirectoryLinks(t *testing.T) {
  runBesideOthers(t)
  root := t.TempDir()
  source := filepath.Join(root, "src")
  first, second := filepath.Join(source, "a"), filepath.Join(source, "b")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true,"types":[],"noEmit":true},"include":["main.ts","src"],"exclude":["src/a/x.ts"]}`)
  writeFile(t, filepath.Join(root, "lint.config.json"), `{"rules":{}}`)
  // Without a library the compiler asks for its global types by name.
  writeFile(t, filepath.Join(root, "main.ts"), "interface Array<T> { length: number }\ninterface Boolean {}\ninterface CallableFunction {}\ninterface Function {}\ninterface IArguments {}\ninterface NewableFunction {}\ninterface Number {}\ninterface Object {}\ninterface RegExp {}\ninterface String {}\n")
  writeFile(t, filepath.Join(first, "x.ts"), "export const x = 1;\n")
  writeFile(t, filepath.Join(second, "x.ts"), "export const x = 2;\n")

  type entries struct {
    Directories []string `json:"directories"`
    Files       []string `json:"files"`
  }
  type record struct {
    CheckedFiles         int `json:"checkedFiles"`
    CompilerObservations map[string]struct {
      AccessibleEntries *entries  `json:"accessibleEntries"`
      DirectoryLinks    *[]string `json:"directoryLinks"`
    } `json:"compilerObservations"`
  }
  check := func(moment string, links []string, files int) {
    t.Helper()
    output := filepath.Join(t.TempDir(), "check.json")
    var stdout, stderr bytes.Buffer
    status := checkFixture([]string{"--cwd=" + root, "--tsconfig=tsconfig.json", "--plugins-json=" + lintManifestWithConfig(t, map[string]any{"configFile": "./lint.config.json"}), "--check-observations-json=" + output}, &stdout, &stderr)
    if status != 0 {
      t.Fatalf("%s: status=%d stdout=%s stderr=%s", moment, status, &stdout, &stderr)
    }
    text, err := os.ReadFile(output)
    if err != nil {
      t.Fatal(err)
    }
    var written record
    if err := json.Unmarshal(text, &written); err != nil {
      t.Fatal(err)
    }
    if written.CheckedFiles != files {
      t.Errorf("%s: %d checked files, want %d", moment, written.CheckedFiles, files)
    }
    listing := written.CompilerObservations[source]
    if listing.AccessibleEntries == nil || !slices.Equal(listing.AccessibleEntries.Directories, []string{"a", "b"}) || len(listing.AccessibleEntries.Files) != 0 {
      t.Errorf("%s: the listing of src is %+v", moment, listing.AccessibleEntries)
    }
    if listing.DirectoryLinks == nil {
      t.Errorf("%s: the record says nothing about links", moment)
    } else if !slices.Equal(*listing.DirectoryLinks, links) {
      t.Errorf("%s: linked directories %q, want %q", moment, *listing.DirectoryLinks, links)
    }
  }
  check("two directories", nil, 2)
  if err := os.RemoveAll(first); err != nil {
    t.Fatal(err)
  }
  linkDirectory(t, second, first)
  check("a link to the second", []string{"a"}, 1)
}
