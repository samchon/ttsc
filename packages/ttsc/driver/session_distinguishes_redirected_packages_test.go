package driver

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestSessionDistinguishesRedirectedPackages verifies that an indexed package
// path need not own the tree the compiler returns (samchon/ttsc#3077).
//
//  1. Import two installations of one package with identical declarations.
//  2. Identify the one tree the compiler chose for both installations.
//  3. Require only its own path to prove equal text and accept overlay edits.
//  4. Delete the redirect and require AdvanceContent to refuse before reading.
//
// @evidence contracts/testing.md#behavioral-verification A resident Session answers membership, equality and edit eligibility for both paths.
// @evidence contracts/testing.md#independent-expectations The file name of the compiler's shared tree identifies which installation supplied its text.
// @evidence contracts/testing.md#distinguishing-cases Both paths are indexed, and the text and package identity match. Only the paths differ.
// @evidence contracts/testing.md#execution-ownership A temporary project supplies the disk that AdvanceContent reads and the unit closes its Session.
func TestSessionDistinguishesRedirectedPackages(t *testing.T) {
  t.Parallel()
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"module":"esnext","moduleResolution":"bundler","types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`)
  const declaration = "export declare const value: number;\n"
  install := func(dir string) string {
    write(dir+"/use.ts", "import { value } from 'shared'; export const result = value;\n")
    pkg := dir + "/node_modules/shared/"
    write(pkg+"package.json", `{"name":"shared","version":"1.0.0","types":"index.d.ts"}`)
    return write(pkg+"index.d.ts", declaration)
  }
  source, redirect := install("src/a"), install("src/b")
  session := newIncrementalSession(t, root)
  defer session.Close()
  tree := session.sourceFile(source)
  if tree == nil || tree != session.sourceFile(redirect) {
    t.Fatal("expected both paths to index the same package tree")
  }
  if strings.EqualFold(string(tree.FileName()), filepath.ToSlash(redirect)) {
    source, redirect = redirect, source
  }
  if member, same := session.Holds(source, declaration); !member || !same || !session.Accepts(source) {
    t.Fatal("the selected copy lost its ordinary membership")
  }
  if member, same := session.Holds(redirect, declaration); !member || same || session.Accepts(redirect) {
    t.Errorf("driver redirect member=%v same=%v accepted=%v", member, same, session.Accepts(redirect))
  }
  if err := os.Remove(redirect); err != nil {
    t.Fatal(err)
  }
  if moved, _, _, reads, ok := session.AdvanceContent([]string{redirect}, ""); ok || reads != 0 || len(moved) != 0 {
    t.Errorf("advanced the wrong package: moved=%v reads=%d ok=%v", moved, reads, ok)
  }
}
