package linthost

import (
  "math"
  "slices"
  "strconv"
  "strings"
  "unicode"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "golang.org/x/text/language"
)

type jsxAttr struct {
  node    *shimast.Node
  value   string
  known   bool
  boolean bool
  // absent is true for `null`, `undefined` and an empty `{}`, which leave the
  // element as if the attribute were not written.
  absent bool
}

type jsxElementInfo struct {
  opening  *shimast.Node
  tag      string
  attrs    map[string]jsxAttr
  children *shimast.NodeList
  // spread is true when the opening element carries at least one
  // `{...props}` JsxSpreadAttribute. The spread's contents are unknown at
  // lint time, so rules that report on the *absence* of an attribute must
  // treat the element conservatively: the missing attribute could be
  // provided by the spread, and `@ttsc/lint` findings are build-breaking
  // compiler errors, so absence-predicated reports bail out instead of
  // guessing. Reports about explicitly present attributes still fire.
  spread bool
}

func jsxElementFromNode(node *shimast.Node) jsxElementInfo {
  info := jsxElementInfo{attrs: map[string]jsxAttr{}}
  if node == nil {
    return info
  }
  switch node.Kind {
  case shimast.KindJsxElement:
    el := node.AsJsxElement()
    if el == nil || el.OpeningElement == nil {
      return info
    }
    info.opening = el.OpeningElement.AsNode()
    info.tag = jsxTagName(el.OpeningElement.TagName())
    info.attrs, info.spread = jsxAttrs(el.OpeningElement.Attributes())
    info.children = el.Children
  case shimast.KindJsxSelfClosingElement:
    el := node.AsJsxSelfClosingElement()
    if el == nil {
      return info
    }
    info.opening = node
    info.tag = jsxTagName(el.TagName)
    info.attrs, info.spread = jsxAttrs(el.Attributes)
  case shimast.KindJsxOpeningElement:
    el := node.AsJsxOpeningElement()
    if el == nil {
      return info
    }
    info.opening = node
    info.tag = jsxTagName(el.TagName)
    info.attrs, info.spread = jsxAttrs(el.Attributes)
  }
  return info
}

func jsxTagName(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  if name := identifierText(node); name != "" {
    return name
  }
  return ""
}

// jsxAttrs collects the named attributes of a JSX attributes node. The
// second result reports whether the list also contains a
// JsxSpreadAttribute (`{...props}`); spread members carry an unknown prop
// set and cannot be cast with AsJsxAttribute (the interface conversion
// panics), so they are skipped here and surfaced through the flag.
func jsxAttrs(node *shimast.Node) (map[string]jsxAttr, bool) {
  out := map[string]jsxAttr{}
  spread := false
  if node == nil {
    return out, spread
  }
  attrs := node.AsJsxAttributes()
  if attrs == nil || attrs.Properties == nil {
    return out, spread
  }
  for _, prop := range attrs.Properties.Nodes {
    if prop == nil || prop.Kind != shimast.KindJsxAttribute {
      if prop != nil && prop.Kind == shimast.KindJsxSpreadAttribute {
        spread = true
      }
      continue
    }
    attr := prop.AsJsxAttribute()
    if attr == nil || attr.Name() == nil {
      continue
    }
    name := jsxAttrName(attr.Name())
    if name == "" {
      continue
    }
    out[name] = jsxAttr{
      node:    prop,
      value:   jsxAttrValue(attr.Initializer),
      known:   jsxAttrValueKnown(attr.Initializer),
      boolean: attr.Initializer == nil,
      absent:  jsxAttrValueIsAbsent(attr.Initializer),
    }
  }
  return out, spread
}

// jsxAttrValueIsAbsent reports whether the value leaves the attribute unset.
func jsxAttrValueIsAbsent(node *shimast.Node) bool {
  if node == nil || node.Kind != shimast.KindJsxExpression {
    return false
  }
  expression := unwrapReferenceExpression(node.AsJsxExpression().Expression)
  return expression == nil || expression.Kind == shimast.KindNullKeyword || readsUndefined(expression)
}

func jsxAttrName(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  if name := identifierText(node); name != "" {
    return name
  }
  if node.Kind == shimast.KindJsxNamespacedName {
    ns := node.AsJsxNamespacedName()
    if ns != nil {
      left := identifierText(ns.Namespace)
      right := identifierText(ns.Name())
      if left != "" && right != "" {
        return left + ":" + right
      }
    }
  }
  return ""
}

func jsxAttrValue(node *shimast.Node) string {
  if node == nil {
    return "true"
  }
  if text := stringLiteralText(node); text != "" || node.Kind == shimast.KindStringLiteral || node.Kind == shimast.KindNoSubstitutionTemplateLiteral {
    return text
  }
  if node.Kind == shimast.KindJsxExpression {
    expression := unwrapReferenceExpression(node.AsJsxExpression().Expression)
    if expression == nil {
      return ""
    }
    if text := stringLiteralText(expression); text != "" {
      return text
    }
    if value, ok := isLiteralBoolean(expression); ok {
      if value {
        return "true"
      }
      return "false"
    }
    text, _ := jsxNumberText(expression)
    return text
  }
  return ""
}

// jsxNumberText reads a number literal with its sign.
func jsxNumberText(expression *shimast.Node) (string, bool) {
  if expression.Kind == shimast.KindNumericLiteral {
    return numericLiteralText(expression), true
  }
  if expression.Kind != shimast.KindPrefixUnaryExpression {
    return "", false
  }
  unary := expression.AsPrefixUnaryExpression()
  operand := unwrapReferenceExpression(unary.Operand)
  if operand == nil || operand.Kind != shimast.KindNumericLiteral {
    return "", false
  }
  switch unary.Operator {
  case shimast.KindMinusToken:
    return "-" + numericLiteralText(operand), true
  case shimast.KindPlusToken:
    return numericLiteralText(operand), true
  }
  return "", false
}

func jsxAttrValueKnown(node *shimast.Node) bool {
  if node == nil {
    return true
  }
  switch node.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return true
  case shimast.KindJsxExpression:
    expression := unwrapReferenceExpression(node.AsJsxExpression().Expression)
    if expression == nil {
      return true
    }
    switch expression.Kind {
    case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral, shimast.KindTrueKeyword, shimast.KindFalseKeyword:
      return true
    }
    _, number := jsxNumberText(expression)
    return number
  }
  return false
}

// jsxAttrRenders reports whether the attribute can reach the rendered element.
// React leaves out `null` and `undefined`, and a boolean of any attribute but
// an ARIA one.
func jsxAttrRenders(attrs map[string]jsxAttr, name string) bool {
  attr, ok := attrs[name]
  if !ok || attr.absent {
    return false
  }
  aria := strings.HasPrefix(name, "aria-")
  if attr.boolean {
    return aria
  }
  initializer := attr.node.AsJsxAttribute().Initializer
  if initializer.Kind != shimast.KindJsxExpression {
    return true
  }
  _, boolean := isLiteralBoolean(unwrapReferenceExpression(initializer.AsJsxExpression().Expression))
  return aria || !boolean
}

// jsxAttrMayHoldText reports whether the attribute renders and is not known to
// be blank. A value the file does not show counts as text.
func jsxAttrMayHoldText(attrs map[string]jsxAttr, name string) bool {
  attr := attrs[name]
  return jsxAttrRenders(attrs, name) && (!attr.known || strings.TrimSpace(attr.value) != "")
}

// jsxIsDOMElement reports whether the tag names an element of the page. What a
// component renders is not known where it is used.
func jsxIsDOMElement(info jsxElementInfo) bool {
  return info.tag != "" && info.tag[0] >= 'a' && info.tag[0] <= 'z'
}

// jsxHasAttr reports whether one of the attributes is set to something.
func jsxHasAttr(attrs map[string]jsxAttr, names ...string) bool {
  for _, name := range names {
    if attr, ok := attrs[name]; ok && !attr.absent {
      return true
    }
  }
  return false
}

func jsxKnownAttr(attrs map[string]jsxAttr, name string) (jsxAttr, bool) {
  attr, ok := attrs[name]
  if !ok || !attr.known {
    return jsxAttr{}, false
  }
  return attr, true
}

func jsxBoolAttr(attrs map[string]jsxAttr, name string) (bool, bool) {
  attr, ok := jsxKnownAttr(attrs, name)
  if !ok {
    return false, false
  }
  if attr.boolean {
    return true, true
  }
  switch strings.ToLower(strings.TrimSpace(attr.value)) {
  case "true":
    return true, true
  case "false":
    return false, true
  }
  return false, false
}

func jsxNumericAttr(attrs map[string]jsxAttr, names ...string) (int, bool) {
  for _, name := range names {
    attr, ok := jsxKnownAttr(attrs, name)
    if !ok || strings.TrimSpace(attr.value) == "" {
      continue
    }
    value, err := strconv.Atoi(strings.TrimSpace(attr.value))
    if err == nil {
      return value, true
    }
  }
  return 0, false
}

// jsxHasAccessibleLabel reports whether an element can have a name: from an
// attribute, or from content.
func jsxHasAccessibleLabel(info jsxElementInfo) bool {
  return jsxHasLabelAttribute(info) ||
    jsxHasAttr(info.attrs, "children", "dangerouslySetInnerHTML") || jsxChildrenHaveAccessibleContent(info.children)
}

func jsxHasLabelAttribute(info jsxElementInfo) bool {
  for _, name := range []string{"aria-label", "aria-labelledby", "alt", "title"} {
    if jsxAttrMayHoldText(info.attrs, name) {
      return true
    }
  }
  return false
}

func jsxChildrenHaveAccessibleContent(children *shimast.NodeList) bool {
  if children == nil {
    return false
  }
  for _, child := range children.Nodes {
    if child == nil {
      continue
    }
    switch child.Kind {
    case shimast.KindJsxText:
      text := child.AsJsxText()
      if text != nil && !text.ContainsOnlyTriviaWhiteSpaces && strings.TrimSpace(text.Text) != "" {
        return true
      }
    case shimast.KindJsxExpression:
      if jsxExpressionMayRender(child) {
        return true
      }
    case shimast.KindJsxFragment:
      if jsxChildrenHaveAccessibleContent(child.AsJsxFragment().Children) {
        return true
      }
    case shimast.KindJsxElement, shimast.KindJsxSelfClosingElement:
      nested := jsxElementFromNode(child)
      if jsxIsKnownHidden(nested) {
        continue
      }
      if !jsxIsDOMElement(nested) || nested.spread || jsxHasAccessibleLabel(nested) {
        return true
      }
    }
  }
  return false
}

// jsxExpressionMayRender reports whether a `{…}` child can render something.
// React renders nothing for a comment, `null`, `undefined` and a boolean.
func jsxExpressionMayRender(container *shimast.Node) bool {
  expression := unwrapReferenceExpression(container.AsJsxExpression().Expression)
  if expression == nil {
    return false
  }
  switch expression.Kind {
  case shimast.KindNullKeyword, shimast.KindTrueKeyword, shimast.KindFalseKeyword:
    return false
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return strings.TrimSpace(stringLiteralText(expression)) != ""
  }
  return !readsUndefined(expression)
}

// jsxMayHaveDescendantControl reports whether the children hold a control a
// label can name, or render something the file does not show.
func jsxMayHaveDescendantControl(children *shimast.NodeList) bool {
  if children == nil {
    return false
  }
  for _, child := range children.Nodes {
    if child == nil {
      continue
    }
    switch child.Kind {
    case shimast.KindJsxExpression:
      expression := unwrapReferenceExpression(child.AsJsxExpression().Expression)
      if jsxExpressionMayRender(child) && stringLiteralText(expression) == "" && numericLiteralText(expression) == "" {
        return true
      }
    case shimast.KindJsxFragment:
      if jsxMayHaveDescendantControl(child.AsJsxFragment().Children) {
        return true
      }
    case shimast.KindJsxElement, shimast.KindJsxSelfClosingElement:
      info := jsxElementFromNode(child)
      switch {
      case !jsxIsDOMElement(info), jsxIsFormControl(info),
        info.tag == "meter", info.tag == "output", info.tag == "progress":
        return true
      }
      if jsxMayHaveDescendantControl(info.children) {
        return true
      }
    }
  }
  return false
}

// jsxMayHaveTrackCaption reports whether the children hold a caption track, or
// render something the file does not show.
func jsxMayHaveTrackCaption(children *shimast.NodeList) bool {
  if children == nil {
    return false
  }
  for _, child := range children.Nodes {
    if child == nil {
      continue
    }
    switch child.Kind {
    case shimast.KindJsxExpression:
      if jsxExpressionMayRender(child) {
        return true
      }
      continue
    case shimast.KindJsxFragment:
      if jsxMayHaveTrackCaption(child.AsJsxFragment().Children) {
        return true
      }
      continue
    case shimast.KindJsxElement, shimast.KindJsxSelfClosingElement:
    default:
      continue
    }
    info := jsxElementFromNode(child)
    if !jsxIsDOMElement(info) {
      return true
    }
    if info.tag != "track" {
      continue
    }
    // A track without a kind holds subtitles, which tell no sound and no speaker.
    kind := info.attrs["kind"]
    if info.spread || jsxAttrMayHoldText(info.attrs, "kind") && (!kind.known || strings.EqualFold(kind.value, "captions")) {
      return true
    }
  }
  return false
}

func jsxIsFormControl(info jsxElementInfo) bool {
  switch info.tag {
  case "button", "select", "textarea":
    return true
  case "input":
    if attr, ok := jsxKnownAttr(info.attrs, "type"); ok && strings.EqualFold(attr.value, "hidden") {
      return false
    }
    return true
  }
  return false
}

func jsxIsHidden(info jsxElementInfo) bool {
  if value, _ := jsxBoolAttr(info.attrs, "aria-hidden"); value {
    return true
  }
  hidden, known := jsxBoolAttr(info.attrs, "hidden")
  return hidden || !known && jsxHasAttr(info.attrs, "hidden")
}

// jsxIsKnownHidden reports whether an element is hidden for certain, so that
// its content names nothing.
func jsxIsKnownHidden(info jsxElementInfo) bool {
  aria, _ := jsxBoolAttr(info.attrs, "aria-hidden")
  hidden, _ := jsxBoolAttr(info.attrs, "hidden")
  return aria || hidden
}

func jsxHasKeyboardHandler(attrs map[string]jsxAttr) bool {
  return jsxHasAttr(attrs, "onKeyDown", "onKeyUp", "onKeyPress", "onkeydown", "onkeyup", "onkeypress")
}

func jsxHasMouseOrKeyboardInteraction(attrs map[string]jsxAttr) bool {
  return jsxHasAttr(
    attrs,
    "onClick", "onclick",
    "onMouseDown", "onmousedown",
    "onMouseUp", "onmouseup",
    "onKeyDown", "onkeydown",
    "onKeyUp", "onkeyup",
    "onKeyPress", "onkeypress",
  )
}

// jsxRole returns the role a browser gives the element: the first token that
// names one. The second result is false when the file does not show the value.
func jsxRole(attrs map[string]jsxAttr) (string, bool) {
  attr, ok := jsxKnownAttr(attrs, "role")
  if !ok {
    return "", false
  }
  return jsxFirstValidRole(attr.value), true
}

func jsxFirstValidRole(value string) string {
  for _, token := range strings.Fields(strings.ToLower(value)) {
    if jsxA11yRoles[token] || jsxModuleRoles[token] {
      return token
    }
  }
  return ""
}

// jsxNamesSVG reports whether the text written in the value of an attribute
// names an SVG file. A template or a concatenation shows the extension even when
// the folder comes from elsewhere.
func jsxNamesSVG(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindJsxExpression:
    return jsxNamesSVG(unwrapReferenceExpression(node.AsJsxExpression().Expression))
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return strings.Contains(stringLiteralText(node), ".svg")
  case shimast.KindTemplateExpression:
    template := node.AsTemplateExpression()
    if strings.Contains(template.Head.Text(), ".svg") {
      return true
    }
    for _, span := range template.TemplateSpans.Nodes {
      if strings.Contains(span.AsTemplateSpan().Literal.Text(), ".svg") {
        return true
      }
    }
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    return binary.OperatorToken.Kind == shimast.KindPlusToken &&
      (jsxNamesSVG(unwrapReferenceExpression(binary.Left)) || jsxNamesSVG(unwrapReferenceExpression(binary.Right)))
  }
  return false
}

// jsxImplicitRole returns the role that HTML-AAM gives the element, or "" when
// it gives none, the file does not show the type of an input or this table does
// not hold the element.
func jsxImplicitRole(info jsxElementInfo) string {
  switch info.tag {
  case "a", "area":
    if jsxHasAttr(info.attrs, "href") {
      return "link"
    }
  case "article", "button", "dialog", "form", "main", "meter", "option", "table":
    return info.tag
  case "section":
    // A section without a name is no landmark.
    if jsxHasLabelAttribute(info) {
      return "region"
    }
  case "img":
    // An empty alt takes the image out of the accessibility tree. VoiceOver
    // needs the role on an SVG file.
    alt, hasAlt := jsxKnownAttr(info.attrs, "alt")
    if hasAlt && !alt.absent && alt.value == "" {
      return ""
    }
    if src := info.attrs["src"]; src.node != nil && jsxNamesSVG(src.node.AsJsxAttribute().Initializer) {
      return ""
    }
    return "img"
  case "aside":
    return "complementary"
  case "datalist":
    return "listbox"
  case "details":
    return "group"
  case "hr":
    return "separator"
  case "output":
    return "status"
  case "progress":
    return "progressbar"
  case "tbody", "tfoot", "thead":
    return "rowgroup"
  case "input":
    if attr, ok := jsxKnownAttr(info.attrs, "type"); ok {
      switch strings.ToLower(strings.TrimSpace(attr.value)) {
      case "button", "image", "submit", "reset":
        return "button"
      case "checkbox":
        return "checkbox"
      case "number":
        return "spinbutton"
      case "radio":
        return "radio"
      case "range":
        return "slider"
      case "search":
        return "searchbox"
      case "color", "date", "datetime-local", "file", "hidden", "month", "password", "time", "week":
        return ""
      }
    } else if jsxHasAttr(info.attrs, "type") {
      return ""
    }
    if jsxHasAttr(info.attrs, "list") {
      return "combobox"
    }
    return "textbox"
  case "select":
    if size, _ := jsxNumericAttr(info.attrs, "size"); size > 1 || jsxHasAttr(info.attrs, "multiple") {
      return "listbox"
    }
    return "combobox"
  case "textarea":
    return "textbox"
  case "nav":
    return "navigation"
  case "menu", "ul", "ol":
    return "list"
  case "li":
    return "listitem"
  case "tr":
    return "row"
  case "td":
    return "cell"
  case "th":
    if scope, _ := jsxKnownAttr(info.attrs, "scope"); scope.value == "row" || scope.value == "rowgroup" {
      return "rowheader"
    }
    return "columnheader"
  case "h1", "h2", "h3", "h4", "h5", "h6":
    return "heading"
  }
  return ""
}

func jsxIsInteractive(info jsxElementInfo) bool {
  if role, ok := jsxRole(info.attrs); ok && jsxInteractiveRoles[role] {
    return true
  }
  switch info.tag {
  case "a", "area":
    return jsxHasAttr(info.attrs, "href")
  case "button", "input", "select", "textarea":
    return jsxIsFormControl(info)
  }
  return false
}

// jsxMayBeInteractive reports whether the page can already operate an element:
// it is interactive, its role takes the focus for the items inside, the browser
// gives it controls, or the file does not show its role.
func jsxMayBeInteractive(info jsxElementInfo) bool {
  if jsxIsInteractive(info) {
    return true
  }
  switch info.tag {
  case "audio", "details", "embed", "iframe", "object", "option", "summary", "video":
    return true
  }
  role, known := jsxRole(info.attrs)
  return known && jsxFocusHostRoles[role] || !known && jsxHasAttr(info.attrs, "role")
}

// jsxIsPresentational reports whether the role takes the element out of the
// accessibility tree.
func jsxIsPresentational(info jsxElementInfo) bool {
  role, _ := jsxRole(info.attrs)
  return role == "none" || role == "presentation"
}

// jsxIsKnownFocusable reports whether the element is in the tab order for
// certain. A computed `disabled` or `tabIndex`, or a spread, can take it out.
func jsxIsKnownFocusable(info jsxElementInfo) bool {
  if disabled, known := jsxBoolAttr(info.attrs, "disabled"); disabled || !known && jsxHasAttr(info.attrs, "disabled") {
    return false
  }
  if value, ok := jsxNumericAttr(info.attrs, "tabIndex", "tabindex"); ok {
    return value >= 0
  }
  return !info.spread && !jsxHasAttr(info.attrs, "tabIndex", "tabindex") && jsxTakesFocus(info)
}

// jsxTakesFocus reports whether the tag takes the focus without a tabIndex.
func jsxTakesFocus(info jsxElementInfo) bool {
  switch info.tag {
  case "button", "input", "select", "textarea":
    return jsxIsFormControl(info)
  case "a", "area":
    return jsxHasAttr(info.attrs, "href")
  }
  return false
}

func jsxIsNonInteractiveElement(tag string) bool {
  switch tag {
  case "article", "aside", "footer", "header", "li", "main", "nav", "ol", "p", "section", "ul",
    "h1", "h2", "h3", "h4", "h5", "h6":
    return true
  }
  return false
}

var jsxA11yRoles = map[string]bool{
  "alert": true, "alertdialog": true, "application": true, "article": true, "banner": true,
  "button": true, "cell": true, "checkbox": true, "columnheader": true, "combobox": true,
  "complementary": true, "contentinfo": true, "definition": true, "dialog": true, "directory": true,
  "document": true, "feed": true, "figure": true, "form": true, "grid": true, "gridcell": true,
  "group": true, "heading": true, "img": true, "link": true, "list": true, "listbox": true,
  "listitem": true, "log": true, "main": true, "marquee": true, "math": true, "menu": true,
  "menubar": true, "menuitem": true, "menuitemcheckbox": true, "menuitemradio": true,
  "meter": true, "navigation": true, "none": true, "note": true, "option": true, "presentation": true,
  "progressbar": true, "radio": true, "radiogroup": true, "region": true, "row": true,
  "rowgroup": true, "rowheader": true, "scrollbar": true, "search": true, "searchbox": true,
  "separator": true, "slider": true, "spinbutton": true, "status": true, "switch": true,
  "tab": true, "table": true, "tablist": true, "tabpanel": true, "term": true, "textbox": true,
  "timer": true, "toolbar": true, "tooltip": true, "tree": true, "treegrid": true, "treeitem": true,
  "blockquote": true, "caption": true, "code": true, "comment": true, "deletion": true, "emphasis": true,
  "generic": true, "insertion": true, "mark": true, "paragraph": true, "strong": true, "subscript": true,
  "suggestion": true, "superscript": true, "time": true,
}

// jsxModuleRoles holds the roles of the digital publishing and graphics
// modules, whose properties the family does not check.
var jsxModuleRoles = map[string]bool{
  "doc-abstract": true, "doc-acknowledgments": true, "doc-afterword": true, "doc-appendix": true,
  "doc-backlink": true, "doc-biblioentry": true, "doc-bibliography": true, "doc-biblioref": true,
  "doc-chapter": true, "doc-colophon": true, "doc-conclusion": true, "doc-cover": true, "doc-credit": true,
  "doc-credits": true, "doc-dedication": true, "doc-endnote": true, "doc-endnotes": true,
  "doc-epigraph": true, "doc-epilogue": true, "doc-errata": true, "doc-example": true,
  "doc-footnote": true, "doc-foreword": true, "doc-glossary": true, "doc-glossref": true,
  "doc-index": true, "doc-introduction": true, "doc-noteref": true, "doc-notice": true,
  "doc-pagebreak": true, "doc-pagefooter": true, "doc-pageheader": true, "doc-pagelist": true,
  "doc-part": true, "doc-preface": true, "doc-prologue": true, "doc-pullquote": true, "doc-qna": true,
  "doc-subtitle": true, "doc-tip": true, "doc-toc": true, "graphics-document": true,
  "graphics-object": true, "graphics-symbol": true,
}

// jsxFocusHostRoles holds the roles that take the focus without being a control
// of their own.
var jsxFocusHostRoles = map[string]bool{
  "application": true, "grid": true, "menu": true, "menubar": true, "radiogroup": true, "separator": true,
  "tablist": true, "tabpanel": true, "toolbar": true, "tree": true, "treegrid": true,
}

// jsxListRoles holds the interactive roles a list and its items take in the
// patterns of WAI-ARIA.
var jsxListRoles = map[string]map[string]bool{
  "ol": {"listbox": true},
  "ul": {"listbox": true},
  "li": {
    "menuitem": true, "menuitemcheckbox": true, "menuitemradio": true, "option": true, "tab": true, "treeitem": true,
  },
}

var jsxInteractiveRoles = map[string]bool{
  "button": true, "checkbox": true, "combobox": true, "gridcell": true, "link": true,
  "listbox": true, "menuitem": true, "menuitemcheckbox": true, "menuitemradio": true,
  "option": true, "radio": true, "scrollbar": true, "searchbox": true, "slider": true,
  "spinbutton": true, "switch": true, "tab": true, "textbox": true, "treeitem": true,
}

var jsxNonInteractiveRoles = map[string]bool{
  "article": true, "complementary": true, "contentinfo": true, "definition": true,
  "document": true, "feed": true, "figure": true, "group": true, "heading": true,
  "img": true, "list": true, "listitem": true, "main": true, "navigation": true,
  "none": true, "note": true, "presentation": true, "region": true, "row": true,
  "rowgroup": true, "separator": true, "table": true, "term": true, "toolbar": true,
}

var jsxAriaProps = map[string]bool{
  "aria-activedescendant": true, "aria-atomic": true, "aria-autocomplete": true, "aria-braillelabel": true,
  "aria-brailleroledescription": true, "aria-busy": true, "aria-checked": true, "aria-colcount": true,
  "aria-colindex": true, "aria-colindextext": true, "aria-colspan": true, "aria-controls": true,
  "aria-current": true, "aria-describedby": true, "aria-description": true, "aria-details": true,
  "aria-disabled": true, "aria-dropeffect": true, "aria-errormessage": true, "aria-expanded": true,
  "aria-flowto": true, "aria-grabbed": true, "aria-haspopup": true, "aria-hidden": true,
  "aria-invalid": true, "aria-keyshortcuts": true, "aria-label": true, "aria-labelledby": true,
  "aria-level": true, "aria-live": true, "aria-modal": true, "aria-multiline": true,
  "aria-multiselectable": true, "aria-orientation": true, "aria-owns": true, "aria-placeholder": true,
  "aria-posinset": true, "aria-pressed": true, "aria-readonly": true, "aria-relevant": true,
  "aria-required": true, "aria-roledescription": true, "aria-rowcount": true, "aria-rowindex": true,
  "aria-rowindextext": true, "aria-rowspan": true, "aria-selected": true, "aria-setsize": true,
  "aria-sort": true, "aria-valuemax": true, "aria-valuemin": true, "aria-valuenow": true,
  "aria-valuetext": true,
}

var jsxGlobalAriaProps = map[string]bool{
  "aria-atomic": true, "aria-braillelabel": true, "aria-brailleroledescription": true, "aria-busy": true, "aria-controls": true, "aria-current": true,
  "aria-describedby": true, "aria-description": true, "aria-details": true, "aria-disabled": true,
  "aria-dropeffect": true, "aria-errormessage": true, "aria-flowto": true, "aria-grabbed": true,
  "aria-haspopup": true, "aria-hidden": true, "aria-invalid": true, "aria-keyshortcuts": true,
  "aria-label": true, "aria-labelledby": true, "aria-live": true, "aria-owns": true,
  "aria-relevant": true, "aria-roledescription": true,
}

var jsxRoleRequiredProps = map[string][]string{
  "checkbox":         {"aria-checked"},
  "combobox":         {"aria-controls", "aria-expanded"},
  "heading":          {"aria-level"},
  "menuitemcheckbox": {"aria-checked"},
  "menuitemradio":    {"aria-checked"},
  "option":           {"aria-selected"},
  "radio":            {"aria-checked"},
  "scrollbar":        {"aria-controls", "aria-valuenow"},
  "slider":           {"aria-valuenow"},
  "spinbutton":       {"aria-valuenow"},
  "switch":           {"aria-checked"},
}

// jsxRoleSupportedProps lists, without the `aria-` prefix, the properties WAI-ARIA
// 1.2 gives a role beside the global ones. A role that is not listed has none.
var jsxRoleSupportedProps = map[string]string{
  "alertdialog":      "modal",
  "application":      "activedescendant expanded",
  "article":          "posinset setsize",
  "button":           "expanded pressed",
  "cell":             "colindex colindextext colspan rowindex rowindextext rowspan",
  "checkbox":         "checked expanded readonly required",
  "columnheader":     "colindex colindextext colspan expanded readonly required rowindex rowindextext rowspan selected sort",
  "combobox":         "activedescendant autocomplete expanded readonly required",
  "comment":          "level posinset setsize",
  "dialog":           "modal",
  "grid":             "activedescendant colcount multiselectable readonly rowcount",
  "gridcell":         "colindex colindextext colspan expanded readonly required rowindex rowindextext rowspan selected",
  "group":            "activedescendant",
  "heading":          "level",
  "link":             "expanded",
  "listbox":          "activedescendant expanded multiselectable orientation readonly required",
  "listitem":         "level posinset setsize",
  "menu":             "activedescendant orientation",
  "menubar":          "activedescendant orientation",
  "menuitem":         "expanded posinset setsize",
  "menuitemcheckbox": "checked expanded posinset setsize",
  "menuitemradio":    "checked expanded posinset setsize",
  "meter":            "valuemax valuemin valuenow valuetext",
  "option":           "checked posinset selected setsize",
  "progressbar":      "valuemax valuemin valuenow valuetext",
  "radio":            "checked posinset setsize",
  "radiogroup":       "activedescendant orientation readonly required",
  "row":              "activedescendant colindex expanded level posinset rowindex rowindextext selected setsize",
  "rowheader":        "colindex colindextext colspan expanded readonly required rowindex rowindextext rowspan selected sort",
  "scrollbar":        "orientation valuemax valuemin valuenow valuetext",
  "searchbox":        "activedescendant autocomplete multiline placeholder readonly required",
  "separator":        "orientation valuemax valuemin valuenow valuetext",
  "slider":           "orientation readonly valuemax valuemin valuenow valuetext",
  "spinbutton":       "activedescendant readonly required valuemax valuemin valuenow valuetext",
  "switch":           "checked expanded readonly required",
  "tab":              "expanded posinset selected setsize",
  "table":            "colcount rowcount",
  "tablist":          "activedescendant multiselectable orientation",
  "textbox":          "activedescendant autocomplete multiline placeholder readonly required",
  "toolbar":          "activedescendant orientation",
  "tree":             "activedescendant multiselectable orientation required",
  "treegrid":         "activedescendant colcount multiselectable orientation readonly required rowcount",
  "treeitem":         "checked expanded level posinset selected setsize",
}

func jsxRoleSupportsProp(role, prop string) bool {
  return jsxGlobalAriaProps[prop] || slices.Contains(strings.Fields(jsxRoleSupportedProps[role]), strings.TrimPrefix(prop, "aria-"))
}

// jsxHasNativeState reports whether the element holds the state an ARIA
// property would tell.
func jsxHasNativeState(info jsxElementInfo, property string) bool {
  switch jsxImplicitRole(info) {
  case "checkbox", "radio":
    return property == "aria-checked"
  case "combobox":
    return property == "aria-controls" || property == "aria-expanded"
  case "heading":
    return property == "aria-level"
  case "option":
    return property == "aria-selected"
  case "slider", "spinbutton":
    return property == "aria-valuenow"
  }
  return false
}

var jsxRolePreferredTag = map[string]string{
  "button": "button", "checkbox": "input", "heading": "h1-h6", "img": "img", "link": "a",
  "list": "ul or ol", "listitem": "li", "main": "main", "navigation": "nav", "radio": "input",
  "table": "table", "textbox": "input or textarea",
}

var jsxAutocompleteTokens = map[string]bool{
  "on": true, "off": true, "name": true, "honorific-prefix": true, "given-name": true,
  "additional-name": true, "family-name": true, "honorific-suffix": true, "nickname": true,
  "email": true, "username": true, "new-password": true, "current-password": true,
  "one-time-code": true, "organization-title": true, "organization": true,
  "street-address": true, "address-line1": true, "address-line2": true, "address-line3": true,
  "address-level1": true, "address-level2": true, "address-level3": true, "address-level4": true,
  "country": true, "country-name": true, "postal-code": true, "cc-name": true,
  "cc-given-name": true, "cc-additional-name": true, "cc-family-name": true, "cc-number": true,
  "cc-exp": true, "cc-exp-month": true, "cc-exp-year": true, "cc-csc": true, "cc-type": true,
  "transaction-currency": true, "transaction-amount": true, "language": true, "bday": true,
  "bday-day": true, "bday-month": true, "bday-year": true, "sex": true, "tel": true,
  "tel-country-code": true, "tel-national": true, "tel-area-code": true, "tel-local": true,
  "tel-local-prefix": true, "tel-local-suffix": true, "tel-extension": true,
  "impp": true, "url": true, "photo": true,
}

var jsxAutocompleteContactQualifiers = map[string]bool{
  "home": true, "work": true, "mobile": true, "fax": true, "pager": true,
}

var jsxAutocompleteContactPurposes = map[string]bool{
  "email": true, "impp": true, "tel": true, "tel-country-code": true,
  "tel-national": true, "tel-area-code": true, "tel-local": true,
  "tel-local-prefix": true, "tel-local-suffix": true, "tel-extension": true,
}

var jsxHTMLInputTypes = map[string]bool{
  "button": true, "checkbox": true, "color": true, "date": true, "datetime-local": true,
  "email": true, "file": true, "hidden": true, "image": true, "month": true,
  "number": true, "password": true, "radio": true, "range": true, "reset": true,
  "search": true, "submit": true, "tel": true, "text": true, "time": true,
  "url": true, "week": true,
}

type jsxA11yAltText struct{}

func (jsxA11yAltText) Name() string { return "jsx-a11y/alt-text" }
func (jsxA11yAltText) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yAltText) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  // Every report below is about a missing alt/label, which a spread may
  // provide.
  if info.spread {
    return
  }
  // An empty alt marks a decoration, so only a missing one is reported.
  described := jsxAttrRenders(info.attrs, "alt") ||
    jsxAttrMayHoldText(info.attrs, "aria-label") ||
    jsxAttrMayHoldText(info.attrs, "aria-labelledby")
  switch info.tag {
  case "img", "area":
    if !described {
      ctx.Report(info.opening, "Image-like elements must have alt text.")
    }
  case "input":
    attr, ok := jsxKnownAttr(info.attrs, "type")
    if ok && strings.EqualFold(attr.value, "image") && !described {
      ctx.Report(info.opening, "Image input elements must have alt text.")
    }
  case "object":
    if !jsxHasAccessibleLabel(info) {
      ctx.Report(info.opening, "Object elements must have accessible text.")
    }
  }
}

type jsxA11yAnchorHasContent struct{}

func (jsxA11yAnchorHasContent) Name() string { return "jsx-a11y/anchor-has-content" }
func (jsxA11yAnchorHasContent) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yAnchorHasContent) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if info.tag == "a" && !info.spread && !jsxHasAccessibleLabel(info) {
    ctx.Report(info.opening, "Anchors must have accessible content.")
  }
}

type jsxA11yAnchorIsValid struct{}

func (jsxA11yAnchorIsValid) Name() string { return "jsx-a11y/anchor-is-valid" }
func (jsxA11yAnchorIsValid) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yAnchorIsValid) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if info.tag != "a" {
    return
  }
  if !jsxAttrRenders(info.attrs, "href") {
    // The href may be provided through a spread; only its outright absence is
    // reportable.
    if !info.spread {
      ctx.Report(info.opening, "Anchor elements must have a valid href.")
    }
    return
  }
  href, ok := jsxKnownAttr(info.attrs, "href")
  if !ok {
    return
  }
  value := strings.TrimSpace(strings.ToLower(href.value))
  if value == "" || value == "#" || strings.HasPrefix(value, "javascript:") {
    ctx.Report(href.node, "Anchor href must be a valid navigation target.")
  }
}

type jsxA11yAriaActivedescendantHasTabindex struct{}

func (jsxA11yAriaActivedescendantHasTabindex) Name() string {
  return "jsx-a11y/aria-activedescendant-has-tabindex"
}
func (jsxA11yAriaActivedescendantHasTabindex) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yAriaActivedescendantHasTabindex) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if jsxHasAttr(info.attrs, "aria-activedescendant") && jsxIsDOMElement(info) && !info.spread &&
    !jsxHasAttr(info.attrs, "tabIndex", "tabindex") && !jsxTakesFocus(info) {
    ctx.Report(info.opening, "Elements with aria-activedescendant must define tabIndex.")
  }
}

type jsxA11yAriaProps struct{}

func (jsxA11yAriaProps) Name() string           { return "jsx-a11y/aria-props" }
func (jsxA11yAriaProps) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindJsxAttribute} }
func (jsxA11yAriaProps) Check(ctx *Context, node *shimast.Node) {
  attr := node.AsJsxAttribute()
  if attr == nil || attr.Name() == nil {
    return
  }
  name := strings.ToLower(jsxAttrName(attr.Name()))
  if strings.HasPrefix(name, "aria-") && !jsxAriaProps[name] {
    ctx.Report(node, "Unknown ARIA property "+name+".")
  }
}

type jsxA11yAriaProptypes struct{}

func (jsxA11yAriaProptypes) Name() string           { return "jsx-a11y/aria-proptypes" }
func (jsxA11yAriaProptypes) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindJsxAttribute} }
func (jsxA11yAriaProptypes) Check(ctx *Context, node *shimast.Node) {
  attr := node.AsJsxAttribute()
  if attr == nil || attr.Name() == nil {
    return
  }
  name := strings.ToLower(jsxAttrName(attr.Name()))
  value := strings.ToLower(strings.TrimSpace(jsxAttrValue(attr.Initializer)))
  if !jsxAttrValueKnown(attr.Initializer) || value == "" {
    return
  }
  switch name {
  case "aria-atomic", "aria-busy", "aria-hidden", "aria-disabled", "aria-expanded", "aria-modal", "aria-multiline", "aria-multiselectable", "aria-readonly", "aria-required", "aria-selected":
    if value != "true" && value != "false" {
      ctx.Report(node, name+" must be true or false.")
    }
  case "aria-checked", "aria-pressed":
    if value != "true" && value != "false" && value != "mixed" {
      ctx.Report(node, name+" must be true, false, or mixed.")
    }
  case "aria-valuemax", "aria-valuemin", "aria-valuenow":
    if number, err := strconv.ParseFloat(value, 64); err != nil || math.IsNaN(number) || math.IsInf(number, 0) {
      ctx.Report(node, name+" must be numeric.")
    }
  case "aria-level", "aria-posinset", "aria-setsize", "aria-colcount", "aria-colindex", "aria-colspan", "aria-rowcount", "aria-rowindex", "aria-rowspan":
    if _, err := strconv.Atoi(value); err != nil {
      ctx.Report(node, name+" must be numeric.")
    }
  case "aria-dropeffect", "aria-relevant":
    // These take a list of tokens.
    if slices.ContainsFunc(strings.Fields(value), func(token string) bool { return !slices.Contains(jsxAriaTokens[name], token) }) {
      ctx.Report(node, name+" must be of "+strings.Join(jsxAriaTokens[name], ", ")+".")
    }
  default:
    if tokens := jsxAriaTokens[name]; tokens != nil && !slices.Contains(tokens, value) {
      ctx.Report(node, name+" must be one of "+strings.Join(tokens, ", ")+".")
    }
  }
}

// jsxAriaTokens lists the tokens WAI-ARIA 1.2 gives a property.
var jsxAriaTokens = map[string][]string{
  "aria-autocomplete": {"inline", "list", "both", "none"},
  "aria-current":      {"page", "step", "location", "date", "time", "true", "false"},
  "aria-dropeffect":   {"copy", "execute", "link", "move", "none", "popup"},
  "aria-haspopup":     {"false", "true", "menu", "listbox", "tree", "grid", "dialog"},
  "aria-invalid":      {"grammar", "false", "spelling", "true"},
  "aria-live":         {"assertive", "off", "polite"},
  "aria-orientation":  {"horizontal", "undefined", "vertical"},
  "aria-relevant":     {"additions", "all", "removals", "text"},
  "aria-sort":         {"ascending", "descending", "none", "other"},
}

type jsxA11yAriaRole struct{}

func (jsxA11yAriaRole) Name() string           { return "jsx-a11y/aria-role" }
func (jsxA11yAriaRole) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindJsxAttribute} }
func (jsxA11yAriaRole) Check(ctx *Context, node *shimast.Node) {
  attr := node.AsJsxAttribute()
  if attr == nil || attr.Name() == nil || jsxAttrName(attr.Name()) != "role" || !jsxAttrValueKnown(attr.Initializer) {
    return
  }
  // The `role` of a component can be any prop of its own.
  if !jsxIsDOMElement(jsxElementFromNode(node.Parent.Parent)) {
    return
  }
  value := jsxAttrValue(attr.Initializer)
  switch {
  case strings.TrimSpace(value) == "":
    ctx.Report(node, "Role must not be empty.")
  case jsxFirstValidRole(value) == "":
    ctx.Report(node, "Role must be a valid ARIA role.")
  }
}

type jsxA11yAriaUnsupportedElements struct{}

func (jsxA11yAriaUnsupportedElements) Name() string { return "jsx-a11y/aria-unsupported-elements" }
func (jsxA11yAriaUnsupportedElements) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yAriaUnsupportedElements) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  switch info.tag {
  case "base", "col", "colgroup", "head", "html", "link", "meta", "noscript", "param", "picture", "script", "source", "style", "title", "track":
    if jsxHasAttr(info.attrs, "role") {
      ctx.Report(info.opening, "This element does not support ARIA roles.")
      return
    }
    for name, attr := range info.attrs {
      if !attr.absent && strings.HasPrefix(strings.ToLower(name), "aria-") {
        ctx.Report(info.opening, "This element does not support ARIA attributes.")
        return
      }
    }
  }
}

type jsxA11yAutocompleteValid struct{}

func (jsxA11yAutocompleteValid) Name() string { return "jsx-a11y/autocomplete-valid" }
func (jsxA11yAutocompleteValid) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yAutocompleteValid) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if info.tag != "input" {
    return
  }
  attr, ok := info.attrs["autoComplete"]
  if !ok {
    attr, ok = info.attrs["autocomplete"]
  }
  if !ok {
    return
  }
  value, ok := jsxStringLiteralAttrValue(attr)
  if !ok || strings.TrimSpace(value) == "" {
    return
  }
  purpose, valid := jsxAutocompletePurpose(value)
  if !valid {
    ctx.Report(attr.node, "autocomplete contains an invalid token sequence.")
    return
  }
  if !jsxAutocompletePurposeAllowsInputType(purpose, jsxAutocompleteInputType(info)) {
    ctx.Report(attr.node, "autocomplete token is not valid for this input type.")
  }
}

func jsxStringLiteralAttrValue(attr jsxAttr) (string, bool) {
  if attr.node == nil || attr.boolean {
    return "", false
  }
  jsx := attr.node.AsJsxAttribute()
  if jsx == nil || jsx.Initializer == nil {
    return "", false
  }
  switch jsx.Initializer.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return stringLiteralText(jsx.Initializer), true
  case shimast.KindJsxExpression:
    expression := jsx.Initializer.AsJsxExpression()
    if expression != nil && expression.Expression != nil && (expression.Expression.Kind == shimast.KindStringLiteral || expression.Expression.Kind == shimast.KindNoSubstitutionTemplateLiteral) {
      return stringLiteralText(expression.Expression), true
    }
  }
  return "", false
}

func jsxAutocompletePurpose(value string) (string, bool) {
  tokens := strings.Fields(strings.ToLower(value))
  if len(tokens) == 1 && (tokens[0] == "on" || tokens[0] == "off") {
    return tokens[0], true
  }
  index := 0
  if index < len(tokens) && strings.HasPrefix(tokens[index], "section-") {
    // Match jsx-a11y's axe-core validator, which requires a section-name
    // suffix. This is stricter than HTML's section-prefix wording.
    if len(tokens[index]) == len("section-") {
      return "", false
    }
    index++
  }
  if index < len(tokens) && (tokens[index] == "shipping" || tokens[index] == "billing") {
    index++
  }
  qualifier := ""
  if index < len(tokens) && jsxAutocompleteContactQualifiers[tokens[index]] {
    qualifier = tokens[index]
    index++
  }
  if index >= len(tokens) {
    return "", false
  }
  purpose := tokens[index]
  index++
  if index < len(tokens) {
    if index != len(tokens)-1 || tokens[index] != "webauthn" {
      return "", false
    }
    index++
  }
  if purpose == "on" || purpose == "off" || !jsxAutocompleteTokens[purpose] {
    return "", false
  }
  if qualifier != "" && !jsxAutocompleteContactPurposes[purpose] {
    return "", false
  }
  return purpose, index == len(tokens)
}

func jsxAutocompleteInputType(info jsxElementInfo) string {
  attr, ok := jsxKnownAttr(info.attrs, "type")
  if !ok {
    return "text"
  }
  inputType := strings.ToLower(strings.TrimSpace(attr.value))
  if !jsxHTMLInputTypes[inputType] {
    return "text"
  }
  return inputType
}

func jsxAutocompletePurposeAllowsInputType(purpose string, inputType string) bool {
  if purpose == "" || purpose == "on" || purpose == "off" || inputType == "text" {
    return true
  }
  switch purpose {
  case "email", "username":
    return inputType == "email" || inputType == "search"
  case "url", "photo", "impp":
    return inputType == "url" || inputType == "search"
  case "tel", "tel-country-code", "tel-national", "tel-area-code", "tel-local", "tel-local-prefix", "tel-local-suffix", "tel-extension":
    return inputType == "tel" || inputType == "search"
  case "new-password", "current-password":
    return inputType == "password" || inputType == "search"
  case "bday":
    return inputType == "date" || inputType == "search"
  case "cc-exp":
    return inputType == "month" || inputType == "tel" || inputType == "search"
  case "cc-number", "cc-exp-month", "cc-exp-year", "cc-csc", "transaction-amount", "bday-day", "bday-month", "bday-year":
    return inputType == "number" || inputType == "tel" || inputType == "search"
  default:
    return false
  }
}

type jsxA11yClickEventsHaveKeyEvents struct{}

func (jsxA11yClickEventsHaveKeyEvents) Name() string { return "jsx-a11y/click-events-have-key-events" }
func (jsxA11yClickEventsHaveKeyEvents) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yClickEventsHaveKeyEvents) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  // A spread may provide the keyboard handler (or a role/hidden state).
  if info.spread || !jsxIsDOMElement(info) || !jsxHasAttr(info.attrs, "onClick", "onclick") || jsxIsHidden(info) ||
    jsxMayBeInteractive(info) || jsxIsPresentational(info) || jsxHasKeyboardHandler(info.attrs) {
    return
  }
  ctx.Report(info.opening, "Clickable non-interactive elements must also handle keyboard events.")
}

type jsxA11yControlHasAssociatedLabel struct{}

func (jsxA11yControlHasAssociatedLabel) Name() string { return "jsx-a11y/control-has-associated-label" }
func (jsxA11yControlHasAssociatedLabel) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yControlHasAssociatedLabel) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  named := jsxHasLabelAttribute(info)
  // The content of a select or a textarea is its value, not its name.
  if info.tag != "select" && info.tag != "textarea" {
    named = jsxHasAccessibleLabel(info)
  }
  if jsxIsDOMElement(info) && jsxIsInteractive(info) && !info.spread && !named && !jsxMayHaveLabelElement(info, node) {
    ctx.Report(info.opening, "Interactive controls must have an accessible label.")
  }
}

// jsxMayHaveLabelElement reports whether something other than its attributes
// and content can name a field: a label around it, a label that points to its
// id, or the text the browser gives the button.
func jsxMayHaveLabelElement(info jsxElementInfo, node *shimast.Node) bool {
  switch info.tag {
  case "input":
    attr, _ := jsxKnownAttr(info.attrs, "type")
    switch strings.ToLower(strings.TrimSpace(attr.value)) {
    case "submit", "reset":
      return true
    case "button":
      return jsxAttrMayHoldText(info.attrs, "value")
    }
  case "select", "textarea":
  default:
    return false
  }
  if jsxAttrMayHoldText(info.attrs, "id") {
    return true
  }
  for parent := node.Parent; parent != nil; parent = parent.Parent {
    if parent.Kind != shimast.KindJsxElement {
      continue
    }
    if outer := jsxElementFromNode(parent); outer.tag == "label" || !jsxIsDOMElement(outer) {
      return true
    }
  }
  return false
}

type jsxA11yHeadingHasContent struct{}

func (jsxA11yHeadingHasContent) Name() string { return "jsx-a11y/heading-has-content" }
func (jsxA11yHeadingHasContent) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yHeadingHasContent) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  switch info.tag {
  case "h1", "h2", "h3", "h4", "h5", "h6":
    if !info.spread && !jsxHasAccessibleLabel(info) {
      ctx.Report(info.opening, "Headings must have accessible content.")
    }
  }
}

type jsxA11yHtmlHasLang struct{}

func (jsxA11yHtmlHasLang) Name() string { return "jsx-a11y/html-has-lang" }
func (jsxA11yHtmlHasLang) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yHtmlHasLang) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if info.tag != "html" {
    return
  }
  attr, ok := info.attrs["lang"]
  if !ok {
    if !info.spread {
      ctx.Report(info.opening, "The html element must have a lang attribute.")
    }
    return
  }
  if jsxA11yHtmlLangIsStaticallyFalsy(attr) {
    ctx.Report(attr.node, "The html element must have a non-empty lang attribute.")
  }
}

func jsxA11yHtmlLangIsStaticallyFalsy(attr jsxAttr) bool {
  if attr.node == nil || attr.boolean {
    return false
  }
  jsx := attr.node.AsJsxAttribute()
  if jsx == nil || jsx.Initializer == nil {
    return false
  }
  if jsx.Initializer.Kind == shimast.KindStringLiteral || jsx.Initializer.Kind == shimast.KindNoSubstitutionTemplateLiteral {
    return strings.TrimSpace(stringLiteralText(jsx.Initializer)) == ""
  }
  if jsx.Initializer.Kind != shimast.KindJsxExpression {
    return false
  }
  expression := jsx.Initializer.AsJsxExpression()
  if expression == nil || expression.Expression == nil {
    return true
  }
  switch expression.Expression.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return strings.TrimSpace(stringLiteralText(expression.Expression)) == ""
  case shimast.KindFalseKeyword, shimast.KindNullKeyword:
    return true
  case shimast.KindNumericLiteral:
    value := strings.ReplaceAll(numericLiteralText(expression.Expression), "_", "")
    if integer, err := strconv.ParseInt(value, 0, 64); err == nil {
      return integer == 0
    }
    if unsigned, err := strconv.ParseUint(value, 0, 64); err == nil {
      return unsigned == 0
    }
    number, err := strconv.ParseFloat(value, 64)
    return err == nil && number == 0
  default:
    return readsUndefined(expression.Expression)
  }
}

type jsxA11yIframeHasTitle struct{}

func (jsxA11yIframeHasTitle) Name() string { return "jsx-a11y/iframe-has-title" }
func (jsxA11yIframeHasTitle) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yIframeHasTitle) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if info.tag == "iframe" && !info.spread && !jsxAttrMayHoldText(info.attrs, "title") {
    ctx.Report(info.opening, "Iframes must have a non-empty title.")
  }
}

type jsxA11yImgRedundantAlt struct{}

func (jsxA11yImgRedundantAlt) Name() string { return "jsx-a11y/img-redundant-alt" }
func (jsxA11yImgRedundantAlt) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yImgRedundantAlt) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if info.tag != "img" || jsxIsKnownHidden(info) {
    return
  }
  attr, ok := jsxKnownAttr(info.attrs, "alt")
  if !ok {
    return
  }
  // A word such as `photographer` names something else.
  words := strings.FieldsFunc(strings.ToLower(attr.value), func(r rune) bool { return !unicode.IsLetter(r) })
  if slices.Contains(words, "image") || slices.Contains(words, "photo") || slices.Contains(words, "picture") {
    ctx.Report(attr.node, "Image alt text should not contain redundant words like image, photo, or picture.")
  }
}

type jsxA11yInteractiveSupportsFocus struct{}

func (jsxA11yInteractiveSupportsFocus) Name() string { return "jsx-a11y/interactive-supports-focus" }
func (jsxA11yInteractiveSupportsFocus) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yInteractiveSupportsFocus) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if !jsxIsDOMElement(info) || info.spread || jsxHasAttr(info.attrs, "tabIndex", "tabindex", "disabled", "aria-disabled") {
    return
  }
  if role, ok := jsxRole(info.attrs); ok && jsxInteractiveRoles[role] && !jsxTakesFocus(info) {
    ctx.Report(info.opening, "Elements with interactive roles must be focusable.")
  }
}

type jsxA11yLabelHasAssociatedControl struct{}

func (jsxA11yLabelHasAssociatedControl) Name() string { return "jsx-a11y/label-has-associated-control" }
func (jsxA11yLabelHasAssociatedControl) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement}
}
func (jsxA11yLabelHasAssociatedControl) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if info.tag == "label" && !info.spread && !jsxHasAttr(info.attrs, "htmlFor", "for") && !jsxMayHaveDescendantControl(info.children) {
    ctx.Report(info.opening, "Labels must be associated with a control.")
  }
}

type jsxA11yLabelHasFor struct{}

func (jsxA11yLabelHasFor) Name() string           { return "jsx-a11y/label-has-for" }
func (jsxA11yLabelHasFor) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindJsxElement} }
func (jsxA11yLabelHasFor) Check(ctx *Context, node *shimast.Node) {
  jsxA11yLabelHasAssociatedControl{}.Check(ctx, node)
}

type jsxA11yLang struct{}

func (jsxA11yLang) Name() string { return "jsx-a11y/lang" }
func (jsxA11yLang) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yLang) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if info.tag != "html" {
    return
  }
  attr, ok := info.attrs["lang"]
  if !ok {
    return
  }
  if jsxA11yLangIsInvalid(attr) {
    ctx.Report(attr.node, "lang must be a valid BCP 47 language tag.")
  }
}

func jsxA11yLangIsInvalid(attr jsxAttr) bool {
  if attr.node == nil || attr.boolean {
    return true
  }
  jsx := attr.node.AsJsxAttribute()
  if jsx == nil || jsx.Initializer == nil {
    return true
  }
  validate := func(value string) bool {
    if value != strings.TrimSpace(value) {
      return true
    }
    _, err := language.Parse(value)
    return err != nil
  }
  switch jsx.Initializer.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    return validate(stringLiteralText(jsx.Initializer))
  case shimast.KindJsxExpression:
    expression := jsx.Initializer.AsJsxExpression()
    if expression == nil || expression.Expression == nil {
      return true
    }
    switch expression.Expression.Kind {
    case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
      return validate(stringLiteralText(expression.Expression))
    case shimast.KindTrueKeyword, shimast.KindFalseKeyword, shimast.KindNumericLiteral:
      return true
    default:
      return readsUndefined(expression.Expression)
    }
  default:
    return false
  }
}

type jsxA11yMediaHasCaption struct{}

func (jsxA11yMediaHasCaption) Name() string { return "jsx-a11y/media-has-caption" }
func (jsxA11yMediaHasCaption) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yMediaHasCaption) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if info.tag != "audio" && info.tag != "video" || info.spread || jsxHasAttr(info.attrs, "children") {
    return
  }
  // A muted element plays no speech to caption.
  if muted, known := jsxBoolAttr(info.attrs, "muted"); muted || !known && jsxHasAttr(info.attrs, "muted") {
    return
  }
  if !jsxMayHaveTrackCaption(info.children) {
    ctx.Report(info.opening, "Media elements must provide caption tracks.")
  }
}

type jsxA11yMouseEventsHaveKeyEvents struct{}

func (jsxA11yMouseEventsHaveKeyEvents) Name() string { return "jsx-a11y/mouse-events-have-key-events" }
func (jsxA11yMouseEventsHaveKeyEvents) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yMouseEventsHaveKeyEvents) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  // The paired focus handler may arrive through a spread.
  if info.spread || !jsxIsDOMElement(info) {
    return
  }
  if jsxHasAttr(info.attrs, "onMouseOver", "onmouseover") && !jsxHasAttr(info.attrs, "onFocus", "onfocus") {
    ctx.Report(info.opening, "onMouseOver must be paired with onFocus.")
    return
  }
  if jsxHasAttr(info.attrs, "onMouseOut", "onmouseout") && !jsxHasAttr(info.attrs, "onBlur", "onblur") {
    ctx.Report(info.opening, "onMouseOut must be paired with onBlur.")
  }
}

type jsxA11yNoAccessKey struct{}

func (jsxA11yNoAccessKey) Name() string           { return "jsx-a11y/no-access-key" }
func (jsxA11yNoAccessKey) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindJsxAttribute} }
func (jsxA11yNoAccessKey) Check(ctx *Context, node *shimast.Node) {
  attr := node.AsJsxAttribute()
  if attr != nil && attr.Name() != nil && jsxAttrName(attr.Name()) == "accessKey" && !jsxAttrValueIsAbsent(attr.Initializer) {
    ctx.Report(node, "Do not use accessKey.")
  }
}

type jsxA11yNoAriaHiddenOnFocusable struct{}

func (jsxA11yNoAriaHiddenOnFocusable) Name() string { return "jsx-a11y/no-aria-hidden-on-focusable" }
func (jsxA11yNoAriaHiddenOnFocusable) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yNoAriaHiddenOnFocusable) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if hidden, ok := jsxBoolAttr(info.attrs, "aria-hidden"); ok && hidden && jsxIsKnownFocusable(info) {
    ctx.Report(info.opening, "Focusable elements must not be aria-hidden.")
  }
}

type jsxA11yNoAutofocus struct{}

func (jsxA11yNoAutofocus) Name() string           { return "jsx-a11y/no-autofocus" }
func (jsxA11yNoAutofocus) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindJsxAttribute} }
func (jsxA11yNoAutofocus) Check(ctx *Context, node *shimast.Node) {
  attr := node.AsJsxAttribute()
  if attr == nil || attr.Name() == nil {
    return
  }
  if name := jsxAttrName(attr.Name()); name != "autoFocus" && name != "autofocus" || jsxAttrValueIsAbsent(attr.Initializer) {
    return
  }
  if attr.Initializer != nil && attr.Initializer.Kind == shimast.KindJsxExpression {
    // React compares no text here, so only the boolean turns it off.
    expression := unwrapReferenceExpression(attr.Initializer.AsJsxExpression().Expression)
    if value, ok := isLiteralBoolean(expression); ok && !value {
      return
    }
  }
  ctx.Report(node, "Do not use autoFocus.")
}

type jsxA11yNoDistractingElements struct{}

func (jsxA11yNoDistractingElements) Name() string { return "jsx-a11y/no-distracting-elements" }
func (jsxA11yNoDistractingElements) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yNoDistractingElements) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if info.tag == "blink" || info.tag == "marquee" {
    ctx.Report(info.opening, "Do not use distracting elements.")
  }
}

type jsxA11yNoInteractiveElementToNoninteractiveRole struct{}

func (jsxA11yNoInteractiveElementToNoninteractiveRole) Name() string {
  return "jsx-a11y/no-interactive-element-to-noninteractive-role"
}
func (jsxA11yNoInteractiveElementToNoninteractiveRole) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yNoInteractiveElementToNoninteractiveRole) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  role, ok := jsxRole(info.attrs)
  if ok && jsxIsInteractive(info) && jsxNonInteractiveRoles[role] {
    ctx.Report(info.opening, "Interactive elements must not use non-interactive roles.")
  }
}

type jsxA11yNoNoninteractiveElementInteractions struct{}

func (jsxA11yNoNoninteractiveElementInteractions) Name() string {
  return "jsx-a11y/no-noninteractive-element-interactions"
}
func (jsxA11yNoNoninteractiveElementInteractions) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yNoNoninteractiveElementInteractions) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  // An interactive role, or one a spread may bring, takes over the element.
  if info.spread || jsxIsHidden(info) || jsxMayBeInteractive(info) || jsxIsPresentational(info) {
    return
  }
  if jsxIsNonInteractiveElement(info.tag) && jsxHasMouseOrKeyboardInteraction(info.attrs) {
    ctx.Report(info.opening, "Non-interactive elements must not have interaction handlers.")
  }
}

type jsxA11yNoNoninteractiveElementToInteractiveRole struct{}

func (jsxA11yNoNoninteractiveElementToInteractiveRole) Name() string {
  return "jsx-a11y/no-noninteractive-element-to-interactive-role"
}
func (jsxA11yNoNoninteractiveElementToInteractiveRole) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yNoNoninteractiveElementToInteractiveRole) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  role, ok := jsxRole(info.attrs)
  if ok && jsxIsNonInteractiveElement(info.tag) && jsxInteractiveRoles[role] && !jsxListRoles[info.tag][role] {
    ctx.Report(info.opening, "Non-interactive elements must not use interactive roles.")
  }
}

type jsxA11yNoNoninteractiveTabindex struct{}

func (jsxA11yNoNoninteractiveTabindex) Name() string { return "jsx-a11y/no-noninteractive-tabindex" }
func (jsxA11yNoNoninteractiveTabindex) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yNoNoninteractiveTabindex) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  // A spread may provide an interactive role that legitimizes the tabIndex. A
  // negative one keeps the element out of the tab order.
  if value, ok := jsxNumericAttr(info.attrs, "tabIndex", "tabindex"); ok && value >= 0 && jsxIsDOMElement(info) && !info.spread && !jsxMayBeInteractive(info) {
    ctx.Report(info.opening, "Non-interactive elements must not be focusable with tabIndex.")
  }
}

type jsxA11yNoRedundantRoles struct{}

func (jsxA11yNoRedundantRoles) Name() string { return "jsx-a11y/no-redundant-roles" }
func (jsxA11yNoRedundantRoles) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yNoRedundantRoles) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  role, ok := jsxRole(info.attrs)
  // The default of upstream accepts the role on `nav`, for older browsers.
  if !ok || info.tag == "nav" && role == "navigation" {
    return
  }
  if role != "" && jsxImplicitRole(info) == role {
    ctx.Report(info.opening, "This role is redundant on the element.")
  }
}

type jsxA11yNoStaticElementInteractions struct{}

func (jsxA11yNoStaticElementInteractions) Name() string {
  return "jsx-a11y/no-static-element-interactions"
}
func (jsxA11yNoStaticElementInteractions) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yNoStaticElementInteractions) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  // A spread may provide the required ARIA role.
  if !jsxIsDOMElement(info) || info.spread || jsxIsHidden(info) || jsxMayBeInteractive(info) || jsxIsNonInteractiveElement(info.tag) ||
    jsxHasAttr(info.attrs, "role") || !jsxHasMouseOrKeyboardInteraction(info.attrs) {
    return
  }
  ctx.Report(info.opening, "Static elements with interaction handlers must have an ARIA role.")
}

type jsxA11yPreferTagOverRole struct{}

func (jsxA11yPreferTagOverRole) Name() string { return "jsx-a11y/prefer-tag-over-role" }
func (jsxA11yPreferTagOverRole) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yPreferTagOverRole) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if info.tag == "" || info.tag != "div" && info.tag != "span" {
    return
  }
  role, ok := jsxRole(info.attrs)
  if ok {
    if tag, exists := jsxRolePreferredTag[role]; exists {
      ctx.Report(info.opening, "Prefer the native "+tag+" element over role="+role+".")
    }
  }
}

type jsxA11yRoleHasRequiredAriaProps struct{}

func (jsxA11yRoleHasRequiredAriaProps) Name() string { return "jsx-a11y/role-has-required-aria-props" }
func (jsxA11yRoleHasRequiredAriaProps) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yRoleHasRequiredAriaProps) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  role, ok := jsxRole(info.attrs)
  // The required ARIA props may arrive through a spread.
  if !ok || info.spread || !jsxIsDOMElement(info) {
    return
  }
  for _, required := range jsxRoleRequiredProps[role] {
    if !jsxHasAttr(info.attrs, required) && !jsxHasNativeState(info, required) {
      ctx.Report(info.opening, "Role "+role+" requires "+required+".")
      return
    }
  }
}

type jsxA11yRoleSupportsAriaProps struct{}

func (jsxA11yRoleSupportsAriaProps) Name() string { return "jsx-a11y/role-supports-aria-props" }
func (jsxA11yRoleSupportsAriaProps) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yRoleSupportsAriaProps) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if !jsxIsDOMElement(info) {
    return
  }
  role, _ := jsxRole(info.attrs)
  if !jsxHasAttr(info.attrs, "role") {
    switch info.tag {
    case "td", "th", "tr":
      // In a grid these have the properties of a gridcell and of its row.
      return
    }
    if info.spread {
      // The spread may bring the role.
      return
    }
    role = jsxImplicitRole(info)
  }
  // `aria-role` reports a role that does not exist.
  if !jsxA11yRoles[role] {
    return
  }
  // The attributes are a map, so the first unsupported one is found by position.
  property, first := "", (*shimast.Node)(nil)
  for name, attr := range info.attrs {
    lower := strings.ToLower(name)
    if attr.absent || !jsxAriaProps[lower] || jsxRoleSupportsProp(role, lower) {
      continue
    }
    if first == nil || attr.node.Pos() < first.Pos() {
      property, first = lower, attr.node
    }
  }
  if first != nil {
    ctx.Report(first, "ARIA property "+property+" is not supported by role "+role+".")
  }
}

type jsxA11yScope struct{}

func (jsxA11yScope) Name() string { return "jsx-a11y/scope" }
func (jsxA11yScope) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yScope) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if jsxHasAttr(info.attrs, "scope") && jsxIsDOMElement(info) && info.tag != "th" {
    ctx.Report(info.opening, "The scope attribute is only valid on th elements.")
  }
}

type jsxA11yTabindexNoPositive struct{}

func (jsxA11yTabindexNoPositive) Name() string { return "jsx-a11y/tabindex-no-positive" }
func (jsxA11yTabindexNoPositive) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement, shimast.KindJsxSelfClosingElement}
}
func (jsxA11yTabindexNoPositive) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if value, ok := jsxNumericAttr(info.attrs, "tabIndex", "tabindex"); ok && value > 0 {
    ctx.Report(info.opening, "tabIndex must not be positive.")
  }
}

// jsxA11yAnchorAmbiguousText reports `<a>` elements whose visible text
// is one of a small set of phrases that carry no information out of
// context. Screen-reader users frequently navigate by listing all
// links; "click here" / "more" / "read more" turn that list into
// uninformative noise.
// https://github.com/jsx-eslint/eslint-plugin-jsx-a11y/blob/main/docs/rules/anchor-ambiguous-text.md
type jsxA11yAnchorAmbiguousText struct{}

func (jsxA11yAnchorAmbiguousText) Name() string { return "jsx-a11y/anchor-ambiguous-text" }
func (jsxA11yAnchorAmbiguousText) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindJsxElement}
}
func (jsxA11yAnchorAmbiguousText) Check(ctx *Context, node *shimast.Node) {
  info := jsxElementFromNode(node)
  if info.tag != "a" {
    return
  }
  var text string
  switch {
  case info.spread, jsxAttrMayHoldText(info.attrs, "aria-labelledby"):
    return
  case jsxAttrMayHoldText(info.attrs, "aria-label"):
    // The label replaces the text for a screen reader.
    label, known := jsxKnownAttr(info.attrs, "aria-label")
    if !known {
      return
    }
    text = label.value
  default:
    var known bool
    if text, known = jsxAnchorText(info.children); !known {
      return
    }
  }
  text = strings.Join(strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
    return unicode.IsSpace(r) || strings.ContainsRune(",.?¿!‽¡;:", r)
  }), " ")
  switch text {
  case "click here", "here", "link", "a link", "click", "more", "read more":
    ctx.Report(info.opening, "Anchor text \""+text+"\" is too ambiguous out of context; describe the destination.")
  }
}

// jsxAnchorText concatenates the text a screen reader finds in the children of
// an element, with the alt text of its images. The second result is false when
// a component or an expression adds text the file does not show.
func jsxAnchorText(children *shimast.NodeList) (string, bool) {
  if children == nil {
    return "", true
  }
  var b strings.Builder
  for _, child := range children.Nodes {
    if child == nil {
      continue
    }
    switch child.Kind {
    case shimast.KindJsxText:
      b.WriteString(child.AsJsxText().Text)
    case shimast.KindJsxExpression:
      expression := unwrapReferenceExpression(child.AsJsxExpression().Expression)
      text := stringLiteralText(expression)
      if text == "" && jsxExpressionMayRender(child) {
        return "", false
      }
      b.WriteString(text)
    case shimast.KindJsxFragment:
      text, known := jsxAnchorText(child.AsJsxFragment().Children)
      if !known {
        return "", false
      }
      b.WriteString(text)
    case shimast.KindJsxElement, shimast.KindJsxSelfClosingElement:
      inner := jsxElementFromNode(child)
      if jsxIsKnownHidden(inner) {
        continue
      }
      if !jsxIsDOMElement(inner) || inner.spread || jsxHasAttr(inner.attrs, "aria-label", "aria-labelledby", "children", "dangerouslySetInnerHTML") {
        return "", false
      }
      if inner.tag == "img" && jsxAttrMayHoldText(inner.attrs, "alt") {
        alt, known := jsxKnownAttr(inner.attrs, "alt")
        if !known {
          return "", false
        }
        b.WriteString(" " + alt.value + " ")
      }
      text, known := jsxAnchorText(inner.children)
      if !known {
        return "", false
      }
      b.WriteString(text)
    }
  }
  return b.String(), true
}

func init() {
  Register(jsxA11yAltText{})
  Register(jsxA11yAnchorAmbiguousText{})
  Register(jsxA11yAnchorHasContent{})
  Register(jsxA11yAnchorIsValid{})
  Register(jsxA11yAriaActivedescendantHasTabindex{})
  Register(jsxA11yAriaProps{})
  Register(jsxA11yAriaProptypes{})
  Register(jsxA11yAriaRole{})
  Register(jsxA11yAriaUnsupportedElements{})
  Register(jsxA11yAutocompleteValid{})
  Register(jsxA11yClickEventsHaveKeyEvents{})
  Register(jsxA11yControlHasAssociatedLabel{})
  Register(jsxA11yHeadingHasContent{})
  Register(jsxA11yHtmlHasLang{})
  Register(jsxA11yIframeHasTitle{})
  Register(jsxA11yImgRedundantAlt{})
  Register(jsxA11yInteractiveSupportsFocus{})
  Register(jsxA11yLabelHasAssociatedControl{})
  Register(jsxA11yLabelHasFor{})
  Register(jsxA11yLang{})
  Register(jsxA11yMediaHasCaption{})
  Register(jsxA11yMouseEventsHaveKeyEvents{})
  Register(jsxA11yNoAccessKey{})
  Register(jsxA11yNoAriaHiddenOnFocusable{})
  Register(jsxA11yNoAutofocus{})
  Register(jsxA11yNoDistractingElements{})
  Register(jsxA11yNoInteractiveElementToNoninteractiveRole{})
  Register(jsxA11yNoNoninteractiveElementInteractions{})
  Register(jsxA11yNoNoninteractiveElementToInteractiveRole{})
  Register(jsxA11yNoNoninteractiveTabindex{})
  Register(jsxA11yNoRedundantRoles{})
  Register(jsxA11yNoStaticElementInteractions{})
  Register(jsxA11yPreferTagOverRole{})
  Register(jsxA11yRoleHasRequiredAriaProps{})
  Register(jsxA11yRoleSupportsAriaProps{})
  Register(jsxA11yScope{})
  Register(jsxA11yTabindexNoPositive{})
}
