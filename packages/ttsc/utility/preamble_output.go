package utility

import (
  "bytes"
  "encoding/base64"
  "encoding/json"
  "fmt"
  "strings"
  "sync"
  "unicode/utf16"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/sourcemaptrailer"
)

// preambleInsertion describes generated coordinates only. Source coordinates
// and sourcesContent have already been corrected by the driver.
type preambleInsertion struct {
  line   int
  lines  int
  column int
}

// newPreambleOutputWriter couples a compiler-selected external map with the
// carrier text whose final preamble decision it describes. Native emit writes
// maps first, while plugin emit writes carriers first. Only earlier maps wait;
// ordinary carriers still write at their callback. Each map is delivered once.
// The returned finish operation rejects undelivered paired maps rather than
// silently publishing a map with unknown generated coordinates. Write failures
// can leave partial disk output, as with the underlying compiler writer.
//
// Only the comments that lead the preamble are restored. The compiler drops a
// comment from some outputs, but it emits a statement in its own form, so the
// source text of one must not be added again (samchon/ttsc#2718).
func newPreambleOutputWriter(prog *driver.Program) (shimcompiler.WriteFile, func() error) {
  program := prog.TSProgram
  comments := preambleCommentsOf(prog.SourcePreamble, program.Options().NewLine.GetNewLineCharacter())
  if len(comments) == 0 || shouldRemoveComments(prog) {
    return func(name shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
      return driver.DefaultWriteFile(string(name), text)
    }, func() error { return nil }
  }
  key := func(name shimtspath.RootedFilePath) shimtspath.PathKey {
    return shimcompiler.ProgramPathKey(program, name)
  }
  pairs := map[shimtspath.PathKey]shimtspath.PathKey{}
  for _, source := range shimcompiler.SourceFilesToEmit(program) {
    paths := shimcompiler.OutputPathsFor(source, program.Options(), program)
    if paths.SourceMapFilePath() != "" && paths.JsFilePath() != "" {
      pairs[key(paths.SourceMapFilePath())] = key(paths.JsFilePath())
    }
    if paths.DeclarationMapPath() != "" && paths.DeclarationFilePath() != "" {
      pairs[key(paths.DeclarationMapPath())] = key(paths.DeclarationFilePath())
    }
  }
  type pendingMap struct {
    name shimtspath.RootedFilePath
    text string
  }
  pending := map[shimtspath.PathKey][]pendingMap{}
  decisions := map[shimtspath.PathKey]preambleInsertion{}
  var mutex sync.Mutex
  writeMap := func(name shimtspath.RootedFilePath, text string, insertion preambleInsertion) error {
    shifted, err := shiftPreambleMap(text, insertion)
    if err != nil {
      return fmt.Errorf("ttsc utility: generated source map %s: %w", name, err)
    }
    return driver.DefaultWriteFile(string(name), shifted)
  }
  writer := func(name shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    mutex.Lock()
    defer mutex.Unlock()
    output := key(name)
    if carrier, paired := pairs[output]; paired {
      if insertion, seen := decisions[carrier]; seen {
        return writeMap(name, text, insertion)
      }
      waiting := pending[carrier]
      replaced := false
      for index := range waiting {
        if waiting[index].name == name {
          waiting[index].text = text
          replaced = true
          break
        }
      }
      if !replaced {
        pending[carrier] = append(waiting, pendingMap{name: name, text: text})
      }
      return nil
    }
    insertion := preambleInsertion{}
    if isSourcePreambleOutputTarget(string(name)) {
      if missing := missingPreambleComments(comments, text); missing != "" {
        insertion = preambleInsertionFor(text, missing)
        if program.Options().InlineSourceMap.IsTrue() {
          var err error
          text, err = shiftPreambleInlineMap(text, insertion)
          if err != nil {
            return fmt.Errorf("ttsc utility: generated inline source map %s: %w", name, err)
          }
        }
        text = driver.ApplySourcePreamble(text, missing)
      }
    }
    decisions[output] = insertion
    if waiting, ok := pending[output]; ok {
      delete(pending, output)
      for _, mapping := range waiting {
        if err := writeMap(mapping.name, mapping.text, insertion); err != nil {
          return err
        }
      }
    }
    return driver.DefaultWriteFile(string(name), text)
  }
  finish := func() error {
    mutex.Lock()
    defer mutex.Unlock()
    remaining := 0
    for _, waiting := range pending {
      remaining += len(waiting)
    }
    if remaining != 0 {
      return fmt.Errorf("ttsc utility: %d source maps have no emitted carrier", remaining)
    }
    return nil
  }
  return writer, finish
}

// preambleComment is one comment that leads a preamble.
type preambleComment struct {
  // text is the comment with the trivia up to the next one, in the line endings
  // of the project's outputs.
  text string
  // lines holds the lines of the comment without the white space around them.
  // Empty lines are left out.
  lines []string
  // single is true for a comment that ends with its line.
  single bool
}

// preambleCommentsOf returns the comments in front of the first statement of
// preamble, in their order.
func preambleCommentsOf(preamble, newLine string) []preambleComment {
  preamble = strings.NewReplacer("\r\n", "\n", "\r", "\n", "\u2028", "\n", "\u2029", "\n").Replace(preamble)
  var comments []preambleComment
  var starts []int
  factory := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
  for comment := range shimscanner.GetLeadingCommentRanges(factory, preamble, 0) {
    var lines []string
    for _, line := range strings.Split(preamble[comment.Pos():comment.End()], "\n") {
      if line = strings.TrimSpace(line); line != "" {
        lines = append(lines, line)
      }
    }
    comments = append(comments, preambleComment{lines: lines, single: comment.Kind == shimast.KindSingleLineCommentTrivia})
    starts = append(starts, comment.Pos())
  }
  end := shimscanner.SkipTrivia(preamble, 0)
  for index := len(comments) - 1; index >= 0; index-- {
    start := starts[index]
    if index == 0 {
      start = 0
    }
    comments[index].text = strings.ReplaceAll(preamble[start:end], "\n", newLine)
    end = start
  }
  return comments
}

// missingPreambleComments returns the text of the comments that output does not
// hold.
func missingPreambleComments(comments []preambleComment, output string) string {
  var missing strings.Builder
  for _, comment := range comments {
    if !comment.standsIn(output) {
      missing.WriteString(comment.text)
    }
  }
  return missing.String()
}

// standsIn reports whether output holds the comment as the compiler prints it.
//
// The compiler trims every line of a block comment, indents it again and ends it
// with the project's newLine, so the source text itself may not be there
// (samchon/ttsc#2736).
func (comment preambleComment) standsIn(output string) bool {
  for {
    _, after, found := strings.Cut(output, comment.lines[0])
    if !found {
      return false
    }
    if comment.endsIn(after) {
      return true
    }
    output = after
  }
}

// endsIn reports whether after, the text behind the first line of the comment,
// goes on with the rest of the comment.
func (comment preambleComment) endsIn(after string) bool {
  others := comment.lines[1:]
  if len(others) == 0 && !comment.single {
    return true
  }
  tail, rest, _ := strings.Cut(after, "\n")
  if strings.TrimSpace(tail) != "" {
    return false
  }
  for index, want := range others {
    line := ""
    for line == "" {
      if rest == "" {
        return false
      }
      line, rest, _ = strings.Cut(rest, "\n")
      line = strings.TrimSpace(line)
    }
    if index == len(others)-1 {
      return strings.HasPrefix(line, want)
    }
    if line != want {
      return false
    }
  }
  return true
}

// preambleInsertionFor mirrors ApplySourcePreamble's BOM/hashbang position.
// Map columns are UTF-16 units and CRLF is one line break. A newline added to
// an unterminated hashbang has no following original code to relocate.
func preambleInsertionFor(text, preamble string) preambleInsertion {
  insertion := preambleInsertion{}
  rest := strings.TrimPrefix(text, "\ufeff")
  if strings.HasPrefix(rest, "#!") {
    insertion.line = 1
  }
  previousCR := false
  for _, character := range preamble {
    if character == '\n' && previousCR {
      previousCR = false
      continue
    }
    previousCR = character == '\r'
    if character == '\r' || character == '\n' || character == '\u2028' || character == '\u2029' {
      insertion.lines++
      insertion.column = 0
    } else {
      insertion.column += utf16.RuneLen(character)
    }
  }
  return insertion
}

const preambleInlineMarker = sourcemaptrailer.InlineMarker

// shiftPreambleInlineMap changes only an emitted compiler trailer. Absent maps
// need no action; a present but undecodable map refuses misleading publication.
func shiftPreambleInlineMap(text string, insertion preambleInsertion) (string, error) {
  start, end, found := sourcemaptrailer.FindInline(text)
  if !found {
    return text, nil
  }
  decoded, err := base64.StdEncoding.DecodeString(strings.TrimRight(text[start:end], " \t"))
  if err != nil {
    return "", err
  }
  shifted, err := shiftPreambleMap(string(decoded), insertion)
  if err != nil {
    return "", err
  }
  return text[:start] + base64.StdEncoding.EncodeToString([]byte(shifted)) + text[end:], nil
}

// shiftPreambleMap relocates generated lines and the insertion line's first
// column delta in native flat maps. Original/name/source deltas and embedded
// source text remain unchanged. Native emit supplies flat version-3 maps.
func shiftPreambleMap(text string, insertion preambleInsertion) (string, error) {
  if insertion.lines == 0 && insertion.column == 0 {
    return text, nil
  }
  var document map[string]json.RawMessage
  if err := json.Unmarshal([]byte(text), &document); err != nil {
    return "", err
  }
  var version int
  if err := json.Unmarshal(document["version"], &version); err != nil || version != 3 {
    return "", fmt.Errorf("expected a version-3 map")
  }
  var mappings string
  if err := json.Unmarshal(document["mappings"], &mappings); err != nil {
    return "", err
  }
  rows := strings.Split(mappings, ";")
  if insertion.line < len(rows) {
    if rows[insertion.line] != "" && insertion.column != 0 {
      shifted, err := shiftPreambleColumn(rows[insertion.line], insertion.column)
      if err != nil {
        return "", err
      }
      rows[insertion.line] = shifted
    }
    moved := make([]string, len(rows)+insertion.lines)
    copy(moved, rows[:insertion.line])
    copy(moved[insertion.line+insertion.lines:], rows[insertion.line:])
    rows = moved
  }
  document["mappings"], _ = json.Marshal(strings.Join(rows, ";"))
  var buffer bytes.Buffer
  encoder := json.NewEncoder(&buffer)
  encoder.SetEscapeHTML(false)
  // Every value was parsed from text above, so encoding cannot fail.
  _ = encoder.Encode(document)
  return strings.TrimSuffix(buffer.String(), "\n"), nil
}

// shiftPreambleColumn modifies the first generated-column delta alone; later
// segment deltas on that line are relative to their preceding segment.
func shiftPreambleColumn(row string, amount int) (string, error) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  value, power, end := 0, 1, 0
  for {
    if end >= len(row) {
      return "", fmt.Errorf("unterminated generated column")
    }
    digit := strings.IndexByte(alphabet, row[end])
    end++
    maximum := int(^uint(0) >> 1)
    if digit < 0 || power > maximum/32 || (digit&31) > (maximum-value)/power {
      return "", fmt.Errorf("invalid generated column")
    }
    value += (digit & 31) * power
    if digit < 32 {
      break
    }
    power *= 32
  }
  if value&1 != 0 {
    return "", fmt.Errorf("negative generated column")
  }
  if amount > int(^uint(0)>>1)/2-value/2 {
    return "", fmt.Errorf("generated column overflow")
  }
  value = (value/2 + amount) * 2
  var encoded strings.Builder
  for {
    digit := value & 31
    value >>= 5
    if value != 0 {
      digit |= 32
    }
    encoded.WriteByte(alphabet[digit])
    if value == 0 {
      break
    }
  }
  return encoded.String() + row[end:], nil
}
