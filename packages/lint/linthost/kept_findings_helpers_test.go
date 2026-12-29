package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "testing"
)

// keptFindingsConsumer is the workspace package that has the linted project
// checked beside its own files.
type keptFindingsConsumer struct {
  // options holds the members of its `compilerOptions`.
  options string
  // main is the text of its `src/main.ts`, which imports the files to lint.
  main string
}

// keptFindingsCheck checks the project again after the named files changed. It
// answers the report and the number of files whose observed rules ran, or in a
// one-shot check the number of files with any run.
type keptFindingsCheck func(t *testing.T, changed ...string) (string, int)

// keptFindingsHosts returns, by name, every host that keeps findings between two
// checks. Each takes the folder that holds `project`, whose files are in place.
func keptFindingsHosts(consumer keptFindingsConsumer) map[string]func(t *testing.T, root string) keptFindingsCheck {
  return map[string]func(t *testing.T, root string) keptFindingsCheck{
    "resident project": func(t *testing.T, root string) keptFindingsCheck {
      opts, err := parseFixtureFlags("check-serve", []string{"--cwd", filepath.Join(root, "project"), "--plugins-json", lintManifest(t)}, nil, nil)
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
    "resident workspace package": func(t *testing.T, root string) keptFindingsCheck {
      directory := filepath.Join(root, "consumer")
      writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [consumer, project]\n")
      writeFile(t, filepath.Join(directory, "package.json"), `{"name":"consumer","devDependencies":{"@ttsc/lint":"*"}}`)
      writeFile(t, filepath.Join(directory, "lint.config.json"), `{"rules":{"no-var":"error"}}`)
      writeFile(t, filepath.Join(directory, "tsconfig.json"), `{"compilerOptions":{`+consumer.options+`},"include":["src"]}`)
      writeFile(t, filepath.Join(directory, "src", "main.ts"), consumer.main)
      opts, err := parseFixtureFlags("check-serve", []string{"--cwd", directory, "--plugins-json", lintManifest(t), "--workspace-projects"}, nil, nil)
      if err != nil {
        t.Fatal(err)
      }
      state := workspaceCheckState()
      t.Cleanup(state.close)
      runs := func() int64 {
        if sibling := state.siblings[filepath.Join(root, "project", "tsconfig.json")]; sibling != nil {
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
    "one-shot checks": func(t *testing.T, root string) keptFindingsCheck {
      kept := t.TempDir()
      return func(t *testing.T, _ ...string) (string, int) {
        observations := filepath.Join(t.TempDir(), "observations.json")
        var stdout, stderr bytes.Buffer
        fixtureProcess.checkProject([]string{
          "--cwd=" + filepath.Join(root, "project"),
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
  }
}
