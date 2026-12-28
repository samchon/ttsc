package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRulesReportTheFormsTheirGuidesName verifies that eight rules read every form
// of a page, an element, an assertion and a pattern that their guides name.
//
// The rules once knew a page only as `page`, props only as JSX attributes, and an
// assertion anywhere in the chain. A second tab, `createElement` and an action
// after the assertion passed.
//
//  1. Run one rule on each authored text.
//  2. Compare the reported texts, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TSX and returns its findings.
// @evidence contracts/testing.md#independent-expectations The guides of eslint-plugin-playwright, eslint-plugin-cypress, eslint-plugin-react, eslint-plugin-react-hooks and eslint-plugin-security decide each authored row. The scopes of ECMAScript decide which `express` is the module.
// @evidence contracts/testing.md#distinguishing-cases Each reported form stands beside a locator, an object, a loop body or another receiver that must pass.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or an installed tool.
func TestRulesReportTheFormsTheirGuidesName(t *testing.T) {
  type ruleRow struct {
    rule, source string
    want         []string
  }
  rows := []ruleRow{
    {"playwright/no-page-pause", "page2.pause(); pageB.pause(); adminPage.pause(); this.adminPage.pause(); class A { #page; f() { this.#page.pause(); } } frame.pause(); popupFrame.pause(); site.page.pause(); getPage().pause(); site.openPage().pause();", []string{"page2.pause()", "pageB.pause()", "adminPage.pause()", "this.adminPage.pause()", "this.#page.pause()", "frame.pause()", "popupFrame.pause()", "site.page.pause()", "getPage().pause()", "site.openPage().pause()"}},
    {"playwright/no-page-pause", "pages.pause(); pageHeader.pause(); player.pause(); site.adminPage.pause(); homepage.pause(); pause(); page();", nil},
    {"playwright/prefer-locator", "const nextPage = page.getByText('a'); nextPage.click(); const lastPage = page.locator('b').nth(1); lastPage.click(); const loginPage = new LoginPage(page); loginPage.click(); const newPage = await context.newPage(); newPage.click('c');", []string{"newPage.click('c')"}},
    {"playwright/no-wait-for-timeout", "adminPage.waitForTimeout(1); admin.waitForTimeout(1);", []string{"adminPage.waitForTimeout(1)"}},
    {"playwright/no-wait-for-navigation", "adminPage.waitForNavigation(); admin.waitForNavigation();", []string{"adminPage.waitForNavigation()"}},
    {"playwright/no-wait-for-selector", "frame.waitForSelector('a'); admin.waitForSelector('a');", []string{"frame.waitForSelector('a')"}},
    {"playwright/no-eval", "frame.$eval('a', b); adminPage.$$eval('a', b); admin.$eval('a', b);", []string{"frame.$eval('a', b)", "adminPage.$$eval('a', b)"}},
    {"playwright/no-element-handle", "frame.$('a'); adminPage.$$('a'); admin.$('a');", []string{"frame.$('a')", "adminPage.$$('a')"}},

    {"cypress/assertion-before-screenshot", "cy.get('a').should('b').click().screenshot(); cy.get('a').and('b').screenshot();", []string{"cy.get('a').should('b').click().screenshot()"}},
    {"cypress/assertion-before-screenshot", "cy.get('a').should('b'); cy.get('c').screenshot();", []string{"cy.get('c').screenshot()"}},
    {"cypress/assertion-before-screenshot", "cy.get('a').should('b'); if (c) { cy.screenshot(); } else { { cy.screenshot('d'); } }", nil},
    {"cypress/assertion-before-screenshot", "cy.get('a').should('b'); try { cy.screenshot(); } catch { cy.screenshot('c'); }", []string{"cy.screenshot('c')"}},
    {"cypress/assertion-before-screenshot", "cy.get('a').should('b'); while (c) { cy.screenshot(); } it('d', () => { cy.screenshot('e'); });", []string{"cy.screenshot()", "cy.screenshot('e')"}},
    {"cypress/assertion-before-screenshot", "if (c) { cy.screenshot(); } cy.get('a'); if (c) { cy.screenshot('d'); }", []string{"cy.screenshot()", "cy.screenshot('d')"}},

    {"react/style-prop-object", "const a = 'b'; const c = { d: 1 }; <i style={a} />; <i style={c} />; <i style={1} />; <i style={true} />; <i style='' />; <i style={null} />; <i style={'e' as any} />;", []string{"style={a}", "style={1}", "style={true}", "style=''", "style={'e' as any}"}},
    {"react/style-prop-object", "const style = 'b'; React.createElement('i', { style: 'a' }); React.createElement('i', { style }); React.createElement('i', { style: { a: 1 } }); React.createElement('i', { style: d }); React.createElement('i'); other('i', { style: 'a' });", []string{"style: 'a'", "style"}},

    {"react/no-danger-with-children", "const html = { dangerouslySetInnerHTML: a }; const both = { ...html, children: b }; <i {...html}>c</i>; <i {...both} />; <i {...html} />; <i {...d}>c</i>; <i {...html} children='c' />;", []string{"{...html}", "{...both}", "{...html}"}},
    {"react/no-danger-with-children", "const html = { dangerouslySetInnerHTML: a }; React.createElement('i', html, b); React.createElement('i', { ...html, children: b }); React.createElement('i', html); React.createElement('i', {}, b); other('i', html, b);", []string{"React.createElement('i', html, b)", "React.createElement('i', { ...html, children: b })"}},
    {"react/no-danger-with-children", "const a = { ...b }, b = { ...a }; <i {...a}>c</i>;", nil},

    {"react/set-state-in-effect", "function C() { const [, setA] = useState(0); useLayoutEffect(() => { setA(1); }); React.useInsertionEffect(() => { setA(2); }); useCallback(() => { setA(3); }, []); }", []string{"setA(1)", "setA(2)"}},

    {"security/detect-no-csrf-before-method-override", "express.csrf(); express.methodOverride();", []string{"express.methodOverride()"}},
    {"security/detect-no-csrf-before-method-override", "import web from 'express'; web.csrf(); web.methodOverride();", []string{"web.methodOverride()"}},
    {"security/detect-no-csrf-before-method-override", "form.csrf(); express.methodOverride(); express.csrf(); other.methodOverride();", nil},
    {"security/detect-no-csrf-before-method-override", "const express = require('express'); express.csrf(); express.methodOverride();", []string{"express.methodOverride()"}},
    {"security/detect-no-csrf-before-method-override", "function setUp(express: Form) { express.csrf(); express.methodOverride(); }", nil},
    {"security/detect-no-csrf-before-method-override", "import express from './express'; express.csrf(); express.methodOverride();", nil},
  }
  for _, method := range []string{"check", "click", "dblclick", "dispatchEvent", "fill", "focus", "getAttribute", "hover", "innerHTML", "innerText", "inputValue", "isChecked", "isDisabled", "isEditable", "isEnabled", "isHidden", "isVisible", "press", "selectOption", "setChecked", "setInputFiles", "tap", "textContent", "uncheck"} {
    rows = append(rows, ruleRow{"playwright/prefer-locator", "frame." + method + "('a'); frame.locator('a')." + method + "();", []string{"frame." + method + "('a')"}})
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
