// maxLines: very long files are almost always doing more than one
// thing — the reader cannot hold the whole responsibility in their
// head, and follow-up changes tend to make the file longer rather than
// split it. ESLint's default ceiling is 300 lines. The limit is
// fixed there: the rule takes no options.
// https://eslint.org/docs/latest/rules/max-lines
//
// The rule counts every line in the file's source text — code,
// comments, and blank lines alike — because the goal is a hard cap on
// how much one file can hold, not a heuristic over "real" code. A file
// with N newline characters has N+1 lines unless the final character
// itself is a newline; in either case the count corresponds to the
// line on which the last byte appears. The finding is anchored at the
// first line that exceeded the limit (line `max+1`), matching ESLint
// so editor squiggles land on the offending row rather than the file's
// opening line.
package linthost

import (
  "fmt"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// maxLinesLimit is the line-count ceiling. Above this value the rule
// fires once for the file. Mirrors the ESLint default.
const maxLinesLimit = 300

type maxLines struct{}

func (maxLines) Name() string { return "max-lines" }
func (maxLines) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (maxLines) Check(ctx *Context, node *shimast.Node) {
  src := ctx.File.Text()
  count := countSourceLines(src)
  if count <= maxLinesLimit {
    return
  }
  // Anchor at the start of line `max+1` — the first line that pushed
  // the file past the limit. ESLint matches this anchor so editor
  // squiggles land on the offending row. The count proves that `max`
  // newlines stand in front of that line and a character in it.
  pos := 0
  for range maxLinesLimit {
    pos += strings.IndexByte(src[pos:], '\n') + 1
  }
  ctx.ReportRange(pos, pos+1, fmt.Sprintf("File has too many lines (%d). Maximum allowed is %d.", count, maxLinesLimit))
}

// countSourceLines returns the number of lines in `src`. Every `\n`
// terminates a line; a non-empty trailing fragment without a newline
// counts as one additional line. An empty source has zero lines.
func countSourceLines(src string) int {
  if len(src) == 0 {
    return 0
  }
  count := 0
  for i := 0; i < len(src); i++ {
    if src[i] == '\n' {
      count++
    }
  }
  if src[len(src)-1] != '\n' {
    count++
  }
  return count
}

func init() {
  Register(maxLines{})
}
