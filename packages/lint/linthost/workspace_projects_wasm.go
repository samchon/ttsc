//go:build js && wasm

package linthost

// workspaceProjects has no state in the browser host, which checks one
// project against its virtual filesystem.
type workspaceProjects struct{}

// discoverWorkspaceProjects leaves the browser on its existing source scope.
// Separate workspace builds are owned by the native CLI launcher.
func discoverWorkspaceProjects(string, *consultedWorkspaceInputs, *pnpmDiscovery) (*workspaceProjects, error) {
  return nil, nil
}

func (*workspaceProjects) skipConsumerLint(string, bool) bool { return false }

func (*workspaceProjects) configs() (string, []string) { return "", nil }

type pnpmDiscovery struct{}
