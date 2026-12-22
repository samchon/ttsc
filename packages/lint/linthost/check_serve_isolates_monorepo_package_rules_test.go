//go:build !js || !wasm

package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeIsolatesMonorepoPackageRules verifies that sibling packages in
// a monorepo each apply their own lint.config.json, package.json, and
// tsconfig.json under resident check-serve, without cross-package rule/cache
// leakage, and that creating a nearer or ambiguous package config invalidates
// the resident rule cache.
//
//  1. Create a workspace with a root lint.config.json and three packages:
//     alpha (no-var), beta (no-debugger), and gamma (inherits root no-console).
//  2. Run resident check-serve for each package and assert each reports only
//     its own rules while keeping rule/engine caches isolated.
//  3. Create a nearer packages/gamma/lint.config.json (no-var) and assert
//     gamma invalidates its cached root rules while alpha and beta remain
//     cached and unaffected.
//  4. Create an ambiguous packages/gamma/lint.config.ts alongside the JSON
//     config and assert gamma surfaces the ambiguity error instead of reusing
//     its cached resolver.
//
// @evidence contracts/testing.md#behavioral-verification Exercises independent residentCheckState sessions over a multi-package workspace and asserts per-package diagnostics, workspace delegation, rule/engine load counts, nearer-config invalidation, and ambiguity rejection.
// @evidence contracts/testing.md#independent-expectations Each package authors distinct rule violations (var, debugger, console.log) and distinct lint configs; expected diagnostics and load counts follow directly from those authored files.
// @evidence contracts/testing.md#distinguishing-cases Contrasts two packages with distinct local configs, a third package initially inheriting a parent root config, creation of a nearer package config, creation of an ambiguous sibling config, and editing one package's config without perturbing siblings.
// @evidence contracts/testing.md#execution-ownership Invokes residentCheckState in process over a temporary multi-package workspace with real compiler programs and config discovery.
func TestCheckServeIsolatesMonorepoPackageRules(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n")
  writeFile(t, filepath.Join(root, "package.json"), `{"name":"monorepo-root","private":true}`+"\n")
  seedLintRules(t, root, map[string]string{"no-console": "error"})

  alpha := filepath.Join(root, "packages", "alpha")
  beta := filepath.Join(root, "packages", "beta")
  gamma := filepath.Join(root, "packages", "gamma")

  writeFile(t, filepath.Join(alpha, "package.json"), `{"name":"alpha"}`+"\n")
  writeFile(t, filepath.Join(alpha, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"strict":true,"noEmit":true},"files":["src/index.ts"]}`+"\n")
  writeFile(t, filepath.Join(alpha, "src", "index.ts"), "export { betaVal } from \"../../beta/src/index\";\nexport var alphaVal = 1;\nconsole.log(alphaVal);\n")
  seedLintRules(t, alpha, map[string]string{"no-var": "error"})

  writeFile(t, filepath.Join(beta, "package.json"), `{"name":"beta"}`+"\n")
  writeFile(t, filepath.Join(beta, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"strict":true,"noEmit":true},"files":["src/index.ts"]}`+"\n")
  writeFile(t, filepath.Join(beta, "src", "index.ts"), "debugger;\nexport var betaVal = 2;\nconsole.log(betaVal);\n")
  seedLintRules(t, beta, map[string]string{"no-debugger": "error"})

  writeFile(t, filepath.Join(gamma, "package.json"), `{"name":"gamma"}`+"\n")
  writeFile(t, filepath.Join(gamma, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"strict":true,"noEmit":true},"files":["src/index.ts"]}`+"\n")
  writeFile(t, filepath.Join(gamma, "src", "index.ts"), "export var gammaVal = 3;\nconsole.log(gammaVal);\n")

  makeOpts := func(pkgDir string, extra ...string) *subcommandOpts {
    args := append([]string{"--cwd", pkgDir, "--plugins-json", lintManifest(t)}, extra...)
    opts, err := parseSubcommandFlagsWithIO("check-serve", args, nil, nil)
    if err != nil {
      t.Fatal(err)
    }
    opts.noEmit = true
    return opts
  }

  alphaOpts := makeOpts(alpha, "--workspace-projects")
  betaOpts := makeOpts(beta, "--workspace-projects")
  gammaOpts := makeOpts(gamma, "--workspace-projects")

  alphaState := workspaceCheckState()
  defer alphaState.close()
  betaState := workspaceCheckState()
  defer betaState.close()
  gammaState := workspaceCheckState()
  defer gammaState.close()

  // Alpha applies ONLY alpha's no-var (not root no-console or beta no-debugger,
  // because beta does not enable @ttsc/lint) and does not delegate beta.
  alphaRes := alphaState.run(alphaOpts, false)
  if alphaRes.Status != 2 ||
    strings.Count(alphaRes.Stderr, "[no-var]") != 1 ||
    strings.Contains(alphaRes.Stderr, "[no-console]") ||
    strings.Contains(alphaRes.Stderr, "[no-debugger]") ||
    len(alphaRes.WorkspaceConfigs) != 0 {
    t.Fatalf("alpha check must apply only alpha rules without delegating beta: %#v", alphaRes)
  }

  // Beta applies ONLY beta's no-debugger (not alpha's no-var or root's no-console).
  betaRes := betaState.run(betaOpts, false)
  if betaRes.Status != 2 ||
    strings.Count(betaRes.Stderr, "[no-debugger]") != 1 ||
    strings.Contains(betaRes.Stderr, "[no-var]") ||
    strings.Contains(betaRes.Stderr, "[no-console]") {
    t.Fatalf("beta check must apply only beta rules: %#v", betaRes)
  }

  // Gamma initially has no local lint.config.* so it inherits root's no-console.
  gammaFirst := gammaState.run(gammaOpts, false)
  if gammaFirst.Status != 2 ||
    strings.Count(gammaFirst.Stderr, "[no-console]") != 1 ||
    strings.Contains(gammaFirst.Stderr, "[no-var]") {
    t.Fatalf("gamma first check must inherit root no-console: %#v", gammaFirst)
  }
  gammaRepeat := gammaState.run(gammaOpts, gammaState.apply(serveCheckRequest{}))
  if gammaRepeat.Status != 2 || gammaState.rules.loads != 1 || gammaState.engineBuilds != 1 {
    t.Fatalf("gamma repeat must reuse cached root rules/engine: loads=%d engines=%d", gammaState.rules.loads, gammaState.engineBuilds)
  }

  // Creating a nearer packages/gamma/lint.config.json must invalidate gamma's
  // cached root config immediately, switching gamma from no-console to no-var.
  seedLintRules(t, gamma, map[string]string{"no-var": "error"})
  gammaNearer := gammaState.run(gammaOpts, gammaState.apply(serveCheckRequest{}))
  if gammaNearer.Status != 2 ||
    strings.Count(gammaNearer.Stderr, "[no-var]") != 1 ||
    strings.Contains(gammaNearer.Stderr, "[no-console]") ||
    gammaState.rules.loads != 2 ||
    gammaState.engineBuilds != 2 {
    t.Fatalf("gamma must pick up newly created nearer lint.config.json: loads=%d engines=%d res=%#v",
      gammaState.rules.loads, gammaState.engineBuilds, gammaNearer)
  }

  // Alpha and beta must remain completely unaffected and keep their warm caches.
  alphaSecond := alphaState.run(alphaOpts, alphaState.apply(serveCheckRequest{}))
  betaSecond := betaState.run(betaOpts, betaState.apply(serveCheckRequest{}))
  if alphaState.rules.loads != 1 || alphaState.engineBuilds != 1 || strings.Count(alphaSecond.Stderr, "[no-var]") != 1 {
    t.Fatalf("alpha must stay isolated and cached: loads=%d engines=%d res=%#v", alphaState.rules.loads, alphaState.engineBuilds, alphaSecond)
  }
  if betaState.rules.loads != 1 || betaState.engineBuilds != 1 || strings.Count(betaSecond.Stderr, "[no-debugger]") != 1 {
    t.Fatalf("beta must stay isolated and cached: loads=%d engines=%d res=%#v", betaState.rules.loads, betaState.engineBuilds, betaSecond)
  }

  // Adding a second config file in packages/gamma must invalidate the resident
  // rule cache and report the ambiguity error instead of reusing the JSON memo.
  ambiguous := filepath.Join(gamma, "lint.config.ts")
  writeFile(t, ambiguous, "export default { rules: { \"no-debugger\": \"error\" } };\n")
  gammaAmbiguous := gammaState.run(gammaOpts, gammaState.apply(serveCheckRequest{}))
  if gammaAmbiguous.Status != 2 || !strings.Contains(gammaAmbiguous.Stderr, "multiple lint config files found") {
    t.Fatalf("ambiguous sibling config must invalidate cache and error: %#v", gammaAmbiguous)
  }
  if err := os.Remove(ambiguous); err != nil {
    t.Fatal(err)
  }

  // Editing alpha's lint.config.json reloads only alpha, leaving beta cached.
  seedLintRules(t, alpha, map[string]string{"no-console": "error"})
  alphaUpdated := alphaState.run(alphaOpts, alphaState.apply(serveCheckRequest{}))
  if alphaUpdated.Status != 2 ||
    strings.Count(alphaUpdated.Stderr, "[no-console]") != 1 ||
    strings.Contains(alphaUpdated.Stderr, "[no-var]") ||
    alphaState.rules.loads != 2 ||
    alphaState.engineBuilds != 2 {
    t.Fatalf("alpha edit must reload alpha rules and clear AST cache: loads=%d engines=%d res=%#v",
      alphaState.rules.loads, alphaState.engineBuilds, alphaUpdated)
  }
  betaThird := betaState.run(betaOpts, betaState.apply(serveCheckRequest{}))
  if betaState.rules.loads != 1 || betaState.engineBuilds != 1 || strings.Count(betaThird.Stderr, "[no-debugger]") != 1 {
    t.Fatalf("beta must remain cached after alpha config edit: loads=%d engines=%d res=%#v",
      betaState.rules.loads, betaState.engineBuilds, betaThird)
  }
}
