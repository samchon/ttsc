package evidence

import "testing"

/**
 * Verifies a withdrawal tag ends at the boundary every other tag ends at.
 *
 * A tag that is not recognized keeps its declaration in the public surface, so
 * the graph demands an acknowledgement for what its author withdrew. A tag
 * recognized too eagerly deletes an obligation in silence.
 *
 * 1. Write each tag at the end of a line, before a space and before a tab.
 * 2. Write longer names, mentions in prose and examples.
 * 3. Read each comment and compare the tag it withdraws by.
 *
 * @evidence contracts/testing.md#behavioral-verification commentHidingTag returns the withdrawing tag of every comment, or nothing.
 * @evidence contracts/testing.md#independent-expectations The rows follow the documented rule: the tag opens its own line outside an example, and what follows it is a remark.
 * @evidence contracts/testing.md#distinguishing-cases Both sides of the boundary stand for each tag, in a wrapped comment, in a decorated line and in a bare Prisma body. The first tag of a comment decides.
 * @evidence contracts/testing.md#execution-ownership TestHidingTagsEndWhereEveryTagEnds is a Go unit entry over literal comments.
 */
func TestHidingTagsEndWhereEveryTagEnds(t *testing.T) {
  for comment, want := range map[string]string{
    "/** @internal */":                            "@internal",
    "/** @internal\tNot an API. */":               "@internal",
    "/**\n * A draft.\n *\n * @hidden\tYet.\n */":  "@hidden",
    "/**\r\n * @ignore Because.\r\n */":           "@ignore",
    " @ignore\tA Prisma body.":                    "@ignore",
    "/** @hidden\n * @internal\n */":              "@hidden",
    "/** @internals */":                           "",
    "/** @internal-only */":                       "",
    "/** @hiddenly */":                            "",
    "/** @ignored */":                             "",
    "/** Mentions @internal in prose. */":         "",
    "/**\n * ```ts\n * @internal\n * ```\n */":    "",
    "/**\n * <!--\n * @internal\n * -->\n */":     "",
    "/** @evidence docs/a.md Is @internal. */":    "",
  } {
    if tag := commentHidingTag(comment); tag != want {
      t.Errorf("commentHidingTag(%q) = %q, want %q", comment, tag, want)
    }
  }
}
