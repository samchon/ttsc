package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeDistinguishesRedirectedPackages verifies that deleting the
// other installation of a package invalidates its import (samchon/ttsc#3077).
//
//  1. Import the same package version from two directories and identify the
//     installation the compiler chose to parse.
//  2. Ask about each path while the declaration texts are equal.
//  3. Delete the redirected declaration, report it also as an external input
//     and require a new Program with a missing module diagnostic.
//  4. Restore that declaration and require a clean report.
//
// @evidence contracts/testing.md#behavioral-verification Resident check operations answer membership and report Program loads and compiler diagnostics.
// @evidence contracts/testing.md#independent-expectations Each caller has its own package directory. Removing one declaration leaves its caller without a module.
// @evidence contracts/testing.md#distinguishing-cases The selected declaration stays unchanged through deletion and repair of its redirect.
// @evidence contracts/testing.md#execution-ownership The unit owns the temporary package files and the in-process check state.
func TestCheckServeDistinguishesRedirectedPackages(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(seedLintProject(t, "import './a/use'; import './b/use';\n"))
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"strict":true,"module":"esnext","moduleResolution":"bundler","types":[],"skipDefaultLibCheck":true},"files":["src/main.ts"]}`)
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  const declaration = "export declare const value: number;\n"
  install := func(dir string) string {
    folder := filepath.Join(root, "src", dir)
    writeFile(t, filepath.Join(folder, "use.ts"), "import { value } from 'shared'; export const result = value;\n")
    pkg := filepath.Join(folder, "node_modules", "shared")
    writeFile(t, filepath.Join(pkg, "package.json"), `{"name":"shared","version":"1.0.0","types":"index.d.ts"}`)
    path := filepath.Join(pkg, "index.d.ts")
    writeFile(t, path, declaration)
    return path
  }
  source, redirect := install("a"), install("b")
  opts, err := parseFixtureFlags("check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := &residentCheckState{}
  defer state.close()
  if first := state.run(opts, false); first.Status != 0 {
    t.Fatal(first.Stderr)
  }
  tree := state.program.sourceFileByPath(source)
  if tree == nil || tree != state.program.sourceFileByPath(redirect) {
    t.Fatal("expected both paths to index the same package tree")
  }
  if strings.EqualFold(string(tree.FileName()), filepath.ToSlash(redirect)) {
    source, redirect = redirect, source
  }
  if got := state.membershipAnswer([]string{source}); got != membershipSame {
    t.Errorf("selected source membership=%s", got)
  }
  if got := state.membershipAnswer([]string{redirect}); got == membershipSame {
    t.Errorf("lint redirect membership=%s", got)
  }
  if err := os.Remove(redirect); err != nil {
    t.Fatal(err)
  }
  deleted := state.run(opts, state.apply(serveCheckRequest{Changed: []string{redirect}, External: []string{redirect}}))
  diagnostics := state.program.programDiagnostics()
  if deleted.Telemetry.Reused || deleted.Telemetry.ProgramLoads != 2 || deleted.Status != 2 ||
    len(diagnostics) != 1 || diagnostics[0].Code() != 2307 {
    t.Errorf("lint redirect deletion: %+v %s", deleted.Telemetry, deleted.Stderr)
  }
  writeFile(t, redirect, declaration)
  repaired := state.run(opts, state.apply(serveCheckRequest{Changed: []string{redirect}}))
  if repaired.Status != 0 || repaired.Stderr != "" {
    t.Fatalf("repair: %+v %s", repaired.Telemetry, repaired.Stderr)
  }
}
