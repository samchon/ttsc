//go:build !js || !wasm

package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestWorkspaceManifestThatCannotBeReadEndsTheCheck verifies that a project
// below an unreadable workspace manifest gets no answer about its packages.
//
// The check took such a workspace for one without packages. It then linted the
// sources of a sibling with the rules of the consumer and reported success.
//
//  1. Put a folder in the place of a `pnpm-workspace.yaml`, below a workspace
//     that lists the same project. Require an error that names the folder, and
//     its record for the watch.
//  2. Reach a project of another tree through a link below that folder. The
//     manifest beside the link is asked for first and fails the same way.
//  3. Take the folder away. The workspace further up answers.
//
// @evidence contracts/testing.md#behavioral-verification The lookup that every workspace check starts with reads the authored tree itself.
// @evidence contracts/testing.md#independent-expectations No system reads a folder as a file, so the failure is known from the tree, and so is the root that answers without it.
// @evidence contracts/testing.md#distinguishing-cases The same project has an answer once the folder is gone, which separates an unreadable manifest from a missing one. The physical place of the linked project has no workspace.
// @evidence contracts/testing.md#execution-ownership One temporary tree and a supplied package listing. No process runs.
func TestWorkspaceManifestThatCannotBeReadEndsTheCheck(t *testing.T) {
  root := realProjectPath(t.TempDir())
  outer := filepath.Join(root, "workspace")
  inner := filepath.Join(outer, "inner")
  unreadable := filepath.Join(inner, "pnpm-workspace.yaml")
  project := filepath.Join(inner, "app")
  writeFile(t, filepath.Join(outer, "pnpm-workspace.yaml"), "packages:\n  - inner/app\n")
  writeFile(t, filepath.Join(project, "package.json"), "{}\n")
  writeFile(t, filepath.Join(project, "tsconfig.json"), "{}\n")
  external := filepath.Join(root, "external")
  writeFile(t, filepath.Join(external, "tsconfig.json"), "{}\n")
  linkDirectory(t, external, filepath.Join(inner, "linked"))
  if err := os.Mkdir(unreadable, 0o755); err != nil {
    t.Fatal(err)
  }

  for _, directory := range []string{project, filepath.Join(inner, "linked")} {
    inputs := newConsultedWorkspaceInputs(nil)
    projects, err := discoverWorkspaceProjects(filepath.Join(directory, "tsconfig.json"), inputs, suppliedPackages())
    if projects != nil || err == nil || !strings.Contains(err.Error(), "@ttsc/lint: read "+unreadable+": ") {
      t.Errorf("%s: projects %+v (%v), want an error that names the manifest", directory, projects, err)
    }
    if got := inputs.observed[unreadable]; got != "unavailable" {
      t.Errorf("%s: the watch learns %q of the manifest, want unavailable", directory, got)
    }
  }

  if err := os.Remove(unreadable); err != nil {
    t.Fatal(err)
  }
  projects, err := discoverWorkspaceProjects(filepath.Join(project, "tsconfig.json"), newConsultedWorkspaceInputs(nil), suppliedPackages())
  if err != nil || projects == nil || projects.root != outer {
    t.Errorf("without the folder: %+v (%v), want the workspace %s", projects, err, outer)
  }
}
