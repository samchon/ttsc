package evidence

import (
  "maps"
  "testing"
)

/**
 * Verifies a schema scan attributes a comment to nothing when no declaration
 * follows it, and keeps the first location of a repeated name.
 *
 * The parser refuses such a schema later. The scan runs before it and must
 * still name the lines the author has to open.
 *
 * 1. Scan comments above an unknown block, inside it, above stray text and above a member without a name.
 * 2. Declare one model and one field twice.
 * 3. Read a tag behind four slashes that trails a field, and a refusal without words.
 *
 * @evidence contracts/testing.md#behavioral-verification scanPrismaFile answers with the declaration of each comment and the locations of the names, and prismaDeclarationsFromComments with the finding about the trailing tag.
 * @evidence contracts/testing.md#independent-expectations The lines are counted in the literal schema. Prisma documents only a declaration that directly follows the comment.
 * @evidence contracts/testing.md#distinguishing-cases The four comments differ in what follows them. The repeated model and field differ from their first declaration only in the line. A capture holds the file it parsed and not a second one.
 * @evidence contracts/testing.md#execution-ownership TestAPrismaScanNamesWhatACommentDocuments is a Go unit entry over literal texts and starts no Prisma parser.
 */
func TestAPrismaScanNamesWhatACommentDocuments(t *testing.T) {
  const source = "prisma/schema.prisma"
  locations := map[string]prismaLocation{}
  scan := scanPrismaFile(source, `/// above an unknown block
unknown block {
  /// inside it
  value
}
/// above stray text
stray
model Sale {
  /// above a member without a name
  $id Int
  id Int
  id Int
}
model Sale {
}
`, locations)
  if len(scan.Comments) != 4 {
    t.Fatalf("want four comments, got %#v", scan.Comments)
  }
  for _, run := range scan.Comments {
    if run.Key != "" {
      t.Errorf("%q documents %q", run.Body, run.Key)
    }
  }
  if want := map[string]prismaLocation{"Sale": {Path: source, Line: 8}, "Sale.id": {Path: source, Line: 11}}; !maps.Equal(locations, want) {
    t.Errorf("locations %v, want %v", locations, want)
  }

  trailing := scanPrismaFile(source, "model Sale {\n  id Int @id //// @evidence docs/spec.md Cited too late.\n}\n", map[string]prismaLocation{})
  assertReported(t, prismaDeclarationsFromComments(trailing.Comments, nil, nil, nil), "Evidence tag at "+source+":2 sits in a comment that trails code on its own line")

  if message := prismaNormalizationFailure(" "); countProblemsContaining([]string{message}, "schema: the parser reported no reason. Fix") != 1 {
    t.Errorf("a refusal without words says %q", message)
  }

  capture := newPrismaCapture(evidenceSession{inputs: evidenceInputReader{host: memoryInputs{}}})
  capture.accept([]string{source}, prismaSetOutcome{})
  if !capture.covers([]string{source}) || capture.covers([]string{source, "prisma/user.prisma"}) {
    t.Error("a capture covers other files than those it parsed")
  }
}
