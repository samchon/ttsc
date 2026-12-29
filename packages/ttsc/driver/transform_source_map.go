package driver

import (
  "encoding/base64"
  "encoding/json"
  "fmt"
  "strings"
  "unicode/utf16"

  "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// AuthoredSourceMap removes the configured preamble from the supplied parsed
// source text and corrects a map printed from that source's current Program.
// file must be non-nil and belong to the matching program/preamble generation.
// The result is parsed text without that region, not original disk-encoding or
// independent file-consumption provenance.
//
// A source preamble is inserted into the text TypeScript-Go parses, so every
// position a printer records for a preamble-bearing file lies in that text
// rather than in the file its author wrote, and `sourcesContent` carries the
// preamble too. Each such source is remapped exactly: a position before the
// preamble is kept, one inside it is dropped, and one after it moves back by the
// preamble's extent, on its own line or across lines. This covers a BOM, a
// hashbang, and a preamble that does not end a line. Present non-null
// `sourcesContent` entries for corrected sources become their region-stripped
// text. Without a preamble both values pass through without map validation.
// Required JSON fields are decoded; segment-shape checks run only when a source
// region is found. This is not a complete source-map validator. A false result
// requires discarding the map rather than publishing it uncorrected.
//
// @evidence contracts/common.md#principled-implementation Recognized configured regions map parsed coordinates to region-stripped text using line and UTF-16 columns. Required-field or applicable segment-shape failure returns false; unresolved/non-region sources retain their coordinates and absence of a region does not certify complete map validity.
// @evidence contracts/common.md#clear-and-simple-design Region discovery, position remapping, and sourcesContent restoration have separate helpers under one correction operation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts BOM, hashbang, and same-line insertion use actual source extents rather than a fixed line-offset patch.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs define before/inside/after positions, authored content, and failure policy following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Compiler filenames and source-map URLs use slash-based path operations; resident source lookup delegates native canonicalization to the compiler.
// @evidence contracts/performance.md#efficient-algorithms JSON and map serialization process map bytes; each sources entry resolves its filename and region, so duplicate entries may repeat lookup/region work. Region detection scans filename/prefix/preamble text and may copy authored content; any pending SourceFile hooks add their own work. Segment decoding/remapping/encoding and optional content arrays scale with map/source bytes and temporary storage.
// @evidence contracts/performance.md#reuse-equivalent-work Each source's region is reused for all mapped segments rather than rediscovering the preamble for every position.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Region metadata is local to the correction and no external resource or resident cache is retained.
func (p *Program) AuthoredSourceMap(file *ast.SourceFile, sourceMap string) (authored string, corrected string, ok bool) {
  if p == nil || p.SourcePreamble == "" {
    return file.Text(), sourceMap, true
  }
  authored = file.Text()
  if start, length, found := sourcePreambleRegion(string(file.FileName()), authored, p.SourcePreamble); found {
    authored = authored[:start] + authored[start+length:]
  }
  directory := shimtspath.FileDirectory(file.FileName())
  corrected, ok = correctAuthoredSourceMap(sourceMap, func(source string) *authoredRegion {
    name := sourceMapFileName(source, directory)
    target := file
    if name != string(file.FileName()) {
      target = p.SourceFile(name)
    }
    if target == nil {
      return nil
    }
    return newAuthoredRegionLazy(string(target.FileName()), target.Text(), p.SourcePreamble)
  })
  return authored, corrected, ok
}

// NewSourceMapCorrector returns a generation-owned emitted-file correction
// operation. It corrects external JS/declaration maps and inline map trailers
// using the exact injected region of each original compiler source. Output
// paths and sourceRoot/mapRoot follow the native emitter's source directory.
//
// Create it once per emit and discard it when that emit ends. Apply each map
// once. Unknown output-directory association, required decoding failures and
// applicable segment-shape failures return errors. This is not a complete map
// validator: without a discovered region mapping validation is skipped, and
// any present non-null sourcesContent entry for a recognized source is
// restored lazily to its preamble-stripped authored text.
// The compiler-selected build-information artifact passes through regardless
// of its configured extension. Non-map outputs, programs without a source
// preamble and programs with no enabled map option pass through unchanged
// without map validation.
//
// A JavaScript output carries a map only under `inlineSourceMap`, and then only
// in the trailer the emitter writes as its last line. Without that option, or
// without that trailer, the output passes through unchanged: the marker text can
// also be the program's own data, such as a string that builds a trailer, and
// decoding it failed the output's write (samchon/ttsc#1953).
//
// Calls must be serialized, and the captured compiler generation must remain
// unchanged until that emit finishes.
//
// @evidence contracts/common.md#principled-implementation Recognized original compiler source regions qualify native emitted coordinates for the captured generation. Exact compiler-selected build-information identity excludes metadata before map-carrier classification. An inline map is read only where the captured options make the emitter write one, from the trailer line it writes. Unknown output association and required decoding or applicable segment-shape failure return errors; unresolved/non-region sources are not independently validated by this corrector.
// @evidence contracts/common.md#clear-and-simple-design One output-directory index and shared exact map correction serve external and inline artifacts without another line-offset implementation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Compiler output paths and SourceMapDirectory provide lookup anchors, and recognized byte regions replace fixed line-offset guesses. No full map-validation claim is inferred from a successful passthrough or unresolved source.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs specify generation ownership, supported map carriers, directory policy, single application, and error behavior following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Compiler path/case operations distinguish native output identity from raw source-map file URLs; published sourceRoot is not mistaken for the emitter's filesystem base.
// @evidence contracts/performance.md#efficient-algorithms Construction indexes reached native emitted sources and their JS/declaration paths, including delegated output/directory and path-canonicalization costs. Each resolved source object's region is computed once; artifact handling scans filenames/inline text/base64/map JSON and segments, with source-prefix/UTF-16 work and optional content copies. Index, region, mapping/content arrays and output bytes scale with those populations and texts.
// @evidence contracts/performance.md#reuse-equivalent-work Every artifact in one emit shares the output index and exact region cache for the same captured compiler generation and preamble.
// @evidence contracts/performance.md#bound-retention-and-release-resources The closure keeps its captured native program/options, output index and lazy source-object region cache reachable. Source count, paths and optional authored content have no configured byte/population cap; the caller must discard the closure when its serialized emit ends, and other aliases can retain captured values afterward. No process-global cache or new checker lease is acquired.
func (p *Program) NewSourceMapCorrector() func(fileName, text string) (string, error) {
  if p == nil || p.TSProgram == nil || p.SourcePreamble == "" {
    return func(_ string, text string) (string, error) { return text, nil }
  }
  program, preamble := p.TSProgram, p.SourcePreamble
  host := &pluginEmitHost{program: program}
  options := program.Options()
  if !options.SourceMap.IsTrue() && !options.InlineSourceMap.IsTrue() && !options.GetAreDeclarationMapsEnabled() {
    return func(_ string, text string) (string, error) { return text, nil }
  }
  directories := map[shimtspath.PathKey]shimtspath.RootedDirectoryPath{}
  register := func(output, mapOutput shimtspath.RootedFilePath, source *ast.SourceFile) {
    if output == "" {
      return
    }
    directory := shimcompiler.SourceMapDirectory(options, host, output, source)
    directories[shimcompiler.ProgramPathKey(program, output)] = directory
    if mapOutput != "" {
      directories[shimcompiler.ProgramPathKey(program, mapOutput)] = directory
    }
  }
  for _, source := range shimcompiler.SourceFilesToEmit(host) {
    outputs := shimcompiler.OutputPathsFor(source, options, host)
    register(outputs.JsFilePath(), outputs.SourceMapFilePath(), source)
    register(outputs.DeclarationFilePath(), outputs.DeclarationMapPath(), source)
  }
  regions := map[*ast.SourceFile]*authoredRegion{}
  resolve := func(source string, directory shimtspath.RootedDirectoryPath) *authoredRegion {
    name, rooted := shimtspath.TryRootedFilePathFromAbsolute(sourceMapFileName(source, directory))
    if !rooted {
      return nil
    }
    target := program.GetSourceFile(name)
    if target == nil {
      return nil
    }
    region, found := regions[target]
    if !found {
      region = newAuthoredRegionLazy(string(target.FileName()), target.Text(), preamble)
      regions[target] = region
    }
    return region
  }
  return func(fileName, text string) (string, error) {
    output := shimtspath.ToRootedFilePath(fileName, program.GetCurrentDirectory())
    if p.isBuildInfoOutput(output) {
      return text, nil
    }
    lower := strings.ToLower(fileName)
    external := strings.HasSuffix(lower, ".map")
    if !external && (!options.InlineSourceMap.IsTrue() || !isInlineSourceMapCarrier(lower)) {
      return text, nil
    }
    directory, known := directories[shimcompiler.ProgramPathKey(program, output)]
    if !known {
      return "", fmt.Errorf("driver: source map output has no compiler source directory: %s", fileName)
    }
    mapText := text
    start, end := 0, 0
    if !external {
      var found bool
      start, end, found = inlineSourceMapTrailer(text)
      if !found {
        return text, nil
      }
      raw, err := base64.StdEncoding.DecodeString(strings.TrimRight(text[start:end], " \t"))
      if err != nil {
        return "", fmt.Errorf("driver: invalid inline source map in %s: %w", fileName, err)
      }
      mapText = string(raw)
    }
    corrected, valid := correctAuthoredSourceMap(mapText, func(source string) *authoredRegion { return resolve(source, directory) })
    if !valid {
      return "", fmt.Errorf("driver: invalid source map in %s", fileName)
    }
    if external {
      return corrected, nil
    }
    return text[:start] + base64.StdEncoding.EncodeToString([]byte(corrected)) + text[end:], nil
  }
}

// sourceMapFileName reverses the pinned generator's raw file-URL spelling.
// GetRelativePathToDirectoryOrUrl does not percent-encode source names, so a
// literal '%' remains filename data and must not undergo URL unescaping.
func sourceMapFileName(source string, directory shimtspath.RootedDirectoryPath) string {
  name := shimtspath.GetNormalizedAbsolutePath(source, directory)
  if strings.HasPrefix(name, "file:///") {
    drive := strings.TrimPrefix(name, "file:///")
    if len(drive) >= 3 && drive[1] == ':' && drive[2] == '/' {
      return drive
    }
  }
  return strings.TrimPrefix(name, "file://")
}

// correctAuthoredSourceMap shares exact region removal between syntactic
// printer maps and native emitted maps while each caller owns source lookup.
func correctAuthoredSourceMap(sourceMap string, resolve func(string) *authoredRegion) (string, bool) {
  var doc map[string]json.RawMessage
  if json.Unmarshal([]byte(sourceMap), &doc) != nil {
    return "", false
  }
  var sources []string
  var mappings string
  if json.Unmarshal(doc["sources"], &sources) != nil || json.Unmarshal(doc["mappings"], &mappings) != nil {
    return "", false
  }
  regions := make([]*authoredRegion, len(sources))
  anyRegion := false
  for index, source := range sources {
    if region := resolve(source); region != nil {
      regions[index] = region
      anyRegion = true
    }
  }
  if !anyRegion {
    return sourceMap, true
  }
  remapped, valid := remapSourcePositions(mappings, func(source, line, column int) (int, int, bool) {
    if source < 0 || source >= len(regions) || regions[source] == nil {
      return line, column, true
    }
    return regions[source].authoredPosition(line, column)
  })
  if !valid {
    return "", false
  }
  doc["mappings"] = marshalSourceMapJSON(remapped)
  if raw, present := doc["sourcesContent"]; present {
    var contents []*string
    if json.Unmarshal(raw, &contents) != nil {
      return "", false
    }
    for index, region := range regions {
      if region != nil && index < len(contents) && contents[index] != nil {
        text := region.authoredText()
        contents[index] = &text
      }
    }
    doc["sourcesContent"] = marshalSourceMapJSON(contents)
  }
  return string(marshalSourceMapJSON(doc)), true
}

// authoredRegion is where a source preamble sits in one parsed file, in the
// line and UTF-16 column coordinates a source map records, and that file's
// authored text.
type authoredRegion struct {
  // startLine and startColumn locate the preamble's first character.
  startLine, startColumn int

  // endLine and endColumn locate the first character after it.
  endLine, endColumn int

  // sourceText, start and length locate the injected region inside the parsed
  // text so authoredText can strip the preamble lazily only when sourcesContent
  // is present.
  sourceText string
  start      int
  length     int
  text       string
  textReady  bool
}

// newAuthoredRegion locates preamble in the parsed text of fileName, or
// returns nil when the preamble was never injected into it, and populates text.
func newAuthoredRegion(fileName, text, preamble string) *authoredRegion {
  region := newAuthoredRegionLazy(fileName, text, preamble)
  if region != nil {
    region.authoredText()
  }
  return region
}

// newAuthoredRegionLazy locates preamble in the parsed text of fileName, or
// returns nil when the preamble was never injected into it. Authored text is
// materialized lazily by authoredText so maps without sourcesContent pay zero
// source-copy cost.
func newAuthoredRegionLazy(fileName, text, preamble string) *authoredRegion {
  start, length, found := sourcePreambleRegion(fileName, text, preamble)
  if !found {
    return nil
  }
  startLine, startColumn := sourceMapPosition(text[:start])
  preambleLines, lastColumn := sourceMapPosition(text[start : start+length])
  endColumn := lastColumn
  if preambleLines == 0 {
    endColumn += startColumn
  }
  return &authoredRegion{
    startLine:   startLine,
    startColumn: startColumn,
    endLine:     startLine + preambleLines,
    endColumn:   endColumn,
    sourceText:  text,
    start:       start,
    length:      length,
  }
}

func (r *authoredRegion) authoredText() string {
  if !r.textReady {
    r.text = r.sourceText[:r.start] + r.sourceText[r.start+r.length:]
    r.textReady = true
  }
  return r.text
}

// authoredPosition maps a parsed-text position to the authored text. ok is false
// for a position inside the preamble, which the author never wrote.
func (r *authoredRegion) authoredPosition(line, column int) (int, int, bool) {
  if line < r.startLine || line == r.startLine && column < r.startColumn {
    return line, column, true
  }
  if line < r.endLine || line == r.endLine && column < r.endColumn {
    return 0, 0, false
  }
  if line == r.endLine {
    return r.startLine, r.startColumn + column - r.endColumn, true
  }
  return line - (r.endLine - r.startLine), column, true
}

// sourceMapPosition returns the line and UTF-16 column reached at the end of
// text, counting line terminators the way ECMAScript does.
func sourceMapPosition(text string) (int, int) {
  line, lineStart := 0, 0
  for index := 0; index < len(text); {
    switch {
    case text[index] == '\r' && index+1 < len(text) && text[index+1] == '\n':
      index += 2
    case text[index] == '\r' || text[index] == '\n':
      index++
    case strings.HasPrefix(text[index:], " ") || strings.HasPrefix(text[index:], " "):
      index += len(" ")
    default:
      index++
      continue
    }
    line++
    lineStart = index
  }
  column := 0
  for _, r := range text[lineStart:] {
    column += utf16.RuneLen(r)
  }
  return line, column
}

// remapSourcePositions rewrites every source position of a `mappings` string
// through remap, dropping a segment remap rejects. valid is false when the
// string cannot be decoded.
func remapSourcePositions(mappings string, remap func(source, line, column int) (int, int, bool)) (string, bool) {
  var source, sourceLine, sourceColumn, name int
  var outSource, outSourceLine, outSourceColumn, outName int
  var out strings.Builder
  out.Grow(len(mappings))
  var fields [5]int
  lineStart := 0
  for lineIndex := 0; ; lineIndex++ {
    semi := strings.IndexByte(mappings[lineStart:], ';')
    var line string
    if semi < 0 {
      line = mappings[lineStart:]
    } else {
      line = mappings[lineStart : lineStart+semi]
    }
    if lineIndex > 0 {
      out.WriteByte(';')
    }
    if line != "" {
      var column, outColumn int
      wroteSeg := false
      segStart := 0
      for {
        comma := strings.IndexByte(line[segStart:], ',')
        var segment string
        if comma < 0 {
          segment = line[segStart:]
        } else {
          segment = line[segStart : segStart+comma]
        }
        if segment != "" {
          count, ok := decodeVLQInto(segment, &fields)
          if !ok || (count != 1 && count != 4 && count != 5) {
            return "", false
          }
          column += fields[0]
          if count == 1 {
            if wroteSeg {
              out.WriteByte(',')
            }
            appendVLQValue(&out, column-outColumn)
            wroteSeg = true
            outColumn = column
          } else {
            source += fields[1]
            sourceLine += fields[2]
            sourceColumn += fields[3]
            if count == 5 {
              name += fields[4]
            }
            mappedLine, mappedColumn, keep := remap(source, sourceLine, sourceColumn)
            if keep {
              if wroteSeg {
                out.WriteByte(',')
              }
              appendVLQValue(&out, column-outColumn)
              appendVLQValue(&out, source-outSource)
              appendVLQValue(&out, mappedLine-outSourceLine)
              appendVLQValue(&out, mappedColumn-outSourceColumn)
              if count == 5 {
                appendVLQValue(&out, name-outName)
                outName = name
              }
              wroteSeg = true
              outColumn = column
              outSource = source
              outSourceLine = mappedLine
              outSourceColumn = mappedColumn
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
  return out.String(), true
}
