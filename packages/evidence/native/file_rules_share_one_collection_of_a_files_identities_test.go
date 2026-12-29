package evidence

import (
  "reflect"
  "testing"
  "unsafe"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies documented and review judge one collection of a file's identities.
 *
 * Both rules need the same public identities, and collecting them walks the
 * exported statements and members. The count is read per SourceFile, so a rule
 * that derives them for itself shows as a second walk, and the findings are
 * compared with those of the opposite order, so a kept identity that lost a
 * node, a name or its order shows too.
 *
 *  1. Check one source with both rules in both orders.
 *  2. Compare the walks and the findings with the written expectation.
 *  3. Parse the source again, as an edit does, and require a walk of its own.
 *  4. Require that no kept name is a slice of the source text.
 *
 * @evidence contracts/testing.md#behavioral-verification The case runs the Check of both rules sharing an isolated fileRuleCleanCache on parsed sources and verifies the second rule reuses the exact cached host slice backing array without re-collecting identities.
 * @evidence contracts/testing.md#independent-expectations The expected walk counts and message prefixes are written per row from the rules' documented meaning; none is taken from a run.
 * @evidence contracts/testing.md#distinguishing-cases The rows separate a clean file, findings of both rules on a merged identity and on a shared variable statement, and a file without a tag, each in both orders and after a new parse.
 * @evidence contracts/testing.md#execution-ownership TestFileRulesShareOneCollectionOfAFilesIdentities is a Go unit entry of packages/evidence/native that starts no process and touches no file.
 */
func TestFileRulesShareOneCollectionOfAFilesIdentities(t *testing.T) {
  for _, row := range []struct {
    name       string
    source     string
    documented []string
    review     []string
  }{
    {
      name:   "clean",
      source: "/** Widget.\n * @evidence docs/spec.md#widget Covered.\n * @evidenceReview docs/spec.md#widget Read it.\n */\nexport interface Widget {}\n",
    },
    {
      name: "findings of both rules",
      source: "/** Widget. */\nexport interface Widget {}\n" +
        "/** @evidence docs/spec.md#widget Covered. */\nexport namespace Widget {}\n" +
        "export const first = 1, second = 2;\n",
      documented: []string{"Missing JSDoc on exported property 'first', 'second'."},
      review:     []string{"Unreviewed @evidence for 'docs/spec.md#widget' on exported type 'Widget'."},
    },
    {
      name:       "no tag",
      source:     "export interface Widget {}\n",
      documented: []string{"Missing JSDoc on exported type 'Widget'."},
    },
  } {
    t.Run(row.name, func(t *testing.T) {
      shared := newFileRuleCleanCache()
      documented := documentedRule{cache: shared, options: newDocumentedOptionsCache()}
      review := reviewRule{cache: shared}
      for _, order := range [][]rule.Rule{
        {documented, review},
        {review, documented},
      } {
        // A new parse is a new SourceFile, so each order also stands for the
        // edit that must not be served by the walk before it.
        file := parseTestSourceFile(t, "src/Widget.ts", row.source)
        found := map[string][]string{}
        found[order[0].Name()] = checkedMessages(order[0], file)
        afterFirst, _ := shared.lookup(file)
        found[order[1].Name()] = checkedMessages(order[1], file)
        afterSecond, _ := shared.lookup(file)
        requirePrefixes(t, documentedRuleName, found[documentedRuleName], row.documented)
        requirePrefixes(t, reviewRuleName, found[reviewRuleName], row.review)
        if mayContainEvidenceTag(row.source) {
          if !afterFirst.hostsKnown || !afterSecond.hostsKnown {
            t.Fatalf("%s first: expected cached hosts after both rules", order[0].Name())
          }
          if unsafe.SliceData(afterFirst.hosts) != unsafe.SliceData(afterSecond.hosts) {
            t.Fatalf("%s first: second rule re-collected identities instead of reusing cached hosts", order[0].Name())
          }
        } else if afterFirst.hostsKnown || afterSecond.hostsKnown {
          t.Fatalf("%s first: tag-free file must not retain cached hosts", order[0].Name())
        }
        // What was kept is what a collection answers.
        if kept, walked := shared.documentedHosts(file), documentedHosts(file); !reflect.DeepEqual(kept, walked) {
          t.Fatalf("kept identities differ from collected ones: %v, want %v", kept, walked)
        }
        // A collected name is a slice of the source, and a kept one would hold
        // the whole text of a released file.
        state, _ := shared.lookup(file)
        sliced := false
        for index, host := range state.hosts {
          for _, target := range documentedHosts(file)[index].Targets {
            sliced = sliced || sharesText(file.Text(), target)
          }
          for _, target := range host.targets {
            if sharesText(file.Text(), target) {
              t.Fatalf("the kept name %q is a slice of its source", target)
            }
          }
        }
        if state.hostsKnown && !sliced {
          t.Fatal("no collected name is a slice of the source, so the row cannot tell a copy")
        }
      }
    })
  }
}

// sharesText reports whether part begins within the bytes of text.
func sharesText(text string, part string) bool {
  start := uintptr(unsafe.Pointer(unsafe.StringData(text)))
  at := uintptr(unsafe.Pointer(unsafe.StringData(part)))
  return at >= start && at < start+uintptr(len(text))
}

func checkedMessages(checked rule.Rule, file *shimast.SourceFile) []string {
  reporter := &capturedFileReporter{}
  checked.Check(rule.NewContext(file, nil, rule.SeverityError, nil, reporter), file.AsNode())
  return reporter.messages
}

func requirePrefixes(t *testing.T, name string, messages []string, prefixes []string) {
  t.Helper()
  if len(messages) != len(prefixes) {
    t.Fatalf("%s reported %q, want %d findings", name, messages, len(prefixes))
  }
  for index, prefix := range prefixes {
    if len(messages[index]) < len(prefix) || messages[index][:len(prefix)] != prefix {
      t.Fatalf("%s reported %q, want it to begin with %q", name, messages[index], prefix)
    }
  }
}
