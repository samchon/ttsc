package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationDistinguishesRedirectedPackages verifies that one
// package installation cannot prove the contents of another (samchon/ttsc#3067).
//
//  1. Resolve the same name and version from two directories. Find the source
//     and the redirect the compiler chose, regardless of their traversal order.
//  2. Delete only the redirected declaration. Ask about both paths, then notify
//     the compiler of the deletion. Require the missing import diagnostic.
//  3. Restore the declaration and check that the diagnostic disappears.
//
// @evidence contracts/testing.md#behavioral-verification The held compiler answers membership and compiles the deletion and restoration.
// @evidence contracts/testing.md#independent-expectations Separate directories own the declarations. The upstream command on a copy of the disk supplies each report.
// @evidence contracts/testing.md#distinguishing-cases The selected file stays present with equal bytes while its redirect disappears and returns.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk without external packages or processes.
func TestResidentCompilationDistinguishesRedirectedPackages(t *testing.T) {
  project := newResidentProject(t, []string{"--noEmit"})
  project.configure(`"strict":true`)
  const declaration = "export declare const value: number;\n"
  for _, dir := range []string{"/project/src/a/", "/project/src/b/"} {
    project.disk.write(dir+"use.ts", "import { value } from 'shared'; export const result = value;\n")
    pkg := dir + "node_modules/shared/"
    project.disk.write(pkg+"package.json", `{"name":"shared","version":"1.0.0","types":"index.d.ts"}`)
    project.disk.write(pkg+"index.d.ts", declaration)
  }
  if first := project.compile("installed", ResidentChange{}); first.Status != 0 {
    t.Fatal(first.Output)
  }
  var source, redirect string
  for _, file := range project.program().GetSourceFiles() {
    if targets := project.program().GetRedirectTargets(file.PathKey()); len(targets) == 1 {
      source, redirect = file.FileName().AsString(), targets[0].AsString()
    }
  }
  if source == "" || redirect == "" || source == redirect {
    t.Fatalf("expected a package redirect, got %q and %q", source, redirect)
  }
  delete(project.disk.files, redirect)
  if member, same := project.host.Holds(source); !member || !same {
    t.Errorf("selected copy member=%v same=%v", member, same)
  }
  if member, same := project.host.Holds(redirect); member || same {
    t.Errorf("deleted redirect member=%v same=%v", member, same)
  }
  change := ResidentChange{Complete: true, Paths: []string{redirect}}
  if result := project.compile("deleted redirect", change); !result.Loaded || !strings.Contains(result.Output, "TS2307") {
    t.Errorf("deletion loaded=%v output=%q", result.Loaded, result.Output)
  }
  project.disk.write(redirect, declaration)
  if result := project.compile("restored redirect", change); !result.Loaded || result.Status != 0 {
    t.Errorf("restoration loaded=%v output=%q", result.Loaded, result.Output)
  }
}
