//go:build !js || !wasm

package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeFollowsAMovedSourceLink verifies that a resident check lints an
// imported source for the package it now lies in after a link on its path moved
// to equal text.
//
// Only an update of the Program told its path index about a change. Equal text
// updates nothing, so the source kept its old physical path and its old owner.
//
//  1. Import a source through a directory link into a package, which owns it.
//  2. Move the link to a directory without a package, and require the
//     consumer's finding on the same Program.
//  3. Move it back under a request that does not certify its changes.
//  4. Turn the source itself into a link to the other text and name the source.
//
// @evidence contracts/testing.md#behavioral-verification A resident state answers real requests over a native link that moves between two directories.
// @evidence contracts/testing.md#independent-expectations pnpm's package rules decide who owns each target, and only the consumer's config enables the rule.
// @evidence contracts/testing.md#distinguishing-cases A named directory link, an unnamed one and a named file link each move the source without a new Program.
// @evidence contracts/testing.md#execution-ownership In-process requests over a temporary workspace with a supplied package list; the file link is left out where the system does not permit one.
func TestCheckServeFollowsAMovedSourceLink(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  app, link := filepath.Join(root, "app"), filepath.Join(root, "link")
  owned, plain := filepath.Join(root, "packages", "first"), filepath.Join(root, "plain")
  writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, packages/*]\n")
  writeFile(t, filepath.Join(app, "package.json"), `{"name":"app"}`)
  writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"]},"files":["src/main.ts"]}`)
  writeFile(t, filepath.Join(app, "src", "main.ts"), "export { value } from \"../../link/src/index\";\n")
  writeFile(t, filepath.Join(owned, "package.json"), `{"name":"first"}`)
  writeFile(t, filepath.Join(owned, "tsconfig.json"), `{"files":["src/index.ts"]}`)
  for _, directory := range []string{owned, plain} {
    writeFile(t, filepath.Join(directory, "src", "index.ts"), "export var value = 1;\n")
  }
  seedLintRules(t, app, map[string]string{"no-var": "error"})
  linkWorkspaceDirectory(t, link, owned)
  t.Cleanup(func() { _ = os.Remove(link) })
  base, err := parseFixtureFlags("check-serve", []string{
    "--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects",
  }, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := workspaceCheckState()
  defer state.close()
  var warm *program
  check := func(step string, req serveCheckRequest, findings int) {
    t.Helper()
    reply := state.run(base, state.apply(req))
    if got := strings.Count(reply.Stderr, "[no-var]"); got != findings {
      t.Fatalf("%s: %d consumer findings, want %d\n%s", step, got, findings, reply.Stderr)
    }
    if warm != nil && state.program != warm {
      t.Fatalf("%s: the Program was loaded again", step)
    }
    warm = state.program
  }
  move := func(target string) {
    t.Helper()
    if err := os.Remove(link); err != nil {
      t.Fatal(err)
    }
    linkWorkspaceDirectory(t, link, target)
  }

  check("the first check", serveCheckRequest{Complete: true}, 0)
  move(plain)
  check("a named link", serveCheckRequest{Changed: []string{link}, External: []string{link}, Complete: true}, 1)
  move(owned)
  check("an unnamed link", serveCheckRequest{}, 0)

  source := filepath.Join(owned, "src", "index.ts")
  if err := os.Remove(source); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(filepath.Join(plain, "src", "index.ts"), source); err != nil {
    t.Logf("file links are not permitted here: %v", err)
    return
  }
  check("a source that became a link", serveCheckRequest{Changed: []string{filepath.Join(link, "src", "index.ts")}, Complete: true}, 1)
}
