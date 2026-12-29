package linthost

import (
  "fmt"
  "io"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "sync/atomic"
  "time"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimdw "github.com/microsoft/typescript-go/shim/diagnosticwriter"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// formatOutcome is what a format command has to say after its last write.
type formatOutcome struct {
  // edits counts the applied edits of every pass.
  edits int
  // unsettled lists the files that still changed in the last permitted pass, by
  // path.
  unsettled []unsettledFormat
  // unparsed holds the syntax errors of the files left as they were.
  unparsed []*shimast.Diagnostic
  // corrupted lists the files whose own formatted text did not parse or said
  // something else, by path.
  corrupted []corruptedFormat
  // failures holds the reports of the format rules that panicked.
  failures []*Finding
  // unreadable lists the selected files that exist and gave no text, by path.
  unreadable []error
  // failed is the write that ended the command, whose other counts are partial.
  failed error
}

// unsettledFormat is one file's last two passes, whose rules oppose each other.
type unsettledFormat struct {
  path        string
  last, prior []string
  // repeats marks a last pass that undid the one before it.
  repeats bool
}

// corruptedFormat names the rules whose edits a file could not keep.
type corruptedFormat struct {
  path string
  // damage says what the edits did, as the end of a sentence.
  damage string
  rules  []string
}

// What the edits of a refused file did. The first difference follows
// changedContent.
const (
  brokenSyntax   = "gave it a syntax error"
  changedContent = "changed what it says: "
)

// report returns the line that a command and the editor print.
func (c corruptedFormat) report() string {
  return fmt.Sprintf("@ttsc/lint: formatting %s with [%s] %s; the file was left as it was\n",
    c.path, strings.Join(c.rules, ", "), c.damage)
}

// report prints the outcome and returns the command's exit code.
func (o formatOutcome) report(opts *subcommandOpts, stdout, stderr io.Writer) int {
  if o.failed != nil {
    fmt.Fprintln(stderr, o.failed)
    return 3
  }
  code := 0
  if len(o.unsettled) > 0 {
    code = 2
    fmt.Fprintf(stderr, "@ttsc/lint: format cascade did not converge after %d passes\n", maxFormatPasses)
  }
  for _, file := range o.unsettled {
    fmt.Fprintf(stderr, "  %s: pass %d [%s]", file.path, maxFormatPasses, strings.Join(file.last, ", "))
    if len(file.prior) > 0 {
      fmt.Fprintf(stderr, ", pass %d [%s]", maxFormatPasses-1, strings.Join(file.prior, ", "))
    }
    if file.repeats {
      fmt.Fprint(stderr, " (two-pass repeat)")
    }
    fmt.Fprintln(stderr)
  }
  for _, file := range o.corrupted {
    code = 2
    fmt.Fprint(stderr, file.report())
  }
  if len(o.failures) > 0 {
    code = 2
    fmt.Fprint(stderr, ruleFailureReport(o.failures))
  }
  for _, err := range o.unreadable {
    code = 2
    fmt.Fprintln(stderr, err)
  }
  if len(o.unparsed) > 0 {
    code = 2
    shimdw.FormatASTDiagnosticsWithColorAndContext(stderr, o.unparsed, opts.cwd)
  }
  if code == 0 && opts.verbose && o.edits > 0 {
    fmt.Fprintf(stdout, "@ttsc/lint: formatted=%d edits\n", o.edits)
  }
  return code
}

// formatRuleFailures returns the reports of format rules that panicked. They
// carry no edit, so filterFormatFindings drops them.
func formatRuleFailures(findings []*Finding) []*Finding {
  var failures []*Finding
  for _, finding := range findings {
    if finding != nil && finding.engineFailure && isRegisteredFormatRule(finding.Rule) {
      failures = append(failures, finding)
    }
  }
  return failures
}

// ruleFailureReport writes one line for each failure.
func ruleFailureReport(failures []*Finding) string {
  var report strings.Builder
  for _, failure := range failures {
    report.WriteString(ruleFailureLine(string(failure.File.FileName()), failure))
  }
  return report.String()
}

// ruleFailureLine says that a rule failed on the file that the user calls name.
func ruleFailureLine(name string, failure *Finding) string {
  return fmt.Sprintf("@ttsc/lint: %s: %s\n", name, failure.Message)
}

// formatsAlone reports whether every rule of a format engine decides a file
// from that file's own syntax and text, as the built-in format rules do. A
// contributor's format rule can read types, project results and other files.
// Without one, a format engine leaves every other rule out.
func (e *Engine) formatsAlone() bool {
  return !e.hasContributorFileRules
}

// formatWork counts what formatProject did. Loaded is the files read and parsed
// for the first time, Parsed every further parse. Known is the files whose text
// an earlier command settled, which are read and nothing else. Program reports
// whether the compiler's Program of the project was built.
type formatWork struct {
  Loaded, Known, Walks, Parsed, Written int
  Program                               bool
}

// formattedSource is one source text brought to its settled form.
type formattedSource struct {
  // file is nil once a file is known to need neither a write nor a report, so
  // that its tree does not stay until the last file is done.
  file *shimast.SourceFile
  // known marks a text that was settled before and not parsed now.
  known bool
  // text is the last text reached, equal to file's when nothing changed.
  text  string
  edits int
  // walks and parsed count the lint walks and the parses of edited text.
  walks, parsed int
  unsettled     *unsettledFormat
  corrupted     *corruptedFormat
  // failures holds the panics of the last walk. The other rules still count.
  failures []*Finding
}

// formatProject formats every file of the project for an engine whose rules
// need nothing but the file.
//
// Such rules leave no use for a Program, whose construction resolves every
// import (samchon/ttsc#2485). The project's configuration names the files, and
// each is read, parsed and brought to its settled text in memory, on as many
// workers as lint uses, and written at most once. Nothing is written before
// every file is done, so the writes and their first error follow path order.
func formatProject(opts *subcommandOpts, engine *Engine, stderr io.Writer) (formatOutcome, int) {
  project, code := loadFixProgram(opts, loadProgramOptions{configOnly: true}, stderr)
  if code != 0 {
    return formatOutcome{}, code
  }

  names := formattableFileNames(project.parsed.FileNames(), project.parsed.CompilerOptions().GetAllowJS())
  workers := lintWorkers()
  if engine.runsSerial() || project.parsed.CompilerOptions().SingleThreaded.IsTrue() {
    workers = 1
  }
  formatter := fileFormatter{engine: engine, currentDirectory: project.cwd, cycle: &cycleMemo{}, settled: opts.settledFormats}
  results := make([]formattedSource, len(names))
  unreadable := make([]error, len(names))
  var loaded atomic.Int32
  runWorkers(workers, len(names), func(i int) {
    text, ok, err := readSelectedSource(names[i])
    if !ok {
      unreadable[i] = err
      return
    }
    results[i] = formatter.formatText(names[i], text)
    if !results[i].known {
      loaded.Add(1)
    }
  })

  outcome, work := formatter.publish(diskSources, results)
  outcome.unreadable = slices.DeleteFunc(unreadable, func(err error) bool { return err == nil })
  formatter.settled.save(time.Now())
  work.Loaded, work.Program = int(loaded.Load()), project.tsProgram != nil
  opts.process.reportFormat(work)
  return outcome, 0
}

// readSelectedSource reads a selected file as the compiler does. It reports
// false for a file without a text, with an error unless the file does not
// exist: the compiler passes over such a name, too.
func readSelectedSource(name shimtspath.RootedFilePath) (string, bool, error) {
  if text, ok := osvfs.FS().ReadFile(name); ok {
    return text, true, nil
  }
  // The compiler's file system does not say why.
  path := filepath.FromSlash(string(name))
  _, err := os.ReadFile(path)
  switch {
  case err == nil:
    return "", false, fmt.Errorf("@ttsc/lint: cannot read %s", path)
  case absentInput(err):
    return "", false, nil
  default:
    return "", false, fmt.Errorf("@ttsc/lint: read %s: %w", path, err)
  }
}

// formattableFileNames returns the selected files a format command may edit,
// sorted. A project can list a JavaScript file without allowing JavaScript; the
// compiler then leaves the file out, and so does this.
func formattableFileNames(selected []shimtspath.RootedFilePath, allowJS bool) []shimtspath.RootedFilePath {
  names := make([]shimtspath.RootedFilePath, 0, len(selected))
  for _, name := range selected {
    if isTypeScriptSourceFileName(string(name)) || allowJS && isLintSourceFileName(string(name)) {
      names = append(names, name)
    }
  }
  slices.Sort(names)
  return slices.Compact(names)
}

// formatText formats the text of the file called name, and drops its tree when
// nothing is left to do with it. A text it already knows as settled is not even
// parsed.
func (f fileFormatter) formatText(name shimtspath.RootedFilePath, text string) formattedSource {
  var key settledFormat
  if f.settled != nil {
    key = f.settledFormatOf(string(name), text)
    if f.settled.holds(key) {
      return formattedSource{known: true}
    }
  }
  file, parses := parseToFormat(name, text)
  result := f.format(file)
  result.parsed += parses - 1
  if len(file.Diagnostics()) != 0 || result.unsettled != nil || result.corrupted != nil || len(result.failures) != 0 {
    return result
  }
  if f.settled != nil {
    if result.text != text {
      key = f.settledFormatOf(string(name), result.text)
    }
    f.settled.add(key)
  }
  if result.text == text {
    return formattedSource{walks: result.walks, parsed: result.parsed}
  }
  return result
}

// parseToFormat parses text and reports how many parses that took.
//
// The project may treat the file as a module or as a script, by options and a
// package.json this command does not consult. The module reading is safe for
// both: it only withholds the trailing comma of a script's call to something
// named `await` (samchon/ttsc#2285). A script can also use `await` in a way that
// no module may, so a text with syntax errors is read again as its own syntax
// says, and the reading with fewer errors counts.
func parseToFormat(name shimtspath.RootedFilePath, text string) (*shimast.SourceFile, int) {
  kind := scriptKindForPath(string(name))
  parse := func(module bool) *shimast.SourceFile {
    return shimparser.ParseSourceFile(shimast.SourceFileParseOptions{
      FileName:                       name,
      ExternalModuleIndicatorOptions: shimast.ExternalModuleIndicatorOptions{Force: module},
    }, text, kind)
  }
  file := parse(true)
  if len(file.Diagnostics()) == 0 {
    return file, 1
  }
  if own := parse(false); len(own.Diagnostics()) < len(file.Diagnostics()) {
    file = own
  }
  return file, 2
}

// sourceStore is where formatted files come from and go to.
type sourceStore struct {
  // replace writes after over before, or reports false when path no longer
  // holds before.
  replace func(path, before, after string) (bool, error)
  // read returns the present text of path.
  read func(path string) (string, bool)
}

var diskSources = sourceStore{replace: writeEditedSource, read: readSourceText}

// fileFormatter formats single files for an engine that formatsAlone. Its
// workers share the resolved policy of the command.
type fileFormatter struct {
  engine           *Engine
  currentDirectory string
  cycle            *cycleMemo
  // settled remembers the texts that need no formatting, across commands.
  settled *settledFormats
}

// publish writes the results in order and sums them up. It stops at the first
// file that cannot be written.
func (f fileFormatter) publish(sources sourceStore, results []formattedSource) (formatOutcome, formatWork) {
  outcome, work := formatOutcome{}, formatWork{}
  for _, result := range results {
    if result.file == nil {
      if result.known {
        work.Known++
      }
      work.Walks += result.walks
      work.Parsed += result.parsed
      continue
    }
    path := absoluteProjectPath(f.currentDirectory, string(result.file.FileName()))
    result, wrote, err := f.write(sources, path, result)
    if err != nil {
      outcome.failed = err
      return outcome, work
    }
    work.Walks += result.walks
    work.Parsed += result.parsed
    if wrote {
      work.Written++
      outcome.edits += result.edits
    }
    outcome.unparsed = append(outcome.unparsed, result.file.Diagnostics()...)
    outcome.failures = append(outcome.failures, result.failures...)
    if result.unsettled != nil {
      result.unsettled.path = path
      outcome.unsettled = append(outcome.unsettled, *result.unsettled)
    }
    if result.corrupted != nil {
      result.corrupted.path = path
      outcome.corrupted = append(outcome.corrupted, *result.corrupted)
    }
  }
  return outcome, work
}

// format applies format edits to file until a pass finds none.
//
// A file with syntax errors is returned as it is, since its tree is the
// parser's guess and an edit computed from it can destroy what the user wrote.
// So is a file whose formatted text no longer parses or says something else.
func (f fileFormatter) format(file *shimast.SourceFile) formattedSource {
  if len(file.Diagnostics()) > 0 {
    return formattedSource{file: file, text: file.Text()}
  }
  applied := map[string]struct{}{}
  result, last := f.settle(file, applied)
  // A contributor's format rule may change more than the layout.
  if result.text == file.Text() || !f.engine.formatsAlone() {
    return result
  }
  if change := syntaxChange(file, last, applied); change != "" {
    return result.refused(changedContent+change, applied)
  }
  return result
}

// refused puts the source back, because the edits of rules damaged it.
func (r formattedSource) refused(damage string, rules map[string]struct{}) formattedSource {
  r.text, r.edits, r.unsettled = r.file.Text(), 0, nil
  r.corrupted = &corruptedFormat{path: string(r.file.FileName()), damage: damage, rules: sortedKeys(rules)}
  return r
}

// settle runs the passes of format. It adds the rules whose edits it applied to
// applied and returns the tree of the last text beside the result.
func (f fileFormatter) settle(file *shimast.SourceFile, applied map[string]struct{}) (formattedSource, *shimast.SourceFile) {
  result := formattedSource{file: file, text: file.Text()}
  var before string
  var prior []string
  for current := file; ; {
    found := f.walk(current)
    result.failures = formatRuleFailures(found)
    findings := filterFormatFindings(found)
    result.walks++
    if len(findings) == 0 {
      return result, current
    }
    rules := map[string]struct{}{}
    selected := selectTextEditGroups(result.text, findings, rules)
    next := applySelectedTextEdits(result.text, selected)
    if next == result.text {
      return result, current
    }
    current = shimparser.ParseSourceFile(file.ParseOptions(), next, file.ScriptKind)
    result.parsed++
    if len(current.Diagnostics()) > 0 {
      return result.refused(brokenSyntax, rules), file
    }
    maps.Copy(applied, rules)
    last := sortedKeys(rules)
    if result.walks == maxFormatPasses {
      result.unsettled = &unsettledFormat{last: last, prior: prior, repeats: next == before}
    }
    before, prior = result.text, last
    result.text = next
    result.edits += len(selected)
    if result.unsettled != nil {
      return result, current
    }
  }
}

// walk runs the engine's file rules over one file.
func (f fileFormatter) walk(file *shimast.SourceFile) []*Finding {
  return lintPackages([]*packageLint{{
    engine:           f.engine,
    files:            []*shimast.SourceFile{file},
    checkers:         fileCheckers{inOrder: true},
    currentDirectory: f.currentDirectory,
    affected:         allFilesAffected(),
    cycle:            f.cycle,
  }}, 1)[0]
}

// write stores result and reports whether it did. A file that something else
// saved since it was read is formatted again from its new text, so that the save
// survives; one that keeps changing is left to whatever writes it.
func (f fileFormatter) write(sources sourceStore, path string, result formattedSource) (formattedSource, bool, error) {
  for range maxFormatPasses {
    if result.text == result.file.Text() {
      return result, false, nil
    }
    wrote, err := sources.replace(path, result.file.Text(), result.text)
    if err != nil || wrote {
      return result, wrote, err
    }
    text, ok := sources.read(path)
    if !ok {
      return result, false, fmt.Errorf("@ttsc/lint: cannot read %s", path)
    }
    walks, parsed := result.walks, result.parsed+1
    file := shimparser.ParseSourceFile(result.file.ParseOptions(), text, result.file.ScriptKind)
    result = f.format(file)
    result.walks += walks
    result.parsed += parsed
  }
  return result, false, fmt.Errorf("@ttsc/lint: %s keeps changing while it is formatted", path)
}
