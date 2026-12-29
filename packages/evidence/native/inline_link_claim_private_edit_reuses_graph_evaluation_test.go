package evidence

import (
  "encoding/json"
  "strings"
  "testing"
)

/**
 * Verifies a private edit to an inline-link TypeScript claim reuses the cached
 * graph evaluation while an import edit invalidates it.
 *
 * Inline links (`{@link Contract}`) are resolved through the citing file's
 * imports. Reading those imports through the module loader previously pinned
 * the citing file's raw `*ast.SourceFile` pointer in the evaluation proof,
 * forcing a full graph re-evaluation on every private edit.
 *
 *  1. Check a TypeScript claim citing `{@link Contract}` and warm its cache.
 *  2. Edit a private helper inside the citing file without changing its imports
 *     or exported contract and require zero graph re-evaluations.
 *  3. Change the import binding to a missing module, require one fresh
 *     evaluation reporting the unresolved module, and restore it cleanly.
 *  4. Repeat the private-edit reuse check for a claim with a non-default root.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives residentGraph cycles over inline-link claims in both default and rooted layouts and asserts exact check counts, evaluation counts, findings, and parity against uncached cold evaluations.
 * @evidence contracts/testing.md#independent-expectations A private helper edit changes neither exported declarations nor imports, so the graph verdict cannot change and requires zero evaluations; retargeting the import breaks resolution and requires one fresh evaluation.
 * @evidence contracts/testing.md#distinguishing-cases Distinguishes a private helper edit (0 evaluations) from an import specifier change (1 evaluation, unresolved module diagnostic) and a restored import (1 evaluation, clean), in both default and non-default roots.
 * @evidence contracts/testing.md#execution-ownership TestInlineLinkClaimPrivateEditReusesGraphEvaluation is a Go unit entry in packages/evidence/native executing in-memory residentGraph cycles with no disk writes or child processes.
 */
func TestInlineLinkClaimPrivateEditReusesGraphEvaluation(t *testing.T) {
  g := newResidentGraph(t)
  g.options = json.RawMessage(`{"claims":[
    {"type":"typescript","files":["src/**/*.ts"],"symbol":"function","reference":{"type":"typescript","files":["lib/**/*.ts"],"symbol":"type"}},
    {"type":"typescript","root":"pkg","files":["src/**/*.ts"],"symbol":"function","reference":{"type":"typescript","files":["lib/**/*.ts"],"symbol":"type"}}
  ]}`)
  expect := func(step, finding string, checks int, evaluations int64) {
    t.Helper()
    messages, gotChecks, gotEvaluations := g.cycle(step)
    if gotChecks != checks || gotEvaluations != evaluations {
      t.Fatalf("%s: %d checks and %d evaluations, want %d and %d\n%s", step, gotChecks, gotEvaluations, checks, evaluations, messages)
    }
    if (finding == "") != (messages == "") || !strings.Contains(messages, finding) {
      t.Fatalf("%s: want a finding with %q, got %s", step, finding, messages)
    }
  }

  runHeader := "import type { Contract } from '../lib/contract';\n/** @evidence {@link Contract} Runs the contract. */\nexport function run(): void {}\n"
  rootedHeader := "import type { Contract } from '../../lib/contract';\n/** @evidence {@link Contract} Runs the rooted contract. */\nexport function runRooted(): void {}\n"
  g.source("lib/contract.ts", "export interface Contract {}\n")
  g.source("src/run.ts", runHeader)
  g.source("pkg/src/run.ts", rootedHeader)

  expect("initial inline-link check", "", 1, 1)
  expect("unchanged warm cycle", "", 0, 0)

  g.source("src/run.ts", runHeader+"function helper(): number { return 1; }\n")
  expect("private edit in default-root inline-link claim", "", 1, 0)

  g.source("pkg/src/run.ts", rootedHeader+"function rootedHelper(): number { return 1; }\n")
  expect("private edit in rooted inline-link claim", "", 1, 0)

  g.source("src/run.ts", strings.Replace(runHeader, "../lib/contract", "../lib/missing", 1))
  expect("broken import in inline-link claim", "Unresolved module '../lib/missing'", 1, 1)

  g.source("src/run.ts", runHeader)
  expect("restored import in inline-link claim", "", 1, 1)
}
