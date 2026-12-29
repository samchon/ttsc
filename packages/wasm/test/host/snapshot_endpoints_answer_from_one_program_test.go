package host_test

import (
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestSnapshotEndpointsAnswerFromOneProgram verifies the snapshot lifecycle and
// the token-level cursor contract against a real Program.
//
//  1. Snapshot a project of one clean and one failing file, and read its files,
//     texts and diagnostics.
//  2. Query declarations, references, literals, punctuation, trivia and UTF-8
//     byte offsets, asserting token spans, names and printed types.
//  3. Reject missing and malformed options and positions outside the file.
//  4. Release the snapshot twice and reject later use.
//
// @evidence contracts/testing.md#behavioral-verification Calls every snapshot endpoint of a host.API with a real Program and asserts files, text, diagnostics, kind, token span, symbol name, declaration start and printed type, so an endpoint that returns a neighbouring token, a full start including trivia, an unfiltered finding or no answer fails.
// @evidence contracts/testing.md#independent-expectations The expected kinds, texts and offsets follow the authored source: strings.Index of each literal gives the byte offset the contract names, multi-byte cafe checks that offsets are bytes, 2322 is the compiler code of an unassignable type, and the printed types Point, number and "ok" are what TypeScript specifies for those expressions.
// @evidence contracts/testing.md#distinguishing-cases Identifiers at a declaration and a reference, literals, a semicolon, a keyword after JSDoc, whitespace and a trailing comment are separate queries. The semicolon remains a node with null type and symbol; trivia returns null for all three. Offsets -1, 0.5, at and past the end, a text offset, missing options, an unknown file and a released handle return code 2. A diagnostic filter selects the failing file, the clean one and all.
// @evidence contracts/testing.md#execution-ownership Calls the endpoint code of host.API in the native test process with a project in the test's own temporary directory. No JavaScript runtime, wasm artifact or product host runs; TestBindingInstallsOneAPIAndSignalsItsPage owns what JavaScript passes and receives.
func TestSnapshotEndpointsAnswerFromOneProgram(t *testing.T) {
  api, err := host.NewAPI(host.Config{})
  if err != nil {
    t.Fatal(err)
  }
  const source = `type Point = { x: number };
const recordValue: Point = { x: 1 };
const copy = recordValue;
const text = "ok";
const café = recordValue; // trailing comment
/** lead */ type Alias = Point;
`
  root := writeProject(t, source)
  handle := payload[host.SnapshotResult](t, api, "snapshot", map[string]any{"cwd": root}).Handle
  if handle == "" {
    t.Fatal("snapshot returned no handle")
  }
  second := payload[host.SnapshotResult](t, api, "snapshot", map[string]any{"cwd": root}).Handle
  if second == "" || second == handle {
    t.Fatalf("second snapshot handle = %q (first = %q)", second, handle)
  }
  wantHandles := []string{handle, second}
  slices.Sort(wantHandles)
  for range 20 {
    if live := payload[host.ListSnapshotsResult](t, api, "snapshots", nil).Handles; !slices.Equal(live, wantHandles) {
      t.Fatalf("live handles = %q, want sorted %q", live, wantHandles)
    }
  }
  if !payload[host.ReleaseSnapshotResult](t, api, "releaseSnapshot", map[string]any{"handle": second}).Released {
    t.Fatalf("expected second snapshot %q to release", second)
  }
  if live := payload[host.ListSnapshotsResult](t, api, "snapshots", nil).Handles; !slices.Equal(live, []string{handle}) {
    t.Fatalf("live handles after releasing second = %q", live)
  }

  files := payload[host.GetSourceFilesResult](t, api, "getSourceFiles", map[string]any{"handle": handle}).Files
  slices.Sort(files)
  if !slices.Equal(files, []string{"src/broken.ts", "src/index.ts"}) {
    t.Fatalf("source files = %q", files)
  }
  if text := payload[host.GetSourceFileTextResult](t, api, "getSourceFileText", map[string]any{
    "handle": handle, "path": "src/index.ts",
  }).Text; text != source {
    t.Fatalf("source text = %q", text)
  }
  for filter, want := range map[string]int{"": 1, "src/broken.ts": 1, "src/index.ts": 0} {
    found := payload[host.GetDiagnosticsResult](t, api, "getDiagnostics", map[string]any{
      "handle": handle, "file": filter,
    }).Diagnostics
    if len(found) != want {
      t.Fatalf("diagnostics of %q = %#v, want %d", filter, found, want)
    }
    for _, diag := range found {
      if diag.Code != 2322 || diag.File == nil || !strings.HasSuffix(*diag.File, "/src/broken.ts") {
        t.Fatalf("diagnostic of %q = %#v", filter, diag)
      }
    }
  }

  at := func(position float64) map[string]any {
    return map[string]any{"handle": handle, "path": "src/index.ts", "position": position}
  }
  for _, want := range []struct {
    offset     int
    kind, text string
    symbol     string
    printed    string
  }{
    {nthIndex(t, source, "recordValue", 1), "KindIdentifier", "recordValue", "recordValue", "Point"},
    {nthIndex(t, source, "recordValue", 2), "KindIdentifier", "recordValue", "recordValue", "Point"},
    {nthIndex(t, source, "Point", 2), "KindIdentifier", "Point", "Point", "Point"},
    {nthIndex(t, source, "café", 1), "KindIdentifier", "café", "café", "Point"},
  } {
    // pos is the token start, not the full start that includes leading trivia.
    assertNode(t, api, at(float64(want.offset)), want.kind, want.text, want.offset)
    symbol := payload[host.GetSymbolAtPositionResult](t, api, "getSymbolAtPosition", at(float64(want.offset))).Symbol
    if symbol == nil || symbol.Name != want.symbol {
      t.Fatalf("symbol at %d = %#v, want %q", want.offset, symbol, want.symbol)
    }
    assertType(t, api, at(float64(want.offset)), want.printed)
  }
  cafe := strings.Index(source, "café")
  assertNode(t, api, at(float64(cafe+len("caf")+1)), "KindIdentifier", "café", cafe)
  number := strings.Index(source, "1 }")
  assertNode(t, api, at(float64(number)), "KindNumericLiteral", "1", number)
  assertType(t, api, at(float64(number)), "number")
  literal := strings.Index(source, "\"ok\"")
  assertNode(t, api, at(float64(literal)), "KindStringLiteral", "\"ok\"", literal)
  assertType(t, api, at(float64(literal)), "\"ok\"")

  typeKeyword := strings.Index(source, "type Alias")
  assertNode(t, api, at(float64(typeKeyword)), "KindTypeKeyword", "type", typeKeyword)
  alias := payload[host.GetSymbolAtPositionResult](t, api, "getSymbolAtPosition", at(float64(strings.Index(source, "Alias")))).Symbol
  if alias == nil || alias.Name != "Alias" || len(alias.Declarations) != 1 || alias.Declarations[0].Pos != typeKeyword {
    t.Fatalf("symbol = %#v, want one declaration of Alias at its keyword %d", alias, typeKeyword)
  }

  semicolon := strings.Index(source, ";")
  assertNode(t, api, at(float64(semicolon)), "KindSemicolonToken", ";", semicolon)
  whitespace := strings.Index(source, "const recordValue") + len("const")
  comment := strings.Index(source, "trailing")
  for offset, absent := range map[int]map[string]string{
    semicolon:  {"getTypeAtPosition": "type", "getSymbolAtPosition": "symbol"},
    whitespace: {"getNodeAtPosition": "node", "getTypeAtPosition": "type", "getSymbolAtPosition": "symbol"},
    comment:    {"getNodeAtPosition": "node", "getTypeAtPosition": "type", "getSymbolAtPosition": "symbol"},
  } {
    for endpoint, field := range absent {
      if response := api.Call(endpoint, options(at(float64(offset)))); response.Code != 0 || response.Result != `{"`+field+`":null}` {
        t.Fatalf("%s(%d) = %#v, want null", endpoint, offset, response)
      }
    }
  }

  for _, request := range []struct {
    endpoint string
    options  map[string]any
  }{
    {"snapshot", nil},
    {"snapshot", map[string]any{"cwd": root, "tsconfig": "missing.json"}},
    {"releaseSnapshot", nil},
    {"getSourceFiles", nil},
    {"getSourceFileText", map[string]any{"handle": handle}},
    {"getSourceFileText", map[string]any{"handle": handle, "path": "src/missing.ts"}},
    {"getNodeAtPosition", map[string]any{"handle": handle, "position": 0.0}},
    {"getNodeAtPosition", map[string]any{"handle": handle, "path": "src/index.ts"}},
    {"getNodeAtPosition", map[string]any{"handle": handle, "path": "src/index.ts", "position": "0"}},
    {"getNodeAtPosition", map[string]any{"handle": handle, "path": "src/missing.ts", "position": 0.0}},
    {"getNodeAtPosition", at(-1)},
    {"getNodeAtPosition", at(0.5)},
    {"getNodeAtPosition", at(float64(len(source)))},
    {"getNodeAtPosition", at(float64(len(source) + 1))},
  } {
    refuse(t, api, request.endpoint, request.options)
  }

  for _, want := range []bool{true, false} {
    if got := payload[host.ReleaseSnapshotResult](t, api, "releaseSnapshot", map[string]any{"handle": handle}).Released; got != want {
      t.Fatalf("released = %v, want %v", got, want)
    }
  }
  if live := payload[host.ListSnapshotsResult](t, api, "snapshots", nil).Handles; len(live) != 0 {
    t.Fatalf("handles after release = %q", live)
  }
  refuse(t, api, "getNodeAtPosition", at(0))
}

func assertNode(t *testing.T, api *host.API, position map[string]any, kind, text string, start int) {
  t.Helper()
  node := payload[host.GetNodeAtPositionResult](t, api, "getNodeAtPosition", position).Node
  if node == nil || node.KindName != kind || node.Text != text || node.Pos != start || node.End != start+len(text) {
    t.Fatalf("node = %#v, want %s %q at %d", node, kind, text, start)
  }
}

func assertType(t *testing.T, api *host.API, position map[string]any, text string) {
  t.Helper()
  printed := payload[host.GetTypeAtPositionResult](t, api, "getTypeAtPosition", position).Type
  if printed == nil || printed.Text != text {
    t.Fatalf("type = %#v, want %q", printed, text)
  }
}

func nthIndex(t *testing.T, text, needle string, n int) int {
  t.Helper()
  start := 0
  for occurrence := 1; ; occurrence++ {
    i := strings.Index(text[start:], needle)
    if i < 0 {
      t.Fatalf("%q occurrence %d not found", needle, n)
    }
    if occurrence == n {
      return start + i
    }
    start += i + len(needle)
  }
}
