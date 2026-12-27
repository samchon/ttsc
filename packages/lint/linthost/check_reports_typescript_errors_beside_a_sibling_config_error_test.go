//go:build !js || !wasm

package linthost

import (
  "bytes"
  "crypto/sha256"
  "fmt"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestCheckReportsTypeScriptErrorsBesideASiblingConfigError verifies a broken
// lint configuration of an imported package does not discard the finished
// TypeScript report of the checked project (#2136).
//
// The host once dropped that report, so the launcher ran a second complete
// type check only to print the same errors.
//
//  1. Check a project with a type error, then break a sibling's configuration
//     and change a declaration the project's lint findings depend on.
//  2. Require the type error and the configuration error once each, with the
//     acknowledgement that replaces the recovery check, from the resident and
//     the one-shot check.
//  3. Extend an external base. Keep its watch through a missing file,
//     broken JSON and invalid rule options, then repair only the base (#3464).
//  4. Remove the extension and require a cold check's reply.
//
// @evidence contracts/testing.md#behavioral-verification Resident cycles and one-shot checks run over a real temporary workspace with a configuration that does not parse.
// @evidence contracts/testing.md#independent-expectations The authored type error and broken file determine both messages. SHA-256 over each base's bytes determines its watch value. A cold check supplies the repaired reply.
// @evidence contracts/testing.md#distinguishing-cases The failure after the TypeScript report contrasts with TestCheckServeReportsProgramFilesAndCompleteDiagnostics, whose failure precedes it. The edit during the failed cycle would expose a finding kept from before it.
// @evidence contracts/testing.md#execution-ownership Runs in-process over temporary files and starts no daemon or binary.
func TestCheckReportsTypeScriptErrorsBesideASiblingConfigError(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  const token = "authored-completion-token"
  t.Setenv("TTSC_DIAGNOSTICS_COMPLETION_TOKEN", token)
  root := realProjectPath(t.TempDir())
  app, api := filepath.Join(root, "app"), filepath.Join(root, "packages", "api")
  source, config := filepath.Join(api, "src", "index.ts"), filepath.Join(api, "lint.config.json")
  writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, packages/*]\n")
  writeFile(t, filepath.Join(root, "package.json"), `{"name":"workspace-root","private":true}`)
  for name, directory := range map[string]string{"app": app, "api": api} {
    writeFile(t, filepath.Join(directory, "package.json"), `{"name":"`+name+`","type":"module","devDependencies":{"@ttsc/lint":"workspace:*"}}`)
  }
  writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext","noEmit":true,"types":[]},"files":["src/main.ts"]}`)
  writeFile(t, filepath.Join(app, "src", "main.ts"), "import { value } from \"../../packages/api/src/index.js\";\nexport const broken: string = 1;\nexport const run = async () => { await value; };\n")
  seedLintRules(t, app, map[string]string{"typescript/await-thenable": "error"})
  writeFile(t, filepath.Join(api, "tsconfig.json"), `{"files":["src/index.ts"]}`)
  writeFile(t, source, "export const value: Promise<number> = Promise.resolve(1);\n")
  seedLintRules(t, api, map[string]string{"no-var": "error"})

  args := []string{"--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects"}
  opts, err := parseFixtureFlags("check-serve", args, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  opts.noEmit = true
  state := workspaceCheckState()
  defer state.close()
  cold := func() (int, string) {
    var out, errOut bytes.Buffer
    code := fixtureProcess.checkProject(append(slices.Clone(args), "--check-observations-json", filepath.Join(t.TempDir(), "observations.json")), &out, &errOut, suppliedPackages(), nil)
    return code, errOut.String()
  }
  expect := func(label string, status int, text string, reported bool, awaits int, failed bool) {
    t.Helper()
    failures := strings.Count(text, "parse config file")
    if status != 2 || !reported || strings.Count(text, "TS2322") != 1 || strings.Count(text, "[typescript/await-thenable]") != awaits || (failures == 1) != failed || failures > 1 {
      t.Fatalf("%s: status=%d reported=%v:\n%s", label, status, reported, text)
    }
  }

  first := state.run(opts, false)
  expect("first", first.Status, first.Stderr, first.TypeScriptDiagnosticsReported, 0, false)

  writeFile(t, config, "{ not json")
  writeFile(t, source, "export const value: number = 1;\n")
  broken := state.run(opts, state.apply(serveCheckRequest{Changed: []string{config, source}}))
  expect("broken", broken.Status, broken.Stderr, broken.TypeScriptDiagnosticsReported, 0, true)
  code, text := cold()
  expect("broken one-shot", code, text, strings.Contains(text, token), 0, true)

  base := filepath.Join(root, "external", "base.json")
  writeFile(t, config, `{"extends":"../../external/base.json"}`)
  missing := state.run(opts, state.apply(serveCheckRequest{Changed: []string{config}}))
  if !strings.Contains(missing.Stderr, "read config file") || workspaceInputObservation(missing.WorkspaceInputs, base) != "missing" {
    t.Fatalf("missing sibling repair input for %s: %v, %s", base, missing.WorkspaceInputs, missing.Stderr)
  }
  for _, row := range []struct{ body, diagnostic string }{
    {"{", "parse config file"},
    {`{"rules":{"no-restricted-imports":["error",{"patterns":[{"regex":"["}]}]}}`, "invalid options for rule"},
    {`{"rules":{"no-var":"error"}}`, ""},
  } {
    writeFile(t, base, row.body)
    reply := state.run(opts, state.apply(serveCheckRequest{Changed: []string{base}}))
    digest := fmt.Sprintf("sha256:%x", sha256.Sum256([]byte(row.body)))
    if got := workspaceInputObservation(reply.WorkspaceInputs, base); got != digest {
      t.Fatalf("base %s: watch = %q, want %q", row.body, got, digest)
    }
    if row.diagnostic == "" {
      expect("repaired base", reply.Status, reply.Stderr, reply.TypeScriptDiagnosticsReported, 1, false)
    } else if reply.Status != 2 || !reply.TypeScriptDiagnosticsReported || strings.Count(reply.Stderr, row.diagnostic) != 1 {
      t.Fatalf("base %s: %s", row.body, reply.Stderr)
    }
  }

  seedLintRules(t, api, map[string]string{"no-var": "error"})
  repaired := state.run(opts, state.apply(serveCheckRequest{Changed: []string{config}}))
  if got := workspaceInputObservation(repaired.WorkspaceInputs, base); got != "" {
    t.Errorf("watch retained removed base %s: %s", base, got)
  }
  expect("repaired", repaired.Status, repaired.Stderr, repaired.TypeScriptDiagnosticsReported, 1, false)
  code, text = cold()
  expect("repaired one-shot", code, text, strings.Contains(text, token), 1, false)
}
