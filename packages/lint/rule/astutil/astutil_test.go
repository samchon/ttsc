package astutil

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
)

func parseVirtualTS(src string, kind shimcore.ScriptKind) *shimast.SourceFile {
  return shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: "/virtual/astutil_unit.tsx"},
    src,
    kind,
  )
}

// TestAstutilHelpersAndBoundaryGuards exercises NodeText, TokenRange,
// KeywordStart, FindKeyword, and opaqueSpans across valid syntax, decorators,
// literals/JSX/templates, and malformed/out-of-bounds node ranges.
//
// @evidence contracts/testing.md#behavioral-verification Calls NodeText, TokenRange, KeywordStart and FindKeyword directly on parsed TS/TSX ASTs and out-of-bounds/nil nodes.
// @evidence contracts/testing.md#independent-expectations Expected offsets and slices are computed from authored literal source strings; invalid ranges return "" or -1 per each helper's documented contract.
// @evidence contracts/testing.md#distinguishing-cases Covers nil inputs, out-of-bounds negative/oversized positions, clamped negative/oversized FindKeyword bounds, empty ranges, decorators, generic functions, variable statements, template/JSX opaque spans, and out-of-order span sorting.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit in package astutil with zero filesystem IO, subprocesses, or network calls.
func TestAstutilHelpersAndBoundaryGuards(t *testing.T) {
  src := "/* lead */ export async function greet<T>(x: T): void { const s = `return ${1}`; return; }\nexport const v = <div>const</div>;\n"
  file := parseVirtualTS(src, shimcore.ScriptKindTSX)
  fnStmt := file.Statements.Nodes[0]
  varStmt := file.Statements.Nodes[1]

  // NodeText and TokenRange valid + nil + out-of-bounds ranges.
  if got := NodeText(file, fnStmt); !strings.HasPrefix(got, "export async function greet") || strings.HasSuffix(got, "\n") {
    t.Fatalf("unexpected NodeText: %q", got)
  }
  pos, end := TokenRange(file, fnStmt)
  if pos != strings.Index(src, "export async") || end != fnStmt.End() {
    t.Fatalf("unexpected TokenRange: (%d, %d)", pos, end)
  }
  if NodeText(nil, fnStmt) != "" || NodeText(file, nil) != "" {
    t.Fatal("NodeText must return empty on nil")
  }
  if p, e := TokenRange(nil, fnStmt); p != -1 || e != -1 {
    t.Fatalf("TokenRange(nil) = (%d, %d)", p, e)
  }
  if p, e := TokenRange(file, nil); p != -1 || e != -1 {
    t.Fatalf("TokenRange(file, nil) = (%d, %d)", p, e)
  }

  // Malformed nodes outside file bounds and empty/inverted nodes.
  outOfBounds := &shimast.Node{}
  outOfBounds.Loc = shimcore.NewTextRange(-5, 1)
  if NodeText(file, outOfBounds) != "" {
    t.Fatal("NodeText must reject negative pos")
  }
  if p, e := TokenRange(file, outOfBounds); p != -1 || e != -1 {
    t.Fatalf("TokenRange must reject negative pos, got (%d, %d)", p, e)
  }
  if KeywordStart(file, outOfBounds, "export") != -1 {
    t.Fatal("KeywordStart must reject negative pos")
  }

  pastEnd := &shimast.Node{}
  pastEnd.Loc = shimcore.NewTextRange(0, len(src)+10)
  if NodeText(file, pastEnd) != "" {
    t.Fatal("NodeText must reject end > len(src)")
  }
  if p, e := TokenRange(file, pastEnd); p != -1 || e != -1 {
    t.Fatalf("TokenRange must reject end > len(src), got (%d, %d)", p, e)
  }

  // KeywordStart on first token, generic function (type params + params + return type), and var statement.
  if got := KeywordStart(file, fnStmt, "export"); got != strings.Index(src, "export") {
    t.Fatalf("KeywordStart(export) = %d, want %d", got, strings.Index(src, "export"))
  }
  if got := KeywordStart(file, fnStmt, "function"); got != strings.Index(src, "function") {
    t.Fatalf("KeywordStart(function) = %d, want %d", got, strings.Index(src, "function"))
  }
  if got := KeywordStart(file, fnStmt, "return"); got != -1 {
    t.Fatalf("KeywordStart must not read inside body, got %d", got)
  }
  if got := KeywordStart(file, varStmt, "const"); got != strings.Index(src, "export const")+len("export ") {
    t.Fatalf("KeywordStart(const) = %d", got)
  }
  if KeywordStart(nil, fnStmt, "export") != -1 || KeywordStart(file, nil, "export") != -1 || KeywordStart(file, fnStmt, "") != -1 {
    t.Fatal("KeywordStart must reject nil or empty keyword")
  }

  // sortOpaqueSpans keeps sorted slices and orders out-of-order / equal-pos spans.
  ordered := []opaqueSpan{{pos: 1, end: 3}, {pos: 5, end: 8}}
  sortOpaqueSpans(ordered)
  if ordered[0].pos != 1 || ordered[1].pos != 5 {
    t.Fatalf("sortOpaqueSpans mutated already-sorted spans: %+v", ordered)
  }
  unsorted := []opaqueSpan{{pos: 10, end: 15}, {pos: 2, end: 9}, {pos: 2, end: 5}}
  sortOpaqueSpans(unsorted)
  if unsorted[0] != (opaqueSpan{pos: 2, end: 5}) ||
    unsorted[1] != (opaqueSpan{pos: 2, end: 9}) ||
    unsorted[2] != (opaqueSpan{pos: 10, end: 15}) {
    t.Fatalf("sortOpaqueSpans failed to order spans: %+v", unsorted)
  }

  // Decorated class header skips decorator opaque spans.
  decSrc := "@dec('class') export class C {}\n"
  decFile := parseVirtualTS(decSrc, shimcore.ScriptKindTS)
  if got := KeywordStart(decFile, decFile.Statements.Nodes[0], "class"); got != strings.Index(decSrc, "class C") {
    t.Fatalf("KeywordStart(decorated class) = %d, want %d", got, strings.Index(decSrc, "class C"))
  }

  // FindKeyword boundary clamping, nil/empty, inverted range, and opaque skipping (template + JSX).
  if FindKeyword(nil, 0, 10, "export") != -1 || FindKeyword(file, 0, 10, "") != -1 {
    t.Fatal("FindKeyword must reject nil file or empty keyword")
  }
  if FindKeyword(file, 10, 5, "export") != -1 {
    t.Fatal("FindKeyword must reject pos >= end")
  }
  if got := FindKeyword(file, -10, len(src)+100, "return"); got != strings.Index(src, "return;") {
    t.Fatalf("FindKeyword(return) = %d, want %d (must skip template literal)", got, strings.Index(src, "return;"))
  }
  if got := FindKeyword(file, varStmt.Pos(), varStmt.End(), "const"); got != strings.Index(src, "export const")+len("export ") {
    t.Fatalf("FindKeyword(const) = %d", got)
  }
  jsxStart := strings.Index(src, "<div>")
  if got := FindKeyword(file, jsxStart, len(src), "const"); got != -1 {
    t.Fatalf("FindKeyword must skip JSX text, got %d", got)
  }
}
