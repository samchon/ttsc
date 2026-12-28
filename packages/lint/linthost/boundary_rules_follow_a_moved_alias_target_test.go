package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestBoundaryRulesFollowAMovedAliasTarget verifies that a boundary finding
// lasts as long as the Program resolves the alias to the same file, in every
// host that keeps findings.
//
// An alias target can lie outside the Program, and the rule asks for no type.
// The file that imports it then stays the same source with the same types, so
// only the kept resolution tells that its finding is old.
//
//  1. Check files that import through an alias with two places for a target.
//  2. Create the target in the second place, shadow it in the first, and delete
//     both. Require the new finding and a run of the importer alone.
//  3. Create a file nobody imports, and check without a change. Require no run.
//
// @evidence contracts/testing.md#behavioral-verification Real cycles of a resident project, of a resident workspace package and of one-shot checks over kept state print their reports, and the files whose rules ran are counted.
// @evidence contracts/testing.md#independent-expectations The order of the places in `paths` and the files on disk decide the element of each import.
// @evidence contracts/testing.md#distinguishing-cases The moved alias stands beside one whose target stays, a relative import and a file without importers.
// @evidence contracts/testing.md#execution-ownership The cycles run in process over a temporary project, and each counter belongs to the state under test.
func TestBoundaryRulesFollowAMovedAliasTarget(t *testing.T) {
  runBesideOthers(t)
  const compiler = `"skipDefaultLibCheck":true,"lib":["ES5"],"types":[],"noEmit":true,"target":"ES2022","module":"ESNext","moduleResolution":"Bundler"`
  const rules = `{"rules":{"boundaries/element-types":["error",{"default":"disallow","elements":[
    {"type":"app","pattern":"src/app/**"},
    {"type":"first","pattern":"src/first/**"},
    {"type":"second","pattern":"src/second/**"}
  ]}]}}`
  // A driver returns a check of project that names the changed file. It answers
  // the report and the number of files whose rules ran.
  type check func(t *testing.T, changed ...string) (string, int)
  for name, driver := range map[string]func(t *testing.T, root, project string) check{
    "resident project": func(t *testing.T, _, project string) check {
      opts, err := parseFixtureFlags("check-serve", []string{"--cwd", project, "--plugins-json", lintManifest(t)}, nil, nil)
      if err != nil {
        t.Fatal(err)
      }
      state := &residentCheckState{}
      t.Cleanup(state.close)
      return func(t *testing.T, changed ...string) (string, int) {
        before := state.fileCache.observedRuns.Load()
        reply := state.run(opts, state.apply(serveCheckRequest{Changed: changed, Complete: true}))
        return reply.Stderr, int(state.fileCache.observedRuns.Load() - before)
      }
    },
    "resident workspace package": func(t *testing.T, root, project string) check {
      consumer := filepath.Join(root, "consumer")
      writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [consumer, project]\n")
      writeFile(t, filepath.Join(consumer, "package.json"), `{"name":"consumer","devDependencies":{"@ttsc/lint":"*"}}`)
      writeFile(t, filepath.Join(consumer, "lint.config.json"), `{"rules":{"no-var":"error"}}`)
      writeFile(t, filepath.Join(consumer, "tsconfig.json"), `{"compilerOptions":{`+compiler+`,"paths":{"lib/*":["../project/src/first/*","../project/src/second/*"]}},"include":["src"]}`)
      writeFile(t, filepath.Join(consumer, "src", "main.ts"), "import \"../../project/src/app/moving\";\nimport \"../../project/src/app/staying\";\nimport \"../../project/src/app/relative\";\n")
      opts, err := parseFixtureFlags("check-serve", []string{"--cwd", consumer, "--plugins-json", lintManifest(t), "--workspace-projects"}, nil, nil)
      if err != nil {
        t.Fatal(err)
      }
      state := workspaceCheckState()
      t.Cleanup(state.close)
      runs := func() int64 {
        if sibling := state.siblings[filepath.Join(project, "tsconfig.json")]; sibling != nil {
          return sibling.fileCache.observedRuns.Load()
        }
        return 0
      }
      return func(t *testing.T, changed ...string) (string, int) {
        before := runs()
        reply := state.run(opts, state.apply(serveCheckRequest{Changed: changed, Complete: true}))
        return reply.Stderr, int(runs() - before)
      }
    },
    "one-shot checks": func(t *testing.T, _, project string) check {
      kept := t.TempDir()
      return func(t *testing.T, _ ...string) (string, int) {
        observations := filepath.Join(t.TempDir(), "observations.json")
        var stdout, stderr bytes.Buffer
        fixtureProcess.checkProject([]string{
          "--cwd=" + project,
          "--tsconfig=tsconfig.json",
          "--plugins-json=" + lintManifest(t),
          "--check-observations-json=" + observations,
          "--check-incremental-dir=" + kept,
        }, &stdout, &stderr, suppliedPackages(), nil)
        raw, err := os.ReadFile(observations)
        if err != nil {
          t.Fatalf("%v\n%s", err, stderr.String())
        }
        var observed struct {
          LintedFiles int `json:"lintedFiles"`
        }
        if err := json.Unmarshal(raw, &observed); err != nil {
          t.Fatal(err)
        }
        return stderr.String(), observed.LintedFiles
      }
    },
  } {
    t.Run(name, func(t *testing.T) {
      t.Parallel()
      root := realProjectPath(t.TempDir())
      project := filepath.Join(root, "project")
      path := func(name string) string { return filepath.Join(project, filepath.FromSlash(name)) }
      writeFile(t, path("package.json"), `{"name":"project","devDependencies":{"@ttsc/lint":"*"}}`)
      writeFile(t, path("tsconfig.json"), `{"compilerOptions":{`+compiler+`,"paths":{"lib/*":["./src/first/*","./src/second/*"]}},"include":["src/app"]}`)
      writeFile(t, path("lint.config.json"), rules)
      writeFile(t, path("src/app/moving.ts"), "// @ts-ignore\nimport \"lib/moving\";\nexport {};\n")
      writeFile(t, path("src/app/staying.ts"), "// @ts-ignore\nimport \"lib/staying\";\nexport {};\n")
      writeFile(t, path("src/app/relative.ts"), "import \"../shared/name\";\nexport {};\n")
      writeFile(t, path("src/shared/name.ts"), "export {};\n")
      writeFile(t, path("src/second/staying.js"), "export {};\n")
      if err := os.MkdirAll(path("src/first"), 0o755); err != nil {
        t.Fatal(err)
      }
      run := driver(t, root, project)
      create := func(name string) { writeFile(t, path(name), "export {};\n") }
      remove := func(name string) {
        if err := os.Remove(path(name)); err != nil {
          t.Fatal(err)
        }
      }
      for _, step := range []struct {
        name                string
        move                func(name string)
        file                string
        first, second, runs int
      }{
        {"no target", nil, "", 0, 1, -1},
        {"no change", nil, "", 0, 1, 0},
        {"a created target", create, "src/second/moving.js", 0, 2, 1},
        {"a shadowed target", create, "src/first/moving.js", 1, 1, 1},
        {"a file without importers", create, "src/first/lonely.js", 1, 1, 0},
        {"a target that is shadowed no more", remove, "src/first/moving.js", 0, 2, 1},
        {"a deleted target", remove, "src/second/moving.js", 0, 1, 1},
      } {
        var changed []string
        if step.move != nil {
          step.move(step.file)
          changed = []string{path(step.file)}
        }
        report, runs := run(t, changed...)
        first, second := strings.Count(report, `boundary element "first"`), strings.Count(report, `boundary element "second"`)
        if first != step.first || second != step.second || step.runs >= 0 && runs != step.runs {
          t.Fatalf("%s: %d imports of first, %d of second and %d files run, want %d, %d and %d\n%s",
            step.name, first, second, runs, step.first, step.second, step.runs, report)
        }
      }
    })
  }
}
