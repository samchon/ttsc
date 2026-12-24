package evidence

import (
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// rootedTypeScriptProgram places the project packages/backend in a workspace in
// memory. The Program holds every TypeScript file of the workspace.
func rootedTypeScriptProgram(
  t *testing.T,
  files map[string]string,
  config string,
) (string, graphConfig, []*shimast.SourceFile) {
  t.Helper()
  workspace := newMemoryProject("", files)
  workspace.root = filepath.Join(workspace.root, "packages", "backend")
  workspace.inputs.directory(workspace.root)
  return workspace.root, workspace.config(t, config), workspace.sources
}
