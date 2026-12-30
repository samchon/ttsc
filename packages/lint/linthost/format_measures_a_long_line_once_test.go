package linthost

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestFormatMeasuresALongLineOnce verifies that the format rules read a line of
// generated code once, however many nodes stand on it.
//
// Every call, signature, chain and loop on a line asks for its column and for
// the width behind it. Walking to both ends of the line for each of them makes
// a line with twice the statements four times the work.
//
//  1. Put one kind of statement on a line many times, and twice as many times.
//  2. Let print-width check every node of both files over one memo each.
//  3. Require twice the measured bytes, with a twentieth of room.
//  4. Compare columns inside long lines of tabs, wide characters and emoji with
//     the ones measured from the start of the line.
//
// @evidence contracts/testing.md#behavioral-verification The registered rule runs over parsed files, and the bytes its shared line columns measured are counted.
// @evidence contracts/testing.md#independent-expectations The bound follows from the size of the input, and the columns are compared with a measurement of the whole text in front of them.
// @evidence contracts/testing.md#distinguishing-cases Each kind of statement reaches the columns by another branch of the rule, and two sizes separate linear from quadratic growth without a clock.
// @evidence contracts/testing.md#execution-ownership Virtual files and direct rule calls need no Program, checker or process.
func TestFormatMeasuresALongLineOnce(t *testing.T) {
  runBesideOthers(t)
  for name, statement := range map[string]string{
    "calls":       "f(a,b);",
    "chains":      "x=a+b+c;",
    "conditions":  "if(a)b;",
    "loops":       "for(a;b;c)d;",
    "signatures":  "function g(a,b){}",
    "nested code": "h(()=>{k(a);for(;;){k(b+c)}});",
    "comments":    "f('//',a);",
  } {
    t.Run(name, func(t *testing.T) {
      // A multiple of the distance between two marks, so that both sizes meet
      // the marks at the same places.
      const statements = 4 * columnMarkDistance
      once, twice := measuredBytes(t, strings.Repeat(statement, statements)), measuredBytes(t, strings.Repeat(statement, 2*statements))
      if once < statements*len(statement) {
        t.Fatalf("measured %d bytes of a line of %d: the rule does not use the columns", once, statements*len(statement))
      }
      if twice > 2*once+once/20 {
        t.Fatalf("measured %d bytes, and %d for twice the statements", once, twice)
      }
    })
  }

  const line = "\tcall('가나다', \"👨‍👩‍👧\", '1️⃣', `é`)\t;  "
  text := "first;\n" + strings.Repeat(line, 20) + "\nlast"
  columns := newLineColumns(parseSourceText(t, "/project/main.ts", text), 4)
  start := strings.Index(text, "\n") + 1
  for pos := start; pos < strings.LastIndex(text, "\n"); pos++ {
    // The rule asks about the ends of tokens, all of them ASCII here.
    if text[pos] >= 0x80 || text[pos-1] >= 0x80 {
      continue
    }
    if got, want := columns.at(pos), displayWidthFromColumn(text[start:pos], 4, 0); got != want {
      t.Fatalf("column of byte %d: want %d, got %d", pos-start, want, got)
    }
  }
}

// measuredBytes returns how many bytes print-width measures to find columns.
func measuredBytes(t *testing.T, source string) int {
  t.Helper()
  return lineColumnsOf(checkPrintWidth(t, source), DefaultPrintOptions().TabWidth).read
}

// checkPrintWidth lets print-width check every node of a source and returns the
// context, which holds what the visits shared.
func checkPrintWidth(t *testing.T, source string) *Context {
  t.Helper()
  file, memo, rule := parseTS(t, source), &fileMemo{}, LookupRule("format/print-width")
  visits := map[shimast.Kind]bool{}
  for _, kind := range rule.Visits() {
    visits[kind] = true
  }
  ctx := &Context{File: file, Severity: SeverityError, rule: rule, collect: func(*Finding) {}, fileMemo: memo}
  var visit func(*shimast.Node) bool
  visit = func(node *shimast.Node) bool {
    if visits[node.Kind] {
      rule.Check(ctx, node)
    }
    node.ForEachChild(visit)
    return false
  }
  file.AsNode().ForEachChild(visit)
  return ctx
}
