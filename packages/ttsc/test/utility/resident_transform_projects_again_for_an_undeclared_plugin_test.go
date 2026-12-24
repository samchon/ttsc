package ttsc_test

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestResidentTransformProjectsAgainForAnUndeclaredPlugin verifies that a
// resident host keeps no projected tree of a plugin that never declared its
// dependencies.
//
// Such a plugin may read any file while it transforms another one. A kept tree
// then answers with what the plugin made of a file before the edit it depended on.
//
//  1. Answer four sources under a plugin that strips debugger statements only
//     while some source asks for it, and declares nothing.
//  2. Let one source ask, then stop asking. Each time certify that source alone
//     and require another source's text to follow and every file to be projected.
//
// @evidence contracts/testing.md#behavioral-verification The public RunTransformServe loop answers each request, and its folded envelope is compared with a one-shot transform.
// @evidence contracts/testing.md#independent-expectations The plugin's rule states the text of the source nobody edited, and the project's four sources state the count.
// @evidence contracts/testing.md#distinguishing-cases The edit that starts the effect and the one that ends it each leave a kept tree wrong in another direction.
// @evidence contracts/testing.md#execution-ownership External Go unit over one temporary project with its own plugins. It starts no process.
func TestResidentTransformProjectsAgainForAnUndeclaredPlugin(t *testing.T) {
  resetLinkedPluginRegistry()
  t.Cleanup(resetLinkedPluginRegistry)
  projected := 0
  registerResidentPlugins(residentStripPlugin{asks: true, projected: &projected})
  root := residentTransformProject(t)
  host := startResidentTransform(t, root, residentPluginManifest)
  for _, step := range []struct {
    name, text string
    stripped   bool
  }{
    {"nobody asks", "", false},
    {"one source asks", "/* strip please */\nexport const a = 1;\n", true},
    {"it stops asking", "export const a = 1;\n", false},
  } {
    var request residentTransformRequest
    if step.text != "" {
      writeProjectFile(t, root, "src/a.ts", step.text)
      request = residentTransformRequest{
        Generation: host.generation, Changed: []string{filepath.Join(root, "src", "a.ts")}, Complete: true,
      }
    }
    projected = 0
    host.ask(step.name, request)
    if projected != 4 {
      t.Errorf("%s: %d files were projected, want 4", step.name, projected)
    }
    modules, _ := host.envelope["typescript"].(map[string]any)
    text, found := modules["src/b.ts"].(string)
    if !found || strings.Contains(text, "debugger") == step.stripped {
      t.Errorf("%s: b.ts reads %q, want stripped=%v", step.name, text, step.stripped)
    }
  }
}
