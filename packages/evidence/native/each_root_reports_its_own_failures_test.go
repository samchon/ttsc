package evidence

import (
  "encoding/json"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

/**
 * Verifies every rooted reference reports the modules it could not load, and
 * those alone.
 *
 * References share the parsed files of one evaluation. The cause of a refused
 * read must reach each reference that selects the file, although only the first
 * one reads it, and must not reach a reference over another root.
 *
 * 1. Refuse the read of one module below a root.
 * 2. Select it by two glob sets, beside a root whose module can be read.
 * 3. Require one failure for each of the two references and none for the third.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs with a reader that refuses one path, and the load failures are counted.
 * @evidence contracts/testing.md#independent-expectations Two references select the refused module, so two failures are due.
 * @evidence contracts/testing.md#distinguishing-cases One failure means the second reference lost its cause, and three mean the readable root received it.
 * @evidence contracts/testing.md#execution-ownership TestEachRootReportsItsOwnFailures is a Go unit entry in the native test process over t.TempDir; the refusal is an answer of the supplied reader.
 */
func TestEachRootReportsItsOwnFailures(t *testing.T) {
  g := &residentGraph{t: t, root: linkedPopulationWorkspace(t), sources: map[string]*shimast.SourceFile{}, host: newRefusingInputs("api/index.ts")}
  g.options = json.RawMessage(`{"claims":[{"type":"typescript","files":["src/*.ts"],"symbol":"function","reference":[
    {"type":"typescript","root":"api","files":["index.ts"],"symbol":"function"},
    {"type":"typescript","root":"api","files":["*.ts"],"symbol":"function"},
    {"type":"typescript","root":"lib","files":["*.ts"],"symbol":"function"}
  ]}]}`)
  g.source("src/run.ts", "export function run(): void {}\n")
  g.write("api/index.ts", "export function api(): void {}\n")
  g.write("lib/index.ts", "export function lib(): void {}\n")
  reporter, _ := g.check()
  for name, want := range map[string]int{"reference 1 (": 1, "reference 2 (": 1, "reference 3 (": 0} {
    found := 0
    for _, message := range reporter.messages {
      if strings.Contains(message, name) && strings.Contains(message, "could not load TypeScript module 'api/index.ts'") {
        found++
      }
    }
    if found != want {
      t.Errorf("'%s' reports %d failures, want %d\n%s", name, found, want, strings.Join(reporter.messages, "\n"))
    }
  }
}
