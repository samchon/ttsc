//go:build !js || !wasm

package linthost

import (
  "maps"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestWorkspaceSiblingPluginFollowsItsOwnConfigs verifies which plugin entry a
// sibling package lints with, from its tsconfig, the configs it extends and its
// manifest.
//
//  1. Write one package per row with a tsconfig and the files it needs.
//  2. Resolve the entry. Its configFile names the config that declared it.
//  3. Require an error for a cycle, an unknown key and a broken manifest.
//
// @evidence contracts/testing.md#behavioral-verification The resolver reads real files and returns the entry the sibling's rules load from.
// @evidence contracts/testing.md#independent-expectations Each declaration carries its own configFile, so the answer names the config that won.
// @evidence contracts/testing.md#distinguishing-cases A base reached twice differs from a cycle, a later base from an earlier one, an own empty list from none, and a transform that belongs to the lint package from one that does not.
// @evidence contracts/testing.md#execution-ownership Resolution alone runs in process. Linting a sibling belongs to the workspace check cases.
func TestWorkspaceSiblingPluginFollowsItsOwnConfigs(t *testing.T) {
  runBesideOthers(t)
  declares := func(configFile string) string {
    return `{"compilerOptions":{"plugins":[{"transform":"@ttsc/lint","configFile":"` + configFile + `"}]}}`
  }
  const depends = `{"devDependencies":{"@ttsc/lint":"*"}}`
  for _, row := range []struct {
    name  string
    files map[string]string
    // want is the configFile of the entry, "none" without one, and "off" for a
    // package that does not lint.
    want string
    fail string
  }{
    {name: "its own entry", want: "own", files: map[string]string{"tsconfig.json": declares("own"), "package.json": depends}},
    {name: "its manifest", want: "none", files: map[string]string{"tsconfig.json": `{}`, "package.json": depends}},
    {name: "a yaml manifest", want: "none", files: map[string]string{
      "tsconfig.json": `{}`, "package.yaml": "peerDependencies:\n  '@ttsc/lint': '*'\n",
    }},
    {name: "a runtime dependency", want: "none", files: map[string]string{"tsconfig.json": `{}`, "package.json": `{"dependencies":{"@ttsc/lint":"*"}}`}},
    {name: "an optional dependency", want: "none", files: map[string]string{"tsconfig.json": `{}`, "package.json": `{"optionalDependencies":{"@ttsc/lint":"*"}}`}},
    {name: "neither", want: "off", files: map[string]string{"tsconfig.json": `{}`, "package.json": `{"dependencies":{"@ttsc/banner":"*"}}`}},
    {name: "a broken manifest", fail: "parse ", files: map[string]string{"tsconfig.json": `{}`, "package.json": `{`}},
    {name: "a disabled entry", want: "off", files: map[string]string{
      "tsconfig.json": `{"compilerOptions":{"plugins":[{"transform":"@ttsc/lint","enabled":false}]}}`, "package.json": depends,
    }},
    {name: "an unknown key", fail: `unsupported key "rules"`, files: map[string]string{
      "tsconfig.json": `{"compilerOptions":{"plugins":[{"transform":"@ttsc/lint","rules":{}}]}}`,
    }},
    {name: "an own list over the base's", want: "off", files: map[string]string{
      "tsconfig.json": `{"extends":"./base","compilerOptions":{"plugins":[]}}`, "base.json": declares("base"),
    }},
    {name: "other options beside the base's list", want: "base", files: map[string]string{
      "tsconfig.json": `{"extends":"./base.json","compilerOptions":{"strict":true}}`, "base.json": declares("base"),
    }},
    {name: "the last base", want: "second", files: map[string]string{
      "tsconfig.json": `{"extends":["./first.json","./second.json"]}`, "first.json": declares("first"), "second.json": declares("second"),
    }},
    {name: "the last base with a list", want: "first", files: map[string]string{
      "tsconfig.json": `{"extends":["./first.json","./second.json"]}`, "first.json": declares("first"), "second.json": `{}`,
    }},
    {name: "one base on two ways", want: "base", files: map[string]string{
      "tsconfig.json": `{"extends":["./first.json","./second.json"]}`,
      "first.json":    `{"extends":"./base.json"}`,
      "second.json":   `{"extends":"./base.json"}`,
      "base.json":     declares("base"),
    }},
    {name: "a cycle", fail: "circular tsconfig extends detected", files: map[string]string{
      "tsconfig.json": `{"extends":"./first.json"}`, "first.json": `{"extends":"./second.json"}`, "second.json": `{"extends":"./first.json"}`,
    }},
    {name: "a missing base", want: "none", files: map[string]string{"tsconfig.json": `{"extends":"./absent.json"}`, "package.json": depends}},
    {name: "a package that names its config", want: "strict", files: map[string]string{
      "tsconfig.json":                      `{"extends":"@s/base"}`,
      "node_modules/@s/base/package.json":  `{"tsconfig":"./strict"}`,
      "node_modules/@s/base/strict.json":   declares("strict"),
      "node_modules/@s/base/tsconfig.json": declares("default"),
    }},
    {name: "a package without a name for it", want: "default", files: map[string]string{
      "tsconfig.json":                   `{"extends":"base"}`,
      "node_modules/base/package.json":  `{}`,
      "node_modules/base/tsconfig.json": declares("default"),
    }},
    {name: "a file of a package", want: "extra", files: map[string]string{
      "tsconfig.json":                      `{"extends":"@s/base/extra"}`,
      "node_modules/@s/base/extra.json":    declares("extra"),
      "node_modules/@s/base/tsconfig.json": declares("default"),
    }},
    {name: "a file a package exports", want: "exported", files: map[string]string{
      "tsconfig.json":                          `{"extends":"@s/base/lint"}`,
      "node_modules/@s/base/package.json":      `{"exports":{"./lint":"./configs/lint.json"}}`,
      "node_modules/@s/base/configs/lint.json": declares("exported"),
      "node_modules/@s/base/lint.json":         declares("hidden"),
    }},
    {name: "a file a package exports by a pattern", want: "exported", files: map[string]string{
      "tsconfig.json":                          `{"extends":"@s/base/lint"}`,
      "node_modules/@s/base/package.json":      `{"exports":{"./*":"./configs/*.json"}}`,
      "node_modules/@s/base/configs/lint.json": declares("exported"),
    }},
    {name: "a folder of a package", want: "folder", files: map[string]string{
      "tsconfig.json": `{"extends":"@s/base/strict"}`,
      "node_modules/@s/base/strict/tsconfig.json": declares("folder"),
    }},
    {name: "itself", fail: "circular tsconfig extends detected", files: map[string]string{
      "tsconfig.json": `{"extends":"./tsconfig.json"}`,
    }},
    {name: "a package further up", want: "outer", files: map[string]string{
      "tsconfig.json": `{"extends":"base"}`, "../node_modules/base/tsconfig.json": declares("outer"),
    }},
    {name: "a file of the lint package", want: "local", files: map[string]string{
      "tsconfig.json":     `{"compilerOptions":{"plugins":[{"transform":"./tool/lib/index.js","configFile":"local"}]}}`,
      "tool/package.json": `{"name":"@ttsc/lint"}`,
      "tool/lib/index.js": "",
    }},
    {name: "the folder of the lint package", want: "local", files: map[string]string{
      "tsconfig.json":     `{"compilerOptions":{"plugins":[{"transform":"./tool","configFile":"local"}]}}`,
      "tool/package.json": `{"name":"@ttsc/lint"}`,
    }},
    {name: "a file beside the base that names it", want: "local", files: map[string]string{
      "tsconfig.json":            `{"extends":"./shared/base.json"}`,
      "shared/base.json":         `{"compilerOptions":{"plugins":[{"transform":"./tool","configFile":"local"}]}}`,
      "shared/tool/package.json": `{"name":"@ttsc/lint"}`,
    }},
    {name: "a file of another package", want: "off", files: map[string]string{
      "tsconfig.json":     `{"compilerOptions":{"plugins":[{"transform":"./tool/index.js"},{"transform":"@ttsc/linter"},{"transform":" "}]}}`,
      "package.json":      `{"name":"@ttsc/lint"}`,
      "tool/package.json": `{"name":"other"}`,
      "tool/index.js":     "",
    }},
  } {
    directory := filepath.Join(t.TempDir(), "package")
    for name, content := range row.files {
      writeFile(t, filepath.Join(directory, filepath.FromSlash(name)), content)
    }
    entry, enabled, err := resolveSiblingLintPlugin(
      filepath.Join(directory, "tsconfig.json"), newConsultedWorkspaceInputs(nil), map[string]tsconfigPluginsResult{},
    )
    if row.fail != "" {
      if err == nil || !strings.Contains(err.Error(), row.fail) {
        t.Errorf("%s: error = %v, want %q", row.name, err, row.fail)
      }
      continue
    }
    got := "off"
    if err != nil {
      got = err.Error()
    } else if enabled {
      got = "none"
      if configFile, ok := entry.Config["configFile"].(string); ok {
        got = configFile
      }
    }
    if got != row.want {
      t.Errorf("%s: entry = %s, want %s", row.name, got, row.want)
    }
  }
}

// configStateResolver supplies authored dependency records of a config.
type configStateResolver struct {
  RuleResolver
  dependencies []configDependencyFingerprint
}

func (r configStateResolver) residentRuleConfigState() residentRuleConfigState {
  return residentRuleConfigState{dependencies: r.dependencies}
}

// TestWorkspaceSiblingConfigDecidesDelegationAndWatch verifies when a sibling
// needs another lint binary, and which of its config's inputs a watch observes.
//
//  1. Ask for one unknown rule at a time beside a plugin the config declares.
//  2. Fingerprint missing, directory and regular file candidates.
//  3. Replace one directory with a file before publishing the watch inputs.
//
// @evidence contracts/testing.md#behavioral-verification Both decisions run over the metadata a config load leaves.
// @evidence contracts/testing.md#independent-expectations Only a rule of a declared plugin can be missing from the binary. The authored tree supplies the path kinds. A tagged digest cannot certify raw bytes.
// @evidence contracts/testing.md#distinguishing-cases A typo, a longer namespace and a listed bare name separate a missing plugin from a mistake. Stable, replaced and unproved inputs differ from cache-only dependencies.
// @evidence contracts/testing.md#execution-ownership The metadata and temporary paths belong to the in-process lint host unit.
func TestWorkspaceSiblingConfigDecidesDelegationAndWatch(t *testing.T) {
  declared := &ConfigStore{
    pluginNamespaces: map[string]struct{}{"custom": {}},
    pluginRules:      map[string]struct{}{"no-foo": {}, "custom/no-foo": {}},
  }
  for name, want := range map[string]bool{
    "no-varr": false, "customs/no-foo": false, "no-bar": false,
    "custom/no-foo": true, "custom/no-bar": true, "no-foo": true,
  } {
    if got := missingCompiledContributor(declared, &Engine{unknown: []string{name}}); got != want {
      t.Errorf("the unknown rule %s delegates = %t, want %t", name, got, want)
    }
    if missingCompiledContributor(&ConfigStore{}, &Engine{unknown: []string{name}}) {
      t.Errorf("the unknown rule %s delegates without a declared plugin", name)
    }
  }
  if missingCompiledContributor(declared, &Engine{}) {
    t.Error("a config whose rules are all known delegates")
  }

  root := realProjectPath(t.TempDir())
  digest := strings.Repeat("a", 64)
  at := func(name string) string { return filepath.Join(root, name) }
  for _, name := range []string{"folder", "replaced"} {
    if err := os.Mkdir(at(name), 0o755); err != nil {
      t.Fatal(err)
    }
  }
  writeFile(t, at("optional"), "{}")
  optional := func(name string) configDependencyFingerprint {
    t.Helper()
    dep := configDependencyFingerprint{
      Path: at(name), Kind: configDependencyOptionalFile, Scope: configDependencyWatch,
      IdentityStable: true, Realpath: configDependencyRealpath(at(name)),
    }
    var err error
    dep.Digest, err = configDependencyDigest(dep)
    if err != nil {
      t.Fatal(err)
    }
    return dep
  }
  replaced := optional("replaced")
  if err := os.Remove(at("replaced")); err != nil {
    t.Fatal(err)
  }
  writeFile(t, at("replaced"), "{}")
  dependencies := []configDependencyFingerprint{
    {Path: at("file"), Kind: configDependencyFile, Digest: digest, Scope: configDependencyWatch},
    optional("optional"), optional("absent"), optional("folder"), replaced,
    {Path: at("listing"), Kind: configDependencyDir, Digest: digest, Scope: configDependencyWatch},
    {Path: at("unproven"), Kind: configDependencyFile, Scope: configDependencyWatch},
    {Path: at("installed"), Kind: configDependencyFile, Digest: digest, Scope: configDependencyCache},
  }
  consulted := newConsultedWorkspaceInputs(nil)
  recordRuleConfigWorkspaceInputs(consulted, configStateResolver{dependencies: dependencies})
  want := map[string]string{
    at("file"):     "sha256:" + digest,
    at("optional"): "unavailable",
    at("absent"):   "missing",
    at("folder"):   "directory",
    at("replaced"): "unavailable",
    at("unproven"): "unavailable",
  }
  if got := consulted.snapshot(); !maps.Equal(got, want) {
    t.Errorf("sibling config watch observations = %v, want %v", got, want)
  }
}

// TestWorkspaceInstallMapsCopiesToAuthoredFiles verifies the file an installed
// copy stands for, which pnpm's installation map decides.
//
// A map this version cannot read, or one that contradicts itself, proves
// nothing, so the copy keeps the lint scope it had.
//
//  1. Author two packages and one map per row.
//  2. Ask for a copy. Require its authored file, a copy the map knows as
//     external, or no answer.
//
// @evidence contracts/testing.md#behavioral-verification The lookup reads a real installation map and real authored files.
// @evidence contracts/testing.md#independent-expectations The authored map names the origin of each copy.
// @evidence contracts/testing.md#distinguishing-cases A known layout, another layout, one copy with two origins, an origin without the file, an unlisted copy and a store outside the installation each give another answer.
// @evidence contracts/testing.md#execution-ownership The lookup runs in process over one temporary directory per row.
func TestWorkspaceInstallMapsCopiesToAuthoredFiles(t *testing.T) {
  runBesideOthers(t)
  const inside = "node_modules/.pnpm/api/node_modules/api"
  for _, row := range []struct {
    name, modules, asked, authored string
    known                          bool
  }{
    {name: "one origin", modules: "layoutVersion: 5\ninjectedDeps:\n  packages/api: [" + inside + "]\n", asked: inside + "/src/index.ts", authored: "packages/api/src/index.ts", known: true},
    {name: "one origin twice", modules: "layoutVersion: 5\ninjectedDeps:\n  packages/api: [" + inside + "]\n  ./packages/api: [" + inside + "]\n", asked: inside + "/src/index.ts", authored: "packages/api/src/index.ts", known: true},
    {name: "two origins", modules: "layoutVersion: 5\ninjectedDeps:\n  packages/api: [" + inside + "]\n  packages/web: [" + inside + "]\n", asked: inside + "/src/index.ts"},
    {name: "another layout", modules: "layoutVersion: 6\ninjectedDeps:\n  packages/api: [" + inside + "]\n", asked: inside + "/src/index.ts"},
    {name: "no map", modules: "layoutVersion: [\n", asked: inside + "/src/index.ts"},
    {name: "an origin without the file", modules: "layoutVersion: 5\ninjectedDeps:\n  packages/api: [" + inside + "]\n", asked: inside + "/src/gone.ts"},
    {name: "an unlisted copy", modules: "layoutVersion: 5\n", asked: inside + "/src/index.ts", known: true},
    {name: "a store outside", modules: "layoutVersion: 5\nvirtualStoreDir: ../store\ninjectedDeps:\n  packages/api: [store/api]\n", asked: "store/api/src/index.ts", authored: "packages/api/src/index.ts", known: true},
    {name: "an unlisted copy outside", modules: "layoutVersion: 5\nvirtualStoreDir: ../store\n", asked: "store/api/src/index.ts", known: true},
    {name: "a file outside the store", modules: "layoutVersion: 5\nvirtualStoreDir: ../store\n", asked: "stored/api/src/index.ts"},
  } {
    root := realProjectPath(t.TempDir())
    writeFile(t, filepath.Join(root, "packages", "api", "src", "index.ts"), "export {};\n")
    writeFile(t, filepath.Join(root, "packages", "web", "src", "index.ts"), "export {};\n")
    writeFile(t, filepath.Join(root, "node_modules", ".modules.yaml"), row.modules)
    projects := &workspaceProjects{
      root:           root,
      configDir:      filepath.Join(root, "app"),
      inputs:         newConsultedWorkspaceInputs(nil),
      pnpmMembership: &pnpmMembership{},
      modules:        map[string]*workspaceModules{},
    }
    want := ""
    if row.authored != "" {
      want = filepath.Join(root, filepath.FromSlash(row.authored))
    }
    authored, known := projects.installedSource(filepath.Join(root, filepath.FromSlash(row.asked)))
    if authored != want || known != row.known {
      t.Errorf("%s: %q known=%t, want %q known=%t", row.name, authored, known, want, row.known)
    }
  }
}
