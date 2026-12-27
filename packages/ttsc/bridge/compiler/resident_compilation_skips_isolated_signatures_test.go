package compiler_test

import (
  "fmt"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationSkipsIsolatedSignatures checks which old
// declarations can protect a surviving reader across a reload (#3430).
//
//  1. Write a chain and three cycles. Give two cycles an outside reader.
//  2. Rest, edit every body and remove one of the outside readers.
//  3. Check the previous signature of every module, including indirect imports.
//  4. Break and repair a dependency in each group and repeat the last save.
//
// @evidence contracts/testing.md#behavioral-verification The resident host compiles in-memory files. Previous FileInfo records expose the old declaration work. Fresh compiler commands verify each report.
// @evidence contracts/testing.md#independent-expectations Only the first cycle has a surviving reader. Each function promises a number, so returning its dependency's string plus a number violates that promise.
// @evidence contracts/testing.md#distinguishing-cases One outside import reaches a whole cycle. Internal imports and a removed reader protect no old results. Both chains and cycles must still detect a later type change.
// @evidence contracts/testing.md#execution-ownership The Go unit owns its disk and compiler. No watcher, subprocess or installed host participates.
func TestResidentCompilationSkipsIsolatedSignatures(t *testing.T) {
  p := newResidentProject(t, []string{"--noEmit"})
  p.configure(`"strict":true,"skipLibCheck":true,"declaration":false`)
  const width = 12
  const root = "/project/src/"
  groups := []string{"live", "closed", "removed", "chain"}
  write := func(group string, index, revision int) string {
    path := fmt.Sprintf("%s%s%d.ts", root, group, index)
    dependency := fmt.Sprintf("import { value as next } from './%s%d'; ", group, (index+1)%width)
    term := "next()"
    if group == "chain" && index == width-1 {
      dependency, term = "", "0"
    }
    result := fmt.Sprintf("number { return %s + %d; }", term, revision)
    if revision < 0 {
      result = "string { return 'bad' + " + term + "; }"
    }
    p.disk.write(path, dependency+"export function value(): "+result+"\n")
    return path
  }
  for _, group := range groups {
    for i := range width {
      write(group, i, 0)
    }
    if group == "live" || group == "removed" {
      p.disk.write(root+group+".ts", "import { value } from './"+group+"0'; export const n: number = value();\n")
    }
  }
  if first := p.compile("first", ResidentChange{}); first.Status != 0 {
    t.Fatal(first.Output)
  }
  p.host.Rest()
  var paths []string
  var compared []func() bool
  for _, group := range groups {
    for i := range width {
      path := write(group, i, 1)
      info := CompilationFileInfo(p.host, path)
      if info == nil || info.Signature() != info.Version() {
        t.Fatalf("expected an initial text version for %s", path)
      }
      paths = append(paths, path)
      compared = append(compared, func() bool { return info.Signature() != info.Version() })
    }
  }
  const gone = root + "removed.ts"
  delete(p.disk.files, gone)
  reload := p.compile("bodies", ResidentChange{Complete: true, Paths: append(paths, gone)})
  if !reload.Loaded || reload.Status != 0 {
    t.Fatalf("expected a clean reload: %+v", reload)
  }
  for i, changed := range compared {
    if i < width && !changed() {
      t.Errorf("lost a reachable comparison for %s", paths[i])
    } else if i >= width && changed() {
      t.Errorf("compared an isolated declaration for %s", paths[i])
    }
  }
  edit := ResidentChange{Complete: true}
  for _, group := range groups {
    edit.Paths = append(edit.Paths, write(group, width-1, -1))
  }
  if bad := p.compile("errors", edit); strings.Count(bad.Output, "TS2322") != len(groups) {
    t.Errorf("expected one error per group: %q", bad.Output)
  }
  for _, group := range groups {
    write(group, width-1, 2)
  }
  if repair := p.compile("repair", edit); repair.Status != 0 {
    t.Error(repair.Output)
  }
  if same := p.compile("same", edit); same.Parsed != 0 || same.Checked != 0 || same.Loaded {
    t.Errorf("equal save repeated work: %+v", same)
  }
}
