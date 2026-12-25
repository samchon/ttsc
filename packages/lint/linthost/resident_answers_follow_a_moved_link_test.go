//go:build !js || !wasm

package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestResidentAnswersFollowAMovedLink verifies that a resident check decides
// again about a source once a link moved its physical path, or that of the
// config whose patterns it is matched against, to equal text.
//
// Config patterns match physical paths, but the caches keep their answers by
// parsed file or by name. Equal text moves neither, so the answers for the old
// place stayed.
//
//  1. Check a project that reaches one source through a directory link, and
//     enable the rule for the first target alone.
//  2. Move the link to the second target and back, each time with equal text.
//  3. Do so for the findings of a file, the whole result of a workspace package,
//     the ignore answer of a project rule and the directory of the config.
//  4. Edit another source, and require no question about a path but its own.
//
// @evidence contracts/testing.md#behavioral-verification One resident state answers real requests over a native link that moves between two directories.
// @evidence contracts/testing.md#independent-expectations Each config names the first target alone, so where the link leads decides the report.
// @evidence contracts/testing.md#distinguishing-cases Each row is served by another cache. Only the files whose own place or pattern directory moved are decided again, an untouched package keeps its whole result, and an ordinary edit moves no path.
// @evidence contracts/testing.md#execution-ownership In-process requests over temporary workspaces with a supplied package list, on one Program each.
func TestResidentAnswersFollowAMovedLink(t *testing.T) {
  runBesideOthers(t)
  const scoped = `{"files":["v1/**"],"rules":{"no-var":"error"}}`
  const text = "export var value = 1;\n"
  for _, row := range []struct {
    name  string
    files map[string]string
    // link leads to the first target, then to the second.
    link, first, second string
    // reported is what a check prints only while the link leads to the first
    // target, or only while it leads to the second one.
    reported string
    atFirst  bool
    // again counts the files of the checked project that lose their answers.
    again int64
  }{
    {
      name: "the findings of a file",
      files: map[string]string{
        "app/tsconfig.json":    `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"]},"include":["src/*.ts","alias/*.ts"]}`,
        "app/lint.config.json": scoped,
        "app/v1/one.ts":        text,
        "app/v2/one.ts":        text,
      },
      link:     "app/alias",
      first:    "app/v1",
      second:   "app/v2",
      reported: "[no-var]",
      atFirst:  true,
      again:    1,
    },
    {
      name: "the whole result of a package",
      files: map[string]string{
        "app/tsconfig.json":             `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"]},"files":["src/main.ts","src/use.ts"]}`,
        "app/lint.config.json":          `{"rules":{}}`,
        "app/src/use.ts":                "export { value } from \"../../packages/api/alias/one\";\n",
        "packages/api/package.json":     `{"name":"api","devDependencies":{"@ttsc/lint":"*"}}`,
        "packages/api/tsconfig.json":    `{"include":["alias"]}`,
        "packages/api/lint.config.json": scoped,
        "packages/api/v1/one.ts":        text,
        "packages/api/v2/one.ts":        text,
      },
      link:     "packages/api/alias",
      first:    "packages/api/v1",
      second:   "packages/api/v2",
      reported: "[no-var]",
      atFirst:  true,
    },
    {
      name: "the ignore answer of a project rule",
      files: map[string]string{
        "app/tsconfig.json":     `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"]},"include":["src/*.ts","alias/*.ts"]}`,
        "app/lint.config.json":  `{"ignores":["v1/**"],"rules":{"reuse-probe/claimed":"error"}}`,
        "app/v1/claimed/one.ts": text,
        "app/v2/claimed/one.ts": text,
      },
      link:     "app/alias",
      first:    "app/v1/claimed",
      second:   "app/v2/claimed",
      reported: "app claims 1 sources",
      again:    1,
    },
    {
      name: "the directory of the config",
      files: map[string]string{
        "app/tsconfig.json":       `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"]},"include":["src/*.ts","v1/code/*.ts"]}`,
        "app/lint.config.json":    `{"extends":"./base/lint.config.json"}`,
        "app/v1/lint.config.json": `{"files":["code/**"],"rules":{"no-var":"error"}}`,
        "app/v2/lint.config.json": `{"files":["code/**"],"rules":{"no-var":"error"}}`,
        "app/v1/code/one.ts":      text,
      },
      link:     "app/base",
      first:    "app/v1",
      second:   "app/v2",
      reported: "[no-var]",
      atFirst:  true,
      again:    2,
    },
  } {
    t.Run(row.name, func(t *testing.T) {
      root := realProjectPath(t.TempDir())
      at := func(name string) string { return filepath.Join(root, filepath.FromSlash(name)) }
      writeFile(t, at("pnpm-workspace.yaml"), "packages: [app, packages/*]\n")
      writeFile(t, at("app/package.json"), `{"name":"app","devDependencies":{"@ttsc/lint":"*"}}`)
      writeFile(t, at("app/src/main.ts"), "export const main = 1;\n")
      for name, content := range row.files {
        writeFile(t, at(name), content)
      }
      link := at(row.link)
      linkWorkspaceDirectory(t, link, at(row.first))
      t.Cleanup(func() { _ = os.Remove(link) })

      base, err := parseFixtureFlags("check-serve", []string{
        "--cwd", at("app"), "--plugins-json", lintManifest(t), "--workspace-projects",
      }, nil, nil)
      if err != nil {
        t.Fatal(err)
      }
      state := workspaceCheckState()
      defer state.close()
      var warm *program
      check := func(step string, req serveCheckRequest, reported bool) {
        t.Helper()
        reply := state.run(base, state.apply(req))
        if got := strings.Contains(reply.Stderr, row.reported); got != reported {
          t.Fatalf("%s: reports %q = %t, want %t\n%s", step, row.reported, got, reported, reply.Stderr)
        }
        if warm != nil && state.program != warm {
          t.Fatalf("%s: the Program was loaded again", step)
        }
        warm = state.program
      }
      move := func(target string) serveCheckRequest {
        t.Helper()
        if err := os.Remove(link); err != nil {
          t.Fatal(err)
        }
        linkWorkspaceDirectory(t, link, at(target))
        return serveCheckRequest{Changed: []string{link}, External: []string{link}, Complete: true}
      }

      check("the first check", serveCheckRequest{Complete: true}, row.atFirst)
      misses := state.fileCache.misses.Load()
      check("the second target", move(row.second), !row.atFirst)
      if again := state.fileCache.misses.Load() - misses; again != row.again {
        t.Fatalf("a moved link decided %d files of the project again, want %d", again, row.again)
      }
      check("the first target again", move(row.first), row.atFirst)

      index, links := state.program.physicalPaths, state.fileCache.links
      before, engine := index.work, state.engine
      hits := func() (whole int64) {
        for _, sibling := range state.siblings {
          whole += sibling.wholeHits.Load()
        }
        return whole
      }
      whole := hits()
      writeFile(t, at("app/src/main.ts"), "export const main = 2;\n")
      check("an ordinary edit", serveCheckRequest{Changed: []string{at("app/src/main.ts")}, Complete: true}, row.atFirst)
      before.files++
      if index != state.program.physicalPaths || index.work != before {
        t.Fatalf("an edit took the path questions %+v, want %+v", state.program.physicalPaths.work, before)
      }
      if links == nil || state.fileCache.links != links || state.engine != engine {
        t.Fatal("an edit replaced what the kept answers are compared with")
      }
      if got := hits() - whole; got != int64(len(state.siblings)) {
        t.Fatalf("%d of %d untouched packages kept their whole result", got, len(state.siblings))
      }
    })
  }
}
