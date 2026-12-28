package evidence

import (
  "strings"
  "testing"
)

// TestMarkdownReadsATagAfterCodeOnItsLine verifies code on a line does not hide
// the comment that follows it.
//
// Code shows a comment marker literally, so the scan skips it. A scan that
// skipped the rest of the line too would drop a real citation.
//
//  1. Write a comment after a code span and after an unmatched backtick.
//  2. Require its one declaration.
//  3. Change the text of the comment and require the section digest to stay.
//
// @evidence contracts/testing.md#behavioral-verification scanProjectMarkdown must yield exactly the declaration of docs/spec.md#x for both sections, and the digest of the section must ignore the text of the comment.
// @evidence contracts/testing.md#independent-expectations The target is a literal of the comment. The digest contract excludes the position of a tag.
// @evidence contracts/testing.md#distinguishing-cases A closed code span and a backtick without a partner. TestMarkdownExamplesShareAnnotationAndContentBoundaries owns the markers that code hides.
// @evidence contracts/testing.md#execution-ownership TestMarkdownReadsATagAfterCodeOnItsLine scans authored strings in the native Go process and reads no file.
func TestMarkdownReadsATagAfterCodeOnItsLine(t *testing.T) {
  scan := func(content string) (*artifactInventory, string) {
    inventory, _ := scanProjectMarkdown("docs/spec.md", content)
    for _, unit := range inventory.Units {
      if unit.Target == "docs/spec.md#pricing" {
        return inventory, unit.Digest
      }
    }
    return inventory, ""
  }
  for name, content := range map[string]string{
    "after a code span":           "## Pricing\n\nUse `code` <!-- @evidence docs/spec.md#x Example. -->\n",
    "after an unmatched backtick": "## Pricing\n\nIt's 5` of cap <!-- @evidence docs/spec.md#x Example. -->\n",
  } {
    t.Run(name, func(t *testing.T) {
      inventory, digest := scan(content)
      if len(inventory.Declarations) != 1 || inventory.Declarations[0].Target != "docs/spec.md#x" {
        t.Fatalf("want exactly the declaration of docs/spec.md#x, got %d", len(inventory.Declarations))
      }
      _, changed := scan(strings.Replace(content, "Example.", "Changed.", 1))
      if digest == "" || digest != changed {
        t.Fatalf("the text of the comment moved the digest from %q to %q", digest, changed)
      }
    })
  }
}
