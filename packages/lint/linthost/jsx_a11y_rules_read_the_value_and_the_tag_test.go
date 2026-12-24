package linthost

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestJsxA11yRulesReadTheValueAndTheTag verifies what each jsx-a11y rule
// accepts and what it reports.
//
// A finding stops a build, so a rule may report only what the file proves. A
// computed attribute, a component and an expression child can each bring what
// the rule misses, while `null`, `undefined` and a comment bring nothing.
//
//  1. Parse a component that returns one element, and run one rule over it.
//  2. Expect silence from every element of the accepted list.
//  3. Expect one finding, its message and its place from every other element.
//  4. Expect a list here for every registered rule of the family.
//
// @evidence contracts/testing.md#behavioral-verification NewEngine.Run judges each parsed element with one enabled rule, and the finding count, severity, message and start are compared.
// @evidence contracts/testing.md#independent-expectations Accepted and rejected elements follow HTML, WAI-ARIA 1.2, the values React leaves out, the defaults of eslint-plugin-jsx-a11y, and the documented conservative reading of unknown values.
// @evidence contracts/testing.md#distinguishing-cases Each rule has both sides of its decision: known, empty, computed and spread values, page elements against components, and native against explicit roles.
// @evidence contracts/testing.md#execution-ownership TestJsxA11yRulesReadTheValueAndTheTag is a named Go unit entry that parses in memory and starts no process.
func TestJsxA11yRulesReadTheValueAndTheTag(t *testing.T) {
  // `at` is where the finding starts. Empty means the element itself.
  type report struct{ element, message, at string }
  type expectation struct {
    accepted []string
    reported []report
  }
  labels := expectation{
    accepted: []string{
      `<label htmlFor="name">Name</label>`,
      `<label for="name">Name</label>`,
      `<label {...props}>Name</label>`,
      `<label>Name <input /></label>`,
      `<label>Name <div><select /></div></label>`,
      `<label>Name <><textarea /></></label>`,
      `<label>Name <button /></label>`,
      `<label>Name <meter /></label>`,
      `<label>Name <output /></label>`,
      `<label>Name <progress /></label>`,
      `<label>Name <Field /></label>`,
      `<label>Name <Form.Field /></label>`,
      `<label>Name {field}</label>`,
    },
    reported: []report{
      {`<label>Name</label>`, "associated with a control", ""},
      {`<label>Name <input type="hidden" /></label>`, "associated with a control", ""},
      {`<label>{"Name"}</label>`, "associated with a control", ""},
      {`<label>{1}{null}</label>`, "associated with a control", ""},
      {`<label htmlFor={undefined}>Name</label>`, "associated with a control", ""},
    },
  }
  rules := map[string]expectation{
    "jsx-a11y/alt-text": {
      accepted: []string{
        `<img {...props} />`,
        `<img src="avatar.png" alt="Profile" />`,
        `<img alt="" />`,
        `<img alt={text} />`,
        `<img aria-label={text} />`,
        `<img aria-labelledby="name" />`,
        `<area alt="North" />`,
        `<input type="image" alt="Search" />`,
        `<input type="text" />`,
        `<input type={kind} />`,
        `<object title="Chart" />`,
        `<object>Chart</object>`,
        `<object><Chart /></object>`,
        `<Layout.Image />`,
      },
      reported: []report{
        {`<img src="avatar.png" />`, "Image-like elements must have alt text", ""},
        {`<img alt />`, "alt text", ""},
        {`<img alt={undefined} />`, "alt text", ""},
        {`<img aria-label="" />`, "alt text", ""},
        {`<area />`, "Image-like elements must have alt text", ""},
        {`<input type="image" />`, "Image input elements must have alt text", ""},
        {`<object />`, "Object elements must have accessible text", ""},
        {`<object title="" />`, "Object elements must have accessible text", ""},
      },
    },
    "jsx-a11y/anchor-ambiguous-text": {
      accepted: []string{
        `<a href="/docs">Documentation</a>`,
        `<a href="/docs" aria-label="Read the guide">here</a>`,
        `<a href="/docs" aria-label={label}>here</a>`,
        `<a href="/docs" aria-labelledby="title">here</a>`,
        `<a href="/docs" {...props}>here</a>`,
        `<a href="/docs">here {name}</a>`,
        `<a href="/docs">here <Name /></a>`,
        `<a href="/docs">here <b>{name}</b></a>`,
        `<a href="/docs">here <img alt="Guide" /></a>`,
        `<a href="/docs">here <img alt={name} /></a>`,
        `<a href="/docs"></a>`,
        `<a href="/docs" />`,
        `<b>here</b>`,
      },
      reported: []report{
        {`<a href="/docs">click here</a>`, `"click here" is too ambiguous`, ""},
        {`<a href="/docs">Here.</a>`, `"here" is too ambiguous`, ""},
        {"<a href=\"/docs\">\n  read\n  more\n</a>", `"read more" is too ambiguous`, ""},
        {`<a href="/docs"><b>more</b></a>`, "ambiguous", ""},
        {`<a href="/docs">{"link"}</a>`, "ambiguous", ""},
        {`<a href="/docs"><><i>click</i></></a>`, "ambiguous", ""},
        {`<a href="/docs" aria-label="here">Guide</a>`, "ambiguous", ""},
        {`<a href="/docs">here <b aria-hidden="true">Guide</b></a>`, "ambiguous", ""},
        {`<a href="/docs"><img alt="link" /></a>`, "ambiguous", ""},
      },
    },
    "jsx-a11y/anchor-has-content": {
      accepted: []string{
        `<a href="/home">Home</a>`,
        `<a aria-label="Home" />`,
        `<a aria-label={label} />`,
        `<a aria-labelledby="home" />`,
        `<a title="Home" />`,
        `<a><img alt="Home" /></a>`,
        `<a>{label}</a>`,
        `<a>{0}</a>`,
        `<a><Icon /></a>`,
        `<a><Layout.Icon /></a>`,
        `<a><><b>Home</b></></a>`,
        `<a><b {...props} /></a>`,
        `<a {...props} />`,
        `<a dangerouslySetInnerHTML={html} />`,
        `<a children="Home" />`,
      },
      reported: []report{
        {`<a href="/home"></a>`, "accessible content", ""},
        {`<a href="/home" />`, "accessible content", ""},
        {`<a aria-label="" />`, "accessible content", ""},
        {`<a aria-label={null} />`, "accessible content", ""},
        {`<a>{null}{undefined}{false}</a>`, "accessible content", ""},
        {`<a>{" "}{/* later */}</a>`, "accessible content", ""},
        {`<a><b></b><></></a>`, "accessible content", ""},
        {`<a><img alt="" /></a>`, "accessible content", ""},
        {`<a><b aria-hidden="true">Home</b></a>`, "accessible content", ""},
        {`<a><b hidden>Home</b></a>`, "accessible content", ""},
        {`<a children={null} />`, "accessible content", ""},
      },
    },
    "jsx-a11y/anchor-is-valid": {
      accepted: []string{
        `<a {...props}>documentation</a>`,
        `<a href="/docs" {...props}>documentation</a>`,
        `<a href="/home">Home</a>`,
        `<a href={url}>Home</a>`,
        `<Anchor>Home</Anchor>`,
      },
      reported: []report{
        {`<a href="#" {...props}>documentation</a>`, "valid navigation target", `href="#"`},
        {`<a href="#">Home</a>`, "href must be a valid navigation target", `href="#"`},
        {`<a href="">Home</a>`, "valid navigation target", `href=""`},
        {`<a href="JavaScript:void(0)">Home</a>`, "valid navigation target", `href=`},
        {`<a>Home</a>`, "must have a valid href", ""},
        {`<a href>Home</a>`, "must have a valid href", ""},
        {`<a href={undefined}>Home</a>`, "must have a valid href", ""},
      },
    },
    "jsx-a11y/aria-activedescendant-has-tabindex": {
      accepted: []string{
        `<div aria-activedescendant="item-1" tabIndex={0} />`,
        `<div aria-activedescendant="item-1" tabIndex={order} />`,
        `<div aria-activedescendant="item-1" {...props} />`,
        `<div aria-activedescendant={undefined} />`,
        `<input aria-activedescendant="item-1" />`,
        `<input aria-activedescendant="item-1" disabled={busy} />`,
        `<a href="/list" aria-activedescendant="item-1">List</a>`,
        `<List aria-activedescendant="item-1" />`,
        `<Layout.List aria-activedescendant="item-1" />`,
      },
      reported: []report{
        {`<div aria-activedescendant="item-1" />`, "must define tabIndex", ""},
        {`<div aria-activedescendant="item-1" tabIndex={undefined} />`, "must define tabIndex", ""},
        {`<a aria-activedescendant="item-1">List</a>`, "must define tabIndex", ""},
      },
    },
    "jsx-a11y/aria-props": {
      accepted: []string{`<div aria-labelledby="title" />`, `<div data-labeledby="title" />`},
      reported: []report{
        {`<div aria-labeledby="title" />`, "Unknown ARIA property aria-labeledby", `aria-labeledby`},
      },
    },
    "jsx-a11y/aria-proptypes": {
      accepted: []string{
        `<div aria-hidden="false" />`,
        `<div aria-hidden />`,
        `<div aria-hidden={hidden} />`,
        `<div aria-hidden="" />`,
        `<div aria-checked="mixed" aria-pressed="mixed" />`,
        `<div aria-valuenow="0.5" aria-valuemin="-1" aria-valuemax={1.5} />`,
        `<div aria-valuenow={-0.5} aria-colcount={-1} aria-level={+2} aria-setsize={-count} aria-posinset={!1} />`,
        `<div aria-level={2} aria-label="yes" />`,
        `<div aria-live="Polite" aria-haspopup="menu" aria-sort="none" aria-busy aria-invalid="spelling" aria-atomic={false} />`,
        `<div aria-current="page" aria-orientation="undefined" aria-autocomplete="both" aria-relevant="additions text" aria-dropeffect="copy move" />`,
        `<div aria-current aria-live={live} aria-live="" />`,
      },
      reported: []report{
        {`<div aria-hidden="maybe" />`, "aria-hidden must be true or false", `aria-hidden`},
        {`<div aria-expanded="mixed" />`, "aria-expanded must be true or false", `aria-expanded`},
        {`<div aria-checked="yes" />`, "aria-checked must be true, false, or mixed", `aria-checked`},
        {`<div aria-valuenow="half" />`, "aria-valuenow must be numeric", `aria-valuenow`},
        {`<div aria-valuenow="NaN" />`, "aria-valuenow must be numeric", `aria-valuenow`},
        {`<div aria-valuemax="Infinity" />`, "aria-valuemax must be numeric", `aria-valuemax`},
        {`<div aria-level="1.5" />`, "aria-level must be numeric", `aria-level`},
        {`<div aria-level={-1.5} />`, "aria-level must be numeric", `aria-level`},
        {`<div aria-level />`, "aria-level must be numeric", `aria-level`},
        {`<div aria-live="loud" />`, "aria-live must be one of assertive, off, polite", `aria-live`},
        {`<div aria-live />`, "aria-live must be one of", `aria-live`},
        {`<div aria-haspopup="yes" />`, "aria-haspopup must be one of", `aria-haspopup`},
        {`<div aria-sort="up" />`, "aria-sort must be one of", `aria-sort`},
        {`<div aria-invalid="maybe" />`, "aria-invalid must be one of", `aria-invalid`},
        {`<div aria-current="here" />`, "aria-current must be one of", `aria-current`},
        {`<div aria-orientation="up" />`, "aria-orientation must be one of", `aria-orientation`},
        {`<div aria-autocomplete="off" />`, "aria-autocomplete must be one of", `aria-autocomplete`},
        {`<div aria-relevant="additions images" />`, "aria-relevant must be of", `aria-relevant`},
        {`<div aria-dropeffect="paste" />`, "aria-dropeffect must be of", `aria-dropeffect`},
        {`<div aria-busy="yes" />`, "aria-busy must be true or false", `aria-busy`},
        {`<div aria-atomic="yes" />`, "aria-atomic must be true or false", `aria-atomic`},
      },
    },
    "jsx-a11y/aria-role": {
      accepted: []string{
        `<div role="button" />`,
        `<div role="banana button" />`,
        `<div role={role} />`,
        `<div role="doc-toc" />`,
        `<div role="graphics-symbol" />`,
        `<div role="paragraph" />`,
        `<UserBadge role="admin" />`,
        `<Form.Item role="admin" />`,
      },
      reported: []report{
        {`<div role="banana" />`, "valid ARIA role", `role=`},
        {`<div role="range" />`, "valid ARIA role", `role=`},
        {`<div role />`, "valid ARIA role", `role`},
        {`<div role="" />`, "must not be empty", `role=`},
      },
    },
    "jsx-a11y/aria-unsupported-elements": {
      accepted: []string{
        `<div aria-label="description" />`,
        `<meta charSet="utf-8" {...props} />`,
        `<meta role={undefined} aria-label={null} />`,
        `<title>Home</title>`,
        `<Meta role="none" />`,
      },
      reported: []report{
        {`<meta aria-label="description" />`, "does not support ARIA attributes", ""},
        {`<meta charSet="utf-8" role="none" {...props} />`, "does not support ARIA roles", ""},
      },
    },
    "jsx-a11y/autocomplete-valid": {
      accepted: []string{
        `<input type="email" autoComplete="email" />`,
        `<input type="url" autoComplete="url" />`,
        `<input type="potato" autoComplete="name" />`,
        `<input type autoComplete="name" />`,
        `<input type={kind} autoComplete="name" />`,
        `<input type="email" autoComplete="section-blue shipping home email" />`,
        `<input autoComplete="username webauthn" />`,
        `<input autoComplete />`,
        `<input autoComplete={true} />`,
        `<input autoComplete={42} />`,
        `<input autoComplete="name" />`,
        `<input type="password" autoComplete="off" />`,
        `<input type="password" autoComplete="current-password" />`,
        `<input type="tel" autoComplete="tel-national" />`,
        `<input type="date" autoComplete="bday" />`,
        `<input type="month" autoComplete="cc-exp" />`,
        `<input type="number" autoComplete="bday-day" />`,
        `<div autoComplete="definitely" />`,
      },
      reported: []report{
        {`<input type="email" autoComplete="url" />`, "not valid for this input type", `autoComplete`},
        {`<input type="date" autoComplete="bday-day" />`, "not valid for this input type", `autoComplete`},
        {`<input type="email" autoComplete="current-password" />`, "not valid for this input type", `autoComplete`},
        {`<input type="search" autoComplete="name" />`, "not valid for this input type", `autoComplete`},
        {`<input autoComplete="home url" />`, "invalid token sequence", `autoComplete`},
        {`<input autoComplete="name email" />`, "invalid token sequence", `autoComplete`},
        {`<input autoComplete="on email" />`, "invalid token sequence", `autoComplete`},
        {`<input autoComplete="section- name" />`, "invalid token sequence", `autoComplete`},
        {`<input autoComplete="shipping" />`, "invalid token sequence", `autoComplete`},
        {`<input autocomplete="definitely" />`, "invalid token sequence", `autocomplete`},
      },
    },
    "jsx-a11y/click-events-have-key-events": {
      accepted: []string{
        `<div onClick={run} onKeyDown={run} />`,
        `<div onClick={run} onKeyUp={run} />`,
        `<div onClick={run} onKeyPress={run} />`,
        `<div onclick={run} onkeydown={run} />`,
        `<div onclick={run} onkeyup={run} />`,
        `<div onclick={run} onkeypress={run} />`,
        `<div onClick={undefined} />`,
        `<div onClick={run} {...props} />`,
        `<div onClick={run} hidden />`,
        `<div onClick={run} hidden={closed} />`,
        `<div onClick={run} role="banana button" />`,
        `<div onClick={run} aria-hidden="true" />`,
        `<div onClick={run} role="button" />`,
        `<div onClick={run} role="menu" />`,
        `<div onClick={run} role="presentation" />`,
        `<div onClick={run} role={role} />`,
        `<button onClick={run} />`,
        `<a href="/home" onClick={run} />`,
        `<summary onClick={run} />`,
        `<Row onClick={run} />`,
        `<Layout.Row onClick={run} />`,
        `<div />`,
      },
      reported: []report{
        {`<div onClick={() => {}} />`, "handle keyboard events", ""},
        {`<div onclick={run} />`, "handle keyboard events", ""},
        {`<div onClick={run} onKeyDown={null} />`, "handle keyboard events", ""},
        {`<div onClick={run} role={undefined} />`, "handle keyboard events", ""},
        {`<div onClick={run} hidden={false} />`, "handle keyboard events", ""},
        {`<div onClick={run} hidden={undefined} />`, "handle keyboard events", ""},
        {`<div onClick={run} aria-hidden="false" />`, "handle keyboard events", ""},
        {`<a onClick={run} />`, "handle keyboard events", ""},
        {`<li role="listitem" onClick={run} />`, "handle keyboard events", ""},
        {`<input type="hidden" onClick={run} />`, "handle keyboard events", ""},
      },
    },
    "jsx-a11y/control-has-associated-label": {
      accepted: []string{
        `<button>Save</button>`,
        `<button aria-label={label} />`,
        `<button><Icon /></button>`,
        `<button {...props} />`,
        `<label><input /></label>`,
        `<Field><input /></Field>`,
        `<input id="name" />`,
        `<input type="submit" />`,
        `<input type="reset" />`,
        `<input type="button" value="Save" />`,
        `<input type="hidden" />`,
        `<select title="Size" />`,
        `<label><select><option>A</option></select></label>`,
        `<textarea aria-label="Note">text</textarea>`,
        `<a />`,
        `<a href={undefined} />`,
        `<Button />`,
      },
      reported: []report{
        {`<button />`, "accessible label", ""},
        {`<button id="save" />`, "accessible label", ""},
        {`<button><Icon aria-hidden="true" /></button>`, "accessible label", ""},
        {`<input />`, "accessible label", ""},
        {`<input type="button" />`, "accessible label", ""},
        {`<input type="image" />`, "accessible label", ""},
        {`<div><textarea /></div>`, "accessible label", `<textarea`},
        {`<select><option>A</option></select>`, "accessible label", ""},
        {`<textarea>text</textarea>`, "accessible label", ""},
        {`<div role="checkbox" />`, "accessible label", ""},
        {`<a href="/home" />`, "accessible label", ""},
      },
    },
    "jsx-a11y/heading-has-content": {
      accepted: []string{
        `<h2>Title</h2>`,
        `<h1><Trans /></h1>`,
        `<h1><><Trans /></></h1>`,
        `<h1>{title}</h1>`,
        `<h1 aria-label="Title" />`,
        `<h7 />`,
      },
      reported: []report{
        {`<h2></h2>`, "Headings must have accessible content", ""},
        {`<h2 />`, "Headings must have accessible content", ""},
        {`<h3>{}</h3>`, "Headings must have accessible content", ""},
        {`<h6>{""}</h6>`, "Headings must have accessible content", ""},
        {`<h1><b></b></h1>`, "Headings must have accessible content", ""},
      },
    },
    "jsx-a11y/html-has-lang": {
      accepted: []string{
        `<html lang="en" />`,
        `<html lang />`,
        `<html lang={locale} />`,
        `<html {...props} />`,
        `<div />`,
      },
      reported: []report{
        {`<html />`, "must have a lang attribute", ""},
        {`<html lang="" />`, "non-empty", `lang`},
        {`<html lang="   " />`, "non-empty", `lang`},
        {`<html lang={""} />`, "non-empty", `lang`},
        {`<html lang={} />`, "non-empty", `lang`},
        {`<html lang={false} />`, "non-empty", `lang`},
        {`<html lang={0} />`, "non-empty", `lang`},
        {`<html lang={null} />`, "non-empty", `lang`},
        {`<html lang={undefined} />`, "non-empty", `lang`},
        {`<html {...props} lang="" />`, "non-empty", `lang`},
      },
    },
    "jsx-a11y/iframe-has-title": {
      accepted: []string{
        `<iframe {...props} />`,
        `<iframe src="/embed" title="Content" />`,
        `<iframe title={title} />`,
        `<Frame />`,
      },
      reported: []report{
        {`<iframe src="/embed" />`, "non-empty title", ""},
        {`<iframe title="" />`, "non-empty title", ""},
        {`<iframe title />`, "non-empty title", ""},
        {`<iframe title={false} />`, "non-empty title", ""},
        {`<iframe title={null} />`, "non-empty title", ""},
        {`<iframe title={undefined} />`, "non-empty title", ""},
      },
    },
    "jsx-a11y/img-redundant-alt": {
      accepted: []string{
        `<img alt="Profile" {...props} />`,
        `<img alt="Profile" />`,
        `<img alt="The photographer" />`,
        `<img alt={text} />`,
        `<img alt="photo" aria-hidden="true" />`,
        `<Image alt="photo" />`,
      },
      reported: []report{
        {`<img alt="photo of me" {...props} />`, "redundant words", `alt`},
        {`<img alt="image of profile" />`, "redundant words", `alt`},
        {`<img alt="Picture, framed" />`, "redundant words", `alt`},
      },
    },
    "jsx-a11y/interactive-supports-focus": {
      accepted: []string{
        `<div role="button" tabIndex={0} />`,
        `<div role="button" tabIndex="-1" />`,
        `<div role="button" tabIndex={order} />`,
        `<div role="button" aria-disabled="true" />`,
        `<div role="button" {...props} />`,
        `<div role={role} />`,
        `<div role="menu" />`,
        `<button role="switch" />`,
        `<button role="switch" disabled />`,
        `<a href="/home" role="button" />`,
        `<Option role="option" />`,
        `<List.Option role="option" />`,
      },
      reported: []report{
        {`<div role="button" />`, "must be focusable", ""},
        {`<a role="button" />`, "must be focusable", ""},
        {`<div role="banana button" />`, "must be focusable", ""},
        {`<div role="button" tabIndex={undefined} />`, "must be focusable", ""},
        {`<input type="hidden" role="button" />`, "must be focusable", ""},
      },
    },
    "jsx-a11y/label-has-associated-control": labels,
    "jsx-a11y/label-has-for":                labels,
    "jsx-a11y/lang": {
      accepted: []string{
        `<html lang="en-US" />`,
        `<html lang="zh-Hant-HK" />`,
        `<html lang="en&#45;US" />`,
        `<html lang={locale} />`,
        `<html />`,
        `<div lang="foo" />`,
      },
      reported: []report{
        {`<html lang="" />`, "lang must be a valid BCP 47", `lang`},
        {`<html lang=" en " />`, "lang must be a valid BCP 47", `lang`},
        {`<html lang="foo" />`, "lang must be a valid BCP 47", `lang`},
        {`<html lang={"zz-LL"} />`, "lang must be a valid BCP 47", `lang`},
        {`<html lang="zz-LL" />`, "lang must be a valid BCP 47", `lang`},
        {`<html lang={undefined} />`, "lang must be a valid BCP 47", `lang`},
        {`<html lang={1} />`, "lang must be a valid BCP 47", `lang`},
        {`<html lang={} />`, "lang must be a valid BCP 47", `lang`},
        {`<html lang />`, "lang must be a valid BCP 47", `lang`},
      },
    },
    "jsx-a11y/media-has-caption": {
      accepted: []string{
        `<video src="/movie.mp4"><track kind="captions" /></video>`,
        `<video><track kind="Captions" /></video>`,
        `<video><track kind={kind} /></video>`,
        `<video><track {...props} /></video>`,
        `<video><><track kind="captions" /></></video>`,
        `<video>{tracks}</video>`,
        `<video><Captions /></video>`,
        `<video children={tracks} />`,
        `<video muted />`,
        `<video muted={muted} />`,
        `<video {...props} />`,
        `<Video />`,
      },
      reported: []report{
        {`<video src="/movie.mp4"></video>`, "caption tracks", ""},
        {`<video src="/movie.mp4" />`, "caption tracks", ""},
        {`<audio />`, "caption tracks", ""},
        {`<video muted={false} />`, "caption tracks", ""},
        {`<video muted={undefined} />`, "caption tracks", ""},
        {`<video>text{null}<source /></video>`, "caption tracks", ""},
        {`<video><track kind="chapters" /></video>`, "caption tracks", ""},
        {`<video><track kind="subtitles" /></video>`, "caption tracks", ""},
        {`<video><track /></video>`, "caption tracks", ""},
        {`<video><track kind={undefined} /></video>`, "caption tracks", ""},
      },
    },
    "jsx-a11y/mouse-events-have-key-events": {
      accepted: []string{
        `<div onMouseOver={run} onFocus={run} />`,
        `<div onMouseOut={run} onBlur={run} />`,
        `<div onmouseover={run} onfocus={run} />`,
        `<div onmouseout={run} onblur={run} />`,
        `<div onMouseOver={undefined} />`,
        `<div onMouseOver={run} {...props} />`,
        `<Row onMouseOver={run} />`,
        `<Layout.Row onMouseOut={run} />`,
      },
      reported: []report{
        {`<div onMouseOver={() => {}} />`, "onMouseOver must be paired with onFocus", ""},
        {`<div onMouseOut={run} onFocus={run} />`, "onMouseOut must be paired with onBlur", ""},
        {`<div onmouseover={run} />`, "onMouseOver must be paired with onFocus", ""},
        {`<div onmouseout={run} />`, "onMouseOut must be paired with onBlur", ""},
        {`<div onMouseOver={run} onFocus={undefined} />`, "onMouseOver must be paired with onFocus", ""},
      },
    },
    "jsx-a11y/no-access-key": {
      accepted: []string{`<button>Save</button>`, `<button accessKey={undefined}>Save</button>`, `<button accessKey={null}>Save</button>`},
      reported: []report{
        {`<button accessKey="s">Save</button>`, "Do not use accessKey", `accessKey`},
        {`<button accessKey={key}>Save</button>`, "Do not use accessKey", `accessKey`},
      },
    },
    "jsx-a11y/no-aria-hidden-on-focusable": {
      accepted: []string{
        `<button aria-hidden="false">Save</button>`,
        `<button aria-hidden={hidden}>Save</button>`,
        `<button aria-hidden="true" disabled>Save</button>`,
        `<button aria-hidden="true" tabIndex="-1">Save</button>`,
        `<button aria-hidden="true" tabIndex={-1}>Save</button>`,
        `<button aria-hidden="true" tabIndex={order}>Save</button>`,
        `<button aria-hidden="true" disabled={busy}>Save</button>`,
        `<button aria-hidden="true" {...props}>Save</button>`,
        `<a href={undefined} aria-hidden="true">Save</a>`,
        `<a aria-hidden="true">Save</a>`,
        `<div aria-hidden="true" />`,
      },
      reported: []report{
        {`<button aria-hidden="true">Save</button>`, "must not be aria-hidden", ""},
        {`<a href="/home" aria-hidden>Home</a>`, "must not be aria-hidden", ""},
        {`<div aria-hidden={true} tabIndex={0} />`, "must not be aria-hidden", ""},
        {`<div aria-hidden tabindex="0" />`, "must not be aria-hidden", ""},
        {`<div {...props} aria-hidden="true" tabIndex={0} />`, "must not be aria-hidden", ""},
        {`<button aria-hidden="true" disabled={false} tabIndex={undefined}>Save</button>`, "must not be aria-hidden", ""},
      },
    },
    "jsx-a11y/no-autofocus": {
      accepted: []string{`<input />`, `<input autoFocus={false} />`, `<input autoFocus={undefined} />`, `<input autoFocus={null} />`},
      reported: []report{
        {`<input autoFocus />`, "Do not use autoFocus", `autoFocus`},
        {`<input autoFocus={true} />`, "Do not use autoFocus", `autoFocus`},
        {`<input autoFocus={open} />`, "Do not use autoFocus", `autoFocus`},
        {`<input autoFocus="false" />`, "Do not use autoFocus", `autoFocus`},
        {`<input autofocus />`, "Do not use autoFocus", `autofocus`},
      },
    },
    "jsx-a11y/no-distracting-elements": {
      accepted: []string{`<div>Sale</div>`},
      reported: []report{
        {`<marquee>Sale</marquee>`, "distracting elements", ""},
        {`<blink>Sale</blink>`, "distracting elements", ""},
      },
    },
    "jsx-a11y/no-interactive-element-to-noninteractive-role": {
      accepted: []string{
        `<button>Save</button>`,
        `<button role="switch">Save</button>`,
        `<input type="hidden" role="none" />`,
        `<a role="heading">Save</a>`,
      },
      reported: []report{
        {`<button role="presentation">Save</button>`, "Interactive elements must not use non-interactive roles", ""},
        {`<a href="/home" role="heading">Home</a>`, "Interactive elements must not use non-interactive roles", ""},
        {`<select role="list" />`, "Interactive elements must not use non-interactive roles", ""},
      },
    },
    "jsx-a11y/no-noninteractive-element-interactions": {
      accepted: []string{
        `<li>Item</li>`,
        `<li onClick={run} {...props} />`,
        `<li onClick={run} hidden />`,
        `<li onClick={run} role="option" />`,
        `<li onClick={run} role="presentation" />`,
        `<li onClick={run} role={role} />`,
        `<ul onFocus={run} />`,
        `<div onClick={run} />`,
      },
      reported: []report{
        {`<li onClick={() => {}}>Item</li>`, "Non-interactive elements must not have interaction handlers", ""},
        {`<li onClick={run} role="listitem" />`, "must not have interaction handlers", ""},
        {`<h1 onKeyDown={run} />`, "must not have interaction handlers", ""},
        {`<main onMouseUp={run} />`, "must not have interaction handlers", ""},
      },
    },
    "jsx-a11y/no-noninteractive-element-to-interactive-role": {
      accepted: []string{
        `<ul />`,
        `<ul role="listbox" />`,
        `<li role="option" />`,
        `<li role="note" />`,
        `<div role="button" />`,
      },
      reported: []report{
        {`<ul role="button" />`, "Non-interactive elements must not use interactive roles", ""},
        {`<li role="button" />`, "must not use interactive roles", ""},
        {`<ol role="tab" />`, "must not use interactive roles", ""},
        {`<h1 role="link" />`, "must not use interactive roles", ""},
      },
    },
    "jsx-a11y/no-noninteractive-tabindex": {
      accepted: []string{
        `<section />`,
        `<section tabIndex="-1" />`,
        `<section tabIndex={order} />`,
        `<div tabIndex={0} {...props} />`,
        `<section tabIndex={-1} />`,
        `<div tabIndex={0} role="button" />`,
        `<div tabIndex={0} role="tabpanel" />`,
        `<div tabIndex={0} role={role} />`,
        `<summary tabIndex={0} />`,
        `<Card tabIndex={0} />`,
        `<Layout.Card tabIndex={0} />`,
      },
      reported: []report{
        {`<section tabIndex={0} />`, "must not be focusable with tabIndex", ""},
        {`<a tabIndex={0} />`, "must not be focusable with tabIndex", ""},
        {`<div tabindex="0" />`, "must not be focusable with tabIndex", ""},
        {`<div role="list" tabIndex="0" />`, "must not be focusable with tabIndex", ""},
        {`<input type="hidden" tabIndex={0} />`, "must not be focusable with tabIndex", ""},
      },
    },
    "jsx-a11y/no-redundant-roles": {
      accepted: []string{
        `<button>Save</button>`,
        `<button role="switch">Save</button>`,
        `<button role="">Save</button>`,
        `<a role="link">Home</a>`,
        `<input type="hidden" role="textbox" />`,
        `<input type="number" role="textbox" />`,
        `<input type={kind} role="textbox" />`,
        `<input list="names" role="textbox" />`,
        `<select multiple role="combobox" />`,
        `<th scope="row" role="columnheader" />`,
        `<div role="" />`,
        `<Button role="button" />`,
        `<nav role="navigation" />`,
        `<img alt="" role="img" />`,
        `<img alt="Logo" src="logo.svg" role="img" />`,
        "<img alt=\"Logo\" src={`${base}/logo.svg`} role=\"img\" />",
        "<img alt=\"Logo\" src={`logo.svg?v=${version}`} role=\"img\" />",
        `<img alt="Logo" src={base + "/logo.svg"} role="img" />`,
        `<section role="region" />`,
        `<menu role="menu" />`,
      },
    },
    "jsx-a11y/no-static-element-interactions": {
      accepted: []string{
        `<div role="button" onClick={() => {}} />`,
        `<div role={role} onClick={run} />`,
        `<div onClick={run} {...props} />`,
        `<div onClick={run} hidden />`,
        `<div onClick={null} />`,
        `<div onFocus={run} />`,
        `<li onClick={run} />`,
        `<option onClick={run} />`,
        `<Row onClick={run} />`,
        `<Layout.Row onClick={run} />`,
      },
      reported: []report{
        {`<div onClick={() => {}} />`, "Static elements with interaction handlers", ""},
        {`<span onKeyUp={run} />`, "Static elements with interaction handlers", ""},
        {`<span onClick={run} role={undefined} />`, "Static elements with interaction handlers", ""},
        {`<a onMouseDown={run} />`, "Static elements with interaction handlers", ""},
        {`<input type="hidden" onClick={run} />`, "Static elements with interaction handlers", ""},
      },
    },
    "jsx-a11y/prefer-tag-over-role": {
      accepted: []string{`<button />`, `<section role="button" />`, `<div role="tab" />`, `<div role={role} />`},
      reported: []report{
        {`<div role="button" />`, "Prefer the native button element over role=button", ""},
        {`<span role="link" />`, "Prefer the native a element over role=link", ""},
        {`<div role="heading" />`, "Prefer the native h1-h6 element", ""},
      },
    },
    "jsx-a11y/role-has-required-aria-props": {
      accepted: []string{
        `<input type="checkbox" />`,
        `<input type="checkbox" role="switch" />`,
        `<input type="range" role="slider" />`,
        `<h1 role="heading" />`,
        `<option role="option" />`,
        `<select role="combobox" />`,
        `<input list="names" role="combobox" />`,
        `<span role="checkbox" {...props} />`,
        `<div role="checkbox" aria-checked="false" />`,
        `<div role="combobox" aria-controls="list" aria-expanded={open} />`,
        `<div role={role} />`,
        `<Select role="combobox" />`,
      },
      reported: []report{
        {`<div role="checkbox" />`, "Role checkbox requires aria-checked", ""},
        {`<div role="banana checkbox" />`, "Role checkbox requires aria-checked", ""},
        {`<div role="checkbox" aria-checked={undefined} />`, "Role checkbox requires aria-checked", ""},
        {`<div role="menuitemcheckbox" />`, "Role menuitemcheckbox requires aria-checked", ""},
        {`<div role="menuitemradio" />`, "Role menuitemradio requires aria-checked", ""},
        {`<div role="radio" />`, "Role radio requires aria-checked", ""},
        {`<div role="switch" />`, "Role switch requires aria-checked", ""},
        {`<div role="slider" />`, "Role slider requires aria-valuenow", ""},
        {`<div role="spinbutton" />`, "Role spinbutton requires aria-valuenow", ""},
        {`<select multiple role="combobox" />`, "Role combobox requires aria-controls", ""},
        {`<div role="heading" />`, "Role heading requires aria-level", ""},
        {`<div role="option" />`, "Role option requires aria-selected", ""},
        {`<input role="combobox" />`, "Role combobox requires aria-controls", ""},
        {`<div role="combobox" aria-controls="list" />`, "Role combobox requires aria-expanded", ""},
        {`<div role="scrollbar" aria-controls="list" />`, "Role scrollbar requires aria-valuenow", ""},
      },
    },
    "jsx-a11y/role-supports-aria-props": {
      accepted: []string{
        `<div role="button" aria-pressed="true">Bold</div>`,
        `<button aria-pressed="true">Bold</button>`,
        `<div role="button" aria-pressed="true" />`,
        `<div role="button" aria-checked={undefined} />`,
        `<div role="button" aria-label="Bold" aria-checkd="true" />`,
        `<div role="banana" aria-checked="true" />`,
        `<div role="dialog" aria-modal="true" />`,
        `<div role="option" aria-posinset={1} aria-setsize={2} />`,
        `<div role="menuitemradio" aria-checked="true" />`,
        `<div role="scrollbar" aria-orientation="vertical" />`,
        `<div role="progressbar" aria-valuenow={1} />`,
        `<div role="grid" aria-rowcount={1} />`,
        `<div role="row" aria-level={1} />`,
        `<div role="tree" aria-multiselectable="true" />`,
        `<div role="columnheader" aria-sort="none" />`,
        `<div role="list" aria-owns="item" />`,
        `<Link role="button" aria-checked="true" />`,
        `<Link href="/x" aria-checked="true" />`,
        `<a href="/x" aria-expanded="true" aria-current="page" />`,
        `<a aria-checked="true" />`,
        `<a href="/x" role="menuitemradio" aria-checked="true" />`,
        `<a href="/x" role={role} aria-checked="true" />`,
        `<a href="/x" {...props} aria-checked="true" />`,
        `<input type="checkbox" aria-checked="true" />`,
        `<input type={kind} aria-checked="true" />`,
        `<div aria-checked="true" />`,
        `<td aria-selected="true" aria-readonly="true" />`,
        `<tr aria-multiselectable="true" />`,
      },
      reported: []report{
        {`<a href="/x" aria-checked="true" />`, "aria-checked is not supported by role link", `aria-checked`},
        {`<a href="/x" role={undefined} aria-checked="true" />`, "aria-checked is not supported by role link", `aria-checked`},
        {`<li aria-selected="true" />`, "aria-selected is not supported by role listitem", `aria-selected`},
        {`<input type="text" aria-checked="true" />`, "aria-checked is not supported by role textbox", `aria-checked`},
        {`<div role="button" aria-checked="true" />`, "aria-checked is not supported by role button", `aria-checked`},
        {`<div role="button" aria-sort="none" aria-checked="true" />`, "aria-sort is not supported by role button", `aria-sort`},
        {`<div aria-level={1} role="list" aria-sort="none" />`, "aria-level is not supported by role list", `aria-level`},
      },
    },
    "jsx-a11y/scope": {
      accepted: []string{
        `<th scope="col">Value</th>`,
        `<td>Value</td>`,
        `<td scope={undefined}>Value</td>`,
        `<Cell scope="col" />`,
        `<Table.Cell scope="col" />`,
      },
      reported: []report{{`<td scope="col">Value</td>`, "only valid on th", ""}},
    },
    "jsx-a11y/tabindex-no-positive": {
      accepted: []string{`<div tabIndex={0} />`, `<div tabIndex="-1" />`, `<div tabIndex={order} />`},
      reported: []report{
        {`<div tabIndex={2} />`, "tabIndex must not be positive", ""},
        {`<div tabIndex="3" />`, "tabIndex must not be positive", ""},
      },
    },
  }

  unsupported := rules["jsx-a11y/aria-unsupported-elements"]
  for _, tag := range strings.Fields("base col colgroup head html link noscript param picture script source style title track") {
    unsupported.reported = append(unsupported.reported, report{"<" + tag + ` role="none" />`, "does not support ARIA roles", ""})
  }
  rules["jsx-a11y/aria-unsupported-elements"] = unsupported

  static := rules["jsx-a11y/no-static-element-interactions"]
  for _, handler := range strings.Fields("onclick onmousedown onMouseUp onmouseup onKeyDown onkeydown onkeyup onKeyPress onkeypress") {
    static.reported = append(static.reported, report{"<div " + handler + "={run} />", "Static elements with interaction handlers", ""})
  }
  rules["jsx-a11y/no-static-element-interactions"] = static

  redundant := rules["jsx-a11y/no-redundant-roles"]
  // The roles are those of HTML-AAM, which the page of the rule names as its
  // basis. The table of upstream takes a number input for a textbox and a meter
  // for a progressbar. HTML-AAM gives these inputs no role.
  for _, kind := range strings.Fields("color date datetime-local file month password time week") {
    redundant.accepted = append(redundant.accepted, `<input type="`+kind+`" role="textbox" />`)
  }
  for element, role := range map[string]string{
    "a href='/'": "link", "area href='/'": "link", "article": "article", "aside": "complementary",
    "button": "button", "datalist": "listbox", "details": "group", "dialog": "dialog", "h3": "heading",
    "hr": "separator", "img": "img", "input": "textbox", "input list='names'": "combobox",
    "input type='checkbox'": "checkbox", "input type='email'": "textbox", "input type='number'": "spinbutton",
    "input type='radio'": "radio", "input type='range'": "slider", "input type='search'": "searchbox",
    "input type='submit'": "button", "input type='image'": "button", "input type='reset'": "button",
    "input type='button'": "button", "tfoot": "rowgroup", "thead": "rowgroup", "li": "listitem", "main": "main", "meter": "meter", "img alt='Logo' src='logo.png'": "img",
    "img alt='Logo' src={logo}": "img", "form": "form", "menu": "list", "section aria-label='News'": "region",
    "ol": "list", "option": "option", "output": "status", "progress": "progressbar", "select": "combobox",
    "select multiple": "listbox", "select size='4'": "listbox", "table": "table", "tbody": "rowgroup",
    "td": "cell", "textarea": "textbox", "th": "columnheader", "th scope='row'": "rowheader", "tr": "row",
    "ul": "list",
  } {
    redundant.reported = append(redundant.reported, report{"<" + element + ` role="` + role + `" />`, "role is redundant", ""})
  }
  rules["jsx-a11y/no-redundant-roles"] = redundant

  const prefix = "declare const props: object; const Component = () => "
  for _, name := range AllRuleNames() {
    if _, listed := rules[name]; strings.HasPrefix(name, "jsx-a11y/") && !listed {
      t.Errorf("%s has no list", name)
    }
  }
  for name, rule := range rules {
    engine, err := newRuleSnapshotEngine(name, nil)
    if err != nil {
      t.Fatal(err)
    }
    run := func(element string) []*Finding {
      file := parseTSXFile(t, "/virtual/component.tsx", prefix+element+";")
      return engine.Run([]*shimast.SourceFile{file}, nil)
    }
    for _, element := range rule.accepted {
      for _, finding := range run(element) {
        t.Errorf("%s: %s: unexpected %q", name, element, finding.Message)
      }
    }
    for _, want := range rule.reported {
      findings := run(want.element)
      if len(findings) != 1 {
        t.Errorf("%s: %s: %d findings, want 1", name, want.element, len(findings))
        continue
      }
      finding := findings[0]
      at := finding.Pos - len(prefix) - strings.Index(want.element, want.at)
      if finding.engineFailure || finding.Rule != name || finding.Severity != SeverityError ||
        !strings.Contains(finding.Message, want.message) || at != 0 {
        t.Errorf("%s: %s: got %+v, %d characters off", name, want.element, finding, at)
      }
    }
    recordBehavioralWitness(t, name, behavioralWitnessEngine)
  }
}
