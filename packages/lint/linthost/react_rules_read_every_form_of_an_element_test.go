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
    {"react/jsx-no-undef", "import Q = N.Q; const { A, b: B, ...C } = x, [D] = y; const f = ({ E }, [F = G]) => <><A /><B /><C /><D /><E /><F /><Q /></>; const g = class H { m() { return <H />; } }; const h = function I() { return <I />; }; <b />; <X.Y />; <G />;", []string{"<G />"}},

    {"react/jsx-no-useless-fragment", "<Fragment key={a}><b /></Fragment>; <React.Fragment key={a} />; <Fragment><b /></Fragment>; <React.Fragment />; <>{a}</>; <>text</>; <> <b /> {/* c */} </>;", []string{"<Fragment><b /></Fragment>", "<React.Fragment />", "<> <b /> {/* c */} </>"}},

    {"react/no-direct-mutation-state", "class A { m() { this.state.a++; --this.state.b; delete this.state.c; this.state.d[0] = 1; this['state'].e = 1; this.state!.f = 1; (this.state as any).g += 1; this.state = {}; } }", []string{"this.state.a", "this.state.b", "this.state.c", "this.state.d[0]", "this['state'].e", "this.state!.f", "(this.state as any).g", "this.state"}},
    {"react/no-direct-mutation-state", "class A { constructor() { this.state = {}; this.state.a = 1; f(() => { this.state = {}; }); } m() { !this.state.a; -this.state.b; this.state.c === 1; this.props.d++; state.e = 1; this.#state = 1; other.state.f = 1; } }", []string{"this.state.a", "this.state"}},
    {"react/no-direct-mutation-state", "class A { m() { [this.state.a, , this.state.b = 1, ...this.state.c] = xs; ({ d: this.state.d, e: [this.state.e = 2], ...this.state.f } = x); for (this.state.g of xs) {} for ((this.state.h as any) in x) {} for ([this.state.i = 3] of xs) {} } }", []string{"this.state.a", "this.state.b", "this.state.c", "this.state.d", "this.state.e", "this.state.f", "this.state.g", "this.state.h", "this.state.i"}},
    {"react/no-direct-mutation-state", "class A { m() { [a = this.state.a, b[this.state.b]] = xs; ({ [this.state.c]: c, d = this.state.d } = this.state); for (const e of this.state.e) {} for (f in this.state.f) {} } }", nil},

    {"react/no-array-index-key", "xs.map((x, i) => <a key={`row-${i}`} />); xs.map((x, i) => <b key={i.toString()} />); xs.map((x, i) => <c key={String(i)} />); xs.map((x, i) => <d key={'d' + i} />); xs.flatMap((x, i) => <e key={i} />); Array.from(xs, (x, i) => <f key={i} />); xs.map(((x, i) => { return <g key={i!} />; }));", []string{"key={`row-${i}`}", "key={i.toString()}", "key={String(i)}", "key={'d' + i}", "key={i}", "key={i}", "key={i!}"}},
    {"react/no-array-index-key", "xs.map((x, i) => <a key={`${x.id}`} />); xs.map((x, i) => <b key={x.toString()} />); xs.map((x, i) => <c key={f(i)} />); xs.map((x, i) => <d key={i - 1} />); xs.each((x, i) => <e key={i} />); Set.from(xs, (x, i) => <f key={i} />); xs.map((x) => <g key={i} />); xs.map((x, i) => <h key='i' />);", nil},

    {"react/jsx-key", "xs.map((x) => { return <a />; }); xs.map(((x) => <b />)); xs.flatMap((x) => <c />); Array.from(xs, (x) => <d />); Array.from(<e />, f); [<g />]; [() => <h />]; [<i key='i'><j /></i>]; xs.filter((x) => <k />); (() => { return <l />; })();", []string{"<a />", "<b />", "<c />", "<d />", "<g />"}},

    {"react/jsx-no-target-blank", "<a target='_blank' href='//a.b' />; <a target='_blank' href='mailto:a' />; <a target='_blank' href={url} />; <a target='_blank' href='https://a.b' rel='noopener' />; <a target={'_blank'} href='https://a.b' rel={rel} />;", []string{"<a target='_blank' href='//a.b' />", "<a target='_blank' href='mailto:a' />", "<a target='_blank' href={url} />", "<a target='_blank' href='https://a.b' rel='noopener' />", "<a target={'_blank'} href='https://a.b' rel={rel} />"}},
    {"react/jsx-no-target-blank", "<a target='_blank' />; <Link target='_blank' to='/a' />; <a target='_blank' href='/about' />; <a target='_blank' href='about?a=b:c' />; <a target='_blank' href='#a:b' />; <a target='_blank' href='' />; <a target={name} href='https://a.b' />; <a target='_self' href='https://a.b' />; <a target='_blank' href='https://a.b' rel='noopener noreferrer' />;", nil},

    {"react/jsx-no-duplicate-props", "<a b='1' B='2' c='3' {...d} b='4' />;", []string{"B='2'", "b='4'"}},
    {"react/button-has-type", "<button type='SUBMIT ' />; <button type='reset' />; <button type={kind} />; <button type='menu' />; <button type />; <button />; <Button />;", []string{"type='menu'", "type", "<button />"}},
    {"react/jsx-no-script-url", "<a href=' JavaScript:a' />; <a src={'javascript:b'} />; <form action={`javascript:c`} />; <button formAction='javascript:d' />; <a title='javascript:e' />; <a href={'java' + 'script:f'} />;", []string{"href=' JavaScript:a'", "src={'javascript:b'}", "action={`javascript:c`}", "formAction='javascript:d'"}},
    {"react/no-danger-with-children", "<a dangerouslySetInnerHTML={b} children='c' />; <a dangerouslySetInnerHTML={b}> {/* c */} </a>; <a dangerouslySetInnerHTML={b}>{c}</a>; <a children='c' />;", []string{"dangerouslySetInnerHTML={b}", "dangerouslySetInnerHTML={b}"}},
    {"react/no-string-refs", "<a ref={'b'} />; <a ref={`c`} />; <a ref={d} />; <a ref='' />;", []string{"ref={'b'}", "ref={`c`}"}},
    {"react/no-unescaped-entities", "<a>it's</a>; <a>\"b\"</a>; <a>&gt; c</a>; <a>{'\"'}</a>;", []string{"it's", "\"b\""}},
    {"react/style-prop-object", "<a style={'b'} />; <a style={`c`} />; <a style={{ d: 1 }} />; <a style={e} />;", []string{"style={'b'}", "style={`c`}"}},
    {"react/no-find-dom-node", "findDOMNode(a); ReactDOM.findDOMNode(b); findDOMNode; c.find();", []string{"findDOMNode(a)", "ReactDOM.findDOMNode(b)"}},
    {"react/no-is-mounted", "isMounted(); this.isMounted(); this.isMounted;", []string{"isMounted()", "this.isMounted()"}},

    {"react/display-name", "f(memo(() => <a />)); f((forwardRef)); f(forwardRef(function () {})); f(React.memo((() => <b />))); f(memo(function B() {})); f(memo(C)); f(memo());", []string{"memo(() => <a />)", "forwardRef(function () {})", "React.memo((() => <b />))"}},
    {"react/display-name", "const A = (memo(() => <a />)); const o = { B: memo(() => <a />) }; class D { static E = memo(() => <a />); } export default memo(() => <a />);", nil},
    {"react/display-name", "const [A] = memo(() => <a />);", []string{"memo(() => <a />)"}},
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
