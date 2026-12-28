package main

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestARelativeProjectFolderIsResolvedBeforeItsUse verifies the project folder
// of every command that loads one.
//
// The commands name their outputs relative to this folder. A relative one is
// related to no absolute output, so the keys of the API commands were absolute
// paths (samchon/ttsc#4006).
//
//  1. Prepare each command with a relative --cwd.
//  2. Require the absolute folder, and the relative key of an output below it.
//
// @evidence contracts/testing.md#behavioral-verification The preparation that each command runs before its load answers, and the key function of the API commands takes the folder.
// @evidence contracts/testing.md#independent-expectations The folder is joined from the folder of the process and an authored name, and the key is a literal.
// @evidence contracts/testing.md#distinguishing-cases build, api-compile and api-transform are separate rows, because each reads the option itself.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit of this command package. No project is loaded and no process starts.
func TestARelativeProjectFolderIsResolvedBeforeItsUse(t *testing.T) {
  process, err := os.Getwd()
  if err != nil {
    t.Fatal(err)
  }
  want := filepath.Join(process, "project")
  output := filepath.Join(want, "dist", "main.js")
  args := []string{"--cwd", "project"}
  for name, prepare := range map[string]func(c command) (string, int){
    "build": func(c command) (string, int) {
      request, status := c.prepareBuildInvocation(args)
      return request.cwd, status
    },
    "api-compile": func(c command) (string, int) {
      request, status := c.prepareAPICompileInvocation(args)
      return request.cwd, status
    },
    "api-transform": func(c command) (string, int) {
      request, status := c.prepareAPITransformInvocation(args)
      return request.cwd, status
    },
  } {
    var folder string
    status, _, report := captureCommand(t, func(c command) (status int) {
      folder, status = prepare(c)
      return status
    })
    if status != 0 || report != "" {
      t.Errorf("%s: status %d, %q", name, status, report)
    }
    if key := driver.TransformOutputKey(folder, output); folder != want || key != "dist/main.js" {
      t.Errorf("%s takes the project folder %q and names an output %q, want %q", name, folder, key, want)
    }
  }
}
