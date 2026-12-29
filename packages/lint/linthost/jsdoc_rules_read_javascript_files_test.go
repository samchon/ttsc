package linthost

import (
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestJSDocRulesReadJavaScriptFiles verifies that the `jsdoc/*` rules judge the
// comments of a JavaScript file as those of a TypeScript file.
//
// The family once left every JavaScript file at its first line, although only
// `jsdoc/no-types` has a reason to: the braces are the only place of a type there.
//
//  1. Run each rule on a comment that breaks it, in a file of each kind.
//  2. Require the finding in both, and that of `jsdoc/no-types` in TypeScript
//     alone.
//  3. Require no description of a comment that only states a type or a pragma, and
//     require one of a comment that declares a type.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the registered rules on a file that the parser read as JavaScript or as TypeScript, and the reported texts are compared.
// @evidence contracts/testing.md#independent-expectations The block rules of eslint-plugin-jsdoc have no filter by file, and TypeScript documents that it reads JSDoc types in JavaScript files and ignores them in its own.
// @evidence contracts/testing.md#distinguishing-cases Every rule meets the same comment under both extensions, and a block that annotates a value stands beside one that declares a type.
// @evidence contracts/testing.md#execution-ownership Every row parses one short text in the lint Go process without a Program.
func TestJSDocRulesReadJavaScriptFiles(t *testing.T) {
  reported := func(rule, extension, source string) []string {
    t.Helper()
    engine, err := newRuleSnapshotEngine(rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    kind := shimcore.ScriptKindTS
    if extension == ".js" {
      kind = shimcore.ScriptKindJS
    }
    file := shimparser.ParseSourceFile(shimast.SourceFileParseOptions{
      FileName: shimtspath.RootedFilePathFromAbsolute("/virtual/main" + extension),
    }, source, kind)
    var texts []string
    for _, finding := range engine.Run([]*shimast.SourceFile{file}, nil) {
      texts = append(texts, source[finding.Pos:finding.End])
    }
    return texts
  }
  for _, row := range []struct{ rule, block, want string }{
    {"jsdoc/check-tag-names", "/** A.\n * @parm b C. */", "@parm"},
    {"jsdoc/check-values", "/** A.\n * @access internal */", "@access"},
    {"jsdoc/empty-tags", "/** A.\n * @async b */", "@async"},
    {"jsdoc/reject-any-type", "/** A.\n * @param {any} b C. */", "@param"},
    {"jsdoc/reject-function-type", "/** A.\n * @param {Function} b C. */", "@param"},
    {"jsdoc/require-description", "/** @param b C. */", "/**"},
    {"jsdoc/require-param-description", "/** A.\n * @param b */", "@param"},
    {"jsdoc/require-param-name", "/** A.\n * @param */", "@param"},
    {"jsdoc/require-property-description", "/** A.\n * @property b */", "@property"},
    {"jsdoc/require-property-name", "/** A.\n * @property */", "@property"},
    {"jsdoc/require-returns-description", "/** A.\n * @returns {string} */", "@returns"},
  } {
    for _, extension := range []string{".ts", ".js"} {
      if got := reported(row.rule, extension, row.block+"\nfunction a(b) {}\n"); !slices.Equal(got, []string{row.want}) {
        t.Errorf("%s in main%s reports %q, want %q", row.rule, extension, got, row.want)
      }
    }
  }

  const typed = "/** A.\n * @param {string} b C. */\nfunction a(b) {}\n"
  if got := reported("jsdoc/no-types", ".ts", typed); !slices.Equal(got, []string{"@param"}) {
    t.Errorf("jsdoc/no-types in main.ts reports %q, want \"@param\"", got)
  }
  if got := reported("jsdoc/no-types", ".js", typed); len(got) != 0 {
    t.Errorf("jsdoc/no-types in main.js reports %q, want nothing", got)
  }

  for block, want := range map[string]int{
    "/** @type {number} */":           0,
    "/** @satisfies {A} */":           0,
    "/** @import { A } from \"m\" */": 0,
    "/** @jsxImportSource m */":       0,
    "/** @typedef {number} A */":      1,
  } {
    if got := reported("jsdoc/require-description", ".js", block+"\nlet a = 1;\n"); len(got) != want {
      t.Errorf("jsdoc/require-description on %s reports %q, want %d findings", block, got, want)
    }
  }
}
