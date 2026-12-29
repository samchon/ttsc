package linthost

import (
  "crypto/sha256"
  "encoding/json"
  "fmt"
  "io"
  "os"
  "sort"
  "strings"
  "unicode/utf16"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

type lspPosition struct {
  Line      int `json:"line"`
  Character int `json:"character"`
}

type lspRange struct {
  Start lspPosition `json:"start"`
  End   lspPosition `json:"end"`
}

type lspPositionWire struct {
  Line      *int `json:"line"`
  Character *int `json:"character"`
}

type lspRangeWire struct {
  Start *lspPositionWire `json:"start"`
  End   *lspPositionWire `json:"end"`
}

type lspDiagnostic struct {
  Range              lspRange                `json:"range"`
  Severity           int                     `json:"severity,omitempty"`
  Code               string                  `json:"code,omitempty"`
  CodeDescription    *lspCodeDescription     `json:"codeDescription,omitempty"`
  Source             string                  `json:"source,omitempty"`
  Message            string                  `json:"message"`
  Tags               []int                   `json:"tags,omitempty"`
  RelatedInformation []lspRelatedInformation `json:"relatedInformation,omitempty"`
}

// lspLocation is the LSP Location: a URI plus a range inside it. The lint
// sidecar only ever emits locations in the file being linted, so the URI is
// always that file's, but the field is present because LSP requires it on every
// related location.
type lspLocation struct {
  URI   string   `json:"uri"`
  Range lspRange `json:"range"`
}

// lspRelatedInformation is one entry of a diagnostic's relatedInformation: a
// secondary location the finding points at, with a message naming the link. The
// editor renders each as a clickable line under the diagnostic.
type lspRelatedInformation struct {
  Location lspLocation `json:"location"`
  Message  string      `json:"message"`
}

// lspCodeDescription mirrors the proxy's LSPCodeDescription: a docs URL for the
// diagnostic's Code, which editors surface as the link on the rule id in the
// Problems panel. ruleDocumentationURL derives the href per rule family (see
// rule_docs.go); rules with no vetted page leave the whole field absent.
type lspCodeDescription struct {
  Href string `json:"href"`
}

type lspCommand struct {
  Title     string            `json:"title"`
  Command   string            `json:"command"`
  Arguments []json.RawMessage `json:"arguments,omitempty"`
}

type lspCodeAction struct {
  Title       string      `json:"title"`
  Kind        string      `json:"kind,omitempty"`
  Command     *lspCommand `json:"command,omitempty"`
  IsPreferred bool        `json:"isPreferred,omitempty"`
}

type lspCodeActionContextWire struct {
  Only []string `json:"only,omitempty"`
}

type lspTextEdit struct {
  Range   lspRange `json:"range"`
  NewText string   `json:"newText"`
}

type lspWorkspaceEdit struct {
  Changes map[string][]lspTextEdit `json:"changes,omitempty"`
}

type lspSuggestionSelection struct {
  Rule            string `json:"rule"`
  Message         string `json:"message"`
  Pos             int    `json:"pos"`
  End             int    `json:"end"`
  SuggestionIndex int    `json:"suggestionIndex"`
  Title           string `json:"title"`
  SourceHash      string `json:"sourceHash"`
  Fingerprint     string `json:"fingerprint"`
}

type lspProjectDiagnostics struct {
  URI         string          `json:"uri"`
  Diagnostics []lspDiagnostic `json:"diagnostics"`
}

type lspDiagnosticsResult struct {
  Document []lspDiagnostic        `json:"document"`
  Project  *lspProjectDiagnostics `json:"project,omitempty"`
}

type lspCommandOptions struct {
  argumentsJSON string
  command       string
  contextJSON   string
  // contentStdin reports whether the caller passed --content-stdin. When
  // set, RunLSPExecuteCommand reads the FULL document buffer from os.Stdin
  // (to EOF) and formats that text in memory instead of reading the target
  // file from disk. See lspFormatBuffer.
  contentStdin bool
  // inlineContent is the document buffer when the daemon carried it in the
  // request. A one-shot command leaves it nil and reads stdin instead.
  inlineContent *string
  cwd           string
  pluginsJSON   string
  // rangeJSON carries the editor selection used to limit quickfix.ttsc
  // actions. Source fix-all and format actions remain document-wide.
  rangeJSON          string
  semanticConfigPath string
  tsconfig           string
  uri                string
  projectIdentity    publicrule.ProjectIdentity
  stderr             io.Writer
  process            *lintProcess
  // resident is what a daemon keeps between its requests. Its zero value is a
  // one-shot command.
  resident lspResidency
}

func (o *lspCommandOptions) stderrWriter() io.Writer {
  if o != nil && o.stderr != nil {
    return o.stderr
  }
  return os.Stderr
}

// lspCommandIDs is the workspace/executeCommand ids owned by @ttsc/lint, shared
// by the one-shot verb and the resident lsp-serve loop.
func lspCommandIDs() []string {
  return []string{
    commandLintFixAll,
    commandLintApplySuggestion,
    commandFormatDocument,
  }
}

// lspCodeActionKinds is the CodeActionKind values @ttsc/lint may return.
func lspCodeActionKinds() []string {
  return []string{"quickfix.ttsc", "source.fixAll.ttsc", "source.format"}
}

// RunLSPCommandIDs prints the workspace/executeCommand ids owned by @ttsc/lint.

func filterFindingsForPath(findings []*Finding, target string) []*Finding {
  target = canonicalProjectPath("", pathidentity.Location(target))
  out := make([]*Finding, 0, len(findings))
  matched := make(map[*shimast.SourceFile]bool, 4)
  for _, finding := range findings {
    if finding == nil || finding.File == nil {
      continue
    }
    ok, seen := matched[finding.File]
    if !seen {
      ok = canonicalProjectPath("", pathidentity.Location(string(finding.File.FileName()))) == target
      matched[finding.File] = ok
    }
    if ok {
      out = append(out, finding)
    }
  }
  return out
}

func (p lspPositions) diagnostic(finding *Finding) lspDiagnostic {
  return lspDiagnostic{
    Range:              p.span(finding.File, finding.Pos, finding.End),
    Severity:           lspSeverity(finding.Severity),
    Code:               finding.Rule,
    CodeDescription:    lspCodeDescriptionForRule(finding.Rule),
    Source:             "@ttsc/lint",
    Message:            finding.Message,
    Tags:               lspDiagnosticTags(finding.Tags),
    RelatedInformation: p.relatedInformation(finding),
  }
}

// relatedInformation renders the finding's related locations. Each location
// lives in the finding's own file, so it resolves the byte ranges against that
// file's text and stamps the file's URI onto every entry. Returns nil for a
// finding with no related locations, keeping the omitempty field absent rather
// than an empty array.
func (p lspPositions) relatedInformation(finding *Finding) []lspRelatedInformation {
  if finding == nil || len(finding.RelatedInformation) == 0 || finding.File == nil {
    return nil
  }
  uri := fileURL(string(finding.File.FileName()))
  out := make([]lspRelatedInformation, 0, len(finding.RelatedInformation))
  for _, item := range finding.RelatedInformation {
    out = append(out, lspRelatedInformation{
      Location: lspLocation{
        URI:   uri,
        Range: p.span(finding.File, item.Pos, item.End),
      },
      Message: item.Message,
    })
  }
  return out
}

// lspDiagnosticTags converts the rule-supplied tags to their integer wire
// values, dropping any the wire does not define so a future rule.DiagnosticTag
// value cannot ship an integer no editor understands. Returns nil for an empty
// set, keeping the omitempty field absent rather than an empty array.
func lspDiagnosticTags(tags []publicrule.DiagnosticTag) []int {
  if len(tags) == 0 {
    return nil
  }
  out := make([]int, 0, len(tags))
  for _, tag := range tags {
    switch tag {
    case publicrule.DiagnosticTagUnnecessary, publicrule.DiagnosticTagDeprecated:
      out = append(out, int(tag))
    }
  }
  if len(out) == 0 {
    return nil
  }
  return out
}

func lspSeverity(severity Severity) int {
  if severity == SeverityError {
    return 1
  }
  return 2
}

func hasFixableFinding(findings []*Finding) bool {
  for _, finding := range findings {
    if finding != nil && len(finding.Fix) > 0 {
      return true
    }
  }
  return false
}

func hasFormatFinding(findings []*Finding) bool {
  for _, finding := range findings {
    if finding != nil && finding.IsFormat && len(finding.Fix) > 0 {
      return true
    }
  }
  return false
}

func filterLintFindings(findings []*Finding) []*Finding {
  out := make([]*Finding, 0, len(findings))
  for _, finding := range findings {
    if finding != nil && !finding.IsFormat {
      out = append(out, finding)
    }
  }
  return out
}

func acceptsActionKind(raw string, kind string) bool {
  var ctx lspCodeActionContextWire
  if strings.TrimSpace(raw) == "" || json.Unmarshal([]byte(raw), &ctx) != nil || len(ctx.Only) == 0 {
    return true
  }
  for _, only := range ctx.Only {
    if only == kind || strings.HasPrefix(kind, only+".") {
      return true
    }
  }
  return false
}

func lspSuggestionCodeActions(
  opts *lspCommandOptions,
  findings []*Finding,
  requestedRange lspRange,
) []lspCodeAction {
  actions := make([]lspCodeAction, 0)
  sourceHashes := make(map[*shimast.SourceFile]string)
  positions := lspPositions{}
  for _, finding := range findings {
    if len(finding.Suggestions) == 0 ||
      !lspRangesOverlap(requestedRange, positions.span(finding.File, finding.Pos, finding.End)) {
      continue
    }
    sourceHash, ok := sourceHashes[finding.File]
    if !ok {
      sourceHash = lspSourceHash(finding.File.Text())
      sourceHashes[finding.File] = sourceHash
    }
    for index, suggestion := range finding.Suggestions {
      uriArg, _ := json.Marshal(opts.uri)
      selectionArg, _ := json.Marshal(lspSuggestionSelection{
        Rule:            finding.Rule,
        Message:         finding.Message,
        Pos:             finding.Pos,
        End:             finding.End,
        SuggestionIndex: index,
        Title:           suggestion.Title,
        SourceHash:      sourceHash,
        Fingerprint:     lspSuggestionFingerprint(finding, suggestion),
      })
      actions = append(actions, lspCodeAction{
        Title: suggestion.Title,
        Kind:  "quickfix.ttsc",
        Command: &lspCommand{
          Title:     suggestion.Title,
          Command:   commandLintApplySuggestion,
          Arguments: []json.RawMessage{uriArg, selectionArg},
        },
      })
    }
  }
  return actions
}

func parseRequestedLSPRange(raw string) (lspRange, bool) {
  var wire lspRangeWire
  if strings.TrimSpace(raw) == "" || json.Unmarshal([]byte(raw), &wire) != nil ||
    wire.Start == nil || wire.End == nil ||
    wire.Start.Line == nil || wire.Start.Character == nil ||
    wire.End.Line == nil || wire.End.Character == nil {
    return lspRange{}, false
  }
  requested := lspRange{
    Start: lspPosition{Line: *wire.Start.Line, Character: *wire.Start.Character},
    End:   lspPosition{Line: *wire.End.Line, Character: *wire.End.Character},
  }
  if requested.Start.Line < 0 || requested.Start.Character < 0 ||
    requested.End.Line < 0 || requested.End.Character < 0 ||
    compareLSPPositions(requested.Start, requested.End) > 0 {
    return lspRange{}, false
  }
  return requested, true
}

// lspRangesOverlap reports whether two ranges share a place. The end of a range
// is outside of it, and an empty range is the place at its start.
func lspRangesOverlap(left lspRange, right lspRange) bool {
  return compareLSPPositions(left.Start, right.Start) == 0 ||
    compareLSPPositions(left.Start, right.End) < 0 &&
      compareLSPPositions(right.Start, left.End) < 0
}

func compareLSPPositions(left lspPosition, right lspPosition) int {
  if left.Line < right.Line {
    return -1
  }
  if left.Line > right.Line {
    return 1
  }
  if left.Character < right.Character {
    return -1
  }
  if left.Character > right.Character {
    return 1
  }
  return 0
}

func lspSourceHash(source string) string {
  return fmt.Sprintf("%x", sha256.Sum256([]byte(source)))
}

func lspSuggestionFingerprint(finding *Finding, suggestion Suggestion) string {
  payload, _ := json.Marshal(struct {
    Rule    string     `json:"rule"`
    Message string     `json:"message"`
    Pos     int        `json:"pos"`
    End     int        `json:"end"`
    Title   string     `json:"title"`
    Edits   []TextEdit `json:"edits"`
  }{
    Rule:    finding.Rule,
    Message: finding.Message,
    Pos:     finding.Pos,
    End:     finding.End,
    Title:   suggestion.Title,
    Edits:   suggestion.Edits,
  })
  return fmt.Sprintf("%x", sha256.Sum256(payload))
}

// byteOffsetToLSPPosition converts a byte offset in the linted file into the LSP
// Position the editor is given for it: a 0-based line and a column counted in
// UTF-16 code units.
//
// UTF-16 is both the LSP default and the encoding the sidecar protocol fixes:
// the host settles the session's PositionEncodingKind negotiation on UTF-16 so a
// sidecar always emits UTF-16 columns and always receives them, which is why no
// request or response on this wire carries an encoding field. See the LSP
// sidecar verb section of
// website/src/content/docs/development/concepts/protocol.mdx.
//
// A line ends at LF, CRLF or CR, as the LSP defines. U+2028 and U+2029 end a line
// of ECMAScript and of the compiler's line map, but not one of the editor, where
// each is one more character of its line (samchon/ttsc#2928).
func byteOffsetToLSPPosition(text string, offset int) lspPosition {
  if offset < 0 {
    offset = 0
  }
  if offset > len(text) {
    offset = len(text)
  }
  line, character := 0, 0
  for i := 0; i < offset; {
    r, size := utf8.DecodeRuneInString(text[i:])
    if i+size > offset {
      break
    }
    switch r {
    case '\r':
      line++
      character = 0
      i += size
      if i < offset && i < len(text) && text[i] == '\n' {
        i++
      }
      continue
    case '\n':
      line++
      character = 0
    default:
      character += utf16.RuneLen(r)
    }
    i += size
  }
  return lspPosition{Line: line, Character: character}
}

// lspPositions converts the offsets of findings for one request, by where the
// editor's lines of each file start.
//
// The compiler's line map also breaks lines at U+2028 and U+2029, so the starts
// behind those are left out. That is asked once per file, because a request
// converts several offsets for every finding.
type lspPositions map[*shimast.SourceFile][]int

// at answers as byteOffsetToLSPPosition does for the whole text, and reads the
// line of offset alone. A finding without a file stays at the zero position.
func (p lspPositions) at(file *shimast.SourceFile, offset int) lspPosition {
  if file == nil {
    return lspPosition{}
  }
  text := file.Text()
  offset = min(max(offset, 0), len(text))
  starts, known := p[file]
  if !known {
    for _, start := range shimscanner.GetECMALineStarts(file) {
      if before := text[:start]; !strings.HasSuffix(before, "\u2028") && !strings.HasSuffix(before, "\u2029") {
        starts = append(starts, int(start))
      }
    }
    p[file] = starts
  }
  line := sort.SearchInts(starts, offset+1) - 1
  position := byteOffsetToLSPPosition(text[starts[line]:], offset-starts[line])
  position.Line += line
  return position
}

func (p lspPositions) span(file *shimast.SourceFile, pos, end int) lspRange {
  return lspRange{Start: p.at(file, pos), End: p.at(file, end)}
}

func writeJSONWithIO(stdout, stderr io.Writer, value any) int {
  // Every answer is made of strings, numbers and their collections.
  data, _ := json.Marshal(value)
  if _, err := fmt.Fprintln(stdout, string(data)); err != nil {
    fmt.Fprintf(stderr, "@ttsc/lint: write JSON output: %v\n", err)
    return 3
  }
  return 0
}
