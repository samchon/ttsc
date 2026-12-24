package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "runtime"
  "testing"
)

// TestCheckServeAcceptsNewProjectsAfterTheStartDirectoryIsRemoved verifies
// that new project arguments do not depend on the first project's lifetime.
//
//  1. Serve two projects while the first project's directory exists.
//  2. Release and remove the first project while the host serves the second.
//  3. Check a new project by absolute and relative paths and reuse the second.
//     On Windows, also resolve a path relative to the startup drive.
//  4. On POSIX, release a project, retarget its directory, and check it again.
//
// @evidence contracts/testing.md#behavioral-verification Drives real lint requests through the shared protocol owner after removing its startup directory.
// @evidence contracts/testing.md#independent-expectations Valid sources and empty rule sets imply status zero, and an unchanged project retains its first Program.
// @evidence contracts/testing.md#distinguishing-cases Absolute and relative first requests load new state while an existing project reuses its Program.
// @evidence contracts/testing.md#execution-ownership The test owns its files and restores process cwd through testing.T.
func TestCheckServeAcceptsNewProjectsAfterTheStartDirectoryIsRemoved(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  root := t.TempDir()
  alpha, beta, gamma := filepath.Join(root, "alpha"), filepath.Join(root, "beta"), filepath.Join(root, "gamma")
  for _, dir := range []string{alpha, beta, gamma} {
    writeFile(t, filepath.Join(dir, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"types":[]},"files":["main.ts"]}`)
    writeFile(t, filepath.Join(dir, "main.ts"), "export const value = 1;\n")
    seedLintRules(t, dir, map[string]string{})
  }
  t.Chdir(alpha)
  argv := func(dir string) []string { return []string{"--cwd", dir, "--plugins-json", lintManifest(t)} }
  base, err := parseSubcommandFlagsWithIO("check-serve", argv(alpha), nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  projects := newCheckServeProjects(base, alpha)
  defer projects.close()
  request := func(req serveCheckRequest) serveCheckResponse {
    t.Helper()
    line, err := json.Marshal(req)
    if err != nil {
      t.Fatal(err)
    }
    var out bytes.Buffer
    if err := projects.handle(string(line), json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    var reply serveCheckResponse
    if err := json.Unmarshal(out.Bytes(), &reply); err != nil || reply.Status != 0 {
      t.Fatalf("check %v: %v %s", req.Project, err, out.String())
    }
    return reply
  }
  request(serveCheckRequest{Project: argv(alpha)})
  request(serveCheckRequest{Project: argv(beta)})
  request(serveCheckRequest{Project: argv(alpha), Release: true})
  if err := os.RemoveAll(alpha); err != nil {
    t.Fatal(err)
  }
  request(serveCheckRequest{Project: argv(gamma)})
  request(serveCheckRequest{Project: argv(filepath.Join("..", "gamma"))})
  if volume := filepath.VolumeName(alpha); len(volume) == 2 && volume[1] == ':' {
    request(serveCheckRequest{Project: argv(volume + filepath.Join("..", "gamma"))})
  }
  if reply := request(serveCheckRequest{Project: argv(beta)}); !reply.Telemetry.Reused || reply.Telemetry.ProgramLoads != 1 {
    t.Fatalf("beta should keep its Program: %#v", reply.Telemetry)
  }

  if runtime.GOOS != "windows" {
    alias := filepath.Join(root, "alias")
    if err := os.Symlink(gamma, alias); err != nil {
      t.Fatal(err)
    }
    request(serveCheckRequest{Project: argv(alias)})
    request(serveCheckRequest{Project: argv(alias), Release: true})
    if err := os.Remove(alias); err != nil {
      t.Fatal(err)
    }
    if err := os.Symlink(beta, alias); err != nil {
      t.Fatal(err)
    }
    request(serveCheckRequest{Project: argv(alias)})
    working, err := os.Stat(".")
    if err != nil {
      t.Fatal(err)
    }
    expected, err := os.Stat(beta)
    if err != nil {
      t.Fatal(err)
    }
    if !os.SameFile(working, expected) {
      t.Fatal("the renewed lease ran in the old directory target")
    }
  }
}
