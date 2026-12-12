package driver

import (
  "bytes"
  "encoding/base64"
  "encoding/json"
  "strings"
)

// marshalSourceMapJSON encodes a source-map value WITHOUT Go's default HTML
// escaping, so `<`, `>`, and `&` in embedded source text (`sourcesContent`)
// stay literal — matching TypeScript-Go's serializer and avoiding a byte-level
// divergence from the maps tsgo emits natively.
func marshalSourceMapJSON(v any) ([]byte, error) {
  var buf bytes.Buffer
  encoder := json.NewEncoder(&buf)
  encoder.SetEscapeHTML(false)
  if err := encoder.Encode(v); err != nil {
    return nil, err
  }
  return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

// inlineSourceMapMarker is the full trailer tsgo writes before an inline
// (base64) source map: `//# sourceMappingURL=` (the comment) followed by
// sourcemap.Generator.Base64DataURL's `data:application/json;base64,` prefix.
// Anchoring on the comment form (not the bare `sourceMappingURL=`) keeps a
// stray `data:` string literal elsewhere in the output from being mistaken for
// the trailer. The map JSON follows, StdEncoding-base64'd, to the line's end.
const inlineSourceMapMarker = "//# sourceMappingURL=data:application/json;base64,"

// AdjustEmittedSourceMap corrects a source map that a source-level preamble
// shifted, given one emitted output file's name and text. It dispatches on the
// shape: an external `.map` file carries the map JSON directly; a JS/declaration
// output with `inlineSourceMap` carries it base64-embedded in a
// `//# sourceMappingURL=data:...` trailer. Non-map, non-JS/declaration outputs
// (e.g. `.tsbuildinfo`) are never scanned. Returns (text, false) when there is
// nothing to correct or the required JSON/base64 fields cannot be decoded.
// This is a compatibility transformer, not a complete source-map validator.
// Inline handling reads only the trailer the emitter writes as an admitted
// carrier's last line; a marker anywhere else is left as the program's text.
//
// This compatibility helper only knows a leading-line offset. Native emit
// callers use Program.NewSourceMapCorrector, which has the generation's exact
// preamble regions and source directory policy.
//
// NOTE: this is NOT idempotent — applying it twice shifts source lines up by
// dropLines twice. Each emit path must call it exactly once per file; a writeFile
// passed to an emit path that already self-corrects (EmitWithPluginTransformers)
// must not call it again.
//
// @evidence contracts/common.md#principled-implementation Filename suffix selects external-map or inline-map correction under the caller's leading-line offset contract. Absent markers and failed required JSON/base64 decoding leave input unchanged; full mapping validity and source eligibility are not independently certified.
// @evidence contracts/common.md#clear-and-simple-design One suffix dispatch delegates JSON mapping changes to AdjustSourceMapForPreamble.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Map carriers use supported output extensions and the declared inline trailer rather than fixture filenames or guessed output positions.
// @evidence contracts/common.md#meaningful-documentation Native prose states carrier behavior, unchanged-result conditions, and one-time use following the documentation skill.
// @evidence contracts/performance.md#efficient-algorithms Filename case conversion scans path text; an inline carrier adds a last-marker scan, base64 decoding/encoding and output reconstruction. Delegated JSON, source/content and VLQ processing scale with map and embedded-source bytes; unsupported suffixes avoid scanning output text.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This function owns no shared cache or delivery coordinator; callers must enforce the documented one-time correction, which this operation does not independently track.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Temporary decoding buffers are local and no resident collection or resource is retained.
// @evidenceExclude contracts/portability.md#os-neutral-implementation AdjustEmittedSourceMap computes from its arguments only; it opens no file, builds no path and calls no platform or process API.
func AdjustEmittedSourceMap(fileName, text string, dropLines int) (string, bool) {
  if dropLines <= 0 {
    return text, false
  }
  lower := strings.ToLower(fileName)
  if strings.HasSuffix(lower, ".map") {
    return AdjustSourceMapForPreamble(text, dropLines)
  }
  if !isInlineSourceMapCarrier(lower) {
    return text, false
  }
  return adjustInlineSourceMap(text, dropLines)
}

// isInlineSourceMapCarrier reports whether an emitted file can carry an inline
// `//# sourceMappingURL=data:...` trailer (a JavaScript or declaration output),
// so other outputs (`.tsbuildinfo`, `.json`, ...) are never scanned for the
// marker and cannot be corrupted by a coincidental match.
func isInlineSourceMapCarrier(lowerName string) bool {
  for _, suffix := range []string{".js", ".jsx", ".mjs", ".cjs", ".d.ts", ".d.mts", ".d.cts"} {
    if strings.HasSuffix(lowerName, suffix) {
      return true
    }
  }
  return false
}

// inlineSourceMapTrailer locates the base64 payload of the inline map trailer
// the emitter writes as an output's last line: the marker starts that line, and
// only whitespace follows it. A marker anywhere else is the program's own text,
// such as a string that builds a trailer (samchon/ttsc#1953).
func inlineSourceMapTrailer(text string) (start, end int, ok bool) {
  marker := strings.LastIndex(text, inlineSourceMapMarker)
  if marker < 0 || (marker > 0 && text[marker-1] != '\n' && text[marker-1] != '\r') {
    return 0, 0, false
  }
  start = marker + len(inlineSourceMapMarker)
  end = start
  for end < len(text) && text[end] != '\n' && text[end] != '\r' {
    end++
  }
  if strings.TrimSpace(text[end:]) != "" {
    return 0, 0, false
  }
  return start, end, true
}

// adjustInlineSourceMap rewrites the base64 map embedded in a
// `//# sourceMappingURL=data:application/json;base64,<...>` trailer of an emitted
// JS/declaration file, leaving the rest of the text untouched.
func adjustInlineSourceMap(text string, dropLines int) (string, bool) {
  start, end, found := inlineSourceMapTrailer(text)
  if !found {
    return text, false
  }
  raw, err := base64.StdEncoding.DecodeString(strings.TrimRight(text[start:end], " \t"))
  if err != nil {
    return text, false
  }
  adjusted, ok := AdjustSourceMapForPreamble(string(raw), dropLines)
  if !ok {
    return text, false
  }
  return text[:start] + base64.StdEncoding.EncodeToString([]byte(adjusted)) + text[end:], true
}

// AdjustSourceMapForPreamble corrects a source map after a source preamble was
// injected ahead of the parsed source.
//
// ttsc injects a plugin's source preamble (e.g. @ttsc/banner's copyright block)
// at the SOURCE level: sourcePreambleFS prepends it before TypeScript-Go parses,
// so the preamble participates in comment emission, removeComments, JSDoc
// association, and `.d.ts` emit naturally. The side effect is that every source
// coordinate the emitter records is shifted down by the preamble's line count —
// but the on-disk source file the map points at has no preamble. Left unpatched,
// every mapping for real code lands `dropLines` lines too far down (on blank or
// nonexistent lines), so a debugger jumps to the wrong place.
//
// This rewrites the map's `mappings` using a filename-suffix source mask. With
// a decoded sources array and an in-range source index, non-target suffixes
// remain unshifted, so a mixed `.js`/`.json` map leaves `.json` segments alone.
// Missing or undecodable sources, and out-of-range mapping indices, default to
// adjustment rather than independently proving which files received a preamble.
// Callers must supply valid maps and the appropriate leading-line contract. For an
// adjusted source, segments inside the preamble region (source line < dropLines)
// are dropped — those generated lines are the emitted preamble comment, which has
// no real-source counterpart and is left unmapped — and every remaining segment's
// source line is moved up by dropLines so it points at the real file. The
// generated side is untouched.
//
// dropLines is the count of complete leading source lines to remove. This API
// assumes the injected region is [0, dropLines); it cannot describe BOM,
// hashbang, or partial-line insertion. Use Program.NewSourceMapCorrector for
// emitted artifacts or Program.AuthoredSourceMap for a syntactic printer map.
// Returns (rewritten, true) when changed, or (input, false) when there is nothing
// to do or required JSON fields cannot be decoded. Mapping segments are handled
// permissively; the result does not certify complete source-map validity.
//
// @evidence contracts/common.md#principled-implementation The line-only API removes leading injected source lines and recomputes source-map deltas while preserving generated-column-only segments; exact BOM/hashbang/same-line placement requires the Program.AuthoredSourceMap boundary instead.
// @evidence contracts/common.md#clear-and-simple-design JSON extraction, source eligibility, segment shifting, and embedded-content trimming are separate helpers.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Delta accumulators track decoded source positions even for dropped mappings, avoiding a constant encoded-delta patch that corrupts later segments.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state leading-line limitations, exact-correction alternatives, and single-application behavior following the documentation skill.
// @evidence contracts/performance.md#efficient-algorithms JSON decoding/serialization scans map bytes; a single-pass streaming scan decodes and re-encodes VLQ segments directly into an output builder using fixed-size stack buffers and table lookups, while source masks scan filename bytes and optional content trimming processes embedded-source text. Output buffers and source arrays scale linearly with those inputs, and separate input/output delta accumulators avoid rescanning earlier segments.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A map correction owns no cross-request cache or shared computation coordinator.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Decoded JSON and segment buffers are invocation-local without a retained cache or external handle.
// @evidenceExclude contracts/portability.md#os-neutral-implementation AdjustSourceMapForPreamble computes from its arguments only; it opens no file, builds no path and calls no platform or process API.
func AdjustSourceMapForPreamble(mapText string, dropLines int) (string, bool) {
  if dropLines <= 0 || strings.TrimSpace(mapText) == "" {
    return mapText, false
  }
  var doc map[string]json.RawMessage
  if err := json.Unmarshal([]byte(mapText), &doc); err != nil {
    return mapText, false
  }
  rawMappings, ok := doc["mappings"]
  if !ok {
    return mapText, false
  }
  var mappings string
  if err := json.Unmarshal(rawMappings, &mappings); err != nil {
    return mapText, false
  }
  mask := preambleSourceMask(doc["sources"])
  rewritten, mappingsChanged := shiftMappingSources(mappings, dropLines, mask)
  // Under `inlineSources` the map embeds the source TEXT in `sourcesContent`, and
  // that text is the preamble-injected source (sourcePreambleFS prepended the
  // preamble before parsing). Strip the leading dropLines preamble lines from
  // each preamble-injected source so the embedded text lines up with the
  // corrected mappings; otherwise a debugger using sourcesContent shows the
  // banner and every line is off by dropLines. This is computed independently of
  // the mapping shift: a comment-only or empty source file has no mappings to
  // shift, yet its embedded sourcesContent still carries the preamble.
  stripped, contentChanged := stripPreambleFromSourcesContent(doc["sourcesContent"], dropLines, mask)
  if !mappingsChanged && !contentChanged {
    return mapText, false
  }
  if mappingsChanged {
    encoded, err := marshalSourceMapJSON(rewritten)
    if err != nil {
      return mapText, false
    }
    doc["mappings"] = encoded
  }
  if contentChanged {
    doc["sourcesContent"] = stripped
  }
  out, err := marshalSourceMapJSON(doc)
  if err != nil {
    return mapText, false
  }
  return string(out), true
}

// stripPreambleFromSourcesContent removes the leading dropLines lines (the
// injected preamble) from each non-null `sourcesContent` entry whose source was
// preamble-injected (per mask). Returns the re-encoded array and true when it
// changed anything, or (nil, false) when there is no sourcesContent to adjust.
func stripPreambleFromSourcesContent(rawContent json.RawMessage, dropLines int, mask []bool) (json.RawMessage, bool) {
  if len(rawContent) == 0 {
    return nil, false
  }
  var contents []*string
  if err := json.Unmarshal(rawContent, &contents); err != nil {
    return nil, false
  }
  changed := false
  for i, content := range contents {
    if content == nil {
      continue
    }
    if mask != nil && i < len(mask) && !mask[i] {
      continue
    }
    parts := strings.SplitN(*content, "\n", dropLines+1)
    if len(parts) <= dropLines {
      continue
    }
    rest := parts[dropLines]
    contents[i] = &rest
    changed = true
  }
  if !changed {
    return nil, false
  }
  encoded, err := marshalSourceMapJSON(contents)
  if err != nil {
    return nil, false
  }
  return encoded, true
}

// preambleSourceMask decodes a source map's `sources` array into a per-index flag
// of whether that source was preamble-injected (and therefore needs correcting).
// Returns nil when sources is absent or unparseable, which shiftMappingSources
// treats as "adjust every source" — the correct default for the common single
// `.ts`-source map.
func preambleSourceMask(rawSources json.RawMessage) []bool {
  if len(rawSources) == 0 {
    return nil
  }
  var sources []string
  if err := json.Unmarshal(rawSources, &sources); err != nil {
    return nil
  }
  mask := make([]bool, len(sources))
  for i, source := range sources {
    mask[i] = isSourcePreambleTarget(source)
  }
  return mask
}

// shiftMappingSources decodes a source map `mappings` string and, for every
// segment whose source was preamble-injected (per mask), drops it when its
// absolute source line is below dropLines and subtracts dropLines otherwise;
// segments on non-preamble sources pass through unchanged. It then re-encodes.
// genCol resets per generated line; sourceIndex, sourceLine, sourceColumn, and
// nameIndex are cumulative across the whole string (Base64 VLQ deltas), so the
// absolute state is tracked and the deltas recomputed from scratch after the edit.
// mask is nil to adjust every source.
func shiftMappingSources(mappings string, dropLines int, mask []bool) (string, bool) {
  var srcIdx, srcLine, srcCol, nameIdx int // running absolute decode state
  // Re-encode state mirrors the decode cumulants but only advances over kept
  // segments, so dropped segments do not leave a delta gap.
  var outSrcIdx, outSrcLine, outSrcCol, outNameIdx int
  changed := false

  shiftable := func(index int) bool {
    return mask == nil || index < 0 || index >= len(mask) || mask[index]
  }

  var out strings.Builder
  out.Grow(len(mappings))
  var fields [5]int
  lineStart := 0
  for lineIdx := 0; ; lineIdx++ {
    semi := strings.IndexByte(mappings[lineStart:], ';')
    var line string
    if semi < 0 {
      line = mappings[lineStart:]
    } else {
      line = mappings[lineStart : lineStart+semi]
    }
    if lineIdx > 0 {
      out.WriteByte(';')
    }
    if line != "" {
      var genCol int    // resets each generated line (decode)
      var outGenCol int // resets each generated line (encode)
      wroteSeg := false
      segStart := 0
      for {
        comma := strings.IndexByte(line[segStart:], ',')
        var seg string
        if comma < 0 {
          seg = line[segStart:]
        } else {
          seg = line[segStart : segStart+comma]
        }
        if seg != "" {
          count, ok := decodeVLQInto(seg, &fields)
          if ok && count > 0 {
            genCol += fields[0]
            if count < 4 {
              // Generated-column-only segment: no source position to shift. Keep it,
              // encoding the genCol delta against the running output genCol.
              if wroteSeg {
                out.WriteByte(',')
              }
              appendVLQValue(&out, genCol-outGenCol)
              wroteSeg = true
              outGenCol = genCol
            } else {
              srcIdx += fields[1]
              srcLine += fields[2]
              srcCol += fields[3]
              hasName := count >= 5
              if hasName {
                nameIdx += fields[4]
              }
              newSrcLine := srcLine
              drop := false
              if shiftable(srcIdx) {
                if srcLine < dropLines {
                  // Inside the injected preamble region: drop the mapping. The decode
                  // cumulants already advanced above, so deltas for later kept segments
                  // stay correct relative to the real source position.
                  changed = true
                  drop = true
                } else {
                  newSrcLine = srcLine - dropLines
                  changed = changed || newSrcLine != srcLine
                }
              }
              if !drop {
                if wroteSeg {
                  out.WriteByte(',')
                }
                appendVLQValue(&out, genCol-outGenCol)
                appendVLQValue(&out, srcIdx-outSrcIdx)
                appendVLQValue(&out, newSrcLine-outSrcLine)
                appendVLQValue(&out, srcCol-outSrcCol)
                if hasName {
                  appendVLQValue(&out, nameIdx-outNameIdx)
                  outNameIdx = nameIdx
                }
                wroteSeg = true
                outGenCol = genCol
                outSrcIdx = srcIdx
                outSrcLine = newSrcLine
                outSrcCol = srcCol
              }
            }
          }
        }
        if comma < 0 {
          break
        }
        segStart += comma + 1
      }
    }
    if semi < 0 {
      break
    }
    lineStart += semi + 1
  }
  return out.String(), changed
}

const base64Chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

var base64DecodeTable = func() [256]int8 {
  var table [256]int8
  for i := range table {
    table[i] = -1
  }
  for i := 0; i < len(base64Chars); i++ {
    table[base64Chars[i]] = int8(i)
  }
  return table
}()

// decodeVLQInto decodes a Base64 VLQ-encoded source-map segment into buf
// without heap allocation. Returns total decoded field count (at most 5 are
// written into buf) and whether every byte was a valid Base64 VLQ digit.
func decodeVLQInto(segment string, buf *[5]int) (int, bool) {
  count := 0
  shift := 0
  value := 0
  for i := 0; i < len(segment); i++ {
    digit := int(base64DecodeTable[segment[i]])
    if digit < 0 {
      return 0, false
    }
    cont := digit&32 != 0
    value += (digit & 31) << shift
    if cont {
      shift += 5
      continue
    }
    negative := value&1 != 0
    value >>= 1
    if negative {
      value = -value
    }
    if count < len(buf) {
      buf[count] = value
    }
    count++
    shift = 0
    value = 0
  }
  return count, true
}

// appendVLQValue encodes one signed integer as Base64 VLQ directly into b.
func appendVLQValue(b *strings.Builder, field int) {
  var value int
  if field < 0 {
    value = (-field << 1) | 1
  } else {
    value = field << 1
  }
  for {
    digit := value & 31
    value >>= 5
    if value > 0 {
      digit |= 32
    }
    b.WriteByte(base64Chars[digit])
    if value == 0 {
      return
    }
  }
}
