package main

import (
  "bytes"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestEachCommandReachesItsHost verifies the utility host runs the command its
// first argument names.
//
// The launcher starts this program with one of these words and then speaks that
// command's protocol. A word that reaches another host hangs the project or
// writes files that a check must not write.
//
//  1. Run each command on one project in the working directory.
//  2. Compare the status, what it says and whether it writes the output.
//  3. Ask for help in each spelling, and for a word that is no command.
//
// @evidence contracts/testing.md#behavioral-verification The production dispatcher runs the production commands on a real project.
// @evidence contracts/testing.md#independent-expectations The answers are the literal members of each command's protocol, and the written file is the one the authored outDir names.
// @evidence contracts/testing.md#distinguishing-cases Each command differs from every other in its answer or its output; no argument beside `build`, and an unknown word beside the known ones.
// @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned directory. Ended inputs stop the resident hosts, and no process starts.
func TestEachCommandReachesItsHost(t *testing.T) {
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", "")
  t.Setenv("TTSC_LINKED_TRANSFORM_PROJECTS", "")
  root := t.TempDir()
  for name, text := range map[string]string{
    "tsconfig.json": `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true,"outDir":"dist"},"files":["main.ts"]}`,
    "main.ts":       "export const value = 1;\n",
  } {
    if err := os.WriteFile(filepath.Join(root, name), []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  t.Chdir(root)

  for _, c := range []struct {
    args    []string
    in      string
    status  int
    out     string
    errOut  string
    written bool
  }{
    {args: nil, written: true},
    {args: []string{"build"}, written: true},
    {args: []string{"check"}},
    {args: []string{"transform"}, out: `"typescript":{"main.ts":`},
    {args: []string{"serve"}, in: `{"file":"main.ts"}`, out: `"found":true`},
    {args: []string{"check-serve"}, in: "{}", out: `"status":0`},
    {args: []string{"build-serve"}, in: "{}", out: `"status":0`, written: true},
    {args: []string{"transform-serve"}, in: `{"nonce":"n"}`, out: `"ttscTransformServe":"n"`, errOut: "ttsc-transform-serve:n\n"},
    {args: []string{"-h"}, out: "utility-host transform-serve"},
    {args: []string{"--help"}, out: "utility-host transform-serve"},
    {args: []string{"help"}, out: "utility-host transform-serve"},
    {args: []string{"emit"}, status: 2, errOut: `unknown command "emit"`},
  } {
    name := strings.Join(c.args, " ")
    var out, errOut bytes.Buffer
    status := run(c.args, strings.NewReader(c.in), &out, &errOut)
    if status != c.status || !strings.Contains(out.String(), c.out) || !strings.Contains(errOut.String(), c.errOut) ||
      (c.out == "") != (out.Len() == 0) || (c.errOut == "") != (errOut.Len() == 0) {
      t.Errorf("%q: status %d, %q and %q, want %d, %q and %q", name, status, &out, &errOut, c.status, c.out, c.errOut)
    }
    _, err := os.Stat(filepath.Join(root, "dist", "main.js"))
    if written := err == nil; written != c.written {
      t.Errorf("%q: wrote the output %t, want %t", name, written, c.written)
    }
    if err := os.RemoveAll(filepath.Join(root, "dist")); err != nil {
      t.Fatal(err)
    }
  }
}
