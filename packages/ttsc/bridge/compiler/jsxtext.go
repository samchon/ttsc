// gen_shims:hand-maintained
//
// Exposes how tsgo reads the text of JSX. The parser keeps the entities of an
// attribute as they are written, and only the JSX transformer decodes them.
package compiler

import (
  _ "unsafe"

  _ "github.com/microsoft/TypeScript/tsc/internal/transformers/jsxtransforms"
)

// DecodeJsxEntities replaces the character references in the text of JSX, such as
// `&amp;` and `&#38;`, by the characters they stand for. An unknown name stays as
// it is written, and so does an ampersand that starts no reference.
//
// The table of names is the one the compiler emits with, which differs from the
// HTML one: JSX knows no name without its semicolon and only the names of XHTML.
//
// @evidence contracts/common.md#principled-implementation Linking the decoder of the pinned JSX transformer makes a reader of the syntax tree see the value that the emitted program holds.
// @evidence contracts/common.md#clear-and-simple-design The function takes and returns text alone, so a caller needs no transformer, emit context or program.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The linkage exposes the compiler's own table and scanner instead of copying them or substituting the different references of HTML.
// @evidence contracts/common.md#meaningful-documentation The paragraphs state what stays undecoded and why the HTML decoder of the standard library is no substitute.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources DecodeJsxEntities declares a signature only; the implementation owns acquisition and release of resources.
// @evidenceExclude contracts/performance.md#efficient-algorithms DecodeJsxEntities declares a signature only; the implementation owns the processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work DecodeJsxEntities declares a signature only; the implementation owns any shared work.
// @evidenceExclude contracts/portability.md#os-neutral-implementation DecodeJsxEntities is a signature without a body here; path and platform behavior belongs to the implementation that supplies it.
//
//go:linkname DecodeJsxEntities github.com/microsoft/TypeScript/tsc/internal/transformers/jsxtransforms.decodeEntities
func DecodeJsxEntities(text string) string
