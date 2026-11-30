package linthost

import (
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"
)

// TestConfigLoadersRecordPackageScopeResolution verifies that both native
// config loaders record a package-scope resolution through the scope that
// settles it, not as a node_modules search above the importer.
//
// Node resolves a `#` subpath import through the importer's package.json
// `imports`, and a package's own name through that scope's `exports` before
// any node_modules level. The loaders modeled both as a node_modules search,
// and an importer outside the config's resolution root has no level that ends
// that search, so every ancestor up to the filesystem root became a reload
// directory. The volume root among them failed the ttsc watch on Windows
// (samchon/ttsc#1955), and each ancestor's listing reselected execution.
//
//  1. Evaluate a config that requires a sibling package which imports
//     `#cfg/rules` (a relative imports target), `#dep` (an imports target
//     naming an installed package) and `shared/self` (a self-reference).
//  2. Run it through the script loader and through the TypeScript loader.
//  3. Assert no directory above the sibling package is recorded, while its
//     manifest, its imports targets and its own node_modules level are.
//
// @evidence contracts/testing.md#behavioral-verification Runs both production config loaders through Node on an authored package graph and asserts the recorded dependency directories and fingerprints.
// @evidence contracts/testing.md#independent-expectations Node's PACKAGE_IMPORTS_RESOLVE and PACKAGE_SELF_RESOLVE consult the importer's package scope and, for a bare imports target, node_modules levels from that scope only; the expected records follow from that algorithm, not from the loader.
// @evidence contracts/testing.md#distinguishing-cases A relative imports pattern, a bare imports target that still needs a node_modules level, and a self-reference, each from an importer outside the resolution root where the old search reached the filesystem root; the manifest and target records separate a narrowed search from one that records nothing.
// @evidence contracts/testing.md#execution-ownership This Go unit runs each loader with the Node the Go test runner is started by, the TypeScript one through a TTSC_TTSX_BINARY launcher set by t.Setenv, each on its own temporary tree.
func TestConfigLoadersRecordPackageScopeResolution(t *testing.T) {
  if os.Getenv("TTSC_NODE_BINARY") == "" {
    if _, err := exec.LookPath("node"); err != nil {
      t.Fatalf("the config loaders need Node: %v", err)
    }
  }
  loaders := []struct {
    name   string
    config string
    load   func(string) (evaluatedConfigFile, error)
  }{
    {"script", "lint.config.cjs", loadScriptConfigEvaluation},
    {"typescript", "lint.config.ts", loadTypeScriptConfigEvaluation},
  }
  for _, loader := range loaders {
    t.Run(loader.name, func(t *testing.T) {
      root, err := filepath.EvalSymlinks(t.TempDir())
      if err != nil {
        t.Fatal(err)
      }
      if loader.name == "typescript" {
        launcher := filepath.Join(root, "fake-ttsx.mjs")
        writeFile(t, launcher, "import { pathToFileURL } from \"node:url\";\nawait import(pathToFileURL(process.argv.at(-1)).href);\n")
        t.Setenv("TTSC_TTSX_BINARY", launcher)
      }
      workspace := filepath.Join(root, "workspace")
      project := filepath.Join(workspace, "project")
      shared := filepath.Join(workspace, "shared")
      writeFile(t, filepath.Join(project, "package.json"), "{}\n")
      writeFile(t, filepath.Join(shared, "package.json"), `{"name":"shared","imports":{"#cfg/*":"./cfg/*.cjs","#dep":"dep"},"exports":{".":"./index.cjs","./self":"./self.cjs"}}`)
      writeFile(t, filepath.Join(shared, "index.cjs"), "require(\"#cfg/rules\");\nrequire(\"#dep\");\nrequire(\"shared/self\");\nmodule.exports = {};\n")
      writeFile(t, filepath.Join(shared, "cfg", "rules.cjs"), "module.exports = {};\n")
      writeFile(t, filepath.Join(shared, "self.cjs"), "module.exports = {};\n")
      writeFile(t, filepath.Join(shared, "node_modules", "dep", "package.json"), `{"name":"dep"}`)
      writeFile(t, filepath.Join(shared, "node_modules", "dep", "index.js"), "module.exports = {};\n")
      config := filepath.Join(project, loader.config)
      writeFile(t, config, "module.exports = require(\"../shared/index.cjs\");\n")

      evaluated, err := loader.load(config)
      if err != nil {
        t.Fatal(err)
      }
      directories := map[string]bool{}
      for _, directory := range evaluated.dependencyDirectories {
        directory = filepath.Clean(directory)
        directories[directory] = true
        relative, err := filepath.Rel(directory, shared)
        if err == nil && relative != "." && !strings.HasPrefix(relative, "..") {
          t.Errorf("recorded %s, an ancestor of the package scope that settles every request", directory)
        }
      }
      if !directories[filepath.Join(shared, "node_modules")] {
        t.Errorf("the node_modules level the #dep target resolves through was not recorded: %v", evaluated.dependencyDirectories)
      }
      fingerprints := map[string]bool{}
      for _, dependency := range evaluated.dependencyDigests {
        fingerprints[filepath.Clean(dependency.Path)] = true
      }
      for _, want := range []string{
        filepath.Join(shared, "package.json"),
        filepath.Join(shared, "cfg", "rules.cjs"),
        filepath.Join(shared, "self.cjs"),
      } {
        if !fingerprints[want] {
          t.Errorf("%s, part of the package-scope resolution, was not recorded", want)
        }
      }
    })
  }
}
