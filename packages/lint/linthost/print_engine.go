package linthost

import "strings"

// Printer engine: lay out a Doc tree under a column budget.
//
// The algorithm is the same fit-or-break decision Prettier and dprint
// use, originally from Wadler's "A Prettier Printer" with Lindig's
// strictness fix:
//
//  1. Walk a stack of (indent, mode, doc) frames.
//  2. When a Group is popped in unknown mode, peek ahead to see whether
//     its flat layout fits within the remaining columns on the current
//     line, together with what follows it before the next line break,
//     such as a comma. The peek uses a separate stack so the main walk
//     is not disturbed.
//  3. If it fits, the group renders flat: Lines collapse to single
//     spaces, Softlines to nothing, IfBreak picks the flat side.
//  4. If it does not fit, the group renders broken: Lines and Softlines
//     emit newline+indent, IfBreak picks the break side, every nested
//     Group is measured again under its own remaining-column budget
//     (this is the strictness fix; a naive "broken propagates to all
//     descendants" rule produces uglier output for nested structures).
//  5. Hardline always emits a newline and forces its enclosing Group
//     into broken mode irrespective of width.
//
// The engine does not modify the input Doc tree, so the same tree can
// be printed multiple times (e.g. for testing under several widths).

// PrintOptions configures the layout pass.
//
// PrintWidth is the column budget per line (Prettier's `printWidth`).
// TabWidth is the indentation increment in columns (Prettier's
// `tabWidth`). UseTabs swaps space indentation for tab characters; when
// it is true the printer emits one tab per `TabWidth` columns and falls
// back to spaces for the remainder, matching dprint's "indent with
// tabs, align with spaces" convention.
//
// EndOfLine is the line terminator: "lf" (default) or "crlf".
//
// StartingColumn is the column the first character of the printed
// output will land in. When the printer is invoked to reflow an
// interior node (e.g. an object literal that begins partway through
// its enclosing source line), fit measurement must charge that
// column against the remaining budget.
//
// BaseIndent is the column continuation lines indent to. It is
// usually the indent of the line containing the printed node — not
// the column of the node itself. The two differ for "right-hand-side"
// reflows such as `const x = { … }`: the `{` may live at column 10
// but its broken-form children should indent to column 2
// (BaseIndent=0 + indentUnit=2), matching every JS formatter's
// convention of indenting relative to the surrounding line's left
// edge.
//
// The first printed character receives no generated indentation;
// StartingColumn only charges fit measurement. Subsequent indented newlines
// use BaseIndent plus nested Indent increments, unless Align replaces the
// target with the current column. Literal lines intentionally emit no indent.
//
// TrailingComma selects the generated comma policy for supported node lists:
//
//   - all (default) permits commas in supported broken lists where grammar
//     allows them, including ordinary call and new arguments.
//   - es5 permits them in supported arrays, objects and named imports/exports,
//     but excludes call/new arguments.
//   - none suppresses generated trailing commas.
//
// Node printers retain grammar-specific exclusions, including dynamic import
// and rest assignment targets. This field is not a promise to reprint every
// TypeScript list grammar or an exact replica of Prettier's es5 scope.
//
// An empty string is treated as "all", which keeps `DefaultPrintOptions()`
// callers and tests that pre-date this field on their original behavior.
//
// Defaults of 0 keep the engine usable for top-of-file reflow without
// a wrapper.
//
// @evidence contracts/common.md#principled-implementation Width, indentation, line terminator, comma policy, brace padding and starting geometry represent the decisions needed to render the doc algebra in its surrounding source position.
// @evidence contracts/common.md#clear-and-simple-design One options record keeps output policy separate from layout structure and source grammar dispatch.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Options encode supported formatting policy instead of fixture-dependent widths or post-render patches.
// @evidence contracts/common.md#meaningful-documentation Native prose explains column units, first-line asymmetry, continuation indentation and defaults; members and tags follow documentation guidance.
// @evidenceExclude contracts/portability.md#os-neutral-implementation PrintOptions is a declaration of data shape and performs no filesystem, path or process operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms PrintOptions is a declaration of data shape and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work PrintOptions is a declaration of data shape and coordinates no computation that could be shared.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources PrintOptions is a declaration of data shape; the code that holds its values owns their lifetime.
type PrintOptions struct {
  // PrintWidth is the preferred line budget in display columns.
  PrintWidth int

  // TabWidth is the column increment for one indentation step.
  TabWidth int

  // UseTabs emits tabs for full indentation steps and spaces for alignment remainder.
  UseTabs bool

  // EndOfLine selects generated line breaks; empty means LF.
  EndOfLine string

  // TrailingComma is all, es5 or none; empty retains the all default.
  TrailingComma string

  // TightBraces drops the space inside the flat braces of objects and named
  // imports or exports, Prettier's bracketSpacing false.
  TightBraces bool

  // StartingColumn accounts for text preceding the first printed character.
  StartingColumn int

  // BaseIndent anchors continuation lines independently from StartingColumn.
  BaseIndent int
}

// DefaultPrintOptions returns Prettier-aligned defaults: preferred width 80,
// two-space indentation, LF generated breaks and trailingComma all, Prettier's
// default since v3. Actual comma generation remains bounded by supported node
// grammars and their exclusions.
//
// @evidence contracts/common.md#principled-implementation The returned values instantiate the documented Prettier-aligned layout policy without changing the caller's source geometry.
// @evidence contracts/common.md#clear-and-simple-design One constructor centralizes defaults shared by context creation and rendering.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Numeric widths and string modes are documented defaults rather than known-answer special cases.
// @evidence contracts/common.md#meaningful-documentation Native prose names line, indentation and comma defaults; tags follow documentation guidance.
// @evidenceExclude contracts/portability.md#os-neutral-implementation DefaultPrintOptions performs no filesystem or process operation of its own.
// @evidenceExclude contracts/performance.md#efficient-algorithms DefaultPrintOptions has no loop of its own and runs a fixed number of steps.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work DefaultPrintOptions keeps no cache and shares no in-flight computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources DefaultPrintOptions acquires no handle or task and retains nothing beyond the receiver's own fields.
func DefaultPrintOptions() PrintOptions {
  return PrintOptions{PrintWidth: 80, TabWidth: 2, UseTabs: false, EndOfLine: "lf", TrailingComma: "all"}
}

// printMode is the per-group choice made by the fit measurement.
type printMode uint8

const (
  modeFlat  printMode = iota // group fits flat
  modeBreak                  // group renders broken
)

// printFrame is one entry on the layout stack.
type printFrame struct {
  indent int
  mode   printMode
  doc    Doc
}

// Print renders the doc tree under the supplied options and returns the
// resulting string. The output never contains a trailing line break the
// doc tree did not request; trailing whitespace inside text fragments
// is preserved verbatim.
//
// @evidence contracts/common.md#principled-implementation The stack interpreter applies the documented doc variants and group fit decisions while preserving text payloads.
// @evidence contracts/common.md#clear-and-simple-design Rendering, fit measurement and source grammar dispatch remain distinct operations; the per-call stack holds only the current print's state.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The renderer follows explicit layout operations rather than reparsing expected strings or patching foreign formatter behavior.
// @evidence contracts/common.md#meaningful-documentation Native prose explains the algorithm, verbatim whitespace and requested breaks; option members document geometry and paragraphs and tags follow documentation guidance.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Print renders an in-memory document to a string and touches no filesystem path or process.
// @evidence contracts/performance.md#efficient-algorithms The main renderer uses a frame stack, while width-dependent group/fill choices run additional fits walks and conditional first-line checks can recursively build flat temporary Docs. Work includes all rendering and measurement occurrences, text-width scans and emitted text/indent bytes, not just unique tree nodes. Fits short-circuits at overflow/forced breaks and uses the current column budget; the walk behind a measured group ends at the first possible line break or at overflow. Nested fitting can revisit subtrees, so no globally linear node bound or unmeasured speedup is claimed. Temporary space includes live frames, measurement/flat trees and the growing output buffer.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Print owns one rendering computation and no cross-request coordinator. Input tree backing storage may change between calls, and options/starting geometry change valid output; the caller establishes equivalence for any result reuse. No persistent pointer-only or Doc-only memo is maintained here.
// @evidence contracts/performance.md#bound-retention-and-release-resources Per-call stacks and flat measurement trees are temporary and released after rendering. The returned string keeps builder backing storage reachable, including spare capacity, until its caller releases it. Retained output grows with emitted bytes; this operation imposes no hard output-size or nesting limit and keeps no historical print cache, handle or running task.
func Print(doc Doc, opts PrintOptions) string {
  if opts.PrintWidth <= 0 {
    opts.PrintWidth = 80
  }
  if opts.TabWidth <= 0 {
    opts.TabWidth = 2
  }
  if opts.EndOfLine == "" {
    opts.EndOfLine = "lf"
  }
  newline := "\n"
  if opts.EndOfLine == "crlf" {
    newline = "\r\n"
  }

  var out strings.Builder
  col := opts.StartingColumn
  stack := []printFrame{{indent: opts.BaseIndent, mode: modeBreak, doc: doc}}
  breakLine := func(indent int) {
    out.WriteString(newline)
    col = indent
    if opts.UseTabs {
      for ; indent >= opts.TabWidth; indent -= opts.TabWidth {
        out.WriteByte('\t')
      }
    }
    for ; indent > 0; indent-- {
      out.WriteByte(' ')
    }
  }

  for len(stack) > 0 {
    top := stack[len(stack)-1]
    stack = stack[:len(stack)-1]

    switch top.doc.Kind {
    case docNil:
      // no-op
    case docText:
      out.WriteString(top.doc.Text)
      if hasLineBreak(top.doc.Text) {
        col = displayWidthAfterLastNewline(top.doc.Text)
      } else {
        col += displayWidth(top.doc.Text)
      }
    case docConcat:
      // Push children in reverse so they pop in source order.
      for i := len(top.doc.Children) - 1; i >= 0; i-- {
        stack = append(stack, printFrame{indent: top.indent, mode: top.mode, doc: top.doc.Children[i]})
      }
    case docIndent:
      child := Concat(top.doc.Children...)
      stack = append(stack, printFrame{indent: top.indent + top.doc.Width, mode: top.mode, doc: child})
    case docAlign:
      child := Concat(top.doc.Children...)
      stack = append(stack, printFrame{indent: col, mode: top.mode, doc: child})
    case docGroup:
      // Try flat unless the group is forced broken or its flat form
      // would overflow the remaining width. The group around a flat one
      // was measured together with it.
      child := Concat(top.doc.Children...)
      if top.mode == modeFlat || !top.doc.Break && fits(child, opts.PrintWidth-col, stack...) {
        stack = append(stack, printFrame{indent: top.indent, mode: modeFlat, doc: child})
      } else {
        stack = append(stack, printFrame{indent: top.indent, mode: modeBreak, doc: child})
      }
    case docConditionalGroup:
      // Render the first option whose first line fits the remaining
      // width; fall back to the last option when none do. fitsFirstLine
      // measures only up to an option's first break, so an option whose
      // later lines wrap — a hugged callback body — is still eligible.
      options := top.doc.Children
      if len(options) > 0 {
        chosen := options[len(options)-1]
        for i := 0; i < len(options)-1; i++ {
          // A flat group around this one was measured with the first option.
          if top.mode == modeFlat || fitsFirstLine(options[i], opts.PrintWidth-col, stack...) {
            chosen = options[i]
            break
          }
        }
        stack = append(stack, printFrame{indent: top.indent, mode: top.mode, doc: chosen})
      }
    case docIfBreak:
      pick := top.doc.Children[1] // flat
      if top.mode == modeBreak {
        pick = top.doc.Children[0]
      }
      stack = append(stack, printFrame{indent: top.indent, mode: top.mode, doc: pick})
    case docFill:
      // Prettier's fill: lay out [content, sep, content, sep, …] packing as
      // many contents per line as fit, breaking a separator only when the
      // current content (or the content+sep+next-content pair) overflows.
      parts := top.doc.Children
      modeOf := func(doc Doc) printMode {
        if fits(doc, opts.PrintWidth-col) {
          return modeFlat
        }
        return modeBreak
      }
      // The first content goes on top, so it renders before its separator and
      // that before the rest.
      if len(parts) > 1 {
        rest := Doc{Kind: docFill, Children: parts[2:]}
        stack = append(stack, printFrame{indent: top.indent, mode: top.mode, doc: rest})
        stack = append(stack, printFrame{indent: top.indent, mode: modeOf(Concat(parts[:3]...)), doc: parts[1]})
      }
      stack = append(stack, printFrame{indent: top.indent, mode: modeOf(parts[0]), doc: parts[0]})
    case docLine:
      if top.mode == modeFlat {
        out.WriteByte(' ')
        col++
      } else {
        breakLine(top.indent)
      }
    case docSoftline:
      // A flat one renders to nothing.
      if top.mode == modeBreak {
        breakLine(top.indent)
      }
    case docHardline:
      breakLine(top.indent)
    case docLiteralline:
      breakLine(0)
    }
  }
  return out.String()
}

// fits reports whether `doc` renders flat within `remaining` columns. The
// peek is iterative and stops at the first break-forcing event:
//
//   - a Hardline / Literalline: the doc cannot render flat.
//   - a Text that overflows: the doc does not fit.
//
// A Line counts as a space and a Softline as nothing. Indentation never
// matters: it is written behind a line break, and a flat doc has none.
//
// rest is what Print still has to render, the next frame last. Its first line
// follows doc on the same line, so it has to fit as well.
func fits(doc Doc, remaining int, rest ...printFrame) bool {
  if remaining < 0 {
    return false
  }
  stack := []Doc{doc}
  for len(stack) > 0 {
    top := stack[len(stack)-1]
    stack = stack[:len(stack)-1]
    switch top.Kind {
    case docText:
      // A Text whose payload spans multiple lines cannot render
      // flat — by definition its flat form is multi-line. Returning
      // true here would let the surrounding group commit to a flat
      // layout that already contains a newline, defeating the entire
      // fit-or-break decision. Force the caller to broken mode. Asked
      // before the width, which reads the whole payload.
      if hasLineBreak(top.Text) {
        return false
      }
      remaining -= displayWidth(top.Text)
      if remaining < 0 {
        return false
      }
    case docGroup, docConcat, docIndent, docAlign, docFill:
      // A forced-broken group cannot contribute a flat layout; treat it
      // like a hard line break for the enclosing measurement. Any other
      // nested group is measured flat too — the standard Wadler choice.
      if top.Break {
        return false
      }
      for i := len(top.Children) - 1; i >= 0; i-- {
        stack = append(stack, top.Children[i])
      }
    case docConditionalGroup:
      // A conditional group's flat form is its first (flattest) option.
      if len(top.Children) > 0 {
        stack = append(stack, top.Children[0])
      }
    case docIfBreak:
      stack = append(stack, top.Children[1])
    case docLine:
      remaining--
      if remaining < 0 {
        return false
      }
    case docHardline, docLiteralline:
      return false
    }
  }
  return restFits(rest, remaining)
}

// restFits reports whether the first line of the frames of rest, the next one
// last, stands within `remaining` columns.
func restFits(rest []printFrame, remaining int) bool {
  ended := false
  for i := len(rest) - 1; i >= 0 && !ended && remaining >= 0; i-- {
    remaining, ended = measureRest(rest[i].doc, rest[i].mode, remaining)
  }
  return remaining >= 0
}

// measureRest takes the columns of `doc` off `remaining` until its line ends,
// and reports whether it does. A Line of a broken frame ends the line, also
// inside a Group that may turn out flat: that Group can still break there, so
// nothing before it has to make room for more.
//
// It reads one child after the other, because a list behind a group may be long
// and its first Line is enough.
func measureRest(doc Doc, mode printMode, remaining int) (left int, ended bool) {
  children := doc.Children
  switch doc.Kind {
  case docText:
    text := doc.Text
    if idx := lineBreakIndex(text); idx >= 0 {
      text, ended = text[:idx], true
    }
    return remaining - displayWidth(text), ended
  case docLine:
    if mode == modeBreak {
      return remaining, true
    }
    return remaining - 1, false
  case docSoftline:
    return remaining, mode == modeBreak
  case docHardline, docLiteralline:
    return remaining, true
  case docIfBreak:
    if mode == modeBreak {
      children = children[:1]
    } else {
      children = children[1:]
    }
  case docConditionalGroup:
    // The last option is the most expanded one, so its first line is the
    // shortest.
    if len(children) > 1 {
      if mode == modeBreak {
        children = children[len(children)-1:]
      } else {
        children = children[:1]
      }
    }
  case docGroup:
    if doc.Break {
      mode = modeBreak
    }
  }
  for _, child := range children {
    if remaining, ended = measureRest(child, mode, remaining); ended || remaining < 0 {
      break
    }
  }
  return remaining, ended
}

// fitsFirstLine reports whether the first line of `doc` — every column
// up to its first line break — renders within `remaining` columns. It
// drives ConditionalGroup option selection: an option is eligible when
// its opening line fits, even if its later lines wrap.
//
// The walk treats every top-level break point as broken — an IfBreak
// takes its break branch, and a Line / Softline / Hardline ends the
// measurement — so it counts exactly the columns the option would place
// on the line the group starts on. A nested ConditionalGroup
// contributes its own first option.
//
// A nested Group is the exception: a Group with no hard break renders
// flat when it fits, so its Line separators collapse to spaces and stay
// on the first line. The walk measures such a Group's flattened width
// rather than stopping at its first Line; only a Group that carries a
// Hardline (flatten reports it cannot render flat) ends the first line
// at its break.
//
// When doc has no line break at all, the first line goes on in rest, as in fits.
func fitsFirstLine(doc Doc, remaining int, rest ...printFrame) bool {
  if remaining < 0 {
    return false
  }
  stack := []Doc{doc}
  for len(stack) > 0 {
    top := stack[len(stack)-1]
    stack = stack[:len(stack)-1]
    switch top.Kind {
    case docText:
      if idx := lineBreakIndex(top.Text); idx >= 0 {
        // A multi-line Text ends the first line at its first newline.
        return remaining-displayWidth(top.Text[:idx]) >= 0
      }
      remaining -= displayWidth(top.Text)
      if remaining < 0 {
        return false
      }
    case docGroup:
      // A Group that can render flat keeps its Lines on the first line
      // as spaces — measure the flattened form. One that cannot (a
      // Hardline or forced break inside) breaks, so descend and let the
      // Line/Hardline case end the first line at that break.
      if flat, ok := flatten(top); ok {
        stack = append(stack, flat)
      } else {
        for i := len(top.Children) - 1; i >= 0; i-- {
          stack = append(stack, top.Children[i])
        }
      }
    case docConcat, docIndent, docAlign, docFill:
      for i := len(top.Children) - 1; i >= 0; i-- {
        stack = append(stack, top.Children[i])
      }
    case docConditionalGroup:
      if len(top.Children) > 0 {
        stack = append(stack, top.Children[0])
      }
    case docIfBreak:
      // Measuring in break mode: take the broken branch.
      stack = append(stack, top.Children[0])
    case docLine, docSoftline, docHardline, docLiteralline:
      // The first break ends the first line; what fit so far fits.
      return true
    }
  }
  return restFits(rest, remaining)
}

// flatten returns the all-flat rendering of `doc`: every Group rendered
// flat, every IfBreak resolved to its flat branch, every Line collapsed
// to a single space and every Softline to nothing. The second result is
// false when the doc cannot render flat at all — it carries a Hardline,
// a Literalline, a forced-broken Group or a multi-line Text — and the
// caller must then drop the flat layout option.
func flatten(doc Doc) (Doc, bool) {
  switch doc.Kind {
  case docText:
    if hasLineBreak(doc.Text) {
      return Doc{}, false
    }
    return doc, true
  case docLine:
    return Text(" "), true
  case docNil, docSoftline:
    return Doc{Kind: docNil}, true
  case docHardline, docLiteralline:
    return Doc{}, false
  case docIfBreak:
    return flatten(doc.Children[1])
  case docConditionalGroup:
    if len(doc.Children) == 0 {
      return Doc{Kind: docNil}, true
    }
    return flatten(doc.Children[0])
  case docGroup:
    if doc.Break {
      return Doc{}, false
    }
    return flattenChildren(doc.Children)
  case docConcat, docIndent, docAlign:
    return flattenChildren(doc.Children)
  case docFill:
    // A fill's flat form is every content and separator rendered flat (its
    // Line separators collapse to spaces). Without this case flatten returned
    // the live Fill unchanged, so a supposedly all-flat option still carried a
    // breakable fill and a hugged numeric array (`new Float32Array([ … ])`)
    // rendered with the fill broken inside unbroken brackets.
    return flattenChildren(doc.Children)
  }
  return doc, true
}

// flattenChildren flattens each child and concatenates the results,
// short-circuiting to (zero, false) when any child cannot render flat.
func flattenChildren(children []Doc) (Doc, bool) {
  out := make([]Doc, 0, len(children))
  for _, c := range children {
    fc, ok := flatten(c)
    if !ok {
      return Doc{}, false
    }
    out = append(out, fc)
  }
  return Concat(out...), true
}
