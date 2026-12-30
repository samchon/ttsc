package evidence

import (
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies a claim with an unread file accuses none of its citations.
 *
 * The unread file may hold the host that answers, so neither a missing
 * acknowledgement nor a citation without a part in the claim is known.
 *
 * 1. Let one claim cite a section that only another claim selects.
 * 2. Require its missing acknowledgement and the citation without a part.
 * 3. Refuse the read of a sibling file and require that failure alone.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over Markdown files in memory, once with a reader that refuses one of them, and each run requires its complete list of messages.
 * @evidence contracts/testing.md#independent-expectations The first claim selects section one and cites section two, which follows from the two documents. The refusal is an answer of the supplied reader.
 * @evidence contracts/testing.md#distinguishing-cases The same project differs only in the refused file. The second claim is readable and settled in both runs, so it adds no message.
 * @evidence contracts/testing.md#execution-ownership TestAClaimThatCannotReadItsFilesAccusesNoCitation is a Go unit entry in the native test process.
 */
func TestAClaimThatCannotReadItsFilesAccusesNoCitation(t *testing.T) {
  const config = `{"claims":[
    {"type":"markdown","files":["docs/first/*.md"],"symbol":"h2","reference":{"type":"markdown","files":["spec/one.md"],"symbol":"h2"}},
    {"type":"markdown","files":["docs/second/*.md"],"symbol":"h2","reference":{"type":"markdown","files":["spec/two.md"],"symbol":"h2"}}
  ]}`
  project := newMemoryProject("", map[string]string{
    "docs/first/answer.md":  "## Answer\n<!-- @evidence spec/two.md#two Answers the second section. -->\n",
    "docs/first/unread.md":  "## Unread\n",
    "docs/second/answer.md": "## Answer\n<!-- @evidence spec/two.md#two Answers its own section. -->\n",
    "spec/one.md":           "## One {#one}\n",
    "spec/two.md":           "## Two {#two}\n",
  })
  readable := project.check(config, rule.SeverityError).messages
  if len(readable) != 2 {
    t.Fatalf("want two messages, got %q", readable)
  }
  assertProblemContains(t, readable, "Missing acknowledgement for 'spec/one.md#one'")
  assertProblemContains(t, readable, "Non-participating @evidence target 'spec/two.md#two' at docs/first/answer.md:2")

  project.reader = newRefusingInputs("docs/first/unread.md", project.inputs)
  assertReported(t, project.check(config, rule.SeverityError).messages, "could not read Markdown file 'docs/first/unread.md'")
}
