package linthost

import "testing"

// TestUnicornRulesAdviseOnlyWhatThePlaceCanTake verifies twelve unicorn rules
// pass over the code that cannot follow their advice (#2935).
//
// `xs[xs.length - 1] = 1` was to become a call of `at`, `super.apply(this, [])`
// was to hand `super` over as a value, and a rest parameter was to get a default.
//
//  1. Give each rule the forms its advice fits.
//  2. Give it the nearest forms whose place or value cannot take the advice.
//  3. Compare the reported text of each source, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TypeScript and returns its findings.
// @evidence contracts/testing.md#independent-expectations The semantics of ECMAScript and of the DOM decide which rows have a working replacement, not the rules.
// @evidence contracts/testing.md#distinguishing-cases The two rows of a rule differ only in what the advice depends on, so a rule that is silent on both fails as well.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornRulesAdviseOnlyWhatThePlaceCanTake(t *testing.T) {
  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {"unicorn/consistent-empty-array-spread", "[1, ...(a ? [b] : 2)]; [...(a ? '' : [b])]; [...(a ? [b] : undefined)]; [...((a ? [b] : {}) as c)];", []string{"...(a ? [b] : 2)", "...(a ? '' : [b])", "...(a ? [b] : undefined)", "...((a ? [b] : {}) as c)"}},
    {"unicorn/consistent-empty-array-spread", "[1, ...(a ? [b] : c)]; [...(a ? c() : [b])]; [...(a ? [b] : [])]; [...(a ? 'b' : '')]; [...a]; f(...(a ? [b] : 2));", nil},
    {"unicorn/consistent-date-clone", "new Date(a.getTime()); new Date((b.getTime)()); new Date(c?.d.getTime());", []string{"new Date(a.getTime())", "new Date((b.getTime)())", "new Date(c?.d.getTime())"}},
    {"unicorn/consistent-date-clone", "new Date(a?.getTime()); new Date(a.getTime?.()); new Date(a.getTime(1)); new Date(a.getTime(), 1); class A extends Date { b() { new Date(super.getTime()); } }", nil},
    {"unicorn/prefer-at", "a[a.length - 1]; f(b.rows[b.rows.length - 2]); c[c.length - 1].d = 1;", []string{"a[a.length - 1]", "b.rows[b.rows.length - 2]", "c[c.length - 1]"}},
    {"unicorn/prefer-at", "a[a.length - 1] = 1; a[a.length - 1]++; delete a[a.length - 1]; [a[a.length - 1]] = b; (a[a.length - 1] as c) = 1; function f() { return arguments[arguments.length - 1]; } a.children[a.children.length - 1]; a.childNodes[a.childNodes.length - 1];", nil},
    {"unicorn/prefer-classlist-toggle", "if (a) { b.classList.add(c); } else { b.classList.remove(c); }", []string{"if (a) { b.classList.add(c); } else { b.classList.remove(c); }"}},
    {"unicorn/prefer-classlist-toggle", "if (a) b.classList.remove('c'); else b.classList.add('c');", []string{"if (a) b.classList.remove('c'); else b.classList.add('c');"}},
    {"unicorn/prefer-classlist-toggle", "if (a) b().classList.add(c); else b().classList.remove(c); if (a) b.classList.add(c()); else b.classList.remove(c()); if (a) b.classList.add(...c); else b.classList.remove(...c); if (a) b.classList?.add(c); else b.classList?.remove(c); if (a) b.classList.add(c); else b.classList.add(c);", nil},
    {"unicorn/prefer-regexp-test", "if (a.match(b)) {} if (b.exec(a) && c) {}", []string{"a.match(b)", "b.exec(a)"}},
    {"unicorn/prefer-regexp-test", "if (a.match()) {} if (a.match(b, c)) {} if (a.match(...b)) {} if (a?.match(b)) {} if (b.exec?.(a)) {}", nil},
    {"unicorn/require-post-message-target-origin", "a.postMessage(b);", []string{"a.postMessage(b)"}},
    {"unicorn/require-post-message-target-origin", "a.postMessage(...b); a.postMessage?.(b); a.postMessage(b, c); a.postMessage();", nil},
    {"unicorn/prefer-reflect-apply", "class A extends B { c() { super.c.apply(this, [1]); d.apply(this, [2]); } }", []string{"super.c.apply(this, [1])", "d.apply(this, [2])"}},
    {"unicorn/prefer-reflect-apply", "class A extends B { c() { super.apply(this, [1]); } }", nil},
    {"unicorn/explicit-length-check", "if (a.length) {} b = c.length && d; if (e.length && f.size > 0) {} if (g || h.length) {}", []string{"a.length", "c.length", "e.length", "h.length"}},
    {"unicorn/explicit-length-check", "class A { b() { if (this.length) {} } } c = d.length > 0 && d.length; c = d.length && d.length !== 0; c = 1 <= d.length && e && (d.length); c = d.length || 80; if (e) { d.length; }", nil},
    {"unicorn/new-for-builtins", "Object(a); if (Object(b) == b) {} Map();", []string{"Object(a)", "Object(b)", "Map()"}},
    {"unicorn/new-for-builtins", "if (Object(a) === a || (Object(b)) !== b) {} Map?.(); Temporal?.Duration(1);", nil},
    {"unicorn/prefer-switch", "if (a.b === 1) {} else if (a.b === 2) {} else if ((a).b === 3) {}", []string{"if (a.b === 1) {} else if (a.b === 2) {} else if ((a).b === 3) {}"}},
    {"unicorn/prefer-switch", "if (a == 1) {} else if (a == 2) {} else if (a == 3) {} if (b() === 1) {} else if (b() === 2) {} else if (b() === 3) {}", nil},
    {"unicorn/prefer-default-parameters", "function f(a, b) { b = b ?? 1; }", []string{"b = b ?? 1"}},
    {"unicorn/prefer-default-parameters", "function f(a, b) { a = a ?? 1; } function g(...a) { a = a ?? 1; } function h(a = 2) { a = a ?? 1; } function i({ a }) { a = a ?? 1; }", nil},
    {"unicorn/prefer-keyboard-event-key", "a.keyCode; if (a.which === 1) {} f(a.charCode);", []string{"a.keyCode", "a.which", "a.charCode"}},
    {"unicorn/prefer-keyboard-event-key", "a.which('b'); (a.which)('b'); (a.which as c)('b');", nil},
  })
}
