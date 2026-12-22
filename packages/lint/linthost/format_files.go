package linthost

import (
  "cmp"
  "fmt"
  "io"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimdw "github.com/microsoft/typescript-go/shim/diagnosticwriter"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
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
  // corrupted lists the files whose own formatted text did not parse, by path.
  corrupted []corruptedFormat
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

// corruptedFormat names the rules whose edits gave a file a syntax error.
type corruptedFormat struct {
  path  string
  rules []string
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
    fmt.Fprintf(stderr, "@ttsc/lint: formatting %s with [%s] gave it a syntax error; the file was left as it was\n",
      file.path, strings.Join(file.rules, ", "))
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

// formatsAlone reports whether every rule of a format engine decides a file
// from that file's own syntax and text, as the built-in format rules do. A
// contributor's format rule can read types, project results and other files.
// Without one, a format engine leaves every other rule out.
func (e *Engine) formatsAlone() bool {
  return !e.hasContributorFileRules
}

// formatObserved receives the work of the last format command that ran without
// a type graph. Production leaves it nil.
var formatObserved *formatWork

// formatWork counts what formatProject read, walked and wrote.
type formatWork struct {
  Loaded, Walks, Parsed, Written int
}

// formattedSource is one source text brought to its settled form.
type formattedSource struct {
  file *shimast.SourceFile
  // text is the last text reached, equal to file's when nothing changed.
  text  string
  edits int
  // walks and parsed count the lint walks and the parses of edited text.
  walks, parsed int
  unsettled     *unsettledFormat
  corrupted     *corruptedFormat
}

// formatProject formats every file of the project for an engine whose rules
// need nothing but the file.
//
// Such rules leave no reason to load what the files import, nor to load the
// project again after a pass. Each file is therefore brought to its settled
// text in memory, on as many workers as lint uses, and written at most once.
// Nothing is written before every file is done, so the writes and their first
// error follow path order.
func formatProject(opts *subcommandOpts, engine *Engine, stderr io.Writer) (formatOutcome, int) {
  prog, code := loadFixProgram(opts, loadProgramOptions{rootsOnly: true}, stderr)
  if code != 0 {
    return formatOutcome{}, code
  }
  defer prog.close()

  files := prog.projectSourceFiles()
  slices.SortFunc(files, func(a, b *shimast.SourceFile) int {
    return cmp.Compare(a.FileName(), b.FileName())
  })
  workers := lintWorkers()
  if engine.runsSerial() || prog.tsProgram.SingleThreaded() {
    workers = 1
  }
  formatter := fileFormatter{engine: engine, currentDirectory: prog.cwd, cycle: &cycleMemo{}}
  results := make([]formattedSource, len(files))
  runWorkers(workers, len(files), func(i int) {
    results[i] = formatter.format(files[i])
  })

  outcome, work := formatter.publish(diskSources, results)
  if formatObserved != nil {
    work.Loaded = len(prog.tsProgram.SourceFiles())
    *formatObserved = work
  }
  return outcome, 0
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
}

// publish writes the results in order and sums them up. It stops at the first
// file that cannot be written.
func (f fileFormatter) publish(sources sourceStore, results []formattedSource) (formatOutcome, formatWork) {
  outcome, work := formatOutcome{}, formatWork{}
  for _, result := range results {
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
// So is a file whose formatted text no longer parses.
func (f fileFormatter) format(file *shimast.SourceFile) formattedSource {
  result := formattedSource{file: file, text: file.Text()}
  if len(file.Diagnostics()) > 0 {
    return result
  }
  var before string
  var prior []string
  for current := file; ; {
    findings := filterFormatFindings(f.walk(current))
    result.walks++
    if len(findings) == 0 {
      return result
    }
    rules := map[string]struct{}{}
    selected := selectTextEditGroups(result.text, findings, rules)
    next := applySelectedTextEdits(result.text, selected)
    if next == result.text {
      return result
    }
    current = shimparser.ParseSourceFile(file.ParseOptions(), next, file.ScriptKind)
    result.parsed++
    if len(current.Diagnostics()) > 0 {
      result.text, result.edits = file.Text(), 0
      result.corrupted = &corruptedFormat{rules: sortedKeys(rules)}
      return result
    }
    last := sortedKeys(rules)
    if result.walks == maxFormatPasses {
      result.unsettled = &unsettledFormat{last: last, prior: prior, repeats: next == before}
    }
    before, prior = result.text, last
    result.text = next
    result.edits += len(selected)
    if result.unsettled != nil {
      return result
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
