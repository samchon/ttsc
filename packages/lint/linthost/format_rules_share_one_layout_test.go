package linthost

import (
  "encoding/json"
  "testing"
)

// TestFormatRulesShareOneLayout verifies what the layout rules read out of their
// options, and that one rule decodes them once.
//
// Each layout rule had its own copy of the defaults, and a rule that asked two of
// the copies in one check decoded its options anew at every node.
//
//  1. Decode payloads with every key, with missing, null and useless values, and
//     with a value of another type.
//  2. Require the default for whatever a payload does not say.
//  3. Let a rule check a node whose fix writes new lines, and require that its
//     context still holds what it decoded before the check.
//
// @evidence contracts/testing.md#behavioral-verification The layout is read through the context of a rule, as the rules do, and the registered rules check parsed nodes.
// @evidence contracts/testing.md#independent-expectations The defaults are Prettier's documented ones, written out here, and the kept entry is compared by identity.
// @evidence contracts/testing.md#distinguishing-cases Every key differs from its default once, null and zero separate a missing value from a useless one, and both rules that join two questions of layout run.
// @evidence contracts/testing.md#execution-ownership Virtual files and direct calls need no Program, checker or process.
func TestFormatRulesShareOneLayout(t *testing.T) {
  runBesideOthers(t)
  plain := formatLayout{PrintOptions{PrintWidth: 80, TabWidth: 2, EndOfLine: "lf", TrailingComma: "all"}, "\n"}
  every := formatLayout{PrintOptions{
    PrintWidth: 100, TabWidth: 4, UseTabs: true, EndOfLine: "crlf", TrailingComma: "none", TightBraces: true,
  }, "\r\n"}
  for name, row := range map[string]struct {
    options string
    want    formatLayout
    // indent is the blanks of a line two levels deep.
    indent string
  }{
    "no payload":     {"", plain, "    "},
    "no keys":        {`{}`, plain, "    "},
    "null":           {`{"printWidth":null,"tabWidth":null,"useTabs":null,"endOfLine":null,"trailingComma":null,"bracketSpacing":null}`, plain, "    "},
    "useless widths": {`{"printWidth":0,"tabWidth":-1}`, plain, "    "},
    "every key":      {`{"printWidth":100,"tabWidth":4,"useTabs":true,"endOfLine":"crlf","trailingComma":"none","bracketSpacing":false}`, every, "\t\t"},
    "another type":   {`{"tabWidth":4,"printWidth":"wide"}`, plain, "    "},
  } {
    t.Run(name, func(t *testing.T) {
      layout := loadFormatLayout(&Context{Options: json.RawMessage(row.options)})
      if layout != row.want {
        t.Errorf("want %+v, got %+v", row.want, layout)
      }
      if none, two := layout.indent(-1), layout.indent(2); none != "" || two != row.indent {
        t.Errorf("want no blanks and %q, got %q and %q", row.indent, none, two)
      }
    })
  }

  for name, source := range map[string]string{
    "format/print-width": "function first(second: string, third: string): void {}\n",
    "format/clause-join": "label:\n    {\n        first();\n    }\n",
  } {
    t.Run(name, func(t *testing.T) {
      file, rule, findings := parseTS(t, source), LookupRule(name), 0
      ctx := &Context{
        File: file, Severity: SeverityError, Options: json.RawMessage(`{"printWidth":30,"tabWidth":4}`),
        rule: rule, collect: func(*Finding) { findings++ }, fileMemo: &fileMemo{},
      }
      loadFormatLayout(ctx)
      decoded := ctx.decodedOptions
      rule.Check(ctx, file.Statements.Nodes[0])
      if findings != 1 {
        t.Errorf("want one finding, got %d", findings)
      }
      if ctx.decodedOptions != decoded {
        t.Error("the rule decoded its options again")
      }
    })
  }
}
