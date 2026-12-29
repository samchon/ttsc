package linthost

import (
  "context"
  "fmt"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// documentCascade lints one document of a Program, applies the edits and lints
// the new text again, until a pass changes nothing. The fix and format commands
// of an editor run it, on an overlay or on a copy of the project.
type documentCascade struct {
  opts   *lspCommandOptions
  engine *Engine
  prog   *program
  // document is the path of the document for the user, and target its path in
  // prog, which differs in a copy.
  document, target string
  // original is the text that the returned edit replaces.
  original string
  // state keeps lint results between passes. It is nil in a copy, whose rules
  // can read anything.
  state *LoadedProgramCheckState
  // store puts the next text of file where prog reads it, and reports whether
  // it did.
  store func(file *shimast.SourceFile, next string) (bool, error)
}

// run returns the edit of the whole document, or nil when nothing is to change,
// and the exit code of the command.
//
// A text with syntax errors gets no edit, because its tree is a guess. That is
// a document that arrives broken, and one that a lint fix broke in an earlier
// pass. A document that its format edits would damage gets none either, and
// stderr names the rules.
func (c documentCascade) run() (*lspWorkspaceEdit, int) {
  stderr := c.opts.stderrWriter()
  format := c.opts.command == commandFormatDocument
  passes := maxFixPasses
  if format {
    passes = maxFormatPasses
  }
  // Those of the last pass, as the format command of a project reports them.
  var failures []*Finding
  defer func() {
    for _, failure := range failures {
      fmt.Fprint(stderr, ruleFailureLine(c.document, failure))
    }
  }()
  for range passes {
    // A copy that lacks the document under the name that the tsconfig uses must
    // not pass for a document without a finding.
    file := c.prog.findSourceFile(c.target)
    if file == nil {
      fmt.Fprintf(stderr, "@ttsc/lint: LSP %s: target source file %s is not in the program\n", c.opts.command, c.target)
      return nil, 2
    }
    if len(c.prog.tsProgram.GetSyntacticDiagnostics(context.Background(), file)) > 0 {
      return nil, 0
    }
    findings := c.lint(file)
    if format {
      failures = formatRuleFailures(findings)
      findings = filterFormatFindings(findings)
    } else {
      findings = filterLintFindings(findings)
    }
    chosen, refused := fixesOfPass(findings, 1)
    if len(refused) > 0 {
      refused[0].path = c.document
      fmt.Fprint(stderr, refused[0].report())
      return nil, 0
    }
    text := shimast.SourceFileInputText(file)
    next, fixed := applyFindingFixesToText(text, chosen)
    stored := false
    if fixed > 0 {
      var err error
      if stored, err = c.store(file, next); err != nil {
        fmt.Fprintln(stderr, err)
        return nil, 3
      }
    }
    if !stored {
      return workspaceEditForFullDocument(c.opts.uri, c.original, text), 0
    }
    before := c.prog.tsProgram
    c.prog.applyChange(c.target)
    if work := c.opts.process.commands(); work != nil {
      work.parsed(replacedSources(before.SourceFiles(), c.prog.tsProgram.SourceFiles()))
    }
  }
  fmt.Fprintf(stderr, "@ttsc/lint: LSP %s cascade did not converge after %d passes\n", c.opts.command, passes)
  return nil, 2
}

// lint returns the findings of one pass in file.
//
// The project rules and their checker see the whole project. The file rules of
// the other documents do not run, because this command could neither return nor
// edit what they find.
func (c documentCascade) lint(file *shimast.SourceFile) []*Finding {
  if c.state != nil {
    c.state.prepareLintCycle(c.prog, c.engine, nil)
    defer c.state.finishLintCycle(c.prog)
  }
  return filterFindingsForPath(c.prog.runDocumentWriteScopedCycle(c.engine, file), c.target)
}
