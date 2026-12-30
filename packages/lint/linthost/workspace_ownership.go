package linthost

import (
  "os"
  "path/filepath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// workspaceOwnership keeps the workspace ownership index of one project between
// its checks. Building the index probes every directory of the imported sources
// and their parents for package manifests.
//
// The index stands while its caller certifies that no path it consulted moved;
// the pnpm package membership is validated again by every check. A check that
// reuses it probes only the directories that are new to the Program. The index
// holds one entry per directory reached since it was built, and any change that
// is no edit of a source file drops it.
type workspaceOwnership struct {
  config    string
  workspace *workspaceProjects
  inputs    *consultedWorkspaceInputs
}

func (o *workspaceOwnership) clear() {
  *o = workspaceOwnership{}
}

// follow applies the changes reported since the previous check. Only an edit of
// a source file that ownership never consulted leaves the index standing: any
// other name can be a manifest, a link or a directory.
func (o *workspaceOwnership) follow(complete bool, changed []string) {
  if o.workspace == nil {
    return
  }
  if !complete {
    o.clear()
    return
  }
  for _, location := range changed {
    path, ok := residentCheckPath(location)
    if !ok || !isLintSourceFileName(path) || o.consulted(path) {
      o.clear()
      return
    }
    // A source suffix can also name a directory such as chart.js. Only
    // an ordinary file can leave the previously probed subtree intact.
    // A missing name or link cannot establish that fact (#3238).
    info, err := os.Lstat(path)
    if err != nil || !info.Mode().IsRegular() {
      o.clear()
      return
    }
    if physical := pathidentity.Location(path); physical != path && o.consulted(physical) {
      o.clear()
      return
    }
  }
}

func (o *workspaceOwnership) consulted(path string) bool {
  // Each directory traversed by owner consulted its workspace marker,
  // including a directory that the named file has since replaced.
  if _, ok := o.inputs.observed[filepath.Clean(path)]; ok {
    return true
  }
  _, traversed := o.inputs.observed[filepath.Join(path, "pnpm-workspace.yaml")]
  return traversed
}

// acquire returns the ownership index of config for one check, whose snapshot
// includes what the index consulted. A nil receiver keeps no index.
func (o *workspaceOwnership) acquire(config string, consulted *consultedWorkspaceInputs, discovery *pnpmDiscovery) (*workspaceProjects, error) {
  if o == nil {
    return discoverWorkspaceProjects(config, consulted, discovery)
  }
  if o.workspace == nil || o.config != config || !o.workspace.standing() {
    var reader *projectInputReader
    if consulted.next != nil {
      // The index outlives this check, so its proof is recorded apart.
      reader = newProjectInputReader(inputledger.New(consulted.next.compiler.FS))
    }
    inputs := newConsultedWorkspaceInputs(reader)
    consulted.ownership = inputs
    workspace, err := discoverWorkspaceProjects(config, inputs, discovery)
    if err != nil || workspace == nil {
      o.clear()
      return workspace, err
    }
    *o = workspaceOwnership{config: config, workspace: workspace, inputs: inputs}
    return workspace, nil
  }
  consulted.ownership = o.inputs
  return o.workspace, nil
}
