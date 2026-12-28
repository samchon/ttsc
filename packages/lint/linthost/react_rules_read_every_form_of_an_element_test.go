package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestReactRulesReadEveryFormOfAnElement verifies the JSX rules of React judge
// each spelling of an attribute, a callback, a declaration and a state write.
//
// The rules once read one spelling each. A destructured component was undefined,
// `this.state.count++` was no write, a key built from the index passed, and a
// link inside the site needed `noreferrer`.
//
//  1. Give each rule the forms it missed beside the forms it must leave alone.
//  2. Give each rule every name its list of attributes, tags or methods holds.
//  3. Compare the reported text of each source, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TSX and returns its findings.
// @evidence contracts/testing.md#independent-expectations React's documentation of keys, refs, state and void elements decides each authored row.
// @evidence contracts/testing.md#distinguishing-cases Every reported form stands beside a near one that is correct.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or a React installation.
func TestReactRulesReadEveryFormOfAnElement(t *testing.T) {
  type ruleRow struct {
    rule, source string
    want         []string
  }
  rows := []ruleRow{
    {"react/jsx-no-undef", "import Q = N.Q; const { A, b: B, ...C } = x, [D] = y; const f = ({ E }, [F = G]) => <><A /><B /><C /><D /><E /><F /><Q /></>; const g = class H { m() { return <H />; } }; const h = function I() { return <I />; }; <b />; <X.Y />; <G />;", []string{"<X.Y />", "<G />"}},
    // A name counts where its declaration reaches. Upstream takes the names of the
    // first scope in the file for visible everywhere.
    {"react/jsx-no-undef", "function f(A) { const B = 1; return <A.C><B /></A.C>; } { let D = 1; <D />; } <A></A>; <B.C.E />; <D />;", []string{"<A>", "<B.C.E />", "<D />"}},
    {"react/jsx-no-undef", "namespace A { const B = 1; export const C = <B />; } <A.C />; <B />;", []string{"<B />"}},
    {"react/jsx-no-undef", "declare const A: any; declare namespace B { const C: any; } declare function D(): any; interface E {} import type { F } from 'f'; <><A /><B.C /><D /><E /><F /></>;", nil},
    {"react/jsx-no-undef", "class A { m() { return <this.b />; } } <a.b />; <c:d />; <c-d />; <_e />; <$f />;", []string{"<a.b />", "<_e />", "<$f />"}},

    {"react/jsx-no-useless-fragment", "<Fragment key={a}><b /></Fragment>; <React.Fragment key={a} />; <Fragment><b /></Fragment>; <React.Fragment />; <>{a}</>; <>text</>; <> <b /> {/* c */} </>;", []string{"<Fragment><b /></Fragment>", "<React.Fragment />", "<> <b /> {/* c */} </>"}},

    {"react/no-direct-mutation-state", "class A extends Component<P> { m() { this.state.a++; --this.state.b; this.state.d[0] = 1; this['state'].e = 1; this.state!.f = 1; (this.state as any).g += 1; this.state = {}; } } createReactClass({ m() { this.state.h = 1; } });", []string{"this.state.a", "this.state.b", "this.state.d[0]", "this['state'].e", "this.state!.f", "(this.state as any).g", "this.state", "this.state.h"}},
    {"react/no-direct-mutation-state", "class A extends React.PureComponent { constructor() { this.state = {}; this.state.a = 1; f(() => { this.state.b = 1; }); } m() { !this.state.a; -this.state.b; this.state.c === 1; this.props.d++; state.e = 1; this.#state = 1; other.state.f = 1; } }", []string{"this.state.b"}},
    {"react/no-direct-mutation-state", "class A { m() { this.state.a = 1; } } class B extends Machine { m() { this.state.a = 1; } } class C extends Component { m() { delete this.state.a; [this.state.b, this.state.c = 1] = xs; ({ d: this.state.d } = x); for (this.state.e of xs) {} } } this.state.f = 1;", nil},

    // Upstream asks for the index as a bare name. A type assertion changes no
    // value, so `i!` is the index too.
    {"react/no-array-index-key", "xs.map((x, i) => <a key={`row-${i}`} />); xs.map((x, i) => <b key={i.toString()} />); xs.map((x, i) => <c key={String(i)} />); xs.map((x, i) => <d key={'d' + i} />); xs.flatMap((x, i) => <e key={i} />); xs.map(((x, i) => { return <g key={i!} />; }));", []string{"key={`row-${i}`}", "key={i.toString()}", "key={String(i)}", "key={'d' + i}", "key={i}", "key={i!}"}},
    {"react/no-array-index-key", "xs.map((x, i) => <a key={i - 1} />); xs.forEach((x, i) => { out.push(<b key={i} />); }); xs.reduce((o, x, i) => o.concat(<c key={i} />), []); xs.map((x, i) => x.ys.map((y) => <d key={i + y} />)); React.Children.map(xs, (x, i) => <e key={i} />); xs.map((x, i) => <li key={x}><f key={i} /></li>);", []string{"key={i - 1}", "key={i}", "key={i}", "key={i + y}", "key={i}", "key={i}"}},
    {"react/no-array-index-key", "import { cloneElement as clone } from 'react'; xs.map((x, i) => React.createElement('a', { key: i })); xs.map((x, i) => clone(x, { key: `b-${i}` })); xs.map((x, key) => React.createElement('c', { key }));", []string{"key: i", "key: `b-${i}`", "key"}},
    // Upstream skips a key in quotes and a function that a variable holds, though
    // React gets the same key from both.
    {"react/no-array-index-key", "const { createElement } = React; xs.map((x, i) => createElement('a', { key: i })); xs.map((x, i) => React.createElement('b', { 'key': i }));", []string{"key: i", "'key': i"}},
    // Upstream compares names alone and reports this parameter, which is no index.
    {"react/no-array-index-key", "xs.map((x, i) => { const g = (i) => <a key={i} />; return g(x); });", nil},
    {"react/no-array-index-key", "xs.map((x, i) => createElement('b', { key: i })); xs.map((x, i) => React.createElement('c', { key: x })); xs.map((x, i) => <d key={`${String(i)}`} />); xs.map((x, i) => <e key={i ?? x} />); xs.map(f, (x, i) => <g key={i} />); xs.map((x, i) => React.createElement('h', { key() { return i; } }));", nil},
    {"react/no-array-index-key", "xs.map((x, i) => <a key={`${x.id}`} />); xs.map((x, i) => <b key={x.toString()} />); xs.map((x, i) => <c key={f(i)} />); xs.each((x, i) => <e key={i} />); Array.from(xs, (x, i) => <f key={i} />); xs.map((x) => <g key={i} />); xs.map((x, i) => <h key='i' />);", nil},

    {"react/jsx-key", "xs.map((x) => { return <a />; }); xs.map(((x) => <b />)); xs.flatMap((x) => <c />); Array.from(xs, (x) => <d />); Array.from(<e />, f); [<g />]; [() => <h />]; [<i key='i'><j /></i>]; xs.filter((x) => <k />); (() => { return <l />; })();", []string{"<a />", "<b />", "<c />", "<d />", "<g />"}},
    {"react/jsx-key", "[{ path: '/', element: <a /> }]; [f(<b />)]; [<>{<c />}</>]; [<d /> === a]; [e ? <f /> : null, g && <h />, <i /> as J, (<k />)!];", []string{"<f />", "<h />", "<i />", "<k />"}},

    {"react/jsx-no-target-blank", "<a target='_blank' href='//a.b' />; <a target='_blank' href='mailto:a' />; <a target='_blank' href={url} />; <a target='_blank' href='https://a.b' rel='noopener' />; <a target={'_blank'} href='https://a.b' rel={rel} />;", []string{"<a target='_blank' href='//a.b' />", "<a target='_blank' href='mailto:a' />", "<a target='_blank' href={url} />", "<a target='_blank' href='https://a.b' rel='noopener' />", "<a target={'_blank'} href='https://a.b' rel={rel} />"}},
    {"react/jsx-no-target-blank", "<a target='_blank' />; <Link target='_blank' to='/a' />; <a target='_blank' href='/about' />; <a target='_blank' href='about?a=b:c' />; <a target='_blank' href='#a:b' />; <a target='_blank' href='' />; <a target={name} href='https://a.b' />; <a target='_self' href='https://a.b' />; <a target='_blank' href='https://a.b' rel='noopener noreferrer' />;", nil},
    {"react/jsx-no-target-blank", "<a target='_BLANK' href={b} />; <a target={c ? '_blank' : undefined} href={d} />; <a target={c ? '_self' : '_Blank'} href={d} rel={e} />; <a target={c ? '_blank' : ''} href={d} rel={f ? 'noreferrer' : ''} />;", []string{"<a target='_BLANK' href={b} />", "<a target={c ? '_blank' : undefined} href={d} />", "<a target={c ? '_self' : '_Blank'} href={d} rel={e} />", "<a target={c ? '_blank' : ''} href={d} rel={f ? 'noreferrer' : ''} />"}},
    {"react/jsx-no-target-blank", "<a target={c ? '_self' : undefined} href={d} />; <a target={c ? '_blank' : undefined} href='/e' />; <a target={c ? '_blank' : undefined} href={d} rel='noreferrer' />; <a target={c ? '_blank' : ''} href={d} rel={c ? 'noreferrer' : ''} />; <a target='_blank' href={d} rel={f ? 'noreferrer' : 'noopener noreferrer'} />;", nil},
    // The two attributes may share any condition, also one of them turned around.
    {"react/jsx-no-target-blank", "<a target={!c ? '_blank' : ''} href={d} rel={!c ? 'noreferrer' : ''} />; <a target={c === 1 ? '_blank' : ''} href={d} rel={(c === 1) ? 'noreferrer' : ''} />; <a target={f(d) ? '_blank' : ''} href={d} rel={f(d) ? 'noreferrer' : ''} />; <a target={!c ? '_blank' : ''} href={d} rel={c ? '' : 'noreferrer'} />; <a target={p['c'] ? '_blank' : ''} href={d} rel={p!.c ? 'noreferrer' : ''} />; <a target={-c ? '_blank' : ''} href={d} rel={-c ? 'noreferrer' : ''} />;", nil},
    {"react/jsx-no-target-blank", "<a target={!c ? '_blank' : ''} href={d} rel={c ? 'noreferrer' : ''} />; <a target={c === 1 ? '_blank' : ''} href={d} rel={c === 2 ? 'noreferrer' : ''} />;", []string{"<a target={!c ? '_blank' : ''} href={d} rel={c ? 'noreferrer' : ''} />", "<a target={c === 1 ? '_blank' : ''} href={d} rel={c === 2 ? 'noreferrer' : ''} />"}},

    {"react/jsx-no-duplicate-props", "<a b='1' B='2' c='3' {...d} b='4' />;", []string{"b='4'"}},
    // The page of the rule accepts an expression, which upstream reports: the
    // type of the prop allows only the three values.
    {"react/button-has-type", "<button type='SUBMIT ' />; <button type='reset' />; <button type={kind} />; <button type='menu' />; <button type />; <button />; <Button />;", []string{"type='SUBMIT '", "type='menu'", "type", "<button />"}},
    {"react/button-has-type", "React.createElement('button'); React.createElement('button', { type: 'menu' }); React.createElement('button', props); React.createElement('button', { type: kind }); React.createElement('button', { type: 'submit' }); React.createElement('a'); createElement('button'); <button type={a ? 'button' : 'menu'} />; <button type={a ? 'button' : 'reset'} />;", []string{"React.createElement('button')", "type: 'menu'", "React.createElement('button', props)", "type={a ? 'button' : 'menu'}"}},
    {"react/button-has-type", "{ const { createElement } = React; createElement('button', 1); } { const createElement = React.createElement; createElement('button', 2); } { const { createElement } = require('react'); createElement('button', 3); } { const createElement = require('react').createElement; createElement('button', 4); } { const { createElement } = document; createElement('button'); }", []string{"createElement('button', 1)", "createElement('button', 2)", "createElement('button', 3)", "createElement('button', 4)"}},
    // Upstream asks for the name `createElement`, but another name calls the same
    // function.
    {"react/button-has-type", "import { createElement as h } from 'react'; import * as R from 'react'; import { createElement } from 'other'; h('button'); R.createElement('button'); createElement('button');", []string{"h('button')", "R.createElement('button')"}},
    {"react/jsx-no-script-url", "<a href=' JavaScript:a' />; <a src={'javascript:b'} />; <form action={`javascript:c`} />; <button formAction='javascript:d' />; <a title='javascript:e' />; <a href={'java' + 'script:f'} />;", []string{"href=' JavaScript:a'", "src={'javascript:b'}", "action={`javascript:c`}", "formAction='javascript:d'"}},
    {"react/jsx-no-script-url", "<a href={'java\\nscript:a'} />; <a href={'\\u0001 j\\ta\\rvascript:b'} />; <a href='java script:c' />; <a href='/javascript:d' />;", []string{"href={'java\\nscript:a'}", "href={'\\u0001 j\\ta\\rvascript:b'}"}},
    // Parentheses change no value.
    {"react/jsx-no-script-url", "<a href={('javascript:a')} />; <a href={((`javascript:b`))} />; <a href={(c)} />;", []string{"href={('javascript:a')}", "href={((`javascript:b`))}"}},
    {"react/jsx-no-target-blank", "<a target={('_blank')} href='https://a.b' />; <a target='_blank' href={('/c')} />; <a target='_blank' href='https://a.b' rel={('noreferrer')} />;", []string{"<a target={('_blank')} href='https://a.b' />"}},
    {"react/button-has-type", "<button type={('menu')} />; <button type={('reset')} />;", []string{"type={('menu')}"}},
    {"react/no-danger-with-children", "<a dangerouslySetInnerHTML={b} children='c' />; <a dangerouslySetInnerHTML={b}> {/* c */} </a>; <a dangerouslySetInnerHTML={b}>{c}</a>; <a children='c' />;", []string{"dangerouslySetInnerHTML={b}", "dangerouslySetInnerHTML={b}"}},
    {"react/no-string-refs", "<a ref={'b'} />; <a ref={`c`} />; <a ref={d} />; <a ref='' />;", []string{"ref={'b'}", "ref=''"}},
    {"react/no-unescaped-entities", "<a>it's</a>; <a>\"b\"</a>; <a>&gt; c</a>; <a>{'\"'}</a>;", []string{"it's", "\"b\""}},
    {"react/style-prop-object", "<a style={'b'} />; <a style={`c`} />; <a style={{ d: 1 }} />; <a style={e} />;", []string{"style={'b'}", "style={`c`}"}},
    // An attribute without a value gives `true`.
    {"react/style-prop-object", "<a style />;", []string{"style"}},
    // The text of an element holds no comment, whatever it starts with.
    {"react/no-unescaped-entities", "<a>// it's</a>; <a>/* \"b\" */ c</a>; <a> it's </a>; <a>// b</a>;", []string{"// it's", "/* \"b\" */ c", "it's "}},
    {"react/jsx-no-useless-fragment", "<>// a</>; <>/* b */<c /></>; <><d /><e /></>;", nil},
    {"react/no-danger-with-children", "<a dangerouslySetInnerHTML={b}>// c</a>;", []string{"dangerouslySetInnerHTML={b}"}},
    {"react/void-dom-elements-no-children", "<br>/* a */</br>;", []string{"<br>"}},
    {"react/no-find-dom-node", "findDOMNode(a); ReactDOM.findDOMNode(b); findDOMNode; c.find();", []string{"findDOMNode(a)", "ReactDOM.findDOMNode(b)"}},
    {"react/no-is-mounted", "class A { m() { this.isMounted(); isMounted(); a.isMounted(); this.isMounted; } b = () => this.isMounted(); } f({ c() { g(() => this.isMounted()); }, d: () => this.isMounted() }); this.isMounted();", []string{"this.isMounted()", "this.isMounted()", "this.isMounted()"}},

    {"react/display-name", "f(memo(() => <a />)); f((forwardRef)); f(forwardRef(function () {})); f(React.memo((() => <b />))); f(memo(function B() {})); f(memo(C)); f(memo());", []string{"memo(() => <a />)", "forwardRef(function () {})", "React.memo((() => <b />))"}},
    {"react/display-name", "const A = (memo(() => <a />)); const o = { B: memo(() => <a />) }; class D { static E = memo(() => <a />); } export default memo(() => <a />);", nil},
    {"react/display-name", "const [A] = memo(() => <a />);", []string{"memo(() => <a />)"}},
    {"react/display-name", "const A = forwardRef(() => <a />) as B; const C = memo(forwardRef(() => <a />)); Menu.Item = memo(() => <a />); D = (memo(() => <a />))!;", nil},
    // Two wrappers make one component, which the inner one holds.
    {"react/display-name", "f(memo(forwardRef(() => <a />))); const A = f(memo(() => <b />)); a === memo(() => <c />);", []string{"forwardRef(() => <a />)", "memo(() => <b />)", "memo(() => <c />)"}},
  }
  for _, tag := range []string{"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"} {
    rows = append(rows,
      ruleRow{"react/void-dom-elements-no-children", "<" + tag + " children='a' />;", []string{"<" + tag + " children='a' />"}},
      ruleRow{"react/void-dom-elements-no-children", "<" + tag + " dangerouslySetInnerHTML={a} />;", []string{"<" + tag + " dangerouslySetInnerHTML={a} />"}},
      ruleRow{"react/void-dom-elements-no-children", "<" + tag + "> {} </" + tag + ">;", nil},
    )
  }

  for _, row := range rows {
    engine, err := newRuleSnapshotEngine(row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSXFile(t, "/virtual/main.tsx", row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }
}
