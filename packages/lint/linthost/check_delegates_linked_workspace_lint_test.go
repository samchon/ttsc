//go:build !js || !wasm

package linthost

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "testing"
)

// TestCheckDelegatesLinkedWorkspaceLint verifies which project owns an
// implicit TypeScript source when a native check enables workspace projects.
//
//  1. Create packages with distinct configs and one implementation import.
//  2. Check with a workspace manifest and a consumer-specific lint rule.
//  3. Assert sibling ownership (skipped without consumer no-var and without
//     spawning a separate Program) or the consumer's lint diagnostic.
//
// @evidence contracts/testing.md#behavioral-verification The real check isolates workspace siblings from consumer rules without delegating separate Programs when no missing contributor exists, or retains a no-var diagnostic under the consumer config. Its observations hash the workspace manifest and sibling configs it consulted.
// @evidence contracts/testing.md#independent-expectations Each case authors its workspace manifest, import, config and expectation independently of the check's resolution output.
// @evidence contracts/testing.md#distinguishing-cases Manifest variants, extglobs, explicit hidden names, escaped names, and injected packages establish sibling ownership on one Program. A linked external package keeps its logical workspace and alias witness. A declaration-only import does not start discovery or consult membership. A cycle to the caller's alternate-config package keeps the cycled-back source in the consumer scope.
// @evidence contracts/testing.md#execution-ownership Each subtest invokes RunCheckWithIO directly and reads its own observation file. The launcher and child checks are covered at the E2E boundary.
func TestCheckDelegatesLinkedWorkspaceLint(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  for _, test := range []struct {
    name, directory, manifest string
    alternate, delegate       bool
    packageManifest           string
  }{
    {"ordinary", "packages/api", "packages: [app, packages/*]\n", false, true, "package.json"},
    {"extglob", "packages/api", "packages: [app, 'packages/@(api|common)']\n", false, true, "package.json"},
    {"json5-package", "packages/api", "packages: [app, packages/*]\n", false, true, "package.json5"},
    {"yaml-package", "packages/api", "packages: [app, packages/*]\n", false, true, "package.yaml"},
    {"wildcard-hidden", "packages/.hidden", "packages: [app, packages/**]\n", false, false, "package.json"},
    {"explicit-hidden", "packages/.hidden", "packages: [app, '**/{.hidden,api}']\n", false, true, "package.json"},
    {"escaped-literal", "packages/api[local]", "packages: [app, 'packages/api\\[local\\]']\n", false, true, "package.json"},
    {"backslash-separator", "packages/api", "packages: [app, 'packages\\api']\n", false, false, "package.json"},
    {"external-store", "packages/api", "packages: [app, packages/*]\n", false, true, "package.json"},
    {"ignored-directory", "bower_components/api", "packages: [app, '**']\n", false, false, "package.json"},
    {"alternate-config", "packages/api", "packages: [packages/*]\n", true, false, "package.json"},
    {"malformed-manifest", "packages/api", "packages: [\n", false, false, "package.json"},
  } {
    t.Run(test.name, func(t *testing.T) {
      root := t.TempDir()
      app := filepath.Join(root, "app")
      sibling := filepath.Join(root, test.directory)
      siblingConfig := filepath.Join(sibling, "tsconfig.json")
      configName := "tsconfig.json"
      if test.alternate {
        app = sibling
        configName = "tsconfig.build.json"
      }
      appConfig := filepath.Join(app, configName)
      report := filepath.Join(root, "check.json")
      writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), test.manifest)
      writeFile(t, filepath.Join(root, "package.json"), `{"name":"workspace-root"}`)
      writeFile(t, filepath.Join(root, "tsconfig.json"), `{"files":["app/src/main.ts"]}`)
      writeFile(t, appConfig, `{"compilerOptions":{"skipDefaultLibCheck":true,"strict":true},"files":["src/main.ts"]}`)
      authored := filepath.Join(sibling, "src", "index.ts")
      writeFile(t, authored, `export var value = 1;`)
      selected := authored
      if test.name == "external-store" {
        injected := "virtual-store/copy/node_modules/api"
        selected = filepath.Join(root, injected, "src", "index.ts")
        if err := os.MkdirAll(filepath.Dir(selected), 0755); err != nil {
          t.Fatal(err)
        }
        if err := os.Link(authored, selected); err != nil {
          t.Fatal(err)
        }
        writeFile(t, filepath.Join(root, "node_modules", ".modules.yaml"),
          "layoutVersion: 5\nvirtualStoreDir: ../virtual-store\ninjectedDeps:\n  packages/api: ["+injected+"]\n")
      }
      source, err := filepath.Rel(filepath.Join(app, "src"), strings.TrimSuffix(selected, ".ts"))
      if err != nil {
        t.Fatal(err)
      }
      source = filepath.ToSlash(source)
      if test.alternate {
        source = "./" + source
      }
      writeFile(t, filepath.Join(app, "src", "main.ts"), `export { value } from "`+source+`";`)
      writeFile(t, filepath.Join(sibling, test.packageManifest), `{"name":"api"}`)
      writeFile(t, siblingConfig, `{"files":["src/index.ts"]}`)
      seedLintRules(t, app, map[string]string{"no-var": "error"})
      var stdout, stderr bytes.Buffer
      status := RunCheckWithIO([]string{
        "--cwd", app, "--tsconfig", appConfig, "--plugins-json", lintManifest(t),
        "--workspace-projects", "--check-observations-json", report,
      }, &stdout, &stderr)
      result := readWorkspaceDelegationReport(t, status, report, stderr.String())
      // Every case consults the manifest, including the malformed one.
      assertWorkspaceManifestObservation(t, result.WorkspaceInputs, filepath.Join(root, "pnpm-workspace.yaml"), test.manifest)
      if test.delegate {
        observedManifest := workspaceInputObservation(result.WorkspaceInputs, filepath.Join(sibling, test.packageManifest))
        if observedManifest != "file" && !strings.HasPrefix(observedManifest, "sha256:") {
          t.Fatalf("package manifest observation %q in %v", observedManifest, result.WorkspaceInputs)
        }
        if observedConfig := workspaceInputObservation(result.WorkspaceInputs, siblingConfig); !strings.HasPrefix(observedConfig, "sha256:") {
          t.Fatalf("sibling tsconfig observation %q in %v", observedConfig, result.WorkspaceInputs)
        }
        if status != 0 || stderr.Len() != 0 || len(result.WorkspaceConfigs) != 0 || result.WorkspaceOwner != "" {
          t.Fatalf("check status %d, workspace configs %v, owner %q, want 0/empty\n%s", status, result.WorkspaceConfigs, result.WorkspaceOwner, stderr.String())
        }
      } else if status != 2 || len(result.WorkspaceConfigs) != 0 || !strings.Contains(stderr.String(), "[no-var]") {
        t.Fatalf("check status %d, workspace configs %v, want consumer no-var\n%s", status, result.WorkspaceConfigs, stderr.String())
      }
    })
  }

  t.Run("transitive-junction", func(t *testing.T) {
    root := t.TempDir()
    manifest := "packages: [app, packages/*]\n"
    app := filepath.Join(root, "app")
    api := filepath.Join(root, "packages", "api")
    dep := filepath.Join(t.TempDir(), "dep")
    depAlias := filepath.Join(root, "packages", "dep")
    appConfig := filepath.Join(app, "tsconfig.json")
    report := filepath.Join(root, "check.json")

    writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), manifest)
    writeFile(t, filepath.Join(root, "package.json"), `{"name":"workspace-root"}`)
    writeFile(t, filepath.Join(root, "tsconfig.json"), `{"files":["app/src/main.ts"]}`)
    writeFile(t, appConfig, `{"compilerOptions":{"skipDefaultLibCheck":true,"module":"NodeNext","strict":true},"files":["src/main.ts"]}`)
    writeFile(t, filepath.Join(app, "src", "main.ts"), "export { value } from \"api\";\n")
    seedLintRules(t, app, map[string]string{"no-var": "error"})

    writeFile(t, filepath.Join(api, "package.json"), `{"name":"api","types":"./src/index.ts"}`)
    writeFile(t, filepath.Join(api, "tsconfig.json"), `{"files":["src/index.ts"]}`)
    writeFile(t, filepath.Join(api, "src", "index.ts"), "export { value } from \"dep\";\nexport var apiValue = 1;\n")

    writeFile(t, filepath.Join(dep, "package.json"), `{"name":"dep","types":"./src/index.ts"}`)
    writeFile(t, filepath.Join(dep, "tsconfig.json"), `{"files":["src/index.ts"]}`)
    writeFile(t, filepath.Join(dep, "src", "index.ts"), "export var value = 1;\n")

    linkWorkspaceDirectory(t, filepath.Join(root, "node_modules", "api"), api)
    linkWorkspaceDirectory(t, filepath.Join(root, "node_modules", "dep"), dep)
    linkWorkspaceDirectory(t, depAlias, dep)
    t.Cleanup(func() {
      if err := os.Remove(depAlias); err != nil {
        t.Error(err)
      }
    })

    var stdout, stderr bytes.Buffer
    status := RunCheckWithIO([]string{
      "--cwd", app, "--tsconfig", appConfig, "--plugins-json", lintManifest(t),
      "--workspace-projects", "--check-observations-json", report,
    }, &stdout, &stderr)
    result := readWorkspaceDelegationReport(t, status, report, stderr.String())
    assertWorkspaceManifestObservation(t, result.WorkspaceInputs, filepath.Join(root, "pnpm-workspace.yaml"), manifest)

    if status != 0 || stderr.Len() != 0 || len(result.WorkspaceConfigs) != 0 || result.WorkspaceOwner != "" {
      t.Fatalf("check status %d, workspace configs %v, owner %q, want 0/empty\n%s", status, result.WorkspaceConfigs, result.WorkspaceOwner, stderr.String())
    }
    if observed := workspaceInputObservation(result.WorkspaceInputs, filepath.Join(api, "tsconfig.json")); !strings.HasPrefix(observed, "sha256:") {
      t.Fatalf("api tsconfig observation %q in %v", observed, result.WorkspaceInputs)
    }
    if observed := workspaceInputObservation(result.WorkspaceInputs, filepath.Join(depAlias, "tsconfig.json")); !strings.HasPrefix(observed, "sha256:") {
      t.Fatalf("dep alias tsconfig observation %q in %v", observed, result.WorkspaceInputs)
    }
    if observed := workspaceInputObservation(result.WorkspaceInputs, depAlias); observed != "realpath:"+realProjectPath(dep) {
      t.Fatalf("linked member observation %q, want target %s", observed, dep)
    }
  })

  t.Run("child-linked-from-workspace", func(t *testing.T) {
    root := t.TempDir()
    dep := filepath.Join(t.TempDir(), "dep")
    depAlias := filepath.Join(root, "packages", "dep")
    sibling := filepath.Join(root, "packages", "sibling")
    config := filepath.Join(depAlias, "tsconfig.json")
    report := filepath.Join(root, "check.json")
    manifest := "packages: [packages/*]\n"

    writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), manifest)
    writeFile(t, filepath.Join(filepath.Dir(dep), "pnpm-workspace.yaml"), "packages: [dep]\n")
    writeFile(t, filepath.Join(dep, "package.json"), `{"name":"dep"}`)
    writeFile(t, filepath.Join(dep, "tsconfig.json"), `{"files":["src/main.ts"]}`)
    writeFile(t, filepath.Join(sibling, "package.json"), `{"name":"sibling"}`)
    writeFile(t, filepath.Join(sibling, "tsconfig.json"), `{"files":["src/value.ts"]}`)
    writeFile(t, filepath.Join(sibling, "src", "value.ts"), "export var value = 1;\n")
    imported, err := filepath.Rel(filepath.Join(dep, "src"), filepath.Join(sibling, "src", "value"))
    if err != nil {
      t.Fatal(err)
    }
    writeFile(t, filepath.Join(dep, "src", "main.ts"), "export { value } from \""+filepath.ToSlash(imported)+"\";\n")
    seedLintRules(t, dep, map[string]string{"no-var": "error"})
    linkWorkspaceDirectory(t, depAlias, dep)
    t.Cleanup(func() {
      if err := os.Remove(depAlias); err != nil {
        t.Error(err)
      }
    })

    identity, err := json.Marshal(map[string]string{"logicalConfigPath": config})
    if err != nil {
      t.Fatal(err)
    }
    var stdout, stderr bytes.Buffer
    status := RunCheckWithIO([]string{
      "--cwd", dep, "--tsconfig", filepath.Join(dep, "tsconfig.json"), "--plugins-json", lintManifest(t),
      "--project-context-json", string(identity),
      "--workspace-projects", "--check-observations-json", report,
    }, &stdout, &stderr)
    result := readWorkspaceDelegationReport(t, status, report, stderr.String())
    if status != 0 || stderr.Len() != 0 || len(result.WorkspaceConfigs) != 0 || result.WorkspaceOwner != "" {
      t.Fatalf("check status %d, workspace configs %v, owner %q, want 0/empty\n%s", status, result.WorkspaceConfigs, result.WorkspaceOwner, stderr.String())
    }
    if observed := workspaceInputObservation(result.WorkspaceInputs, filepath.Join(sibling, "tsconfig.json")); !strings.HasPrefix(observed, "sha256:") {
      t.Fatalf("sibling tsconfig observation %q in %v", observed, result.WorkspaceInputs)
    }
    assertWorkspaceManifestObservation(t, result.WorkspaceInputs, filepath.Join(root, "pnpm-workspace.yaml"), manifest)
  })

  t.Run("declaration-only", func(t *testing.T) {
    root := t.TempDir()
    t.Setenv("TTSC_PNPM_WORKSPACE_HELPER", filepath.Join(root, "unused-helper.cjs"))
    manifest := "packages: [app, packages/*]\n"
    app := filepath.Join(root, "app")
    typesPkg := filepath.Join(root, "packages", "fixture-types")
    appConfig := filepath.Join(app, "tsconfig.json")
    report := filepath.Join(root, "check.json")

    writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), manifest)
    writeFile(t, filepath.Join(root, "package.json"), `{"name":"workspace-root"}`)
    writeFile(t, filepath.Join(root, "tsconfig.json"), `{"files":["app/src/main.ts"]}`)
    writeFile(t, appConfig, `{"compilerOptions":{"skipDefaultLibCheck":true,"module":"NodeNext","strict":true},"files":["src/main.ts"]}`)
    writeFile(t, filepath.Join(app, "src", "main.ts"), "export { declared } from \"fixture-types\";\n")
    seedLintRules(t, app, map[string]string{"no-var": "error"})

    writeFile(t, filepath.Join(typesPkg, "package.json"), `{"name":"fixture-types","types":"./lib/index.d.ts"}`)
    writeFile(t, filepath.Join(typesPkg, "tsconfig.json"), `{"files":["src/index.ts"]}`)
    writeFile(t, filepath.Join(typesPkg, "src", "index.ts"), "export var unused = 1;\n")
    writeFile(t, filepath.Join(typesPkg, "lib", "index.d.ts"), "export declare const declared: number;\n")

    linkWorkspaceDirectory(t, filepath.Join(root, "node_modules", "fixture-types"), typesPkg)

    var stdout, stderr bytes.Buffer
    status := RunCheckWithIO([]string{
      "--cwd", app, "--tsconfig", appConfig, "--plugins-json", lintManifest(t),
      "--workspace-projects", "--check-observations-json", report,
    }, &stdout, &stderr)
    result := readWorkspaceDelegationReport(t, status, report, stderr.String())

    if status != 0 || stderr.Len() != 0 || len(result.WorkspaceConfigs) != 0 || result.WorkspaceOwner != "" || len(result.WorkspaceInputs) != 0 {
      t.Fatalf("declaration-only package must not delegate: status=%d configs=%v owner=%q\n%s",
        status, result.WorkspaceConfigs, result.WorkspaceOwner, stderr.String())
    }
  })

  t.Run("cycle-to-caller", func(t *testing.T) {
    root := t.TempDir()
    manifest := "packages: [packages/*]\n"
    api := filepath.Join(root, "packages", "api")
    checkConfig := filepath.Join(root, "tsconfig.check.json")
    report := filepath.Join(root, "check.json")

    writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), manifest)
    writeFile(t, filepath.Join(root, "package.json"), `{"name":"fixture-consumer"}`)
    writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"strict":true},"files":["default-only.ts"]}`)
    writeFile(t, filepath.Join(root, "default-only.ts"), "export function invalid(value) { return value; }\n")
    writeFile(t, checkConfig, `{"compilerOptions":{"skipDefaultLibCheck":true,"module":"NodeNext","strict":false},"files":["src/main.ts"]}`)
    writeFile(t, filepath.Join(root, "src", "main.ts"), "export { value } from \"api\";\n")
    writeFile(t, filepath.Join(root, "src", "cycle.ts"), "export var cycle = 1;\n")
    seedLintRules(t, root, map[string]string{"no-var": "error"})

    writeFile(t, filepath.Join(api, "package.json"), `{"name":"api","types":"./src/index.ts"}`)
    writeFile(t, filepath.Join(api, "tsconfig.json"), `{"files":["src/index.ts"]}`)
    writeFile(t, filepath.Join(api, "src", "index.ts"), "import { cycle } from \"../../../src/cycle\";\nexport var value = cycle;\n")

    linkWorkspaceDirectory(t, filepath.Join(root, "node_modules", "api"), api)

    var stdout, stderr bytes.Buffer
    status := RunCheckWithIO([]string{
      "--cwd", root, "--tsconfig", checkConfig, "--plugins-json", lintManifest(t),
      "--workspace-projects", "--check-observations-json", report,
    }, &stdout, &stderr)
    result := readWorkspaceDelegationReport(t, status, report, stderr.String())
    assertWorkspaceManifestObservation(t, result.WorkspaceInputs, filepath.Join(root, "pnpm-workspace.yaml"), manifest)

    if len(result.WorkspaceConfigs) != 0 || result.WorkspaceOwner != "" {
      t.Fatalf("workspace configs %v, owner %q, want empty\n%s", result.WorkspaceConfigs, result.WorkspaceOwner, stderr.String())
    }
    if observed := workspaceInputObservation(result.WorkspaceInputs, filepath.Join(api, "tsconfig.json")); !strings.HasPrefix(observed, "sha256:") {
      t.Fatalf("api tsconfig observation %q in %v", observed, result.WorkspaceInputs)
    }
    // The sibling is handled in-process without @ttsc/lint, while the caller's
    // own cycled-back source stays in the consumer's lint scope and the unused
    // default config is not checked.
    if status != 2 || strings.Count(stderr.String(), "[no-var]") != 1 ||
      !strings.Contains(stderr.String(), "cycle.ts") ||
      strings.Contains(stderr.String(), "default-only") ||
      strings.Contains(stderr.String(), "TS7006") {
      t.Fatalf("cycle back to caller must lint only caller cycle.ts: status=%d\n%s", status, stderr.String())
    }
  })
}

type workspaceDelegationReport struct {
  WorkspaceConfigs []string          `json:"workspaceConfigs"`
  WorkspaceOwner   string            `json:"workspaceOwner"`
  WorkspaceInputs  map[string]string `json:"workspaceInputs"`
}

func readWorkspaceDelegationReport(t *testing.T, status int, report string, stderr string) workspaceDelegationReport {
  t.Helper()
  contents, err := os.ReadFile(report)
  if err != nil {
    t.Fatalf("check status %d, report: %v\n%s", status, err, stderr)
  }
  var result workspaceDelegationReport
  if err := json.Unmarshal(contents, &result); err != nil {
    t.Fatal(err)
  }
  return result
}

func assertWorkspaceManifestObservation(t *testing.T, inputs map[string]string, manifestPath string, manifest string) {
  t.Helper()
  digest := sha256.Sum256([]byte(manifest))
  if observed := workspaceInputObservation(inputs, manifestPath); observed != "sha256:"+hex.EncodeToString(digest[:]) {
    t.Fatalf("manifest observation %q in %v", observed, inputs)
  }
}

func linkWorkspaceDirectory(t *testing.T, link string, target string) {
  t.Helper()
  if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
    t.Fatal(err)
  }
  if runtime.GOOS == "windows" {
    if err := createWindowsJunction(link, target); err != nil {
      t.Fatalf("create junction %s -> %s: %v", link, target, err)
    }
    return
  }
  if err := os.Symlink(target, link); err != nil {
    t.Fatalf("create symlink %s -> %s: %v", link, target, err)
  }
}
