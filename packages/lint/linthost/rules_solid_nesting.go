// This file tells `solid/validate-jsx-nesting` which JSX elements the HTML parser
// does not leave where they are written.
//
// Solid makes templates of its elements, and a browser parses them. The parser
// closes a `<p>` before a `<div>`, for example, so the DOM differs from the JSX.
// Only an element right inside another one is judged. Upstream asks an HTML parser
// about each pair of tags; the tables below hold its answers. A pair that only the
// content model of HTML forbids, as `<button><input /></button>`, stays as written
// and is no finding.
//
// Upstream asks the parser only about the pairs that its table of the content model
// rejects. That table has no entry for a stray child of `<html>` or for `<big>`,
// `<center>`, `<listing>`, `<nobr>`, `<strike>` and `<tt>` in `<svg>`, so it misses
// them. The parser moves them too, and they are reported here.
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// solidTagSet makes a set of the tags in a text.
func solidTagSet(tags string) map[string]bool {
  set := map[string]bool{}
  for _, tag := range strings.Fields(tags) {
    set[tag] = true
  }
  return set
}

const solidHeadings = "h1 h2 h3 h4 h5 h6"

// solidTableParts holds the tags that the parser drops outside a table.
var solidTableParts = solidTagSet("caption colgroup col tbody thead tfoot tr td th")

// solidDocumentParts holds the tags that a page has once.
var solidDocumentParts = solidTagSet("html head body")

// solidOnlyChildren holds the parents that keep only the tags listed.
var solidOnlyChildren = map[string]map[string]bool{
  "html":     solidTagSet("head body"),
  "head":     solidTagSet("base basefont bgsound link meta title noscript noframes style script template"),
  "table":    solidTagSet("caption colgroup tbody tfoot thead script style template form"),
  "tbody":    solidTagSet("tr script style template form"),
  "thead":    solidTagSet("tr script style template form"),
  "tfoot":    solidTagSet("tr script style template form"),
  "tr":       solidTagSet("td th script style template form"),
  "colgroup": solidTagSet("col template"),
  "select":   solidTagSet("optgroup option hr button script template noscript div"),
  "script":   {},
  "iframe":   {},
  "textarea": {},
  "style":    {},
  "title":    {},
}

// solidMovedChildren holds the tags that the parser takes out of a parent that
// keeps others.
var solidMovedChildren = map[string]map[string]bool{
  "p": solidTagSet("address article aside blockquote center details dialog dir div dl fieldset figure footer form " +
    solidHeadings + " header hgroup hr li main nav menu ol p pre section table ul figcaption summary dd dt"),
  "a":      solidTagSet("a"),
  "button": solidTagSet("button"),
  "form":   solidTagSet("form"),
  "li":     solidTagSet("li"),
  "dd":     solidTagSet("dd dt"),
  "dt":     solidTagSet("dd dt"),
  "h1":     solidTagSet(solidHeadings),
  "h2":     solidTagSet(solidHeadings),
  "h3":     solidTagSet(solidHeadings),
  "h4":     solidTagSet(solidHeadings),
  "h5":     solidTagSet(solidHeadings),
  "h6":     solidTagSet(solidHeadings),
  "option": solidTagSet("option optgroup"),
}

// solidForeignExits holds the HTML tags that make the parser leave SVG and MathML.
var solidForeignExits = solidTagSet("b big blockquote body br center code dd div dl dt em embed " + solidHeadings +
  " head hr i img li listing menu meta nobr ol p pre ruby s small span strike strong sub sup table tt u ul var")

// solidForeignHTML holds, by namespace, the elements whose children the parser
// reads as HTML again.
var solidForeignHTML = map[string]map[string]bool{
  "svg":  solidTagSet("foreignobject desc title"),
  "math": solidTagSet("mi mo mn ms mtext"),
}

// solidMovesInHTML reports whether the parser moves or drops child when it stands
// right inside parent in HTML.
func solidMovesInHTML(parent, child string) bool {
  // These two start SVG and MathML, where the parts of a table are elements like
  // any other.
  if parent == "svg" || parent == "math" {
    return solidForeignExits[child]
  }
  if only, listed := solidOnlyChildren[parent]; listed {
    return !only[child]
  }
  // A template keeps the parts of a table for the place it is used in.
  if solidTableParts[child] && parent != "template" {
    return true
  }
  return solidDocumentParts[child] || solidMovedChildren[parent][child]
}

// solidMovesInForeign answers the same for SVG or MathML.
func solidMovesInForeign(namespace, parent, child string) bool {
  switch {
  case solidForeignExits[parent]:
    return true
  case solidForeignHTML[namespace][parent]:
    return solidTableParts[child] || solidDocumentParts[child]
  }
  return solidForeignExits[child]
}

func (s *solidState) reportValidateJSXNesting(ctx *Context) {
  for _, opening := range s.jsxOpenings {
    child := solidOwnTag(opening)
    if child == "" {
      continue
    }
    element := opening
    if opening.Kind == shimast.KindJsxOpeningElement {
      element = opening.Parent
    }
    container := solidDOMParent(element)
    if container == nil {
      continue
    }
    parent := solidOwnTag(solidOpeningOf(container))
    if parent == "" || !solidMovesInHTML(parent, child) {
      continue
    }
    if namespace := solidParsingNamespace(container); namespace != "html" &&
      !solidMovesInForeign(namespace, parent, child) {
      continue
    }
    ctx.Report(opening, "The HTML parser does not keep <"+child+"> inside <"+parent+">, so the DOM differs from this JSX.")
  }
}

// solidOwnTag returns the tag of a DOM element as the parser reads it, in
// lowercase, or "" for a component and for a tag that does not tell.
func solidOwnTag(opening *shimast.Node) string {
  name := identifierText(opening.TagName())
  if !solidIsDOMTag(name) {
    return ""
  }
  return strings.ToLower(name)
}

// solidOpeningOf returns the opening tag of an element. A self-closing element
// is its own.
func solidOpeningOf(element *shimast.Node) *shimast.Node {
  if element.Kind == shimast.KindJsxElement {
    return element.AsJsxElement().OpeningElement
  }
  return element
}

// solidDOMParent returns the element that will hold another one in the DOM, or
// nil when the file does not show it. A fragment, a container, an array and a
// condition leave the element in its place, while a function or a call can put it
// anywhere.
func solidDOMParent(element *shimast.Node) *shimast.Node {
  for child, parent := element, element.Parent; parent != nil; child, parent = parent, parent.Parent {
    switch parent.Kind {
    case shimast.KindJsxElement:
      return parent
    case shimast.KindJsxAttribute:
      if identifierText(parent.Name()) != "children" {
        return nil
      }
      opening := parent.Parent.Parent
      if opening.Kind == shimast.KindJsxOpeningElement {
        return opening.Parent
      }
      return opening
    case shimast.KindJsxFragment, shimast.KindJsxExpression, shimast.KindArrayLiteralExpression:
    case shimast.KindBinaryExpression:
      binary := parent.AsBinaryExpression()
      switch binary.OperatorToken.Kind {
      case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
      default:
        return nil
      }
      if binary.Right != child {
        return nil
      }
    case shimast.KindConditionalExpression:
      if parent.AsConditionalExpression().Condition == child {
        return nil
      }
    default:
      if unwrapReferenceExpression(parent) == parent {
        return nil
      }
    }
  }
  return nil
}

// solidParsingNamespace returns the namespace the parser is in at the start tag of
// an element: "html", "svg" or "math". The walk crosses components and functions
// too, and a wrong guess there only leaves a finding out.
func solidParsingNamespace(element *shimast.Node) string {
  var around []*shimast.Node
  for node := element; node != nil; node = node.Parent {
    // A self-closing element can hold others in its `children` attribute.
    if (node.Kind == shimast.KindJsxElement || node.Kind == shimast.KindJsxSelfClosingElement) &&
      solidOwnTag(solidOpeningOf(node)) != "" {
      around = append(around, node)
    }
  }
  namespace, outerTag, outerNamespace := "html", "", ""
  for index := len(around) - 1; index >= 0; index-- {
    node := around[index]
    tag := solidOwnTag(solidOpeningOf(node))
    // Solid starts a new template behind an expression or a component.
    direct := index+1 < len(around) && node.Parent == around[index+1]
    own := namespace
    if direct && outerNamespace == "math" && solidForeignHTML["math"][outerTag] &&
      (tag == "mglyph" || tag == "malignmark") {
      own = "math"
    }
    if node == element {
      return own
    }
    switch {
    case tag == "svg" || tag == "math":
      namespace = own
      if !direct || own == "html" || tag == "svg" && own == "math" && outerTag == "annotation-xml" {
        namespace = tag
      }
    case own != "html" && solidReturnsToHTML(solidOpeningOf(node), tag, own):
      namespace = "html"
    default:
      namespace = own
    }
    outerTag, outerNamespace = tag, own
  }
  return namespace
}

// solidReturnsToHTML reports whether the parser reads the children of an element
// in SVG or MathML as HTML.
func solidReturnsToHTML(opening *shimast.Node, tag, namespace string) bool {
  if solidForeignExits[tag] || solidForeignHTML[namespace][tag] {
    return true
  }
  for _, attribute := range opening.Attributes().Properties() {
    if attribute.Kind != shimast.KindJsxAttribute {
      continue
    }
    name := strings.ToLower(jsxAttrName(attribute.Name()))
    switch {
    case tag == "font" && (name == "color" || name == "face" || name == "size"):
      return true
    case tag == "annotation-xml" && namespace == "math" && name == "encoding":
      switch strings.ToLower(stringLiteralText(attribute.AsJsxAttribute().Initializer)) {
      case "text/html", "application/xhtml+xml":
        return true
      }
      return false
    }
  }
  return false
}
