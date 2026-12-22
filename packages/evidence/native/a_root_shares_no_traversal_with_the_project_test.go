package evidence

import (
  "encoding/json"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

/**
 * Verifies one folder selected by a root and by project globs is traversed
 * apart for each.
 *
 * Both selections name the same entry. A project reference follows a re-export
 * wherever it leads, while a rooted one refuses a module outside its root, so
 * sharing one traversal gives one of them the answer of the other.
 *
 * 1. Let an entry forward a module that lies outside its folder.
 * 2. Select the folder both ways in one claim, in both orders.
 * 3. Require the project reference to owe both functions and the root to refuse.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over one claim with both references, and the complete list of messages is compared.
 * @evidence contracts/testing.md#independent-expectations The entry declares one function and forwards another. The project reference reaches both, and the declared root holds only the first, so its re-export cannot be judged.
 * @evidence contracts/testing.md#distinguishing-cases The references ask in both orders, because a shared traversal belongs to whichever asked first.
 * @evidence contracts/testing.md#execution-ownership TestARootSharesNoTraversalWithTheProject is a Go unit entry in the native test process over t.TempDir.
 */
func TestARootSharesNoTraversalWithTheProject(t *testing.T) {
  const (
    local  = `{"type":"typescript","files":["api/*.ts"],"symbol":"function"}`
    rooted = `{"type":"typescript","root":"api","files":["*.ts"],"symbol":"function"}`
  )
  for name, references := range map[string]string{
    "project first": local + "," + rooted,
    "root first":    rooted + "," + local,
  } {
    t.Run(name, func(t *testing.T) {
      g := &residentGraph{t: t, root: linkedPopulationWorkspace(t), sources: map[string]*shimast.SourceFile{}}
      g.options = json.RawMessage(`{"claims":[{"type":"typescript","files":["src/*.ts"],"symbol":"function","reference":[` + references + `]}]}`)
      g.source("src/run.ts", "export function run(): void {}\n")
      g.source("api/index.ts", "export * from '../outside';\nexport function inside(): void {}\n")
      g.source("outside.ts", "export function outside(): void {}\n")
      reporter, _ := g.check()
      messages := strings.Join(reporter.messages, "\n")
      if len(reporter.messages) != 3 {
        t.Errorf("want 3 messages, got %q", reporter.messages)
      }
      for _, want := range []string{
        "Missing acknowledgement for 'inside'",
        "Missing acknowledgement for 'outside'",
        "the re-export leaves the explicitly configured root",
      } {
        if !strings.Contains(messages, want) {
          t.Errorf("no message contains %q\n%s", want, messages)
        }
      }
    })
  }
}
