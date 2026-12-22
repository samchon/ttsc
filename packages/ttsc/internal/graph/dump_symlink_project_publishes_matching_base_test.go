package graph

import (
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestDumpSymlinkProjectPublishesMatchingBase verifies relative wire paths and
// the published project coordinate share one canonical filesystem base.
//
// The directory link is a junction on Windows, which the graph kept as part of
// the path (samchon/ttsc#2719). A raw linked cwd combined with canonical source paths makes `../` siblings,
// missing literal roots and a symlinked relative tsconfig resolve incorrectly
// unless project publication and path mapping use the same physical root.
//
//  1. Select a real project directory through a link and add sibling inputs.
//  2. Map an existing sibling, a missing child and a relative config symlink.
//  3. Require stable coordinates and a canonical published project base.
//
// @evidence contracts/testing.md#behavioral-verification An actual directory link and file symlink feed newDumpPathMapper and NewDump, then SameFile checks the sibling resolved from the published project base.
// @evidence contracts/testing.md#independent-expectations The physical directory, sibling source and linked config are independently created fixture objects; the project's own directory, which no link of the fixture precedes, and literal wire coordinates define the answers.
// @evidence contracts/testing.md#distinguishing-cases A directory alias, a real config-file symlink, a sibling and a missing child distinguish canonical base publication from lexical path joining. The alias is a junction on Windows, which filepath.EvalSymlinks leaves in the path.
// @evidence contracts/testing.md#execution-ownership This Go unit entry calls the owning path mapper and dump constructor directly with actual temporary links and SameFile observations; no compiler Program, artifact build or product host runs. A Windows account without the right to a file symlink loses that row only: the config is then a missing file of the project.
func TestDumpSymlinkProjectPublishesMatchingBase(t *testing.T) {
  root := t.TempDir()
  realRoot := filepath.Join(root, "real")
  project := filepath.Join(realRoot, "pkg")
  configDir := filepath.Join(realRoot, "config")
  if err := os.MkdirAll(project, 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.MkdirAll(configDir, 0o755); err != nil {
    t.Fatal(err)
  }
  shared := filepath.Join(realRoot, "shared.ts")
  config := filepath.Join(configDir, "tsconfig.json")
  if err := os.WriteFile(shared, []byte("export const shared = true;\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(config, []byte("{}\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  alias := filepath.Join(root, "project-link")
  linkDirectory := os.Symlink
  if runtime.GOOS == "windows" {
    linkDirectory = func(target, link string) error { return windowsjunction.Create(link, target) }
  }
  if err := linkDirectory(project, alias); err != nil {
    t.Fatal(err)
  }
  // An account of Windows may be refused a file link. The config is then missing
  // and keeps its place in the project.
  wantConfig := "../config/tsconfig.json"
  if err := os.Symlink(config, filepath.Join(project, "tsconfig.json")); err != nil {
    if runtime.GOOS != "windows" {
      t.Fatal(err)
    }
    wantConfig = "tsconfig.json"
  }

  mapper := newDumpPathMapper(alias)
  if wire := mapper.mapPath(shared); wire != "../shared.ts" {
    t.Fatalf("sibling wire path = %q, want ../shared.ts", wire)
  }
  if wire := mapper.mapPath(filepath.Join(alias, "src", "new.ts")); wire != "src/new.ts" {
    t.Fatalf("missing-root wire path = %q, want src/new.ts", wire)
  }
  if wire := mapper.mapPath("tsconfig.json"); wire != wantConfig {
    t.Fatalf("relative config wire path = %q, want %s", wire, wantConfig)
  }
  if err := mapper.err(); err != nil {
    t.Fatalf("mapping the owned alias fixture failed: %v", err)
  }
  dump, err := NewDump(&Graph{Nodes: map[string]*Node{}}, alias, "tsconfig.json", nil, nil, DumpOrigin{})
  if err != nil {
    t.Fatal(err)
  }
  physicalProject, err := filepath.EvalSymlinks(project)
  if err != nil {
    t.Fatal(err)
  }
  if filepath.Clean(filepath.FromSlash(dump.Project)) != filepath.Clean(physicalProject) {
    t.Fatalf("published project = %q, want %q", dump.Project, physicalProject)
  }
  resolvedSibling := filepath.Clean(filepath.Join(filepath.FromSlash(dump.Project), filepath.FromSlash("../shared.ts")))
  resolvedSiblingInfo, err := os.Stat(resolvedSibling)
  if err != nil {
    t.Fatal(err)
  }
  sharedInfo, err := os.Stat(shared)
  if err != nil {
    t.Fatal(err)
  }
  if !os.SameFile(resolvedSiblingInfo, sharedInfo) {
    t.Fatalf("published base resolves sibling to %q, want %q", resolvedSibling, shared)
  }
  if dump.Tsconfig != wantConfig {
    t.Fatalf("published tsconfig = %q, want %s", dump.Tsconfig, wantConfig)
  }
}
