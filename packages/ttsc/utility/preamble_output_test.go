package utility

import (
  "encoding/base64"
  "encoding/json"
  "math"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestPreambleOutputGeneratedCoordinates checks the actual final-writer map
// operations with independently encoded generated/original coordinate literals.
// It executes no compiler Program, Node, host process or custom transport.
//
// @evidence contracts/testing.md#behavioral-verification Actual insertion/flat-map/inline-map operations relocate generated coordinates while retaining original mappings and sourcesContent.
// @evidence contracts/testing.md#independent-expectations Expected VLQ rows, BOM/hashbang insertion lines, CRLF/Unicode widths and authored source text are independent literals.
// @evidence contracts/testing.md#distinguishing-cases Zero movement, whole-line versus partial-line insertion, inline versus external JSON, unmapped lines and malformed metadata distinguish incorrect offset, source rewriting and silent failure.
// @evidence contracts/testing.md#execution-ownership This utility-package Go unit calls private operations directly with strings and JSON/base64 in its test process; actual native artifact delivery and Runtime stack application remain separate owners.
func TestPreambleOutputGeneratedCoordinates(t *testing.T) {
  const original = `{"version":3,"file":"entry.cjs","sources":["entry.cts"],"sourcesContent":["throw '<&>';"],"names":[],"mappings":"AAAA;CAAC"}`
  for _, row := range []struct {
    name      string
    insertion preambleInsertion
    mappings  string
  }{
    {"unchanged", preambleInsertion{}, "AAAA;CAAC"},
    {"seven lines", preambleInsertion{lines: 7}, ";;;;;;;AAAA;CAAC"},
    {"same line", preambleInsertion{column: 2}, "EAAA;CAAC"},
    {"partial last line", preambleInsertion{lines: 2, column: 2}, ";;EAAA;CAAC"},
    {"after hashbang", preambleInsertion{line: 1, lines: 2, column: 2}, "AAAA;;;GAAC"},
  } {
    t.Run(row.name, func(t *testing.T) {
      output, err := shiftPreambleMap(original, row.insertion)
      if err != nil {
        t.Fatal(err)
      }
      var mapValue struct {
        Mappings       string
        SourcesContent []string
      }
      if err := json.Unmarshal([]byte(output), &mapValue); err != nil {
        t.Fatal(err)
      }
      if mapValue.Mappings != row.mappings || len(mapValue.SourcesContent) != 1 || mapValue.SourcesContent[0] != "throw '<&>';" {
        t.Fatalf("map mismatch: %s", output)
      }
      if !strings.Contains(output, "throw '<&>';") {
        t.Fatalf("the source text was spelled another way: %s", output)
      }
    })
  }
  for _, row := range []struct {
    source, prefix string
    expected       preambleInsertion
  }{
    {"body", "a\r\nb\u2028😀", preambleInsertion{lines: 2, column: 2}},
    {"\ufeffbody", "// banner\n", preambleInsertion{lines: 1}},
    {"\ufeff#!/bin/node\nbody", "// banner\n", preambleInsertion{line: 1, lines: 1}},
  } {
    if actual := preambleInsertionFor(row.source, row.prefix); actual != row.expected {
      t.Fatalf("insertion=%#v expected=%#v", actual, row.expected)
    }
  }
  inline := "body\n" + preambleInlineMarker + base64.StdEncoding.EncodeToString([]byte(original)) + "\r\n"
  output, err := shiftPreambleInlineMap(inline, preambleInsertion{lines: 7})
  if err != nil {
    t.Fatal(err)
  }
  payload := strings.TrimSuffix(strings.Split(output, preambleInlineMarker)[1], "\r\n")
  decoded, err := base64.StdEncoding.DecodeString(payload)
  if err != nil {
    t.Fatal(err)
  }
  if !strings.Contains(string(decoded), `"mappings":";;;;;;;AAAA;CAAC"`) || !strings.HasPrefix(output, "body\n") {
    t.Fatalf("inline mismatch: %q", output)
  }
  for _, malformed := range []string{`{`, `{"version":2,"mappings":"AAAA"}`, `{"version":3,"mappings":0}`} {
    if _, err := shiftPreambleMap(malformed, preambleInsertion{lines: 1}); err == nil {
      t.Fatalf("malformed map admitted: %q", malformed)
    }
  }
  if _, err := shiftPreambleInlineMap("body\n"+preambleInlineMarker+"!", preambleInsertion{lines: 1}); err == nil {
    t.Fatal("malformed inline map admitted")
  }
  if output, err := shiftPreambleInlineMap("body\n", preambleInsertion{lines: 7}); err != nil || output != "body\n" {
    t.Fatalf("map-free body changed: %q %v", output, err)
  }
  const marked = "const text = '" + preambleInlineMarker + "AAAA';\n"
  output, err = shiftPreambleInlineMap(marked+preambleInlineMarker+base64.StdEncoding.EncodeToString([]byte(original))+" \t\r\n", preambleInsertion{lines: 1})
  if err != nil {
    t.Fatal(err)
  }
  trailer, kept := strings.CutPrefix(output, marked+preambleInlineMarker)
  decoded, err = base64.StdEncoding.DecodeString(strings.TrimSuffix(trailer, "\r\n"))
  if !kept || err != nil || !strings.Contains(string(decoded), `"mappings":";AAAA;CAAC"`) {
    t.Fatalf("the last marker is the trailer: %q %v", output, err)
  }
  const short = `{"version":3,"mappings":"AAAA"}`
  if output, err := shiftPreambleMap(short, preambleInsertion{line: 1, lines: 2}); err != nil || !strings.Contains(output, `"mappings":"AAAA"`) {
    t.Fatalf("a map that ends before the insertion changed: %q %v", output, err)
  }

  for _, row := range []struct {
    row    string
    amount int
    output string
    reason string
  }{
    {row: "gB", amount: 1, output: "iB"},
    {row: "A", amount: 16, output: "gB"},
    {row: "eAAA", amount: 1, output: "gBAAA"},
    {row: "+B", amount: 1, output: "gC"},
    {row: "+f", amount: 1, output: "ggB"},
    {row: "g", amount: 1, reason: "unterminated generated column"},
    {row: "B", amount: 1, reason: "negative generated column"},
    {row: "!", amount: 1, reason: "invalid generated column"},
    {row: strings.Repeat("g", 14) + "B", amount: 1, reason: "invalid generated column"},
    {row: "C", amount: math.MaxInt, reason: "generated column overflow"},
  } {
    output, err := shiftPreambleColumn(row.row, row.amount)
    reason := ""
    if err != nil {
      reason = err.Error()
    }
    if output != row.output || reason != row.reason {
      t.Errorf("column %q moved by %d: %q, %q", row.row, row.amount, output, reason)
    }
  }

  for name, carries := range map[string]bool{
    "a.js": true, "a.jsx": true, "a.mjs": true, "a.cjs": true, "a.d.ts": true, "a.d.mts": true, "a.d.cts": true, "A.D.TS": true, "A.JS": true,
    "a.ts": false, "a.json": false, "a.js.map": false, "a.d.ts.map": false, "a.tsbuildinfo": false,
  } {
    if isSourcePreambleOutputTarget(name) != carries {
      t.Errorf("%s carries the preamble: %t, want %t", name, !carries, carries)
    }
  }
}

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

// TestPreambleMapsWaitForTheirCarriers verifies in which order the final writer
// publishes an output and its external map.
//
// The compiler writes a map first and a plugin emit writes it last. A map that
// is written before its carrier was judged describes a text without the inserted
// preamble.
//
//  1. Write a script's map, and require no file and an unfinished emit.
//     Write the script, and require both with the map moved by one line.
//  2. Write a declaration and then its map, and require the same.
//  3. Write a script that carries its map inline, and require that map moved.
//  4. Write a JSON output, which can hold no comment, and require its own text.
//
// @evidence contracts/testing.md#behavioral-verification The production writer pairs the outputs the compiler names for a loaded project and writes them.
// @evidence contracts/testing.md#independent-expectations The preamble has one line, so each authored map moves by one generated line.
// @evidence contracts/testing.md#distinguishing-cases A map before its carrier waits, one after it does not, and one without a carrier fails the emit.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one small temporary project.
func TestPreambleMapsWaitForTheirCarriers(t *testing.T) {
  t.Parallel()
  root := t.TempDir()
  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"types":[],"sourceMap":true,"declaration":true,"declarationMap":true,"rootDir":".","outDir":"dist"},"files":["main.ts"]}`)
  writeCheckServeFile(t, filepath.Join(root, "main.ts"), "export const value = 1;\n")
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{LinkedPlugins: &[]driver.PluginEntry{}})
  if err != nil || program == nil {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer program.Close()
  program.SourcePreamble = "// banner\n"
  write, finish := makeSourcePreambleWriteFile(program)
  output := func(name string) string { return filepath.Join(root, "dist", name) }
  emit := func(name, text string) {
    t.Helper()
    if err := write(shimtspath.RootedFilePathFromAbsolute(output(name)), text, nil); err != nil {
      t.Fatal(err)
    }
  }
  const mapping = `{"version":3,"mappings":"AAAA"}`
  written := func(carrier string) {
    t.Helper()
    text, err := os.ReadFile(output(carrier))
    if err != nil || string(text) != "// banner\nbody\n" {
      t.Errorf("%s holds %q, %v", carrier, text, err)
    }
    text, err = os.ReadFile(output(carrier + ".map"))
    if err != nil || !strings.Contains(string(text), `"mappings":";AAAA"`) {
      t.Errorf("the map of %s holds %q, %v", carrier, text, err)
    }
  }

  emit("main.js.map", mapping)
  if _, err := os.Stat(output("main.js.map")); !os.IsNotExist(err) {
    t.Errorf("a map was written before its carrier: %v", err)
  }
  if err := finish(); err == nil || !strings.Contains(err.Error(), "1 source maps have no emitted carrier") {
    t.Errorf("an emit without the carrier finished with %v", err)
  }
  emit("main.js", "body\n")
  written("main.js")
  emit("main.d.ts", "body\n")
  emit("main.d.ts.map", mapping)
  written("main.d.ts")
  if err := finish(); err != nil {
    t.Errorf("a complete emit finished with %v", err)
  }

  trailer := func(mappings string) string {
    return "body\n" + preambleInlineMarker + base64.StdEncoding.EncodeToString([]byte(`{"mappings":"`+mappings+`","version":3}`)) + "\n"
  }
  emit("main.js", trailer("AAAA"))
  if text, err := os.ReadFile(output("main.js")); err != nil || string(text) != "// banner\n"+trailer(";AAAA") {
    t.Errorf("a script with an inline map holds %q, %v", text, err)
  }
  emit("data.json", "{}\n")
  if text, err := os.ReadFile(output("data.json")); err != nil || string(text) != "{}\n" {
    t.Errorf("a JSON output holds %q, %v", text, err)
  }
}
