package utility

import (
  "testing"
)

// TestPreambleCommentsAreRestoredOnce verifies which comments of a preamble an
// output is given back (samchon/ttsc#2736).
//
// The compiler trims and indents the lines of a comment and ends them with the
// project's newLine. The writer looked for the source text of all comments
// together, so a comment in another spelling came twice.
//
//  1. Give an output that holds the comments in the compiler's spelling.
//  2. Give outputs that lack one or all of them, or hold only a part.
//  3. Require the text of exactly the missing ones, in the project's newLine.
//
// @evidence contracts/testing.md#behavioral-verification The production functions split a preamble and answer what an output lacks.
// @evidence contracts/testing.md#independent-expectations Every output and every missing text is an authored literal.
// @evidence contracts/testing.md#distinguishing-cases Trimmed, indented and CRLF spellings are present, while a longer line, a shorter block and a cut text are not the comment.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over literal strings.
func TestPreambleCommentsAreRestoredOnce(t *testing.T) {
  const block = "/**\n * One.\n * \n * Two.  \n */\n\n"
  const both = block + "// line\n"
  for _, row := range []struct {
    name, preamble, newLine, output, missing string
  }{
    {"source text", both, "\n", both + "body\n", ""},
    {"trimmed lines", both, "\n", "/**\n * One.\n *\n * Two.\n */\n// line\nbody\n", ""},
    {"indented behind code", both, "\n", "f();\n  /**\n   * One.\n   *\n   * Two.\n   */ body\n  // line", ""},
    {"crlf", both, "\r\n", "/**\r\n * One.\r\n *\r\n * Two.\r\n */\r\n// line\r\nbody\r\n", ""},
    {"crlf preamble", "/*\r\n\r\n a\r\n*/\r\n", "\n", "/*\n\na\n*/\nbody\n", ""},
    {"an earlier comment starts alike", "/**\n * b\n */\n", "\n", "/**\n * a\n */\n/**\n * b\n */\n", ""},
    {"everything", both, "\n", "body\n", both},
    {"everything in crlf", both, "\r\n", "body\r\n", "/**\r\n * One.\r\n * \r\n * Two.  \r\n */\r\n\r\n// line\r\n"},
    {"only the line", both, "\n", "/**\n * One.\n *\n * Two.\n */\nbody\n", "// line\n"},
    {"only the block", both, "\n", "// line\nbody\n", block},
    {"a longer line", "// line\n", "\n", "// line two\n", "// line\n"},
    {"another last line", "/* a\n b */\n", "\n", "/* a\n c */\n", "/* a\n b */\n"},
    {"a cut comment", block, "\n", "/**\n * One.\n", block},
    {"another middle line", block, "\n", "/**\n * One.\n * 2\n * Two.\n */\n", block},
    {"text behind the first line", "/*\n a */\n", "\n", "/* b\n a */\n", "/*\n a */\n"},
    {"leading white space", "\n/* a */ /* b */ const c = 1;\n", "\n", "/* b */ const c = 1;\n", "\n/* a */ "},
    {"no comment", "\n\nconst a = 1;\n", "\n", "body\n", ""},
  } {
    if missing := missingPreambleComments(preambleCommentsOf(row.preamble, row.newLine), row.output); missing != row.missing {
      t.Errorf("%s: missing %q, want %q", row.name, missing, row.missing)
    }
  }
}
