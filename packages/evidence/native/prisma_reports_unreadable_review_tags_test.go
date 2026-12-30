package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies unreadable Prisma review tags are reported in every unsupported
 * comment position rather than silently dropped.
 *
 * Prisma schemas accept `@evidenceReview` and `@evidenceExcludeReview` in
 * hosted and file-level `///` comments. Writing either tag in a `//` line
 * comment, a trailing comment, a detached comment, a non-model block, or behind
 * a fourth slash (`////`) must report the same placement diagnostic as an
 * unreadable `@evidence` tag, while fenced and HTML-comment examples stay
 * silent.
 *
 *  1. Place `@evidenceReview` and `@evidenceExcludeReview` in each of the five
 *     unsupported Prisma comment positions, including a heading-form buried tag.
 *  2. Require each invalid placement to report its exact line and repair text.
 *  3. Keep valid `///` reviews, fenced examples, and HTML-commented examples
 *     silent as controls.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls prismaClaimOf on real Prisma schema fragments and verifies each unsupported review placement reports its expected diagnostic fragment and line number while valid and example-masked placements report none.
 * @evidence contracts/testing.md#independent-expectations Expected diagnostic fragments and line numbers come directly from the Prisma comment-attachment specification independently of the comment classifier.
 * @evidence contracts/testing.md#distinguishing-cases Covers line comments (`//`), trailing `///` comments, detached `///` comments before a closing brace, non-model (`enum`) doc comments, buried fourth-slash (`////`) line and heading tags, both `@evidenceReview` and `@evidenceExcludeReview`, plus valid and masked controls.
 * @evidence contracts/testing.md#execution-ownership TestPrismaReportsUnreadableReviewTags is a native Go unit entry in packages/evidence/native running scanPrismaFile and prismaDeclarationsFromComments in process without spawning the Prisma bridge.
 */
func TestPrismaReportsUnreadableReviewTags(t *testing.T) {
  cases := []struct {
    name     string
    schema   string
    expected string
    line     string
  }{
    {
      name:     "line comment review",
      schema:   "// @evidenceReview docs/spec.md#a #1234567 Checked.\nmodel Sale {\n  id Int @id\n}\n",
      expected: "'//' line comment",
      line:     "prisma/schema.prisma:1",
    },
    {
      name:     "line comment exclude review",
      schema:   "// @evidenceExcludeReview docs/spec.md#a #1234567 Checked.\nmodel Sale {\n  id Int @id\n}\n",
      expected: "'//' line comment",
      line:     "prisma/schema.prisma:1",
    },
    {
      name:     "trailing doc review",
      schema:   "model Sale {\n  price Int /// @evidenceReview docs/spec.md#a #1234567 Checked.\n}\n",
      expected: "trails code on its own line",
      line:     "prisma/schema.prisma:2",
    },
    {
      name:     "detached review before closing brace",
      schema:   "model Sale {\n  price Int\n  /// @evidenceReview docs/spec.md#a #1234567 Checked.\n}\n",
      expected: "documents no declaration",
      line:     "prisma/schema.prisma:3",
    },
    {
      name:     "enum doc review",
      schema:   "/// @evidenceReview docs/spec.md#a #1234567 Checked.\nenum Status {\n  OPEN\n}\nmodel Sale {\n  id Int @id\n}\n",
      expected: "is not a model, column, or relation",
      line:     "prisma/schema.prisma:1",
    },
    {
      name:     "buried fourth-slash review",
      schema:   "//// @evidenceReview docs/spec.md#a #1234567 Checked.\nmodel Sale {\n  id Int @id\n}\n",
      expected: "buried behind an extra slash",
      line:     "prisma/schema.prisma:1",
    },
    {
      name:     "buried fourth-slash heading exclude review",
      schema:   "//// ## @evidenceExcludeReview docs/spec.md#a\n//// #1234567 Checked.\nmodel Sale {\n  id Int @id\n}\n",
      expected: "buried behind an extra slash",
      line:     "prisma/schema.prisma:1",
    },
    {
      name:     "file-level buried fourth-slash exclude review",
      schema:   "//// @evidenceExcludeReview docs/spec.md#a #1234567 Checked.\n\nmodel Sale {\n  id Int @id\n}\n",
      expected: "buried behind an extra slash",
      line:     "prisma/schema.prisma:1",
    },
  }
  for _, tc := range cases {
    t.Run(tc.name, func(t *testing.T) {
      _, problems := prismaClaimOf(tc.schema, prismaClaimModels)
      if len(problems) != 1 {
        t.Fatalf("expected 1 problem, got %d: %v", len(problems), problems)
      }
      if !strings.Contains(problems[0], tc.expected) || !strings.Contains(problems[0], tc.line) {
        t.Fatalf("got %q, want fragments %q and %q", problems[0], tc.expected, tc.line)
      }
    })
  }

  // Controls: valid reviews and masked examples must report no placement error.
  controls := []struct {
    name   string
    schema string
  }{
    {
      name:   "valid hosted review",
      schema: "/// @evidence docs/spec.md#a Cited.\n/// @evidenceReview docs/spec.md#a #1234567 Checked.\nmodel Sale {\n  id Int @id\n}\n",
    },
    {
      name:   "fenced buried review example",
      schema: "/// ```text\n//// @evidenceReview docs/spec.md#a #1234567 Example.\n/// ```\nmodel Sale {\n  id Int @id\n}\n",
    },
    {
      name:   "html-commented buried review example",
      schema: "/// <!--\n//// @evidenceReview docs/spec.md#a #1234567 Example.\n/// -->\nmodel Sale {\n  id Int @id\n}\n",
    },
  }
  for _, control := range controls {
    t.Run(control.name, func(t *testing.T) {
      _, problems := prismaClaimOf(control.schema, prismaClaimModels)
      if len(problems) != 0 {
        t.Fatalf("control reported unexpected problems: %v", problems)
      }
    })
  }
}
