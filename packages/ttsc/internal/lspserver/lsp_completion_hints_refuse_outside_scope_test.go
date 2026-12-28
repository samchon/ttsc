package lspserver

import (
  "slices"
  "testing"
)

// TestLSPCompletionHintsRefuseOutsideScope pins the negative twin.
//
// A line prefix alone cannot tell `@evidence` in a doc comment from
// `@Injectable` above a class — both end in `@`. Scope is what separates them,
// and a corpus that ignored it would fire in every decorator position. An
// unknown scope is refused for the same reason: a hint from a newer plugin than
// this host must contribute nothing rather than fire everywhere.
//
//  1. Ask the same line outside a JSDoc block.
//  2. Ask with a scope this host does not know.
//  3. Assert silence in both.
//
// @evidence contracts/testing.md#behavioral-verification The same supplied @Inj line and hint yields evidence with inJSDoc=true but no items with false; an authored unknown scope and empty-trigger/nil-item corpus also yield no items. This observes admission booleans, not actual decorator/JSDoc lexical classification or completion publication.
// @evidence contracts/testing.md#independent-expectations The correct-scope control requires the literal evidence Insert; wrong/unknown scope and degenerate hint inputs require empty item lists. Filters and other item fields are not asserted.
// @evidence contracts/testing.md#distinguishing-cases The first positive/negative pair differs only in supplied inJSDoc; unknown-scope and degenerate corpora are separate inputs. The positive control rejects blanket empty output, without authenticating scope parsing.
// @evidence contracts/testing.md#execution-ownership Directly supplies strings, hint records, and inJSDoc booleans to matchCompletionHints in this process. It substitutes no seam, creates no directory, resolves no sidecar, loads no Program, and starts no product process, consumer, or editor connection.
func TestLSPCompletionHintsRefuseOutsideScope(t *testing.T) {
  hints := []LSPCompletionHint{
    {Scope: "jsdoc", After: "@", Items: []LSPCompletionItem{{Insert: "evidence"}}},
  }
  if items, _ := matchCompletionHints(hints, "@Inj", true); !slices.Equal(inserts(items), []string{"evidence"}) {
    t.Errorf("correct-scope control offered %v, want evidence", inserts(items))
  }
  if items, _ := matchCompletionHints(hints, "@Inj", false); len(items) != 0 {
    t.Errorf("a decorator position was offered %v, want nothing", inserts(items))
  }

  future := []LSPCompletionHint{
    {Scope: "markdown", After: "@", Items: []LSPCompletionItem{{Insert: "nope"}}},
  }
  if items, _ := matchCompletionHints(future, " * @", true); len(items) != 0 {
    t.Errorf("an unknown scope was offered %v, want nothing", inserts(items))
  }

  empty := []LSPCompletionHint{
    {Scope: "jsdoc", After: "", Items: []LSPCompletionItem{{Insert: "nope"}}},
    {Scope: "jsdoc", After: "@", Items: nil},
  }
  if items, _ := matchCompletionHints(empty, " * @", true); len(items) != 0 {
    t.Errorf("a degenerate hint was offered %v, want nothing", inserts(items))
  }
}
