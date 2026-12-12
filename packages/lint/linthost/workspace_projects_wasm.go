//go:build js && wasm

package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// workspaceProjects has no state in the browser host, which checks one
// project against its virtual filesystem.
type workspaceProjects struct{}

// discoverWorkspaceProjects leaves the browser on its existing source scope.
// Workspace package resolution is native-only.
func discoverWorkspaceProjects(string, *consultedWorkspaceInputs, *pnpmDiscovery) (*workspaceProjects, error) {
  return nil, nil
}

func (*workspaceProjects) assignImplicitSource(string, bool) (string, bool) { return "", false }

func (*workspaceProjects) recordDelegated(string) {}

func (*workspaceProjects) configs() (string, []string) { return "", nil }

type pnpmDiscovery struct{}

type siblingLintState struct{}

func (*siblingLintState) clear() {}

func (*siblingLintState) invalidateTypeFindings() {}

func (*siblingLintState) prune([]*shimast.SourceFile) {}

func runSiblingWorkspaceLint(
  *program,
  *Engine,
  *workspaceProjects,
  *consultedWorkspaceInputs,
  map[string][]*shimast.SourceFile,
) ([]*Finding, []string, error) {
  return nil, nil, nil
}
