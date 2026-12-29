package main

import (
  "errors"
  "os"
  "path/filepath"
  "testing"
)

// linklessFolder is a folder on a file system without hard links.
type linklessFolder struct{ *os.Root }

var errNoLinks = errors.New("no hard links here")

func (linklessFolder) Link(from, to string) error {
  return &os.LinkError{Op: "link", Old: from, New: to, Err: errNoLinks}
}

// TestPublishNewWithoutHardLinks verifies that a finished file takes a free name
// and never the name of another file, with and without hard links.
//
//  1. Publish a file under a free name and read it there.
//  2. Publish another one under the same name. Require os.ErrExist, the first
//     bytes and an untouched staging file.
//  3. Publish into a folder that does not exist, and require both reasons where
//     the link was refused first.
//
// @evidence contracts/testing.md#behavioral-verification The published function works on the files of a real folder, and the bytes are read back from the disk.
// @evidence contracts/testing.md#independent-expectations The bytes of both files and the taken name are written in the case.
// @evidence contracts/testing.md#distinguishing-cases Both kinds of folder answer the same rows. Without the fallback the first row fails, and a plain rename fails the second.
// @evidence contracts/testing.md#execution-ownership Runs in the Go unit over a temporary folder. The refused link stands for a file system that no test machine has. The packs of a repeated seal and merge belong to the policy units of both.
func TestPublishNewWithoutHardLinks(t *testing.T) {
  for _, linkless := range []bool{false, true} {
    t.Run(map[bool]string{false: "links", true: "no links"}[linkless], func(t *testing.T) {
      directory := t.TempDir()
      root, err := os.OpenRoot(directory)
      if err != nil {
        t.Fatal(err)
      }
      defer root.Close()
      var folder namedFiles = root
      if linkless {
        folder = linklessFolder{root}
      }
      stage := func(name, text string) {
        t.Helper()
        if err := os.WriteFile(filepath.Join(directory, name), []byte(text), 0600); err != nil {
          t.Fatal(err)
        }
      }
      requireText := func(name, want string) {
        t.Helper()
        if raw, err := os.ReadFile(filepath.Join(directory, name)); err != nil || string(raw) != want {
          t.Errorf("%s holds %q %v, want %q", name, raw, err, want)
        }
      }

      stage("first", "first bytes")
      if err := publishNew(folder, "first", "final"); err != nil {
        t.Fatalf("a free name was refused: %v", err)
      }
      requireText("final", "first bytes")

      stage("second", "second bytes")
      if err := publishNew(folder, "second", "final"); !errors.Is(err, os.ErrExist) {
        t.Errorf("a taken name was answered with %v", err)
      }
      requireText("final", "first bytes")
      requireText("second", "second bytes")

      err = publishNew(folder, "second", "missing/final")
      if !errors.Is(err, os.ErrNotExist) || errors.Is(err, errNoLinks) != linkless {
        t.Errorf("a missing folder was answered with %v", err)
      }
      requireText("second", "second bytes")
    })
  }
}
