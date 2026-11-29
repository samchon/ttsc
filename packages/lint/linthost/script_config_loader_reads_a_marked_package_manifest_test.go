package linthost

import (
  "os"
  "os/exec"
  "path/filepath"
  "testing"
)

// TestScriptConfigLoaderReadsAMarkedPackageManifest verifies that the native
// host's script config loader reads a dependency manifest that starts with a
// UTF-8 byte order mark when it records the files that can change the
// config's resolution.
//
// Windows PowerShell 5 writes the mark, and `JSON.parse` rejects it. A `main`
// outside its package that does not exist yet, where Node falls back to the
// package's `index.js`, is found only through the manifest. The loader records
// the directory that will hold it, so creating it changes a recorded listing;
// skipping the manifest left that directory unrecorded and a created `main`
// kept serving the cached evaluation.
//
//  1. Evaluate a CommonJS config that requires a package root and a package
//     subpath directory, both with marked manifests naming a missing `main` in
//     its own directory outside the package.
//  2. Find both of those directories among the recorded dependencies.
//
// @evidence contracts/testing.md#behavioral-verification Runs the production script config loader through Node on authored packages and asserts the recorded dependency directories.
// @evidence contracts/testing.md#independent-expectations Node's legacy `main` resolution, which permits a path outside the package and falls back to `index.js` while it is missing, defines the directories whose listing can change the resolution.
// @evidence contracts/testing.md#distinguishing-cases A marked package root manifest and a marked subpath directory manifest, each naming a missing `main` in a separate directory that nothing else records. The JS factory's copy of this loader is owned by test_lint_config_readers_accept_a_byte_order_mark.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the loader with the Node the Go test runner is started by, on its own temporary tree.
func TestScriptConfigLoaderReadsAMarkedPackageManifest(t *testing.T) {
  if os.Getenv("TTSC_NODE_BINARY") == "" {
    if _, err := exec.LookPath("node"); err != nil {
      t.Fatalf("the script config loader needs Node: %v", err)
    }
  }
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  project := filepath.Join(root, "project")
  contributor := filepath.Join(project, "node_modules", "contributor")
  rootMain := filepath.Join(project, "vendor", "root")
  subMain := filepath.Join(project, "vendor", "sub")
  bom := "\xEF\xBB\xBF"
  writeFile(t, filepath.Join(project, "package.json"), "{}\n")
  writeFile(t, filepath.Join(contributor, "package.json"), bom+`{"main":"../../vendor/root/entry.cjs"}`)
  writeFile(t, filepath.Join(contributor, "index.js"), `module.exports = { source: "root" };`)
  writeFile(t, filepath.Join(contributor, "sub", "package.json"), bom+`{"main":"../../../vendor/sub/entry.cjs"}`)
  writeFile(t, filepath.Join(contributor, "sub", "index.js"), `module.exports = { source: "sub" };`)
  for _, directory := range []string{rootMain, subMain} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  config := filepath.Join(project, "lint.config.cjs")
  writeFile(t, config, `module.exports = { plugins: { root: require("contributor"), sub: require("contributor/sub") } };`)

  evaluated, err := loadScriptConfigEvaluation(config)
  if err != nil {
    t.Fatal(err)
  }
  recorded := map[string]bool{}
  for _, directory := range evaluated.dependencyDirectories {
    recorded[filepath.Clean(directory)] = true
  }
  for _, want := range []string{rootMain, subMain} {
    if !recorded[want] {
      t.Fatalf("the directory of a missing main, %s, was not recorded: %v", want, evaluated.dependencyDirectories)
    }
  }
}

// TestTypeScriptConfigLoaderReadsAMarkedPackageManifest verifies the same
// manifest reads in the native host's TypeScript config loader, which keeps
// its own copy of them.
//
//  1. Run the TypeScript loader through a Node launcher, as a JavaScript ttsx
//     launcher runs, for a config that requires a package root and a package
//     subpath directory with marked manifests naming a missing `main`.
//  2. Find both `main` directories among the recorded dependencies.
//
// @evidence contracts/testing.md#behavioral-verification Runs the production TypeScript config loader through a Node launcher on authored packages and asserts the recorded dependency directories.
// @evidence contracts/testing.md#independent-expectations Node's legacy `main` resolution defines the directories whose listing can change the resolution.
// @evidence contracts/testing.md#distinguishing-cases The same marked root and subpath manifests as the script loader case, through the TypeScript loader's copy of the reads.
// @evidence contracts/testing.md#execution-ownership This Go unit points TTSC_TTSX_BINARY at an authored Node launcher through t.Setenv, which runs the generated loader in place of ttsx, on its own temporary tree.
func TestTypeScriptConfigLoaderReadsAMarkedPackageManifest(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  launcher := filepath.Join(root, "fake-ttsx.mjs")
  writeFile(t, launcher, "import { pathToFileURL } from \"node:url\";\nawait import(pathToFileURL(process.argv.at(-1)).href);\n")
  t.Setenv("TTSC_TTSX_BINARY", launcher)
  project := filepath.Join(root, "project")
  contributor := filepath.Join(project, "node_modules", "contributor")
  rootMain := filepath.Join(project, "vendor", "root")
  subMain := filepath.Join(project, "vendor", "sub")
  bom := "\xEF\xBB\xBF"
  writeFile(t, filepath.Join(project, "package.json"), "{}\n")
  writeFile(t, filepath.Join(contributor, "package.json"), bom+`{"main":"../../vendor/root/entry.cjs"}`)
  writeFile(t, filepath.Join(contributor, "index.js"), `module.exports = { source: "root" };`)
  writeFile(t, filepath.Join(contributor, "sub", "package.json"), bom+`{"main":"../../../vendor/sub/entry.cjs"}`)
  writeFile(t, filepath.Join(contributor, "sub", "index.js"), `module.exports = { source: "sub" };`)
  for _, directory := range []string{rootMain, subMain} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  config := filepath.Join(project, "lint.config.ts")
  writeFile(t, config, `module.exports = { plugins: { root: require("contributor"), sub: require("contributor/sub") } };`)

  evaluated, err := loadTypeScriptConfigEvaluation(config)
  if err != nil {
    t.Fatal(err)
  }
  recorded := map[string]bool{}
  for _, directory := range evaluated.dependencyDirectories {
    recorded[filepath.Clean(directory)] = true
  }
  for _, want := range []string{rootMain, subMain} {
    if !recorded[want] {
      t.Fatalf("the directory of a missing main, %s, was not recorded: %v", want, evaluated.dependencyDirectories)
    }
  }
}
