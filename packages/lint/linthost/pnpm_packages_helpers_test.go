//go:build !js || !wasm

package linthost

import (
  "os"
  "path/filepath"
  "strings"

  "go.yaml.in/yaml/v3"
)

// suppliedPackages answers workspace discovery in the test process. A test that
// used the default would start Node for pnpm's glob engine.
func suppliedPackages() *pnpmDiscovery {
  return &pnpmDiscovery{list: listSuppliedPackages}
}

// workspaceCheckState is a resident state that discovers packages in process.
func workspaceCheckState() *residentCheckState {
  return &residentCheckState{LoadedProgramCheckState: LoadedProgramCheckState{discovery: suppliedPackages()}}
}

// countedPackages supplies packages like suppliedPackages and counts the times
// a check asked for them, each of which is one process outside a test.
func countedPackages() (*pnpmDiscovery, *int) {
  listings := 0
  return &pnpmDiscovery{list: func(root string, manifest []byte) (*pnpmPackageDiscovery, error) {
    listings++
    return listSuppliedPackages(root, manifest)
  }}, &listings
}

// listSuppliedPackages knows the three pattern forms these fixtures use, a
// directory, its children and an excluded directory. pnpm's full pattern
// language belongs to test_runtime_workspace_ownership_matches_pnpm_packages.
func listSuppliedPackages(root string, manifest []byte) (*pnpmPackageDiscovery, error) {
  var workspace struct {
    Packages []string `yaml:"packages"`
  }
  if yaml.Unmarshal(manifest, &workspace) != nil {
    return nil, nil
  }
  inputs := &pnpmDiscoveryInputs{
    Entries: map[string]string{},
    Candidates: map[string]struct {
      Manifest string
      Physical string
    }{},
  }
  excluded := map[string]bool{}
  var directories []string
  for _, pattern := range workspace.Packages {
    if name, negative := strings.CutPrefix(pattern, "!"); negative {
      excluded[filepath.Join(root, name)] = true
      continue
    }
    name, children := strings.CutSuffix(pattern, "/*")
    directory := filepath.Join(root, name)
    if !children {
      directories = append(directories, directory)
      continue
    }
    entries, err := os.ReadDir(directory)
    if err != nil {
      inputs.Entries[directory] = "missing"
      continue
    }
    inputs.Entries[directory] = packageDirectoryObservation(directory, entries)
    for _, entry := range entries {
      if entry.IsDir() || entry.Type()&(os.ModeSymlink|os.ModeIrregular) != 0 {
        directories = append(directories, filepath.Join(directory, entry.Name()))
      }
    }
  }
  result := &pnpmPackageDiscovery{
    ManifestNames: []string{"package.json", "package.json5", "package.yaml"},
    Inputs:        inputs,
  }
  for _, directory := range directories {
    candidate := inputs.Candidates[directory]
    for _, name := range result.ManifestNames {
      info, err := os.Stat(filepath.Join(directory, name))
      if err != nil && !absentInput(err) {
        // The helper gives no observations beside a manifest it is refused.
        result.Inputs = nil
      }
      if err == nil && info.Mode().IsRegular() {
        candidate.Manifest, candidate.Physical = name, realProjectPath(directory)
        break
      }
    }
    inputs.Candidates[directory] = candidate
    if candidate.Manifest != "" && !excluded[directory] {
      result.Packages = append(result.Packages, struct {
        Directory string
        Physical  string
      }{directory, candidate.Physical})
    }
  }
  return result, nil
}
