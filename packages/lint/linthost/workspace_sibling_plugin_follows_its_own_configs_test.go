//go:build !js || !wasm

package linthost

import (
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
//  3. Require an error for a cycle, an unknown key and a broken own manifest.
//  4. Require the name of the unread file, and no error, for a broken manifest of
//     a plugin and for plugins and bases that no system looks up. A later entry,
//     another base or a dependency on @ttsc/lint still answers beside it. No
//     other package names a file, and neither does one with an own list or a
//     later base's, which replaces whatever the unread base declares.
//
// @evidence contracts/testing.md#behavioral-verification The resolver reads real files and returns the entry the sibling's rules load from.
// @evidence contracts/testing.md#independent-expectations Each declaration carries its own configFile, so the answer names the config that won.
// @evidence contracts/testing.md#distinguishing-cases A base reached twice differs from a cycle, a later base from an earlier one, an own empty list from none, and a transform that belongs to the lint package from one that does not. A name with a NUL is an invalid argument on every system, while the missing manifests are absent.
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
    // unread begins the reason why a file was passed over, "" without one.
    unread string
    fail   string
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
    {name: "a file of a package with a broken manifest", want: "off", unread: "parse ", files: map[string]string{
      "tsconfig.json":     `{"compilerOptions":{"plugins":[{"transform":"./tool/index.js"}]}}`,
      "tool/package.json": `{`,
      "tool/index.js":     "",
    }},
    {name: "a broken plugin beside a dependency", want: "none", unread: "parse ", files: map[string]string{
      "tsconfig.json":     `{"compilerOptions":{"plugins":[{"transform":"./tool"}]}}`,
      "package.json":      depends,
      "tool/package.json": `{`,
    }},
    {name: "a broken plugin before an entry", want: "later", unread: "parse ", files: map[string]string{
      "tsconfig.json":     `{"compilerOptions":{"plugins":[{"transform":"./tool"},{"transform":"@ttsc/lint","configFile":"later"}]}}`,
      "tool/package.json": `{`,
    }},
    {name: "a path that no system looks up", want: "off", unread: "read ", files: map[string]string{
      "tsconfig.json": `{"compilerOptions":{"plugins":[{"transform":"./tool\u0000"}]}}`,
    }},
    {name: "a last base that no system looks up", want: "first", unread: "read ", files: map[string]string{
      "tsconfig.json": `{"extends":["./first.json","./gone\u0000.json"]}`, "first.json": declares("first"),
    }},
    {name: "such a base before the one with a list", want: "first", files: map[string]string{
      "tsconfig.json": `{"extends":["./gone\u0000.json","./first.json"]}`, "first.json": declares("first"),
    }},
    {name: "such a base before one without a list", want: "none", unread: "read ", files: map[string]string{
      "tsconfig.json": `{"extends":["./gone\u0000.json","./first.json"]}`, "first.json": `{}`, "package.json": depends,
    }},
    {name: "such a base of a base", want: "none", unread: "read ", files: map[string]string{
      "tsconfig.json": `{"extends":"./first.json"}`, "first.json": `{"extends":"./gone\u0000.json"}`, "package.json": depends,
    }},
    {name: "an own entry over such a base", want: "own", files: map[string]string{
      "tsconfig.json": `{"extends":"./gone\u0000.json","compilerOptions":{"plugins":[{"transform":"@ttsc/lint","configFile":"own"}]}}`,
    }},
  } {
    directory := filepath.Join(t.TempDir(), "package")
    for name, content := range row.files {
      writeFile(t, filepath.Join(directory, filepath.FromSlash(name)), content)
    }
    entry, unread, err := resolveSiblingLintPlugin(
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
    } else if entry != nil {
      got = "none"
      if configFile, ok := entry.Config["configFile"].(string); ok {
        got = configFile
      }
    }
    if got != row.want {
      t.Errorf("%s: entry = %s, want %s", row.name, got, row.want)
    }
    if (unread != nil) != (row.unread != "") || unread != nil && !strings.HasPrefix(unread.Error(), row.unread) {
      t.Errorf("%s: unread = %v, want %q", row.name, unread, row.unread)
    }
  }

  // The package of a sibling is asked for by its folder alone.
  declared, unread, err := packageManifestDeclaresLint("no\x00folder", newConsultedWorkspaceInputs(nil))
  if declared || err != nil || unread == nil || !strings.Contains(unread.Error(), "package.json") {
    t.Errorf("a folder that no system looks up: declares %t, unread %v, error %v, want its package.json unread", declared, unread, err)
  }
}
