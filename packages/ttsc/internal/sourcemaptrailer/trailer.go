// Package sourcemaptrailer locates the base64 payload of a compiler-emitted
// inline source map trailer on the final line of an emitted text file.
package sourcemaptrailer

import "strings"

// InlineMarker is the full trailer prefix the TypeScript emitter writes before
// an inline base64 source map: the comment form `//# sourceMappingURL=`
// followed by `data:application/json;base64,`.
const InlineMarker = "//# sourceMappingURL=data:application/json;base64,"

// FindInline locates the base64 payload slice [start, end) of an inline source
// map trailer written as an emitted output's last line: InlineMarker starts
// that line, and only whitespace follows it. A marker anywhere else (such as
// inside a string literal or before another statement) is the program's own
// text and returns ok=false.
//
// @evidence contracts/common.md#principled-implementation Matches only a line-anchored final-line inline source map trailer so user string literals or mid-file comments are never mistaken for emitter trailers.
// @evidence contracts/common.md#clear-and-simple-design One shared owner locates inline trailer bounds for both driver and utility source-map shifting.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Requires the full comment-anchored data-URL prefix at line start with only trailing whitespace instead of arbitrary substring matching.
// @evidence contracts/common.md#meaningful-documentation Native prose states line-start anchoring, trailing-whitespace bounds, and non-match behavior.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Pure string scanning over caller-provided text with no filesystem, path, or OS API calls.
// @evidence contracts/performance.md#efficient-algorithms Performs one reverse substring search plus a bounded forward scan over the final line with zero allocations.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Stateless slice index computation owns no cache or shared state.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Allocates and retains no memory or handles.
func FindInline(text string) (start, end int, ok bool) {
  marker := strings.LastIndex(text, InlineMarker)
  if marker < 0 || (marker > 0 && text[marker-1] != '\n' && text[marker-1] != '\r') {
    return 0, 0, false
  }
  start = marker + len(InlineMarker)
  end = start
  for end < len(text) && text[end] != '\n' && text[end] != '\r' {
    end++
  }
  if strings.TrimSpace(text[end:]) != "" {
    return 0, 0, false
  }
  return start, end, true
}
