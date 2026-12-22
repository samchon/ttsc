//go:build !js || !wasm

package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeReportsWorkspaceDelegationPerRequest verifies check-serve
// decides sibling workspace ownership afresh on every request, keeping
// non-lint siblings off the consumer's rules without delegating separate
// Programs.
//
// Ownership reads workspace manifests and package boundaries that are not
// Program inputs, so a warm Program must not carry an earlier request's
// workspace observations, and each reply must name what ownership consulted.
//
//  1. Check a consumer that imports a sibling package source with its own
//     tsconfig, with and without --workspace-projects.
//  2. Remove and restore the sibling's tsconfig and package manifest.
//     Check each change on the warm Program.
//  3. Break the consumer's lint config and check once more.
//
// @evidence contracts/testing.md#behavioral-verification Real residentCheckState cycles keep the consumer's no-var rule off a workspace sibling without spawning separate Programs, reclaim the source when boundaries vanish, and report every consulted workspace input with its observation.
// @evidence contracts/testing.md#independent-expectations The test writes the manifest bytes and hashes them itself; the expected ownership transitions and observation kinds follow from the files it authored and deleted.
// @evidence contracts/testing.md#distinguishing-cases A session without the flag lints the sibling with the consumer's rule. The warm Program reclaims the sibling when it loses its config or package manifest, then restores sibling ownership when a YAML manifest appears. A request failing before any report carries no earlier workspace observations.
// @evidence contracts/testing.md#execution-ownership Drives residentCheckState in the Go test process against a temporary workspace; no daemon process or built binary is started.
func TestCheckServeReportsWorkspaceDelegationPerRequest(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  root := t.TempDir()
  manifest := "packages: [app, packages/*]\n"
  app := filepath.Join(root, "app")
  sibling := filepath.Join(root, "packages", "api")
  writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), manifest)
  writeFile(t, filepath.Join(root, "package.json"), `{"name":"workspace-root"}`)
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"files":["app/src/main.ts"]}`)
  writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"strict":true},"files":["src/main.ts"]}`)
  writeFile(t, filepath.Join(app, "src", "main.ts"), `export { value } from "../../packages/api/src/index";`)
  siblingManifest := filepath.Join(sibling, "package.json")
  writeFile(t, siblingManifest, `{"name":"api"}`)
  siblingConfig := filepath.Join(sibling, "tsconfig.json")
  writeFile(t, siblingConfig, `{"files":["src/index.ts"]}`)
  writeFile(t, filepath.Join(sibling, "src", "index.ts"), `export var value = 1;`)
  seedLintRules(t, app, map[string]string{"no-var": "error"})
  flags := func(extra ...string) *subcommandOpts {
    base, err := parseSubcommandFlagsWithIO(
      "check-serve",
      append([]string{"--cwd", app, "--plugins-json", lintManifest(t)}, extra...),
      nil,
      nil,
    )
    if err != nil {
      t.Fatal(err)
    }
    base.noEmit = true
    return base
  }

  plain := workspaceCheckState()
  defer plain.close()
  undelegated := plain.run(flags(), false)
  if undelegated.Status != 2 || !strings.Contains(undelegated.Stderr, "[no-var]") ||
    len(undelegated.WorkspaceConfigs) != 0 || undelegated.WorkspaceInputs != nil {
    t.Fatalf("without the flag the consumer must lint the sibling: %#v", undelegated)
  }

  base := flags("--workspace-projects")
  state := workspaceCheckState()
  defer state.close()
  delegated := state.run(base, false)
  if delegated.Status != 0 || strings.Contains(delegated.Stderr, "[no-var]") ||
    len(delegated.WorkspaceConfigs) != 0 || delegated.WorkspaceOwner != "" {
    t.Fatalf("check-serve must keep consumer no-var off sibling without delegating: %#v", delegated)
  }
  digest := sha256.Sum256([]byte(manifest))
  if observed := workspaceInputObservation(delegated.WorkspaceInputs, filepath.Join(root, "pnpm-workspace.yaml")); observed != "sha256:"+hex.EncodeToString(digest[:]) {
    t.Fatalf("manifest observation %q in %v", observed, delegated.WorkspaceInputs)
  }
  if observed := workspaceInputObservation(delegated.WorkspaceInputs, siblingConfig); !strings.HasPrefix(observed, "sha256:") {
    t.Fatalf("sibling config observation %q in %v", observed, delegated.WorkspaceInputs)
  }

  if err := os.Remove(siblingConfig); err != nil {
    t.Fatal(err)
  }
  reclaimed := state.run(base, state.apply(serveCheckRequest{}))
  if reclaimed.Status != 2 || !strings.Contains(reclaimed.Stderr, "[no-var]") ||
    len(reclaimed.WorkspaceConfigs) != 0 ||
    workspaceInputObservation(reclaimed.WorkspaceInputs, siblingConfig) != "missing" {
    t.Fatalf("a sibling without its own config must return to the consumer: %#v", reclaimed)
  }

  writeFile(t, siblingConfig, `{"files":["src/index.ts"]}`)
  if again := state.run(base, state.apply(serveCheckRequest{})); again.Status != 0 || len(again.WorkspaceConfigs) != 0 ||
    !strings.HasPrefix(workspaceInputObservation(again.WorkspaceInputs, siblingConfig), "sha256:") {
    t.Fatalf("restored sibling config must restore sibling ownership: %#v", again)
  }
  warmProgram := state.program
  if err := os.Remove(siblingManifest); err != nil {
    t.Fatal(err)
  }
  yamlManifest := filepath.Join(sibling, "package.yaml")
  withoutManifest := state.run(base, state.apply(serveCheckRequest{}))
  if withoutManifest.Status != 2 || !strings.Contains(withoutManifest.Stderr, "[no-var]") ||
    len(withoutManifest.WorkspaceConfigs) != 0 ||
    workspaceInputObservation(withoutManifest.WorkspaceInputs, yamlManifest) != "missing" {
    t.Fatalf("a missing package manifest must return lint ownership to the consumer: %#v", withoutManifest)
  }
  writeFile(t, yamlManifest, "name: api\n")
  withYAML := state.run(base, state.apply(serveCheckRequest{}))
  if withYAML.Status != 0 || len(withYAML.WorkspaceConfigs) != 0 ||
    !strings.HasPrefix(workspaceInputObservation(withYAML.WorkspaceInputs, yamlManifest), "sha256:") || state.program != warmProgram {
    t.Fatalf("creating a YAML manifest must restore sibling ownership on the warm Program: %#v", withYAML)
  }
  writeFile(t, filepath.Join(app, "lint.config.json"), "{ not json")
  broken := state.run(base, state.apply(serveCheckRequest{}))
  if broken.Status == 0 || broken.WorkspaceConfigs != nil || broken.WorkspaceOwner != "" || broken.WorkspaceInputs != nil {
    t.Fatalf("a request failing before its report must not repeat earlier delegation: %#v", broken)
  }
}

// workspaceInputObservation finds a path's observation; Windows can spell the
// temporary directory with a different drive-letter case or a short name.
func workspaceInputObservation(inputs map[string]string, want string) string {
  if physical, err := filepath.EvalSymlinks(filepath.Dir(want)); err == nil {
    want = filepath.Join(physical, filepath.Base(want))
  }
  for path, observation := range inputs {
    candidate := path
    if physical, err := filepath.EvalSymlinks(filepath.Dir(path)); err == nil {
      candidate = filepath.Join(physical, filepath.Base(path))
    }
    if strings.EqualFold(filepath.ToSlash(candidate), filepath.ToSlash(want)) {
      return observation
    }
  }
  return ""
}
