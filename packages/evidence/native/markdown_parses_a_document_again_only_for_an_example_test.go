package evidence

import (
  "testing"

  "github.com/yuin/goldmark/v2/ast"
  "github.com/yuin/goldmark/v2/parser"
)

/**
 * Verifies a document is parsed a second time only when it opens an example
 * that CommonMark does not know.
 *
 * The second parse exists for HTML and MDX examples. Most documents have none,
 * and each of them once paid for two parses with one result.
 *
 * 1. Parse each document as CommonMark.
 * 2. Ask for its reading with examples.
 * 3. Require the same tree back unless an example opens.
 *
 * @evidence contracts/testing.md#behavioral-verification markdownHybridDocument returns the given tree itself where no example opens, which is the parse that did not happen, and another tree where one does.
 * @evidence contracts/testing.md#independent-expectations Each row is judged by reading it: a tag or a template attribute in prose opens an example, and one inside code, inside a comment or behind a backslash is text.
 * @evidence contracts/testing.md#distinguishing-cases Every opener stands once in prose and once where it is inert. A comparison sign and an unfinished tag open nothing, and an example after an inert opener still counts.
 * @evidence contracts/testing.md#execution-ownership TestMarkdownParsesADocumentAgainOnlyForAnExample is a Go unit entry that calls the parser on authored strings.
 */
func TestMarkdownParsesADocumentAgainOnlyForAnExample(t *testing.T) {
  for _, c := range []struct {
    name, content string
    again         bool
  }{
    {"an empty document", "", false},
    {"prose", "# Title\n\nText with `code` and a [link](a.md).\n", false},
    {"a comment", "# Title\n<!-- @evidence docs/a.md Reason. -->\n", false},
    {"a tag in a comment", "<!-- <pre> ={` -->\n", false},
    {"a tag in a fence", "```html\n<pre>\n```\n", false},
    {"a tag in inline code", "The `<pre>` tag and ``={` `` too.\n", false},
    {"a tag in a quoted fence", "> ```html\n> <pre>\n> ```\n", false},
    {"an escaped tag", "\\<pre> and \\={`\n", false},
    {"a comparison", "a < b and c <1> d\n", false},
    {"an unfinished tag", "a <b and then nothing\n", false},
    {"a tag", "A <b>bold</b> word.\n", true},
    {"a preformatted block", "<pre>\ntext\n</pre>\n", true},
    {"a template attribute", "<Code code={`text`} />\n", true},
    {"a bare template", "x ={`text`}\n", true},
    {"a tag after code", "```html\n<pre>\n```\n<br/>\n", true},
    {"a tag in a list", "- item <br/>\n", true},
  } {
    var baseline ast.Node = parser.New().Parse([]byte(c.content))
    if again := markdownHybridDocument(c.content, baseline) != baseline; again != c.again {
      t.Errorf("%s: parsed again = %t, want %t", c.name, again, c.again)
    }
  }
}
