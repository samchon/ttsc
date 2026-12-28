package graph

import "testing"

// TestDocumentationCountsOnceForOneName verifies two declarations of one name
// below one documentation block carry its tags once, and its links lead to
// nodes only.
//
//  1. Declare one variable twice in a statement whose documentation has a tag, a
//     tag without a name, and links to a class and a namespace.
//  2. Require the named tag once and the link to the class.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program. Its complete tags and documentation edges are read.
// @evidence contracts/testing.md#independent-expectations The tag, its text and the two names are written in the fixture.
// @evidence contracts/testing.md#distinguishing-cases Both links resolve, and only the class is a node. Both declarations share the block, and an unnamed tag stands beside the named one.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestDocumentationCountsOnceForOneName(t *testing.T) {
  fixture := buildSources(t, map[string]string{"main.ts": `export class Box {}
export namespace Shapes { export const round = 1; }
/**
 * Links {@link Box} and {@link Shapes}.
 *
 * @note shared
 * @
 */
export var twice = 1, twice = 2;
`})
  tags := fixture.graph.DocTags
  target := fixture.id(t, "main.ts", "twice", NodeVariable)
  if len(tags) != 1 || tags[0].Name != "note" || tags[0].Text != "shared" || tags[0].Target != target {
    t.Errorf("tags = %+v, want one note on %s", tags, target)
  }
  requireList(t, "links", fixture.edges("doc_ref"), []string{"twice doc_ref Box"})
}
