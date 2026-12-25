package compiler_test

import (
  "encoding/json"
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRevalidatesBuildInformation verifies that equal file
// size and time cannot overrule a report of a replacement (samchon/ttsc#3081).
//
//  1. Compile a project and replace its build information with invalid bytes
//     while preserving the exact length and timestamp.
//  2. Report a change by name or through a linked parent, an incomplete
//     list, an invalidation or a new location. Also report a replacement
//     while the config is missing and then restore only the config (#3156).
//  3. Require a fresh read and a valid replacement at the selected location.
//  4. Compile again with no changes and require no document read or write.
//
// @evidence contracts/testing.md#behavioral-verification The resident compiler processes the reported change and the disk records reads, writes and final contents.
// @evidence contracts/testing.md#independent-expectations The authored replacement cannot be JSON. The standard decoder validates the repaired file independently.
// @evidence contracts/testing.md#distinguishing-cases A folded spelling, a different config path and an incomplete report all preserve the metadata of a known document. A complete no-op keeps the repaired state.
// @evidence contracts/testing.md#execution-ownership This Go unit owns the compiler and its in-memory disk. No clock, process or external project is required.
func TestResidentCompilationRevalidatesBuildInformation(t *testing.T) {
  const options = `"strict":true,"incremental":true`
  for _, mode := range []string{"reported", "folded", "alias", "external alias", "incomplete", "invalidated", "relocated", "recovered"} {
    t.Run(mode, func(t *testing.T) {
      project := openResidentProject(t, nil, options)
      project.disk.folds = mode == "folded"
      if first := project.host.Compile(ResidentChange{}); first.Declined || first.Status != 0 {
        t.Fatalf("initial compile: %+v", first)
      }
      name := project.buildInformation()
      document := project.disk.files[name]
      if !json.Valid([]byte(document.text)) {
        t.Fatal("initial build information is invalid")
      }
      change := ResidentChange{Complete: true}
      switch mode {
      case "reported":
        change.Paths = []string{name}
      case "folded":
        change.Paths = []string{strings.ToUpper(name)}
      case "alias", "external alias":
        project.disk.links = map[string]string{"/linked": "/project"}
        change.Paths = []string{strings.Replace(name, "/project/", "/linked/", 1)}
        if mode == "external alias" {
          change.External = change.Paths
        }
      case "incomplete":
        change.Complete = false
      case "invalidated":
        change.Invalidate = true
      case "relocated":
        name = "/project/next.tsbuildinfo"
        change.Paths = []string{project.configure(options + `,"tsBuildInfoFile":"next.tsbuildinfo"`)}
      case "recovered":
        const config = "/project/tsconfig.json"
        delete(project.disk.files, config)
        if !project.host.Compile(ResidentChange{Complete: true, Paths: []string{config}}).Declined {
          t.Fatal("accepted the missing config")
        }
      }
      document.text = strings.Repeat("!", len(document.text))
      project.disk.files[name] = document
      if mode == "recovered" {
        if !project.host.Compile(ResidentChange{Complete: true, Paths: []string{name}}).Declined {
          t.Fatal("accepted the replacement without a config")
        }
        change.Paths = []string{project.configure(options)}
      }
      project.disk.asked = nil
      result := project.host.Compile(change)
      if !slices.Contains(project.disk.asked, "read "+name) {
        t.Errorf("skipped replacement at %s", name)
      }
      if result.Declined || result.Status != 0 || !json.Valid([]byte(project.disk.files[name].text)) {
        t.Fatalf("failed to repair build information: %+v", result)
      }
      if mode == "external alias" {
        const other = "/linked/other.tsbuildinfo"
        project.disk.write(other, "{}")
        project.disk.asked = nil
        external := ResidentChange{Complete: true, Paths: []string{other}, External: []string{other}}
        if foreign := project.host.Compile(external); foreign.Declined || foreign.Loaded || foreign.Status != 0 ||
          foreign.Checked != 0 || slices.Contains(project.disk.asked, "read "+name) {
          t.Fatalf("unrelated document caused work: %+v, disk=%v", foreign, project.disk.asked)
        }
      }
      project.disk.asked = nil
      again := project.host.Compile(ResidentChange{Complete: true})
      if again.Declined || again.Status != 0 || again.Checked != 0 ||
        slices.Contains(project.disk.asked, "read "+name) || slices.Contains(project.disk.asked, "write "+name) {
        t.Fatalf("repeated work after repair: %+v, disk=%v", again, project.disk.asked)
      }
    })
  }
}
