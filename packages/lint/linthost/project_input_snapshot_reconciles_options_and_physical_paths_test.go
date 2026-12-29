package linthost

import (
  "encoding/json"
  "path/filepath"
  "slices"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestProjectInputSnapshotReconcilesOptionsAndPhysicalPaths verifies each
// publication is a replacement snapshot rooted in physical filesystem
// identity.
//
// A host must be able to discard old option-derived dependencies after a
// config change, and two lexical spellings of a linked project must not create
// separate watcher ownership. The project is selected through a directory link.
//
//  1. Publish an initial exact path and glob from enabled rule options.
//  2. Publish a replacement config with different patterns.
//  3. Assert no old pattern leaks and the snapshot uses the real project root.
//
// @evidence contracts/testing.md#behavioral-verification Actual successive project input publications replace old Markdown/JSON patterns with new Markdown/YAML patterns and share the physical root, although the selected root is a real directory link.
// @evidence contracts/testing.md#independent-expectations Authored old/new relative patterns and standard-library EvalSymlinks of the physical temporary directory specify the exact first and replacement lists without a path function of the product.
// @evidence contracts/testing.md#distinguishing-cases Different files/glob extensions distinguish replacing from accumulating old dependencies; the linked root distinguishes the physical project from the spelling it was selected by.
// @evidence contracts/testing.md#execution-ownership Real resolver binding, public publisher and native temporary filesystem identity execute in-process with cleanup. The link is a junction where Windows refuses a symlink; no watcher, native plugin producer or installed consumer is claimed.
func TestProjectInputSnapshotReconcilesOptionsAndPhysicalPaths(t *testing.T) {
  physicalRoot := t.TempDir()
  selectedRoot := filepath.Join(t.TempDir(), "linked-project")
  linkDirectory(t, physicalRoot, selectedRoot)

  name := projectInputSnapshotRule{}.Name()

  collect := func(file, glob string) ProjectInputSnapshot {
    t.Helper()
    resolver, err := bindProjectRuleResolver(&ConfigStore{
      entries: []ConfigEntry{{
        BaseDir: physicalRoot,
        Rules:   RuleConfig{name: SeverityError},
        Options: RuleOptionsMap{name: json.RawMessage(
          `{"file":` + quotedJSON(file) + `,"glob":` + quotedJSON(glob) + `}`,
        )},
      }},
    })
    if err != nil {
      t.Fatalf("bind project rules: %v", err)
    }
    snapshot, err := collectProjectInputs(
      resolver,
      publicrule.ProjectIdentity{PhysicalProjectRoot: selectedRoot},
    )
    if err != nil {
      t.Fatalf("collect project inputs: %v", err)
    }
    return snapshot
  }

  first := collect("docs/old.md", "api/old/**/*.json")
  second := collect("docs/new.md", "api/new/**/*.yaml")
  physical, err := filepath.EvalSymlinks(physicalRoot)
  if err != nil {
    t.Fatal(err)
  }
  root := filepath.ToSlash(physical)
  for _, row := range []struct {
    name       string
    snapshot   ProjectInputSnapshot
    file, glob string
  }{
    {"first", first, root + "/docs/old.md", root + "/api/old/**/*.json"},
    {"replacement", second, root + "/docs/new.md", root + "/api/new/**/*.yaml"},
  } {
    if row.snapshot.Root != root {
      t.Errorf("%s root = %q, want %q", row.name, row.snapshot.Root, root)
    }
    if !slices.Equal(row.snapshot.Files, []string{row.file}) {
      t.Errorf("%s files = %q, want %q", row.name, row.snapshot.Files, row.file)
    }
    if !slices.Equal(row.snapshot.Globs, []string{row.glob}) {
      t.Errorf("%s globs = %q, want %q", row.name, row.snapshot.Globs, row.glob)
    }
  }
}

func quotedJSON(value string) string {
  encoded, _ := json.Marshal(value)
  return string(encoded)
}
