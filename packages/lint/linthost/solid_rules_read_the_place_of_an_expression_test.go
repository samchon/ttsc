package linthost

import (
  "reflect"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestSolidRulesReadThePlaceOfAnExpression verifies the Solid rules judge an
// expression by where it stands and by the declaration its names belong to.
//
// The rules once matched names anywhere in the file. A parameter named like a
// signal was reported, `.map()` in an attribute asked for `<For>`, and a
// component called `P` could not hold a `<div>`.
//
//  1. Give each rule the forms it reports beside the forms it must leave alone.
//  2. Give each rule every name its tables hold.
//  3. Compare the reported text of each source, in order.
//  4. Repeat each source without the Solid import and expect silence.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TSX and returns its findings.
// @evidence contracts/testing.md#independent-expectations Solid's documentation of signals, children, props and entry points decides each authored row.
// @evidence contracts/testing.md#distinguishing-cases Every reported form stands beside a near one that is correct, and every source has a twin without Solid.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or a Solid installation.
func TestSolidRulesReadThePlaceOfAnExpression(t *testing.T) {
  type ruleRow struct {
    rule, source string
    want         []string
  }
  rows := []ruleRow{
    {"solid/jsx-no-undef", "class A {} import B = N.B; const { C, d: [D] } = x; function F({ G }) { return <><A /><B /><C /><D /><F /><G /><H></H><I.J /><k /></>; }", []string{"<H>", "<I.J />"}},
    {"solid/jsx-no-undef", "function f(b) {} const c = f; function F() { const D = c; return <D />; } namespace N {} declare namespace J {} <a use:c />; <a use:b />; <D />; <Show />; <N.E />; <J.K />;", []string{"<D />", "<Show />", "use:b"}},
    // Upstream takes a type for a value, and rendering one throws.
    {"solid/jsx-no-undef", "interface T {} <T />;", []string{"<T />"}},
    // A namespace is known in its own scope alone.
    {"solid/jsx-no-undef", "namespace N { declare namespace M {} <M.A />; } <M.B />; <a use:N />;", []string{"<M.B />"}},

    {"solid/prefer-for", "<a>{xs.map((x) => <b />)}</a>; <>{xs.map(function () {})}</>; <a>{(xs?.map((x) => x))}</a>; <a>{xs['map']((x) => <b />)}</a>;", []string{"xs.map((x) => <b />)", "xs.map(function () {})", "xs?.map((x) => x)", "xs['map']((x) => <b />)"}},
    {"solid/prefer-for", "<>{c && xs.map((x) => <b />)}</>; <a>{c ? xs.map((x) => <b />) : null}</a>; <a>{xs.map((x) => x) ?? d}</a>; <a b={xs.map((x) => x)} />; <a>{f(xs.map((x) => x))}</a>; <a>{xs.map((x) => x).length}</a>; <a>{xs.map((x) => x) ? 1 : 2}</a>; <a>{xs.map(f)}</a>; <a>{xs.filter((x) => x)}</a>; <a>{xs.map((x) => x, y)}</a>; <a>{xs.map((x) => x) + 1}</a>; xs.map((x) => <b />); <a>{() => { xs.map((x) => x); }}</a>; <a>{...xs.map((x) => <b />)}</a>;", nil},

    {"solid/prefer-show", "<a>{b && <c />}</a>; <>{(b && (<c>d</c>))}</>; <a>{b ? <c /> : <d />}</a>; <a>{b ? 'e' : <></>}</a>; <a>{b && content}</a>; <a>{b ? f : 1}</a>; <a>{() => b && <g />}</a>;", []string{"b && <c />", "b && (<c>d</c>)", "b ? <c /> : <d />", "b ? 'e' : <></>", "b && content", "b ? f : 1", "b && <g />"}},
    // Upstream asks for `<Show>` at an `undefined` arm too, which shows nothing.
    {"solid/prefer-show", "<a b={c && <d />} />; <a>{b || <c />}</a>; <a>{b ?? <c />}</a>; <a>{b && 'c'}</a>; <a>{b ? 1 : undefined}</a>; <a>{b && c()}</a>; <a>{b}</a>; <a>{/* c */}</a>; <a>{...b && <c />}</a>;", nil},

    {"solid/reactivity", "const [a, setA] = createSignal(0); const [b] = useState(0); <c d={a}>{a}</c>; <c>{(a)}{a()}{b}{setA}</c>; function F(a) { return <c>{a}</c>; } function G() { const a = 1; return <c>{a}</c>; } xs.map((a) => <c>{a}</c>);", []string{"a", "a", "(a)"}},
    {"solid/reactivity", "const [, set] = createSignal(0); const a = createSignal(0); const { b } = createSignal(0); <c>{set}{a}{b}</c>;", nil},
    {"solid/reactivity", "const [a] = createSignal(0); <A b={a} onC={a} />; <c onClick={a} on:d={a} />; <c ref={a} use:e={a} />; <A>{a}</A>;", []string{"a", "a", "a"}},
    {"solid/reactivity", "import { createMemo, useTransition } from 'solid-js'; const a = createMemo(f), [b] = useTransition(), [...c] = useTransition(); <d>{a}{b}{c}</d>;", []string{"a", "b"}},
    {"solid/reactivity", "const [a] = createSignal(0); <b>{...a}</b>; <b>{...(async () => 7)}</b>;", nil},
    {"solid/reactivity", "import { createMemo, createSignal } from 'solid-js'; let a, b, d, e; a = createMemo(f); [b] = createSignal(0); ({ 0: d } = createSignal(0)); const [g] = makePersisted(createSignal(0), h), { 0: i } = createSignal(0), { '0': j } = createSignal(0); <c>{a}{b}{d}{e}{g}{i}{j}</c>;", []string{"a", "b", "d", "g", "i", "j"}},
    // A row of a list has a signal for the part of it that can change.
    {"solid/reactivity", "import { For, Index, indexArray, mapArray } from 'solid-js'; <For each={x}>{(a, b) => <c>{a}{b}</c>}</For>; <For each={x} keyed={false}>{(d, e) => <c>{d}{e}</c>}</For>; <For each={x} keyed={f}>{(g, h) => <c>{g}{h}</c>}</For>; <For each={x} keyed>{(i, j) => <c>{i}{j}</c>}</For>; <For each={x} keyed={true}>{(k, l) => <c>{k}{l}</c>}</For>; <Index each={x}>{(m, n) => <c>{m}{n}</c>}</Index>; const r = mapArray(x, (o, p) => <c>{o}{p}</c>); const s = indexArray(x, (q, t) => <c>{q}{t}</c>);", []string{"b", "d", "g", "h", "j", "l", "m", "p", "q"}},
    // Upstream leaves out a call whose result is returned and the members of a
    // namespace, which give the same signals.
    {"solid/reactivity", "import { For, mapArray } from 'solid-js'; import * as S from 'solid-js'; const f = () => mapArray(x, (a, b) => <c>{b}</c>); <S.Index each={x}>{(d) => <c>{d}</c>}</S.Index>; function F(For) { return <For each={x}>{(e, g) => <c>{g}</c>}</For>; } <For each={x}>{(h, i = 1) => <c>{i}</c>}</For>; <For each={x}>{xs.map((j, k) => <c>{k}</c>)}</For>;", []string{"b", "d"}},
    {"solid/reactivity", "import { createComputed, createEffect as e, mapArray, mergeProps, on } from 'solid-js'; import * as S from 'solid-js'; e((async () => 1)); createComputed(async function () {}); S.createRenderEffect(async () => 2); mapArray(async () => 3, f); mergeProps(a, async () => 4); on(async () => 5, f); on([a, async () => 6], f); <b>{async () => 7}</b>;", []string{"(async () => 1)", "async function () {}", "async () => 2", "async () => 3", "async () => 4", "async () => 5", "async () => 6", "async () => 7"}},
    // Solid 2 takes an async function in `createMemo`, the source of a resource is
    // the first of two functions, and the rest is called without being tracked.
    {"solid/reactivity", "import { createEffect, createMemo, createResource, on, onMount, untrack } from 'solid-js'; import * as S from 'solid-js'; createMemo(async () => {}); createResource(async () => {}); createResource(async () => {}, { a: 1 }); on(b, async () => {}); onMount(async () => {}); untrack(async () => {}); createEffect(() => {}, async () => {}); createEffect(b); createEffect(); S.createMemo(async () => {}); x.createEffect(async () => {}); (createEffect) => createEffect(async () => {}); (S) => S.createEffect(async () => {}); <a onClick={async () => {}} />;", nil},
    {"solid/reactivity", "import { createResource } from 'solid-js'; const f = async () => {}; createResource(async () => 1, f);", []string{"async () => 1"}},
    {"solid/reactivity", "import { createEffect } from 'effector'; createEffect(async () => {});", nil},
    {"solid/reactivity", "import { createSignal } from 'solid-js'; import { createEffect } from 'effector'; createEffect(async () => {});", nil},
    // Upstream reports the other name d as well, though it reads nothing yet.
    {"solid/reactivity", "function A(props) { const { b } = props; const { c } = (props); const d = props; return () => { const { e } = props; }; } const B = (p) => { const { f } = p; return <a />; }; function useC(ownProps) { const { g } = ownProps; }", []string{"{ b }", "{ c }", "{ f }", "{ g }"}},
    // A callback that runs in place renders for the component around it, and a call
    // around a component does not hide its name.
    {"solid/reactivity", "const List = (p) => { const { xs } = p; return xs.map((x) => <li>{x}</li>); }; memo(function Item(p) { const { a } = p; return <b />; }); memo(function item(p) { const { c } = p; return <b />; }); const E = (p) => { const { d } = p; return () => <b />; };", []string{"{ xs }", "{ a }"}},
    {"solid/reactivity", "function A(props) { let a; ({ a } = props); this.b = props; a = props.a; }", []string{"{ a }"}},
    {"solid/reactivity", "import { createStore } from 'solid-js'; const [a] = createStore([]); const [b] = a; function f() { const [c] = a; }", []string{"[b]"}},
    {"solid/reactivity", "import { createStore } from 'solid-js'; let a; function f() { [a] = createStore({}); const { b } = a; } const { c } = a;", []string{"{ b }"}},
    // Nothing here is known to be props: a global, an ordinary parameter, one of
    // several, one with a default, a render prop and a parameter that shadows.
    {"solid/reactivity", "const { a } = props; const b = (p) => { const { c } = p; return <a />; }; const D = (p) => { const { e } = p; return 1; }; function F(props, ref) { const { g } = props; } function H(props = {}) { const { i } = props; } <a>{(props) => { const { j } = props; return j; }}</a>; css`${(props) => { const { k } = props; return k; }}`; xs.map((props) => { const { l } = props; });", nil},
    // A function that runs in place reads for the one around it, and JSX tracks.
    {"solid/reactivity", "function A(props) { xs.forEach(() => { const { b } = props; }); (() => { const { c } = props; })(); Array.from(xs, () => { const { d } = props; }); f(() => { const { e } = props; }); xs.forEach(async () => { const { g } = props; }); xs.reduce(() => { const { h } = props; }, 0); return <a>{xs.map(() => { const { i } = props; return i; })}</a>; }", []string{"{ b }", "{ c }", "{ d }"}},
    {"solid/reactivity", "import { batch, createMutable, createStore, mergeProps, splitProps } from 'solid-js'; const [a, setA] = createStore({}); const { b } = a; const c = mergeProps(d); const { e } = c; const [f, g] = splitProps(c, []); const { h } = f, { i } = g; batch(() => { const { j } = a; }); setA(() => { const { k } = a; }); const { l } = setA; { const a = {}; const { m } = a; }", []string{"{ b }", "{ e }", "{ h }", "{ i }", "{ j }", "{ k }"}},

    {"solid/components-return-once", "function A() { if (b) return <c />; return <d />; } const B = () => { if (b) { return <c />; } return (d ? <e /> : <f />); }; const C = function () { if (b) return null; return d && <e />; }; const D = function E() { if (b) return 1; return d || <e />; };", []string{"return <c />;", "return <c />;", "d ? <e /> : <f />", "return null;", "d && <e />", "return 1;", "d || <e />"}},
    {"solid/components-return-once", "function B() { return b ? <c /> : <d />; } const D = Hoc(() => { if (b) return 1; return <c />; }); f(() => { if (b) return 1; return <c />; }); function E() { return b ?? <c />; interface I {} }", []string{"b ? <c /> : <d />", "return 1;", "b ?? <c />"}},
    {"solid/components-return-once", "function a() { if (b) return <c />; return <d />; } function C() { const f = () => { return 1; }; return <d onClick={f} />; } function D() { if (b) return 1; return 2; } <a>{function E() { if (b) return <c />; return <d />; }}</a>;", nil},
    // A function called where it is written has no name to tell a helper by.
    {"solid/components-return-once", "(() => { if (b) return 1; return <c />; })(); function D() { if (b) return <c />; e(); } function F() { const g = <c />; } function H() { i(<c />); return; }", []string{"return 1;", "return <c />;"}},

    // The scopes tell which name is the import, so the rule asks for no type.
    {"solid/no-react-deps", "import { createEffect } from 'solid-js'; import * as S from 'solid-js'; createEffect(() => {}, [a]); S.createMemo(() => 1, [b]); f()(() => {}, [c]); (createEffect) => createEffect(() => {}, [d]); (S) => S.createMemo(() => 1, [e]);", []string{"[a]", "[b]"}},

    {"solid/no-destructure", "const F = ({ a }) => <b />; function G({ a: c }) { return <></>; } const H = function ({ d }) { return <b>c</b>; }; const I = Hoc(({ e }) => <b />); const J = { K({ f }) { return <b />; } };", []string{"{ a }", "{ a: c }", "{ d }", "{ e }", "{ f }"}},
    {"solid/no-destructure", "const F = (p) => <b />; const G = ({ a }, b) => <c />; const H = ({ a }) => a; <a>{({ b }) => <c />}</a>; xs.map(({ a }) => <b />); const i = ({ a }) => <b />; const J = ({ a } = {}) => <b />; const K = (...{ a }) => <b />;", nil},

    {"solid/no-innerhtml", "<a innerHTML={b} />; <A innerHTML='b' />; <a dangerouslySetInnerHTML={{ __html: b }} />; <a innerText={b} />;", []string{"innerHTML={b}", "innerHTML='b'", "dangerouslySetInnerHTML={{ __html: b }}"}},
    // Upstream reads no name here, and of the custom elements it knows those that
    // start with `x-`.
    {"solid/no-innerhtml", "const b = '<i>c</i>'; <a innerHTML='<b>c</b>' />; <a innerHTML={b} />; <a innerHTML='<my-tag></my-tag>' />; <a innerHTML='&lt;b&gt;c&lt;/b&gt;' />; <a innerHTML='<b>c</b>'>d</a>;", []string{"<a innerHTML='<b>c</b>'>"}},
    // An expression holds no entities.
    {"solid/no-innerhtml", "<a innerHTML={'&lt;b&gt;c&lt;/b&gt;'} />;", []string{"innerHTML={'&lt;b&gt;c&lt;/b&gt;'}"}},
    {"solid/event-handlers", "<a onClick='b' />; <a onClick={1} />; <a onClick />; <a ondoubleclick={b} />; <a onDoubleClick={b} />; <a onmouseMove={b} />; <a onfoo={b} />; <a onFoo={b} />; <A onClick='b' />;", []string{"onClick='b'", "onClick={1}", "onClick", "ondoubleclick={b}", "onDoubleClick={b}", "onmouseMove={b}", "onfoo={b}"}},
    {"solid/event-handlers", "<a onclick={b} />; <a onClick={b} />; <a on:click={b} />; <a on={b} />; <A onclick={b} />;", []string{"onclick={b}"}},
    {"solid/no-array-handlers", "<a onClick={[b, c]} />; <a on:click={([b])} />; <A onClick={[b]} />; <a onClick={b} />; <a class={[b]} />; <a onClick />;", []string{"onClick={[b, c]}", "on:click={([b])}"}},
    {"solid/no-array-handlers", "const b = [c, d]; let e = [c]; e = f; <a onClick={b} />; <a oncapture:click={[c]} />; <a onClick={e} />;", []string{"onClick={b}"}},
    {"solid/jsx-no-duplicate-props", "<a b='1' attr:b='2' prop:B='3' c='4' {...d} />; <a b /> ; <A b='1' b='2'></A>; <a onClick={e} on:click={f} />; <a g='5' {...{ g: 6 }} />;", []string{"b='2'", "on:click={f}", "g: 6"}},
    {"solid/jsx-no-duplicate-props", "<a innerHTML={b}>c</a>; <a children={b} textContent={c} />; <a innerHTML={b} />; <a>c</a>;", []string{"<a innerHTML={b}>", "<a children={b} textContent={c} />"}},
    {"solid/jsx-no-duplicate-props", "<a innerhtml={b}>c</a>; <a innerhtml={b} textcontent={c} />;", []string{"<a innerhtml={b}>", "<a innerhtml={b} textcontent={c} />"}},
    {"solid/jsx-no-script-url", "const b = 'java' + 'script:c', d = `${b}`; var f = f + 'g'; <a href={d} />; <a xlink:href='javascript:e' />; <a href={f} />;", []string{"href={d}"}},
    {"solid/jsx-no-script-url", "<a href='JavaScript:b' />; <a src=' java\tscr\nipt:c' />; <A to={'javascript:d'} />; <a href={(`javascript:e`)} />; <a href='/javascript:f' />; <a href={g} />; <a href />;", []string{"href='JavaScript:b'", "src=' java\tscr\nipt:c'", "to={'javascript:d'}", "href={(`javascript:e`)}"}},
    {"solid/jsx-no-script-url", "<a href='java&#115;cript:a' />; <a href='javascript&#58;b' />; <a href={'java&#115;cript:c'} />; <a href='&amp;#106;avascript:d' />;", []string{"href='java&#115;cript:a'", "href='javascript&#58;b'"}},
    // A prop of a component is the component's own, so `className` can be right.
    {"solid/no-react-specific-props", "<a className='b' />; <a htmlFor='b' />; <a key='b' />; <A className='b' htmlFor='c' key='d' />; <a class='b' for='c' />;", []string{"className='b'", "htmlFor='b'", "key='b'"}},
    {"solid/no-unknown-namespaces", "<a custom:b />; <a style:b='1' />; <a class:b />; <A on:b={c} />; <a b />;", []string{"custom:b", "style:b='1'", "class:b", "on:b={c}"}},
    // Upstream looks for `classlist`, a name that Solid does not have.
    {"solid/prefer-classlist", "<a class={cn({ b })} />; <a className={classnames(({ b }))} />; <a class={clsx({ b })} />; <a class={clsx({ b })} classList={c} />; <a class={cn('b')} />; <a class={cn({ b }, c)} />; <a class={x.cn({ b })} />; <a title={cn({ b })} />;", []string{"class={cn({ b })}", "className={classnames(({ b }))}", "class={clsx({ b })}"}},
    {"solid/no-proxy-apis", "new Proxy({}, {}); Proxy.revocable({}, {}); mergeProps(a); new Map(); Proxy; x.revocable();", []string{"new Proxy({}, {})", "Proxy.revocable({}, {})"}},
    {"solid/no-proxy-apis", "import { mergeProps } from 'solid-js'; const own = {}, made = a, later = () => b; mergeProps(props, nextProps, {}, own, made, later, () => c, ...d);", []string{"made", "later", "() => c", "...d"}},
    {"solid/no-proxy-apis", "import a = require('b'); import { mergeProps } from 'solid-js'; mergeProps(a, d); const c = class E { f() { mergeProps(E); } };", []string{"d"}},
    {"solid/no-proxy-apis", "<a {...b.c} {...d()} {...e} />;", []string{"b.c", "d()"}},
    {"solid/self-closing-comp", "<a></a>; <b> </b>; <C>\n  </C>; <d>\u00a0\n</d>; <e>{}</e>; <f>g</f>; <h />; <></>;", []string{"<a>", "<C>"}},
    {"solid/style-prop", "<a style='b: c' />; <a style={'b: d'} />; <a style={`b: ${c}`} />; <a style={{ fontSize: 1 }} />; <a style={b} />; <a style />; <a css='b: c' />;", []string{"style='b: c'", "style={'b: d'}", "style={`b: ${c}`}", "fontSize"}},
    {"solid/style-prop", "<a style={{ width: 1, height: 2, margin: 3, 'padding': 4, 'border-width': 5, 'font-size': 6 }} />; <a style={{ width: 0, height: '1px', opacity: 7, '--myWidth': 8, [b]: 9, ...c, padding }} />;", []string{"1", "2", "3", "4", "5", "6"}},
    {"solid/style-prop", "<a style={{ width() {}, get height() { return 1; } }} />;", nil},
    // Upstream asks for a unit on these numbers, which CSS takes as they are.
    {"solid/style-prop", "<a style={{ 'line-height': 1, 'stroke-width': 2, 'font-size-adjust': 0.5, 'border-image-width': 3, '-webkit-border-image-width': 4, 'mask-border-width': 5, '-webkit-mask-box-image-width': 6 }} />;", nil},
    // Upstream reads a number only where it is written.
    {"solid/style-prop", "const width = 1, b = 'height', c = 'fontSize'; <a style='' />; <a style={{ width }} />; <a style={{ [b]: 2, [c]: 3, 'max-width': -4, 'max-height': 0 }} />;", []string{"style=''", "width", "2", "[c]", "-4"}},

    // Upstream compares an element with the one right around it.
    {"solid/validate-jsx-nesting", "<p><b><div>c</div></b></p>; <p>{c && <ul />}</p>; <a><b><a /></b></a>; <p><p><hr /></p></p>;", []string{"<ul />", "<p>", "<hr />"}},
    {"solid/validate-jsx-nesting", "<table><tr /></table>; <table><tbody><tr><td /></tr></tbody></table>; <div><td /></div>; <template><td /></template>; <select><b /></select>; <ul><li><li /></li></ul>; <h1><h2 /></h1>; <script><b /></script>;", []string{"<tr />", "<td />", "<b />", "<li />", "<h2 />", "<b />"}},
    {"solid/validate-jsx-nesting", "<p children={<div />} />; <p children={[b ? <hr /> : 1]}></p>; <p>{(<div />) as b}</p>; <p title={<div />} />; <p>{f(<div />)}</p>; <p>{<div /> || b}</p>;", []string{"<div />", "<hr />", "<div />"}},
    {"solid/validate-jsx-nesting", "<svg><a><a /></a><title><b /></title><style><g /></style><foreignObject><div /><p><ul /></p></foreignObject></svg>; <svg><div /></svg>; <math><mi><b /></mi><b /></math>;", []string{"<ul />", "<div />", "<b />"}},
    // The parts of a table are plain elements in SVG and MathML.
    {"solid/validate-jsx-nesting", "<svg><tr /></svg>; <math><td /></math>; <svg><body /></svg>; <svg children={<g children={<tr />} />} />; <svg children={<g><td /></g>} />;", []string{"<body />"}},
    // Upstream misses these two, because its table of the content model has no
    // entry for them, though the parser moves the elements all the same.
    {"solid/validate-jsx-nesting", "<html><div /></html>; <svg><center /></svg>;", []string{"<div />", "<center />"}},
    {"solid/validate-jsx-nesting", "<p>{() => <div />}</p>; <P><div /></P>; <p><Div /></p>; <A><a /></A>; <Button><button /></Button>; <a><b /></a>; <button><a /></button>; <button><input /></button>; <p><a /></p>; <p />; <div><p /></div>;", nil},

    {"solid/imports", "import { render } from 'solid-js-x'; import S, * as T from 'solid-js'; import 'solid-js'; import U from 'solid-js/web'; import { unknown } from 'solid-js';", nil},
    // Solid 2 moves `createStore` to `solid-js`, and `render` is no type.
    {"solid/imports", "import { type render, createStore as c, type Store } from 'solid-js';", nil},
    {"solid/imports", "import { type JSX, type Accessor as A, render as r, createEffect as e } from 'solid-js/web';", []string{"type JSX", "type Accessor as A", "createEffect as e"}},
    // Upstream's table spells the name `SplitPrips`, which Solid does not export.
    {"solid/imports", "import type { Store, SplitProps, MountableElement } from 'solid-js/web';", []string{"Store", "SplitProps"}},
    {"solid/no-proxy-apis", "import { createStore } from 'solid-js/store'; import { a } from 'other/store';", []string{"import { createStore } from 'solid-js/store';"}},
    {"solid/reactivity", "import { createSignal as signal } from 'solid-js'; const [a] = signal(0); <b>{a}</b>;", []string{"a"}},
  }
  for parent, children := range map[string]string{
    "p":      "div p table form ul ol dl hr pre blockquote",
    "a":      "a",
    "button": "button",
  } {
    for _, child := range strings.Fields(children) {
      rows = append(rows, ruleRow{"solid/validate-jsx-nesting", "<" + parent + "><" + child + " /></" + parent + ">;", []string{"<" + child + " />"}})
    }
  }
  for _, namespace := range []string{"on", "oncapture", "use", "prop", "attr", "bool", "xmlns", "xlink"} {
    rows = append(rows, ruleRow{"solid/no-unknown-namespaces", "<a " + namespace + ":b={c} />;", nil})
  }
  entries := map[string]string{
    "solid-js/web":   "Portal render hydrate renderToString renderToStream isServer renderToStringAsync generateHydrationScript HydrationScript Dynamic",
    "solid-js/store": "createStore produce reconcile unwrap createMutable modifyMutable",
    "solid-js":       "createSignal createEffect createMemo createResource onMount onCleanup onError untrack batch on createRoot getOwner runWithOwner mergeProps splitProps useTransition observable from mapArray indexArray createContext useContext children lazy createUniqueId createDeferred createRenderEffect createComputed createReaction createSelector DEV For Show Switch Match Index ErrorBoundary Suspense SuspenseList",
  }
  for owner, names := range entries {
    for _, name := range strings.Fields(names) {
      for entry := range entries {
        want := []string{name}
        if entry == owner || entry == "solid-js" && (name == "createStore" || name == "reconcile") {
          want = nil
        }
        rows = append(rows, ruleRow{"solid/imports", "import { " + name + " } from '" + entry + "';", want})
      }
    }
  }

  check := func(rule, source string, want []string) {
    t.Helper()
    engine, err := newRuleSnapshotEngine(rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSXFile(t, "/virtual/main.tsx", source)}, nil) {
      got = append(got, source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, want) {
      t.Errorf("%s on %q reports %q, want %q", rule, source, got, want)
    }
  }
  for _, row := range rows {
    if strings.HasPrefix(row.source, "import ") {
      check(row.rule, row.source, row.want)
      continue
    }
    check(row.rule, "import { createSignal } from 'solid-js'; "+row.source, row.want)
    check(row.rule, row.source, nil)
  }
  // Cutting either specifier out of the first two would drop the comment.
  for _, source := range []string{
    "import { createEffect, /* c */ render } from 'solid-js';\n",
    "import { render /* c */ } from 'solid-js';\nimport { hydrate } from 'solid-js/web';\n",
    // A literal without its closing quote has no range to rewrite.
    "import { render } from 'solid-js\n",
  } {
    assertReportOnlySnapshot(t, "solid/imports", source)
  }
}
