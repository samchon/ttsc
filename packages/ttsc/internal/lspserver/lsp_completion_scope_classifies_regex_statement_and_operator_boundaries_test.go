package lspserver

import "testing"

// TestLSPCompletionScopeClassifiesRegexStatementAndOperatorBoundaries keeps
// JSDoc-shaped bytes inside regexes from escaping into completion scope while
// preserving the expected end-of-string scope for authored expression,
// declaration, template and CR-recovery examples. It does not observe scope
// at an interior regex cursor or execute completion requests.
//
// @evidence contracts/testing.md#behavioral-verification Actual lexicalScopeAt at len(text) returns literal code or JSDoc scopes for authored statement-header, operator, declaration/member, template and CR-recovery strings. Closed-regex rows observe the final code scope, not the interior lexicalScopeRegex state; positive unfinished comments distinguish an always-code result.
// @evidence contracts/testing.md#independent-expectations Each case's expected scope is a literal written next to its source text.
// @evidence contracts/testing.md#distinguishing-cases Statement headers (if, while, for, with), division and unary operators decide whether a slash starts a regex, so each is its own row. An exclamation mark asserts or negates by its place, and default precedes a value or a declaration.
// @evidence contracts/testing.md#execution-ownership This Go unit calls the actual package-local lexical scanner on supplied strings and compares the returned enum to each literal expectation. It substitutes no operation and creates no directory or sidecar; no compiler, native process, product host or LSP transport runs, and request matching/publication is outside this table.
func TestLSPCompletionScopeClassifiesRegexStatementAndOperatorBoundaries(t *testing.T) {
  cases := []struct {
    name string
    text string
    want lexicalScope
  }{
    {"if header", "if (ok) /[/** @tag]/.test(value)", lexicalScopeCode},
    {"commented if header", "if /* c */ (ok) /[/** @tag]/.test(value)", lexicalScopeCode},
    {"while header", "while (ok) /[/** @tag]/.test(value)", lexicalScopeCode},
    {"for header", "for (; ok;) /[/** @tag]/.test(value)", lexicalScopeCode},
    {"with header", "with (scope) /[/** @tag]/.test(value)", lexicalScopeCode},
    {"regex after division", "const value = left / /[/** @tag]/.source", lexicalScopeCode},
    {"regex after spaced unary plus", "const value = left + +/[/** @tag]/.source", lexicalScopeCode},
    {"regex after commented return", "return /* c */ /[/** @tag]/.test(value)", lexicalScopeCode},
    {"function declaration block", "function f() {} /[/** @tag]/.test(value)", lexicalScopeCode},
    {"class declaration block", "class C {} /[/** @tag]/.test(value)", lexicalScopeCode},
    {"class heritage object argument", "class C extends mixin({}) {} /[/** @tag]/.test(value)", lexicalScopeCode},
    {"member named class", "const member = object.class; const value = {} / /[/** @tag]/.source", lexicalScopeCode},
    {"object property named class", "const { class: member } = object; const value = {} / /[/** @tag]/.source", lexicalScopeCode},
    {"object returned after a property named class", "const { class: member } = object; return {} / 2; /** @tag", lexicalScopeJSDoc},
    {"member named like a control keyword", "const value = object.if() / 2; /** @tag", lexicalScopeJSDoc},
    {"division after regex", "const value = /ok/ / 2; /** @tag", lexicalScopeJSDoc},
    {"comment after expression", "const value = 1; /** @tag", lexicalScopeJSDoc},
    {"template interpolation", "const value = `${(() => { if (ok) /[/** @tag]/.test(value); return value; })()}`; /** @tag", lexicalScopeJSDoc},
    {"object inside a template interpolation", "const value = `${ { nested: `${ inner }` } /** @tag", lexicalScopeJSDoc},
    {"cr recovery", "const bad = \"oops\r/** @tag", lexicalScopeJSDoc},
    {"regex cr recovery", "const bad = /oops\r/** @tag", lexicalScopeJSDoc},
    {"escaped slash inside a regex", "const value = /\\/\"/; /** @tag", lexicalScopeJSDoc},
    {"division after postfix increment", "const value = count++ / 2; /** @tag", lexicalScopeJSDoc},
    {"division after a non-ascii name", "const value = 가격 / 2; /** @tag", lexicalScopeJSDoc},
    {"division after a function expression", "const value = function () {} / 2; /** @tag", lexicalScopeJSDoc},
    {"division after an async function expression", "const value = async function () {} / 2; /** @tag", lexicalScopeJSDoc},
    {"division after a class expression", "const value = class {} / 2; /** @tag", lexicalScopeJSDoc},
    {"object property named function", "const object = { function: (1) }; const value = {} / 2; /** @tag", lexicalScopeJSDoc},
    {"for await header", "for await (const item of items) /[/** @tag]/.test(item)", lexicalScopeCode},
    {"regex after export default", "export default /[/** @tag]/.source", lexicalScopeCode},
    {"default exported function declaration", "export default function () {} /[/** @tag]/.test(value)", lexicalScopeCode},
    {"member named default", "const value = module.default / 2; /** @tag", lexicalScopeJSDoc},
    {"division after a non-null assertion", "const value = size! / 2; /** @tag", lexicalScopeJSDoc},
    {"division after an asserted call", "const value = size() ! / 2; /** @tag", lexicalScopeJSDoc},
    {"negated regex", "const value = !/[/** @tag]/.test(text)", lexicalScopeCode},
    {"negated regex after return", "return !/[/** @tag]/.test(text)", lexicalScopeCode},
    {"negated regex on a new line", "first\n!/[/** @tag]/.test(text)", lexicalScopeCode},
    {"negated regex behind a comment over two lines", "first /*\n*/ !/[/** @tag]/.test(text)", lexicalScopeCode},
    {"regex after an inequality", "const value = text !== /[/** @tag]/.source", lexicalScopeCode},
    {"division after an element access", "const value = list[0] / 2; /** @tag", lexicalScopeJSDoc},
    {"division after an underscore name", "const value = _ / 2; /** @tag", lexicalScopeJSDoc},
    {"division after a dollar name", "const value = $ / 2; /** @tag", lexicalScopeJSDoc},
    {"block of an if statement", "if (ok) {} /[/** @tag]/.test(value)", lexicalScopeCode},
    {"block that starts the text", "{} /[/** @tag]/.test(value)", lexicalScopeCode},
    {"regex that touches return", "return/[/** @tag]/.test(value)", lexicalScopeCode},
    {"finally block", "try {} finally {} /[/** @tag]/.test(value)", lexicalScopeCode},
  }

  for _, entry := range cases {
    if got := lexicalScopeAt(entry.text, len(entry.text)); got != entry.want {
      t.Errorf("%s: scope = %d, want %d", entry.name, got, entry.want)
    }
  }
}
