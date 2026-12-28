package evidence

import (
  "slices"
  "testing"
)

/**
 * Verifies the end of an HTML example and of a comment, and that only a real
 * heading opens a section beside one.
 *
 * Text inside an example is no evidence and text behind it is. An end that is
 * one byte off moves a citation or a heading to the other side.
 *
 * 1. Ask for the end of tags, of preformatted text and of comments.
 * 2. Put a heading into preformatted text, and a hashtag and a heading behind it.
 * 3. Require the one section that a reader sees.
 *
 * @evidence contracts/testing.md#behavioral-verification markdownOpaqueEnd and markdownCommentEnd answer for literal texts, and scanMarkdownInventory lists the units of a document.
 * @evidence contracts/testing.md#independent-expectations Every end is counted in the literal text. CommonMark closes `<!-->` and `<!--->` as whole comments and needs a space behind the marker of a heading.
 * @evidence contracts/testing.md#distinguishing-cases A tag cut off by another one differs from a complete tag. Preformatted text ends at its closing tag, at the end of the text, or inside its own opening tag. A hashtag differs from a heading by one space.
 * @evidence contracts/testing.md#execution-ownership TestAMarkdownExampleEndsWhereItsSyntaxDoes is a Go unit entry over literal texts.
 */
func TestAMarkdownExampleEndsWhereItsSyntaxDoes(t *testing.T) {
  for _, c := range []struct {
    text string
    want int
  }{
    {"<a href='>'>b", 12},
    {"<a b={`>`}>c", 11},
    {"<a <b>", 0},
    {"<pre <b>", 0},
    {"<a href", 0},
    {"<pre>x</pre>y", 12},
    {"<pre>x", 6},
    {"<pre class", 10},
  } {
    if got := markdownOpaqueEnd(c.text, 0); got != c.want {
      t.Errorf("%q ends at %d, want %d", c.text, got, c.want)
    }
  }
  for _, c := range []struct {
    text   string
    want   int
    closed bool
  }{
    {"<!--> text", 5, true},
    {"<!---> text", 6, true},
    {"<!-- a --> text", 10, true},
    {"<!-- a -->", 10, true},
    {"<!-- a", 6, false},
  } {
    if got, closed := markdownCommentEnd(c.text, 0); got != c.want || closed != c.closed {
      t.Errorf("%q ends at %d and closes %t, want %d and %t", c.text, got, closed, c.want, c.closed)
    }
  }

  inventory, problems := scanProjectMarkdown("docs/spec.md", "<pre>\n## Inside {#inside}\n</pre>\n\n#hashtag\n\n## Real {#real}\n")
  assertNoProblems(t, problems)
  targets := []string{}
  for _, unit := range inventory.Units {
    targets = append(targets, unit.Target)
  }
  if !slices.Equal(targets, []string{"docs/spec.md", "docs/spec.md#real"}) {
    t.Errorf("units: %q", targets)
  }
}
