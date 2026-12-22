package linthost

import (
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestCommentsOfAFileAreFoundOnce verifies the inline directives and every rule
// that reads comments take them from one scan of the file, in both of its walks.
//
// Each reader once walked the whole tree for strings, templates and regular
// expressions and scanned the text between them for itself (#2523).
//
//  1. Run the two walks of a file. Require the same authored comments in both,
//     from one list, and no list after the last walk.
//  2. Lint sources that a comment decides and require the authored counts.
//  3. Lint them again with a list that is already settled as empty. A reader
//     that scans for itself still finds its comment and gives the first count.
//
// @evidence contracts/testing.md#behavioral-verification The engine's own passes and registered rules run over parsed files, and their comments and findings are read.
// @evidence contracts/testing.md#independent-expectations The authored comments and the documented effect of each one fix every count.
// @evidence contracts/testing.md#distinguishing-cases A string shaped like a comment stands beside the real ones, and the emptied list separates a shared reader from one that scans.
// @evidence contracts/testing.md#execution-ownership Virtual files and direct passes need no Program or process.
func TestCommentsOfAFileAreFoundOnce(t *testing.T) {
  newLint := func(engine *Engine, file *shimast.SourceFile) *fileLint {
    return &fileLint{lint: &packageLint{engine: engine, affected: allFilesAffected(), cycle: &cycleMemo{}}, file: file}
  }

  source := "// a\nf('// b'); /* c */\n"
  file := passFiles(t, "comments", 1, source)[0]
  lists := map[string]*commentToken{}
  record := func(name string, typed bool) *passRule {
    return &passRule{name: name, typed: typed, check: func(ctx *Context, _ *shimast.Node) {
      var texts []string
      forEachFileComment(ctx, func(_ shimast.Kind, pos, end int) { texts = append(texts, source[pos:end]) })
      if want := []string{"// a", "/* c */"}; !slices.Equal(texts, want) {
        t.Errorf("%s reads the comments %q, want %q", name, texts, want)
        return
      }
      lists[name] = &ctx.shared.comments.tokens[0]
    }}
  }
  f := newLint(newPassRuleEngine(t, record("test/comments-syntax", false), record("test/comments-typed", true)), file)
  f.prepare()
  f.pending.Store(2)
  f.run(syntaxPass)
  f.run(typedPass)
  if lists["test/comments-syntax"] == nil || lists["test/comments-syntax"] != lists["test/comments-typed"] {
    t.Error("the two walks of a file scanned it twice")
  }
  if f.shared.comments.tokens != nil {
    t.Error("the comments outlive the file's last walk")
  }

  for _, scenario := range []struct {
    rule, source   string
    found, emptied int
  }{
    {"typescript/ban-ts-comment", "// @ts-ignore\nf();\n", 1, 0},
    {"format/jsdoc", "/** @return a */\nfunction f() {}\n", 1, 0},
    {"no-debugger", "debugger; // eslint-disable-line no-debugger\n", 0, 1},
  } {
    engine, err := newRuleSnapshotEngine(scenario.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    count := func(settled bool) int {
      f := newLint(engine, parseTSFile(t, "/virtual/comment.ts", scenario.source))
      if settled {
        f.shared.comments.once.Do(func() {})
      }
      f.prepare()
      f.pending.Store(1)
      f.run(f.passes)
      return len(f.findings)
    }
    if got := count(false); got != scenario.found {
      t.Errorf("%s gives %d findings, want %d", scenario.rule, got, scenario.found)
    }
    if got := count(true); got != scenario.emptied {
      t.Errorf("%s gives %d findings without the shared comments, want %d", scenario.rule, got, scenario.emptied)
    }
  }
}
