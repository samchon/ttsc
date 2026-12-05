package evidence

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// TestFileLinksRefreshBothHostKinds verifies that a renamed member in an
// explicitly selected ancestor file reaches the next graph check through both
// types of file link.
//
// Each check parses that file again, so a process-level cache keyed by its path
// would fail here. Resident and watched delivery belong to the evidence
// consumer boundary.
//
//  1. Cite an external member from a Markdown heading and a TypeScript host.
//  2. Rename the member in place and require a finding assigned to each host.
//  3. Update the two citations and require the same graph to recover.
//
// @evidence contracts/testing.md#behavioral-verification The real graph rule opens the same external TypeScript path for both relative links. After the member rename, both hosts must receive the missing-member diagnostic and the new member remains owed.
// @evidence contracts/testing.md#independent-expectations The authored external member begins as read and becomes fetch. The Markdown and TypeScript names and expected error are independent of any prior graph output.
// @evidence contracts/testing.md#distinguishing-cases Both Markdown and TypeScript must succeed before the rename, both must fail after it and both must recover when their citations change. The external file path is unchanged throughout.
// @evidence contracts/testing.md#execution-ownership This untagged Go test calls the native graph rule at a prepared project root and uses an actual sibling file. It needs no package assembly, subprocess, or running watcher; the evidence consumer boundary owns resident refresh.
func TestFileLinksRefreshBothHostKinds(t *testing.T) {
  workspace := t.TempDir()
  project := filepath.Join(workspace, "project")
  external := filepath.Join(workspace, "api")
  if err := os.Mkdir(external, 0o755); err != nil {
    t.Fatal(err)
  }
  writeTarget := func(member string) {
    t.Helper()
    if err := os.WriteFile(filepath.Join(external, "example.ts"), []byte("export class Target { static "+member+" = 1; }"), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  files := map[string]string{
    "docs/review.md": "## Review\n<!-- @link ../../api/example.ts#Target.read Reviews the operation. -->\n",
    "src/review.ts":  "/** @link ../../api/example.ts#Target.read Reviews the operation. */\nexport interface Review {}\n",
  }
  const config = `{"claims":[
  {"type":"markdown","files":["docs/review.md"],"symbol":"h2","reference":{"type":"typescript","root":"../api","files":["*.ts"],"symbol":"property"}},
  {"type":"typescript","files":["src/review.ts"],"symbol":"type","reference":{"type":"typescript","root":"../api","files":["*.ts"],"symbol":"property"}}
]}`
  check := func() []string {
    t.Helper()
    return runIndexRuleAtSeverity(t, project, files, config, rule.SeverityError).messages
  }

  writeTarget("read")
  assertNoProblems(t, check())
  writeTarget("fetch")
  messages := check()
  for _, host := range []string{"docs/review.md", "src/review.ts"} {
    found := false
    for _, message := range messages {
      if strings.Contains(message, host) && strings.Contains(message, "Missing TypeScript evidence member") {
        found = true
        break
      }
    }
    if !found {
      t.Errorf("%s did not report the stale link: %v", host, messages)
    }
    files[host] = strings.Replace(files[host], "#Target.read", "#Target.fetch", 1)
  }
  assertProblemContains(t, messages, "Missing acknowledgement for 'Target.fetch'")
  assertNoProblems(t, check())
}
