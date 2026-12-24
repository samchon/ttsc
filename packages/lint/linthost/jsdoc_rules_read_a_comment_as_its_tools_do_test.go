package linthost

import (
  "reflect"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestJSDocRulesReadACommentAsItsToolsDo verifies what each jsdoc rule takes
// for a tag, a type, a name and a description.
//
// The rules once took code samples for tags, links and strings for types, and
// the text after the first space of a default value for a description.
//
//  1. Put each authored body into a comment, one line behind each asterisk.
//  2. Run the rule and require the exact text of every finding, in order.
//  3. Keep a silent twin beside every form that must be reported.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and returns its findings.
// @evidence contracts/testing.md#independent-expectations The tag tables and tests of eslint-plugin-jsdoc, the TSDoc syntax and Markdown decide each authored row.
// @evidence contracts/testing.md#distinguishing-cases Every silent form stands beside the nearest form that must be reported.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestJSDocRulesReadACommentAsItsToolsDo(t *testing.T) {
  for _, row := range []struct {
    rule, body string
    want       []string
  }{
    // Where a tag stands.
    {"check-tag-names", "```ts\n@One()\n```\n@two", []string{"@two"}},
    {"check-tag-names", "@example\n````\n```\n@One()\n````\n@two", []string{"@two"}},
    {"check-tag-names", "~~~\n@One()\n~~~\n@two", []string{"@two"}},
    {"check-tag-names", "```one```\n@two", []string{"@two"}},
    {"check-tag-names", "```\n@One()", nil},
    {"check-tag-names", "   @one\n\t@two\na @three {@four} @", []string{"@one", "@two"}},
    {"check-tag-names", "@Param a\n@INTERNAL\n@param-type b", []string{"@param-type"}},

    // The tags that some tool defines, and the ones that take nothing.
    {"check-tag-names", "@const\n@var\n@desc\n@func\n@emits\n@overview\n@modifies\n@typeParam T\n@decorator\n@experimental\n@packageDocumentation", nil},
    {"check-tag-names", "@import a\n@overload\n@jsx h\n@group a\n@hidden\n@eventProperty\n@defaultValue 1\n@defaultvalue 1\n@privateRemarks\n@inheritDoc\n@returs", []string{"@returs"}},
    {"empty-tags", "@public a\n@private a\n@protected a\n@package a\n@internal a\n@overload a\n@async\na", []string{"@public", "@private", "@protected", "@package", "@internal", "@overload", "@async"}},
    {"empty-tags", "@public\n@internal\n@beta a\n@deprecated a", nil},
    {"empty-tags", "@async **", nil},
    {"empty-tags", "@async a*", []string{"@async"}},

    // What is a type.
    {"reject-any-type", "@see {@link any}\n@deprecated {any}\n@example {any: 1}\n@param {@link any} a\nany {any}", nil},
    {"reject-any-type", "@param {\"any\" | 'any' | `any`} a\n@param {{ any: string, any?: 1 }} a\n@param {(any: string) => a.any} a\n@param {[any: a]} b\n@param {company} b\n@param {anyé} b", nil},
    {"reject-any-type", "@param {'*'} a\n@param {a} * b", nil},
    {"reject-any-type", "@param {'a' | any} a\n@this {any}\n@returns {{ a: any }}\n@type {...any}", []string{"@param", "@this", "@returns", "@type"}},
    {"reject-any-type", "@param {a ? any : b} a\n@param {any[]} a\n@throws {any}\n@template {any} T", []string{"@param", "@param", "@throws", "@template"}},
    {"reject-any-type", "@param {Array<*>} a\n@param {a\n  | *} a", []string{"@param", "@param"}},
    {"reject-function-type", "@see {@link Function}\n@param {{ Function: a }} b\n@param {MyFunction} b\n@param {function(): void} b", nil},
    {"reject-function-type", "@param {{ a: Function }} b\n@callback {Function}", []string{"@param", "@callback"}},
    {"no-types", "@throws {A} b\n@exception {A} b\n@param {@link A} b\n@this {A}\n@param {} b", nil},
    {"no-types", "@param {A} b\n@returns {A}\n@property {A} b", []string{"@param", "@returns", "@property"}},

    // Where a name ends.
    {"require-param-description", "@param [a = \", \"]\n@param [a = [1, 2]]\n@param {A} [a=']']\n@param [a b", []string{"@param", "@param", "@param"}},
    {"require-param-description", "@param [a = \", \"] b\n@param [a = [1, 2]] - b\n@param a\n  b\n@param", nil},
    {"require-property-description", "@property [a = 1]\n@prop [a = 1] b", []string{"@property"}},
    {"require-param-name", "@param {A}\n@param - a\n@param {A} [a]\n@param a", []string{"@param", "@param"}},
    {"check-values", "@access private\n@access private for now\n@access\n@access Public", []string{"@access", "@access", "@access"}},

    // What has a description.
    {"require-description", "@inheritDoc", nil},
    {"require-description", "@inheritdoc A.b", nil},
    {"require-description", "{@inheritDoc A.b}", nil},
    {"require-description", "@desc a", nil},
    {"require-description", "@description\na", nil},
    {"require-description", "@description", []string{"/**"}},
    {"require-description", "@internal\na", []string{"/**"}},
    {"require-description", "*", []string{"/**"}},
    {"require-returns-description", "@returns {void}\n@returns {undefined}\n@returns {Promise<void>}\n@return { void | Promise<undefined> }\n@returns {Promise<void | undefined>}\n@returns {(void | Promise<(undefined | void)>)}", nil},
    {"require-returns-description", "@returns {Promise<void | A>}\n@returns {(void | A)}\n@returns {Promise<void>[]}\n@returns {A<void>}", []string{"@returns", "@returns", "@returns", "@returns"}},
    {"require-returns-description", "@returns {void | A}\n@returns {Promise<A>}\n@returns\n@returns {A} -\n@returns {A} b", []string{"@returns", "@returns", "@returns", "@returns"}},

    // Inline tags of TSDoc.
    {"tsdoc-syntax", "a `{@link` b\na ``{@link ` `` b\n\\{@link a\n{@link a}\n{@link a\n| b}", nil},
    {"tsdoc-syntax", "{@link a and {@link b}", []string{"{@link"}},
    {"tsdoc-syntax", "a ` {@link b", []string{"{@link"}},
    {"tsdoc-syntax", "~~~\n{@link\n@ a\n~~~\n   @ a\n{@}", []string{"@ ", "{@"}},
  } {
    lines := strings.Split(row.body, "\n")
    source := "/**\n * " + strings.Join(lines, "\n * ") + "\n */\nexport const value = 1;\n"
    if strings.HasSuffix(row.body, "*") {
      // These asterisks end the comment themselves.
      source = "/**\n * " + row.body + "*/\nexport const value = 1;\n"
    }
    engine, err := newRuleSnapshotEngine("jsdoc/"+row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTS(t, source)}, nil) {
      got = append(got, source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.body, got, row.want)
    }
  }
}
