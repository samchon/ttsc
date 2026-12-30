//go:build !js

package main

import (
  "encoding/json"
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestParseProjectResolvesARelativeDirectory verifies that a relative --cwd
// gives the project-relative keys of an absolute one.
//
// The relative directory reached the host, which needs an absolute one to
// shorten a path. Every key was absolute (samchon/ttsc#3620).
//
//  1. Write a project below the working directory.
//  2. Name it by a relative and an absolute --cwd, in both flag forms.
//  3. Transform each and require the source under its relative key.
//
// @evidence contracts/testing.md#behavioral-verification The parsed directory goes into the real transform, and the key of the authored source is read from its JSON result.
// @evidence contracts/testing.md#independent-expectations The result type documents project-relative keys for sources inside the directory.
// @evidence contracts/testing.md#distinguishing-cases Two relative forms contrast with the absolute directory, which worked before.
// @evidence contracts/testing.md#execution-ownership The parser and the compiler run in the test process on a temporary project; no binary is built.
func TestParseProjectResolvesARelativeDirectory(t *testing.T) {
  root := t.TempDir()
  project := filepath.Join(root, "project")
  if err := os.MkdirAll(project, 0o755); err != nil {
    t.Fatal(err)
  }
  const source = "export const value = 1;\n"
  for name, text := range map[string]string{
    "tsconfig.json": `{"files":["index.ts"]}`,
    "index.ts":      source,
  } {
    if err := os.WriteFile(filepath.Join(project, name), []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  t.Chdir(root)

  for _, args := range [][]string{
    {"--cwd", "project"},
    {"--cwd=./project", "--tsconfig=tsconfig.json"},
    {"--cwd", project},
  } {
    data, _, err := host.Transform(parseProject(args))
    if err != nil {
      t.Fatal(err)
    }
    var result host.TransformResult
    if err := json.Unmarshal(data, &result); err != nil {
      t.Fatal(err)
    }
    if result.TypeScript["index.ts"] != source {
      t.Errorf("%q gave no source under its relative key", args)
    }
  }
}
