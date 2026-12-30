//go:build !js || !wasm

package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeForgetsTheProgramOfALostReport verifies that a check-serve
// process which cannot enter a project answers its next request from the disk.
//
// The launcher takes a change out of its queue when it sends it. A request that
// failed before the Program took the change left the old Program behind, and
// the next request, which names every change since, was answered from it.
//
//  1. Check a project, then another one, which moves the working directory of
//     the process out of the first.
//  2. Move the first project away, edit a source there, and send an
//     invalidation, a batch that names the source, or a question. Require the
//     failure to enter.
//  3. Move the project back, edit another source and send a complete batch that
//     names this one alone.
//  4. After a lost report, require a new Program and the diagnostics of both
//     edits, as a cold check gives them. After a failed question, which reports
//     nothing, require the Program that was there.
//
// @evidence contracts/testing.md#behavioral-verification The real request handler answers over projects on disk; its replies, its count of loads and a cold check of the same tree are compared.
// @evidence contracts/testing.md#independent-expectations Each authored var declaration owes one no-var finding, and the cold check reads the tree without any request.
// @evidence contracts/testing.md#distinguishing-cases An invalidation and an ordinary batch each lose a change, and a question loses none, so a host that always reloads fails as well as one that never does.
// @evidence contracts/testing.md#execution-ownership The Go test owns its temporary projects, restores the working directory through t.Chdir and closes every project.
func TestCheckServeForgetsTheProgramOfALostReport(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  for _, c := range []struct {
    name string
    lost func(main string) serveCheckRequest
    // edited says that the source changes while the project is away.
    edited bool
    loads  int
  }{
    {"invalidation", func(string) serveCheckRequest { return serveCheckRequest{Invalidate: true} }, true, 2},
    {"batch", func(main string) serveCheckRequest {
      return serveCheckRequest{Changed: []string{main}, Complete: true}
    }, true, 2},
    {"lookups", func(string) serveCheckRequest { return serveCheckRequest{Lookups: true} }, false, 1},
    {"candidates", func(main string) serveCheckRequest {
      return serveCheckRequest{Candidates: []string{main}}
    }, false, 1},
  } {
    t.Run(c.name, func(t *testing.T) {
      root := t.TempDir()
      t.Chdir(root)
      alpha, beta, away := filepath.Join(root, "alpha"), filepath.Join(root, "beta"), filepath.Join(root, "away")
      for _, directory := range []string{alpha, beta} {
        writeFile(t, filepath.Join(directory, "tsconfig.json"), `{"compilerOptions":{"strict":true,"noEmit":true,"skipDefaultLibCheck":true,"lib":["ES2022"]},"files":["src/main.ts","src/other.ts"]}`+"\n")
        writeFile(t, filepath.Join(directory, "src", "main.ts"), "export const main = 1;\n")
        writeFile(t, filepath.Join(directory, "src", "other.ts"), "export const other = 1;\n")
        seedLintRules(t, directory, map[string]string{"no-var": "error"})
      }
      argv := func(directory string) []string {
        return []string{"--cwd", directory, "--plugins-json", lintManifest(t)}
      }
      base, err := parseFixtureFlags("check-serve", argv(alpha), nil, nil)
      if err != nil {
        t.Fatal(err)
      }
      base.noEmit = true
      projects := newCheckServeProjects(base, root)
      defer projects.close()
      send := func(directory string, req serveCheckRequest) serveCheckResponse {
        t.Helper()
        req.Project = argv(directory)
        line, err := json.Marshal(req)
        if err != nil {
          t.Fatal(err)
        }
        var out bytes.Buffer
        if err := projects.handle(string(line), json.NewEncoder(&out)); err != nil {
          t.Fatal(err)
        }
        var reply serveCheckResponse
        if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
          t.Fatal(err)
        }
        return reply
      }
      move := func(from, to string) {
        t.Helper()
        if err := os.Rename(from, to); err != nil {
          t.Fatal(err)
        }
      }

      for _, directory := range []string{alpha, beta} {
        if reply := send(directory, serveCheckRequest{}); reply.Status != 0 || reply.Telemetry.ProgramLoads != 1 {
          t.Fatalf("the first check of %s: %#v", directory, reply)
        }
      }

      move(alpha, away)
      if c.edited {
        writeFile(t, filepath.Join(away, "src", "main.ts"), "export var main = 1;\n")
      }
      main, other := filepath.Join(alpha, "src", "main.ts"), filepath.Join(alpha, "src", "other.ts")
      if reply := send(alpha, c.lost(main)); reply.Status != 2 || !strings.Contains(reply.Stderr, "check-serve: cwd: ") {
        t.Fatalf("a request for a project that is away: %#v", reply)
      }
      move(away, alpha)

      writeFile(t, other, "export var other = 2;\n")
      reply := send(alpha, serveCheckRequest{Changed: []string{other}, Complete: true})
      var out, errOut bytes.Buffer
      code := checkFixture(argv(alpha), &out, &errOut)
      if reply.Status != code || reply.Stdout != out.String() || reply.Stderr != errOut.String() {
        t.Errorf("the check after a lost report differs from a cold one\nresident=%#v\ncold=(%d,%q,%q)", reply, code, out.String(), errOut.String())
      }
      if strings.Contains(reply.Stderr, "main.ts") != c.edited || !strings.Contains(reply.Stderr, "other.ts") {
        t.Errorf("the findings after a lost report: %q", reply.Stderr)
      }
      if reply.Telemetry.ProgramLoads != c.loads {
        t.Errorf("the project loaded %d Programs, want %d", reply.Telemetry.ProgramLoads, c.loads)
      }
    })
  }
}
