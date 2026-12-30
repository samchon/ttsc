package linthost

import (
  "strings"
  "testing"
)

// TestFormatJsdocRenamesOnlyTags verifies which tag names the documentation
// rule replaces.
//
// Built-in and configured synonyms become one name. Text that only looks like
// a tag stays: an address, a longer name, the body of an example, code between
// backticks or tildes and a string literal. A configured name that is no tag name is
// ignored, so the built-in one applies. A configured name wins over a built-in
// one that would rename it back, and names that lead in a circle change nothing.
// The option `sortTags` is accepted and moves no tag.
//
//  1. Write synonyms, canonical tags and lookalikes, with a synonym beside
//     each lookalike.
//  2. Run the rule alone, with valid and malformed configured names.
//  3. Require only the tags renamed, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand from the documented synonyms.
// @evidence contracts/testing.md#distinguishing-cases Every lookalike stands beside a tag that does change, and the tag that closes an example is once canonical and once a synonym. An empty name, one with a space and one with a mark are all malformed.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatJsdocRenamesOnlyTags(t *testing.T) {
  const (
    address = "/**\n * Mailto: user@return-handler@example.com\n */\nexport const x = 1;\n"
    strs    = "export const s = \"/** @return number */\";\nexport const t = `/** @arg x */`;\nconsole.log(s, t);\n"
    example = "/**\n * Outer description.\n * @return {number} the outer doc that gets rewritten\n * @example\n * function demo() {\n" +
      " *   // @return inside example body — should NOT be rewritten\n * }\n * @description trailing canonical tag closes the example\n */\nexport const value = 1;\n"
  )
  renamed := strings.Replace(example, "@return {number}", "@returns {number}", 1)
  closing := func(text, tag string) string {
    return strings.Replace(text, "@description trailing canonical tag closes the example", tag, 1)
  }
  cases := []formatRuleCase{
    {
      name: "arg and argument",
      src:  "/**\n * @arg name The recipient name.\n * @argument greeting The greeting prefix.\n */\nexport function greet(name: string, greeting: string): string {\n  return greeting + name;\n}\n",
      want: "/**\n * @param name The recipient name.\n * @param greeting The greeting prefix.\n */\nexport function greet(name: string, greeting: string): string {\n  return greeting + name;\n}\n",
    },
    {
      name: "return",
      src:  "/**\n * @return The user-facing message.\n */\nexport function greet(): string { return \"hi\"; }\n",
      want: "/**\n * @returns The user-facing message.\n */\nexport function greet(): string { return \"hi\"; }\n",
    },
    {
      name:    "configured",
      options: `{"tagSynonyms":{"property":"prop"}}`,
      src:     "/**\n * @property name\n * @return greeting\n */\nexport function greet(): string { return \"hi\"; }\n",
      want:    "/**\n * @prop name\n * @returns greeting\n */\nexport function greet(): string { return \"hi\"; }\n",
    },
    {name: "method", src: "/** @method run */\n", want: "/** @function run */\n"},
    {name: "configured as itself", options: `{"tagSynonyms":{"return":"return"}}`, src: "/** @return one */\n"},
    {
      name:    "configured against a built-in name",
      options: `{"tagSynonyms":{"returns":"return","param":"arg"}}`,
      src:     "/**\n * @returns one\n * @return two\n * @param a\n * @arg b\n * @argument c\n * @desc text\n */\n",
      want:    "/**\n * @return one\n * @return two\n * @arg a\n * @arg b\n * @arg c\n * @description text\n */\n",
    },
    {
      name:    "configured chain",
      options: `{"tagSynonyms":{"one":"two","two":"three","three":"return"}}`,
      src:     "/**\n * @one a\n * @three b\n */\n",
      want:    "/**\n * @returns a\n * @returns b\n */\n",
    },
    {
      name:    "configured circle",
      options: `{"tagSynonyms":{"one":"two","two":"one","three":"one"}}`,
      src:     "/**\n * @one a\n * @two b\n * @three c\n * @return d\n */\n",
      want:    "/**\n * @one a\n * @two b\n * @three c\n * @returns d\n */\n",
    },
    {
      name:    "configured example",
      options: `{"tagSynonyms":{"sample":"example"}}`,
      src:     "/**\n * @sample run( @arg one )\n * @arg two\n */\n",
      want:    "/**\n * @example run( @arg one )\n * @param two\n */\n",
    },
    {
      name: "canonical tags",
      src:  "/**\n * @param name The name.\n * @returns The greeting.\n * @description Builds a greeting.\n */\nexport function greet(name: string): string { return name; }\n",
    },
    {
      name:    "sortTags",
      options: `{"sortTags":true}`,
      src:     "/**\n * @see c\n * @return b\n * @param a\n */\nexport const x = 1;\n",
      want:    "/**\n * @see c\n * @returns b\n * @param a\n */\nexport const x = 1;\n",
    },
    {name: "address", src: address},
    {name: "address beside a tag", src: "/** @return number */\n" + address, want: "/** @returns number */\n" + address},
    {name: "strings", src: strs},
    {name: "strings beside a tag", src: "/** @return number */\n" + strs, want: "/** @returns number */\n" + strs},
    {name: "example", src: example, want: renamed},
    {name: "longer names", src: "/**\n * @return-code number\n * @method_name run\n * @arg2 second\n * @desc.short text\n * @returnValue one\n * @arg last\n */\n", want: "/**\n * @return-code number\n * @method_name run\n * @arg2 second\n * @desc.short text\n * @returnValue one\n * @param last\n */\n"},
    {name: "name ends", src: "/** @return{number} one */\n/** @virtual*/\n/**\t@func\trun */\n/**\r\n * @desc\r\n * text\r\n */\n", want: "/** @returns{number} one */\n/** @abstract*/\n/**\t@function\trun */\n/**\r\n * @description\r\n * text\r\n */\n"},
    {
      name: "code in a description",
      src:  "/**\n * Write ` @arg x ` or `` ` @arg y ``.\n *\n * ```ts\n * @virtual\n * class Model {}\n * ```\n *\n * It's a lone ` mark.\n * @return one\n */\n",
      want: "/**\n * Write ` @arg x ` or `` ` @arg y ``.\n *\n * ```ts\n * @virtual\n * class Model {}\n * ```\n *\n * It's a lone ` mark.\n * @returns one\n */\n",
    },
    {
      name: "code in an example",
      src:  "/**\n * @example\n * ```ts\n * @virtual\n * class Model {}\n * ```\n * @arg one\n * @example run( @arg two )\n * @return three\n */\n",
      want: "/**\n * @example\n * ```ts\n * @virtual\n * class Model {}\n * ```\n * @param one\n * @example run( @arg two )\n * @returns three\n */\n",
    },
    {name: "open fence", src: "/**\n * @arg one\n * ```ts\n * @virtual\n * ``\n * @return two\n */\n", want: "/**\n * @param one\n * ```ts\n * @virtual\n * ``\n * @return two\n */\n"},
    {
      name: "tilde fence",
      src:  "/**\n * ~ @arg one\n * ~~~ts\n * @virtual\n * ```\n * const a = 1; ~~~\n * @virtual\n * ~~~~\n * @return two\n */\n",
      want: "/**\n * ~ @param one\n * ~~~ts\n * @virtual\n * ```\n * const a = 1; ~~~\n * @virtual\n * ~~~~\n * @returns two\n */\n",
    },
    {name: "backticks inside a line", src: "/**\n * Type ``` first.\n * @return one\n */\n", want: "/**\n * Type ``` first.\n * @returns one\n */\n"},
    {name: "open tilde fence", src: "/** ~~~\n * @virtual\n * ~~\n * @return two\n */\n"},
    {
      name: "fence with other backticks in it",
      src:  "/**\n * ```ts\n * const a = \"```\";\n * @virtual\n * ```\n * @arg one\n * ```a``` is a span.\n * @return two\n */\n",
      want: "/**\n * ```ts\n * const a = \"```\";\n * @virtual\n * ```\n * @param one\n * ```a``` is a span.\n * @returns two\n */\n",
    },
    {name: "example closed by a synonym", src: closing(example, "@arg trailing parameter"), want: closing(renamed, "@param trailing parameter")},
  }
  for name, malformed := range map[string]string{"empty": "", "space": "my tag", "mark": "returns!"} {
    cases = append(cases, formatRuleCase{
      name:    "malformed name " + name,
      options: `{"tagSynonyms":{"return":"` + malformed + `","property":"prop"}}`,
      src:     "/** @return number\n * @property name */\nexport const value = 1;\n",
      want:    "/** @returns number\n * @prop name */\nexport const value = 1;\n",
    })
  }
  assertFormatRuleCases(t, "format/jsdoc", cases)
}
