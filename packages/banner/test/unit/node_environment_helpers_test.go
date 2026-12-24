package banner_test

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestNodeEnvironmentHelpers verifies node_modules discovery and env assembly.
//
// Config files execute in a temporary loader directory, so the banner driver
// has to project nearby node_modules into that directory and into NODE_PATH.
// These helpers are intentionally small, but broken ordering would make
// package-local config dependencies fail only at runtime.
//
// 1. Discover nearest node_modules from nested config directories.
// 2. Build NODE_PATH while preserving existing entries and replacement logic.
// 3. Link node_modules into loader tempdirs and cover the symlink failure path.
//
// @evidence contracts/testing.md#behavioral-verification Banner helpers find nearest node_modules, compose NODE_PATH from the nearest node_modules and an existing or empty value, replace/append environment keys, create a real directory link and reject a conflicting node_modules file.
// @evidence contracts/testing.md#independent-expectations Authored directory topology and literal environment entries define expectations; os.SameFile independently observes the linked directory.
// @evidence contracts/testing.md#distinguishing-cases Existing/empty NODE_PATH with a nearby node_modules (existing value after a separator versus the directory alone), an empty NODE_PATH without one, replacement/append, valid/conflicting link and conditional absent ancestry differ. Ambient ancestors bypass the no-modules assertions.
// @evidence contracts/testing.md#execution-ownership TestNodeEnvironmentHelpers invokes owning environment/filesystem operations in-process; it executes no product host, evaluator or native producer. Its discoverable Go unit entry resides in test/unit.
func TestNodeEnvironmentHelpers(t *testing.T) {
  root := t.TempDir()
  project := filepath.Join(root, "project")
  nested := filepath.Join(project, "src", "config")
  nodeModules := filepath.Join(project, "node_modules")
  if err := os.MkdirAll(filepath.Join(nodeModules, "pkg"), 0o755); err != nil {
    t.Fatal(err)
  }
  if got := shared.BannerFindNearestNodeModules(nested); got != nodeModules {
    t.Fatalf("nearest node_modules mismatch: %q", got)
  }
  // Hermetic: a stray node_modules above the test temp dir (developer
  // machines have them at drive roots) is a legitimate discovery — only a
  // hit inside the fixture would be a bug.
  if got := shared.BannerFindNearestNodeModules(filepath.Join(root, "without-modules")); got != "" && strings.HasPrefix(got, root) {
    t.Fatalf("unexpected node_modules discovery: %q", got)
  }

  t.Setenv("NODE_PATH", "existing")
  env := bannerNodeConfigLoaderEnv(filepath.Join(nested, "banner.config.cjs"))
  nodePath := ""
  for _, entry := range env {
    if strings.HasPrefix(entry, "NODE_PATH=") {
      nodePath = strings.TrimPrefix(entry, "NODE_PATH=")
    }
  }
  expected := nodeModules + string(os.PathListSeparator) + "existing"
  if nodePath != expected {
    t.Fatalf("NODE_PATH mismatch: got %q expected %q", nodePath, expected)
  }
  // An empty NODE_PATH contributes no entry: the nearest node_modules stands
  // alone, with no trailing path-list separator.
  t.Setenv("NODE_PATH", "")
  emptyBase := ""
  for _, entry := range bannerNodeConfigLoaderEnv(filepath.Join(nested, "banner.config.cjs")) {
    if strings.HasPrefix(entry, "NODE_PATH=") {
      emptyBase = strings.TrimPrefix(entry, "NODE_PATH=")
    }
  }
  if emptyBase != nodeModules {
    t.Fatalf("NODE_PATH with an empty base mismatch: got %q expected %q", emptyBase, nodeModules)
  }
  // Without any node_modules the empty NODE_PATH stays empty. Hermetic for the
  // same reason as above: a stray ancestor node_modules is a legitimate hit.
  if shared.BannerFindNearestNodeModules(filepath.Join(root, "plain")) == "" {
    plain := "unset"
    for _, entry := range bannerNodeConfigLoaderEnv(filepath.Join(root, "plain", "banner.config.cjs")) {
      if strings.HasPrefix(entry, "NODE_PATH=") {
        plain = strings.TrimPrefix(entry, "NODE_PATH=")
      }
    }
    if plain != "" && plain != "unset" {
      t.Fatalf("NODE_PATH gained an entry without node_modules: %q", plain)
    }
  }

  replaced := bannerSetEnv([]string{"A=1", "NODE_PATH=old"}, "NODE_PATH", "new")
  if len(replaced) != 2 || replaced[1] != "NODE_PATH=new" {
    t.Fatalf("replace env mismatch: %#v", replaced)
  }
  appended := bannerSetEnv([]string{"A=1"}, "NODE_PATH", "new")
  if len(appended) != 2 || appended[1] != "NODE_PATH=new" {
    t.Fatalf("append env mismatch: %#v", appended)
  }

  // Hermetic for the same reason as above: with a stray ancestor
  // node_modules the call is a real link attempt, not a no-op.
  if shared.BannerFindNearestNodeModules(filepath.Join(root, "without-modules")) == "" {
    if err := bannerLinkNearestNodeModules(filepath.Join(root, "no-link"), filepath.Join(root, "without-modules")); err != nil {
      t.Fatalf("no node_modules link should be a no-op: %v", err)
    }
  }
  linkDir := filepath.Join(root, "loader")
  if err := os.MkdirAll(linkDir, 0o755); err != nil {
    t.Fatal(err)
  }
  if err := bannerLinkNearestNodeModules(linkDir, nested); err != nil {
    t.Fatal(err)
  }
  // A junction, the fallback without the symbolic link privilege, may be read
  // back in another spelling, so the two directories are compared.
  linked, linkedErr := os.Stat(filepath.Join(linkDir, "node_modules"))
  original, originalErr := os.Stat(nodeModules)
  if linkedErr != nil || originalErr != nil || !os.SameFile(linked, original) {
    t.Fatalf("node_modules link mismatch: linked=%v original=%v", linkedErr, originalErr)
  }
  failingLinkDir := filepath.Join(root, "loader-conflict")
  if err := os.MkdirAll(failingLinkDir, 0o755); err != nil {
    t.Fatal(err)
  }
  shared.WriteFile(t, filepath.Join(failingLinkDir, "node_modules"), "conflict")
  if err := bannerLinkNearestNodeModules(failingLinkDir, nested); err == nil || !strings.Contains(err.Error(), "link config node_modules") {
    t.Fatalf("expected symlink conflict error, got %v", err)
  }
}
