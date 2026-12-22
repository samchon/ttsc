package evidence

import (
  "encoding/json"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

/**
 * Verifies a rooted reference takes no installed package, from the disk or from
 * the Program.
 *
 * The walk skips `node_modules`, but a package that ships its sources is part
 * of the Program. Its modules once matched a broad glob, were refused as
 * outside the root, and left the whole reference unjudged.
 *
 * 1. Root a reference at a folder with a package below it, installed on disk.
 * 2. Put that package, a saved module and an unsaved module into the Program.
 * 3. Require only the modules of the folder to be owed.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs with Program sources that lie below the declared root, and the complete list of messages is compared.
 * @evidence contracts/testing.md#independent-expectations Each module exports one property named after itself, so the messages name exactly the modules that were selected.
 * @evidence contracts/testing.md#distinguishing-cases The package on disk alone and in the Program must give the same answer, while a module that only the Program holds is still owed. A folder whose name merely contains the reserved name is no package.
 * @evidence contracts/testing.md#execution-ownership TestARootLeavesOutWhatIsInstalledBelowIt is a Go unit entry in the native test process over t.TempDir.
 */
func TestARootLeavesOutWhatIsInstalledBelowIt(t *testing.T) {
  g := &residentGraph{t: t, root: linkedPopulationWorkspace(t), sources: map[string]*shimast.SourceFile{}}
  g.options = json.RawMessage(`{"claims":[{"type":"typescript","files":["src/*.ts"],"symbol":"function","reference":{"type":"typescript","root":"api","files":["**/*.ts"],"symbol":"property"}}]}`)
  g.source("src/run.ts", "export function run(): void {}\n")
  g.source("api/saved.ts", "export const saved = 1;\n")
  g.overlay("api/unsaved.ts", "export const unsaved = 1;\n")
  g.source("api/old_node_modules/kept.ts", "export const kept = 1;\n")
  g.write("api/node_modules/dep/index.ts", "export const dep = 1;\n")
  for _, step := range []string{"on disk", "in the Program"} {
    reporter, _ := g.check()
    messages := strings.Join(reporter.messages, "\n")
    if len(reporter.messages) != 3 {
      t.Errorf("a package %s: want 3 messages, got %q", step, reporter.messages)
    }
    for _, name := range []string{"saved", "unsaved", "kept"} {
      if !strings.Contains(messages, "Missing acknowledgement for '"+name+"'") {
        t.Errorf("a package %s: '%s' is not owed\n%s", step, name, messages)
      }
    }
    g.source("api/node_modules/dep/index.ts", "export const dep = 1;\n")
  }
}
