package linthost

import "testing"

// TestFormatWhitespaceSettlesLinesOutsideLiterals verifies trailing space,
// blank lines and line endings of a file, and that a literal over several lines
// keeps its spaces and blank lines.
//
//  1. Write files with trailing space, blank lines at every place, a missing
//     last line break and either line ending.
//  2. Write the same shapes inside templates.
//  3. Run the rule alone and require the settled text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand as escaped text, so every space and carriage return is visible.
// @evidence contracts/testing.md#distinguishing-cases Each trimmed shape also occurs inside a template that must keep it. One blank line stays and three become one.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatWhitespaceSettlesLinesOutsideLiterals(t *testing.T) {
  const crlf = `{"endOfLine":"crlf"}`
  assertFormatRuleCases(t, "format/whitespace", []formatRuleCase{
    {name: "trailing spaces", src: "const a = 1;  \nconst b = 2;\n", want: "const a = 1;\nconst b = 2;\n"},
    {name: "trailing tab", src: "const a = 1;\t \nconst b = 2;\n", want: "const a = 1;\nconst b = 2;\n"},
    {name: "three blank lines", src: "const a = 1;\n\n\n\nconst b = 2;\n", want: "const a = 1;\n\nconst b = 2;\n"},
    {name: "one blank line", src: "const a = 1;\n\nconst b = 2;\n"},
    {name: "leading blank lines", src: "\n\nconst a = 1;\n", want: "const a = 1;\n"},
    {name: "blank lines at the end", src: "const a = 1;\n\n\n  \n", want: "const a = 1;\n"},
    {name: "no last break", src: "const a = 1;", want: "const a = 1;\n"},
    {name: "no last break behind a space", src: "const a = 1; ", want: "const a = 1;\n"},
    {name: "only breaks", src: "\n\n\n", want: "\n"},
    {name: "only blank lines", src: " \t\n\t \n", want: "\n"},
    {name: "only blank lines under crlf", options: crlf, src: " \t\r\n\t \r\n", want: "\r\n"},
    {name: "empty", src: ""},
    {name: "crlf to lf", src: "const a = 1;\r\nconst b = 2;\r\n", want: "const a = 1;\nconst b = 2;\n"},
    {name: "lf to crlf", options: crlf, src: "const a = 1;\n\nconst b = 2;\n", want: "const a = 1;\r\n\r\nconst b = 2;\r\n"},
    {name: "crlf behind a space", options: crlf, src: "const a = 1; \r\nconst b = 2;\r\n", want: "const a = 1;\r\nconst b = 2;\r\n"},
    {name: "canonical crlf", options: crlf, src: "const a = 1;\r\n\r\nconst b = 2;\r\n"},

    // The gaps between the tokens of one line.
    {
      name: "tokens of declarations",
      src:  "type A=1;\nenum B { c=1 }\nconst { d=1 } = e;\nfunction f(g:1,h=2):3 {}\nclass I { j:1=k; }\ninterface L { m:1 }\n",
      want: "type A = 1;\nenum B { c = 1 }\nconst { d = 1 } = e;\nfunction f(g: 1, h = 2): 3 {}\nclass I { j: 1 = k; }\ninterface L { m: 1 }\n",
    },
    {
      name: "tokens of expressions",
      src:  "const a=b?c:d;\ne() , f();\ng (1 , 2);\nnew H (1,2);\nconst i = (j)=>k;\nconst l = { m:1 };\n",
      want: "const a = b ? c : d;\ne(), f();\ng(1, 2);\nnew H(1, 2);\nconst i = (j) => k;\nconst l = { m: 1 };\n",
    },
    {
      name: "tokens of control flow",
      src:  "if(a)b();\nwhile(a)b();\nfor(;a;c())b();\nfor(const d in e)b();\nfor(const d of e)b();\n",
      want: "if (a) b();\nwhile (a) b();\nfor (; a; c()) b();\nfor (const d in e) b();\nfor (const d of e) b();\n",
    },
    {name: "tokens on their own lines", src: "const a =\n  b\n  + c;\nd(\n  1\n  , 2);\nwhile (e);\n"},
    {name: "tokens beside comments", src: "const a /* b */ = /* c */ d;\ne(1 /* f */, /* g */ 2);\n"},

    {name: "blank lines in a template", src: "const t = `a\n\n\nb`;\n"},
    {name: "spaces in a nested template", src: "const t = `a${`x \ny`}b`;\n"},
    {name: "spaces around a substitution", src: "const t = `a \n${x} \nb`;\n"},
    {
      name: "spaces inside and behind a template",
      src:  "const t = `line  \nnext`;\nconst u = `line\t \nnext`;\nconst a = 1;\t \n",
      want: "const t = `line  \nnext`;\nconst u = `line\t \nnext`;\nconst a = 1;\n",
    },
  })
}
