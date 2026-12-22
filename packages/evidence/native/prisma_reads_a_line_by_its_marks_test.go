package evidence

import "testing"

/**
 * Verifies one Prisma line splits into code and comment where Prisma's own
 * grammar splits it, and that a block opener names what it declares.
 *
 * The locator counts braces in the code half. A mark read on the wrong side
 * ends a model early and moves every later member to another place.
 *
 *  1. Split lines that mix strings, line comments and block comments.
 *  2. Read block openers with and without a usable keyword and name.
 *  3. Declare one name in two files.
 *
 * @evidence contracts/testing.md#behavioral-verification prismaPartsOf returns the code, the comment, its form and whether a block comment is still open. prismaBlockHead returns a keyword and a name or refuses the line. locatePrismaDeclarations keeps the first place of a repeated name.
 * @evidence contracts/testing.md#independent-expectations Every half is written out as a literal from the comment and string rules of the Prisma grammar.
 * @evidence contracts/testing.md#distinguishing-cases Marks inside a string and a string's escaped quote, a comment between code, a comment opened on an earlier line, a third and a fourth slash and an opener that only looks closed differ. A name may hold a hyphen or an underscore but not open with one.
 * @evidence contracts/testing.md#execution-ownership TestPrismaReadsALineByItsMarks is a Go unit entry that calls the locator in the native test process over two files in memory.
 */
func TestPrismaReadsALineByItsMarks(t *testing.T) {
  for _, c := range []struct {
    line      string
    commented bool
    code      string
    comment   string
    form      prismaCommentForm
    open      bool
  }{
    {`a / b`, false, `a / b`, ``, ``, false},
    {`a "x\"}" }`, false, `a  }`, ``, ``, false},
    {`"//" "/*" a`, false, `  a`, ``, ``, false},
    {`a // b /* c`, false, `a `, `b /* c`, prismaLineComment, false},
    {`///  b `, false, ``, ` b`, prismaDocComment, false},
    {`////b`, false, ``, `/b`, prismaDocComment, false},
    {`a /* b */ c`, false, `a  c`, ` b`, prismaBlockComment, false},
    {`/*/ a`, false, ``, `/ a`, prismaBlockComment, true},
    {`b "`, true, ``, `b "`, prismaBlockComment, true},
    {`b */ c // d`, true, ` c `, `b d`, prismaBlockComment, false},
  } {
    code, comment, form, open := prismaPartsOf(c.line, c.commented)
    if code != c.code || comment != c.comment || form != c.form || open != c.open {
      t.Errorf("%q after an open comment=%v: %q, %q, %q, %v", c.line, c.commented, code, comment, form, open)
    }
  }

  for line, want := range map[string]string{
    "model Sale {":     "model Sale",
    "view Sale{":       "view Sale",
    "enum Sale-1_a {}": "enum Sale-1_a",
    "model {":          "",
    "model":            "",
    "table Sale {":     "",
    "model _Sale {":    "",
    "model -Sale {":    "",
    "model Sa.le {":    "",
  } {
    keyword, name, ok := prismaBlockHead(line)
    got := ""
    if ok {
      got = keyword + " " + name
    }
    if got != want {
      t.Errorf("%q opens %q, want %q", line, got, want)
    }
  }

  project := newMemoryProject("", map[string]string{
    "a.prisma": "\nmodel Sale {\n  id Int @id\n}\n",
    "b.prisma": "model Sale {\n  id Int @id\n}\n",
  })
  locations, _ := locatePrismaDeclarations(project.root, []string{"a.prisma", "absent.prisma", "b.prisma"}, newPrismaCapture(project.inputReader()))
  if len(locations) != 2 || locations["Sale"] != (prismaLocation{Path: "a.prisma", Line: 2}) || locations["Sale.id"] != (prismaLocation{Path: "a.prisma", Line: 3}) {
    t.Errorf("a repeated name moved: %+v", locations)
  }
}
