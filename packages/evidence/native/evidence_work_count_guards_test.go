package evidence

import (
  "io/fs"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/yuin/goldmark/v2/parser"
)

type countingEvalSymlinksReader struct {
  rule.ProjectInputReader
  evalCalls int
}

func (reader *countingEvalSymlinksReader) EvalSymlinks(name string) (string, error) {
  reader.evalCalls++
  if reader.ProjectInputReader != nil {
    return reader.ProjectInputReader.EvalSymlinks(name)
  }
  return filepath.EvalSymlinks(name)
}

func (reader *countingEvalSymlinksReader) Stat(name string) (os.FileInfo, error) {
  if reader.ProjectInputReader != nil {
    return reader.ProjectInputReader.Stat(name)
  }
  return os.Stat(name)
}

func (reader *countingEvalSymlinksReader) Lstat(name string) (os.FileInfo, error) {
  if reader.ProjectInputReader != nil {
    return reader.ProjectInputReader.Lstat(name)
  }
  return os.Lstat(name)
}

func (reader *countingEvalSymlinksReader) Readlink(name string) (string, error) {
  if reader.ProjectInputReader != nil {
    return reader.ProjectInputReader.Readlink(name)
  }
  return os.Readlink(name)
}

func (reader *countingEvalSymlinksReader) ReadFile(name string) ([]byte, error) {
  if reader.ProjectInputReader != nil {
    return reader.ProjectInputReader.ReadFile(name)
  }
  return os.ReadFile(name)
}

func (reader *countingEvalSymlinksReader) ReadDir(name string) ([]os.DirEntry, error) {
  if reader.ProjectInputReader != nil {
    return reader.ProjectInputReader.ReadDir(name)
  }
  return os.ReadDir(name)
}

func (reader *countingEvalSymlinksReader) WalkDir(name string, visit fs.WalkDirFunc) error {
  if reader.ProjectInputReader != nil {
    return reader.ProjectInputReader.WalkDir(name, visit)
  }
  return filepath.WalkDir(name, visit)
}

func (reader *countingEvalSymlinksReader) Unavailable() {
  if reader.ProjectInputReader != nil {
    reader.ProjectInputReader.Unavailable()
  }
}

/**
 * Verifies deterministic work-count bounds for export unit indexing, comment-free
 * TypeScript AST skipping, and settled-directory file resolution.
 *
 *  1. Traverse a multi-module TypeScript barrel via `materializeEntryUnits` and
 *     require `population.Code.owned.byPath` to already hold every reached
 *     declaring module (zero duplicate index builds during `lookup`), while
 *     preserving quoted-dot segment boundaries.
 *  2. Check `todoRule` and `scanTypeScriptInventoryAt` on files without `/**`,
 *     requiring exact parity on `// @evidence`, `/* @evidence *\/`, and `// @todo`
 *     plus bounded zero-walk work when no JSDoc block can exist.
 *  3. Resolve 10 regular files and 1 tilde-named file under one directory via
 *     `typeScriptSourcePaths.resolveFile` (without `PhysicalSource`) and require
 *     zero per-file `EvalSymlinks` calls for the regular files while still
 *     expanding the tilde file.
 *  4. Scan a 200-line plain Markdown document and an HTML-commented Markdown
 *     document via `scanMarkdownRegions` and require bounded allocations (no
 *     4x per-line string copies or redundant baseline AST walks) while
 *     preserving exact lexical parity across code spans, fences, comments,
 *     escapes, `<pre>`, and MDX template carriers.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises materializeEntryUnits, typeScriptExportResolver.lookup, scanTypeScriptInventoryAt, todoRule.Check, typeScriptSourcePaths.resolveFile, and scanMarkdownRegions directly in process with counting wrappers and allocation bounds.
 * @evidence contracts/testing.md#independent-expectations Reusing one ownedUnitIndex across traversal and lookup leaves every reached module indexed immediately after traversal; regular non-tilde files inside a settled physical directory need zero EvalSymlinks calls; comment-free files with `// @todo` need zero AST-walk map allocations; plain Markdown lines reuse the original line string with zero per-line masking copies and avoid walking the baseline Goldmark AST twice.
 * @evidence contracts/testing.md#distinguishing-cases Distinguishes shared vs throwaway ownedUnitIndex, quoted-dot identities (`["a.b","c"]` vs `["a","b.c"]`), `// @todo` vs `/** @todo *\/`, `// @evidence` without `/**` vs valid `/** @evidence *\/`, regular vs tilde-bearing filenames under a settled directory, and plain vs HTML-commented vs hybrid `<pre>`/MDX Markdown documents.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceWorkCountGuards is a native Go unit entry in packages/evidence/native using in-memory sources and one t.TempDir for regular/tilde file resolution, starting no child processes.
 */
func TestEvidenceWorkCountGuards(t *testing.T) {
  t.Run("traverseEntryUnits shares ownedUnitIndex with lookup and preserves quoted-dot boundaries", func(t *testing.T) {
    files := map[string]string{
      "src/a.ts":     `export interface Quoted { "a.b": string; a: { b: string } }` + "\n",
      "src/b.ts":     "export interface Beta { id: number }\n",
      "src/index.ts": "export { Quoted } from './a';\nexport { Beta } from './b';\n",
    }
    project := newMemoryProject("", files)
    loader := newTypeScriptLoaderWithSources(project.root, nil, project.sources, evidenceInputReader{host: project.inputs})
    pop := materializeEntryUnits(loader, []string{"src/index.ts"}, symbolSet{"type": true, "property": true})
    if len(pop.Code.owned.byPath) < 2 {
      t.Fatalf("expected traverseEntryUnits to reuse exports.owned (populated for src/a.ts and src/b.ts), got %d cached paths", len(pop.Code.owned.byPath))
    }
    found := pop.Code.lookup("src/index.ts", []string{"Quoted", "a.b"}, false)
    if len(found) != 1 || !slices.Equal(found[0].Identity, []string{"Quoted", "a.b"}) {
      t.Fatalf("quoted-dot lookup = %+v, want single unit [Quoted, a.b]", found)
    }
    if miss := pop.Code.lookup("src/index.ts", []string{"Quoted", "a", "b"}, false); len(miss) != 0 {
      t.Fatalf("unquoted dotted lookup unexpectedly matched quoted-dot unit: %+v", miss)
    }
  })

  t.Run("comment-free files skip JSDoc AST walk while preserving parity", func(t *testing.T) {
    var body strings.Builder
    body.WriteString("// @todo line comment only, no JSDoc anywhere\n")
    for i := range 100 {
      body.WriteString("export const v" + decimal(i) + " = " + decimal(i) + ";\n")
    }
    noJsdoc := parseTestSourceFile(t, "src/no_jsdoc.ts", body.String())
    // Exact parity: unreadable // @evidence without /** must still be reported.
    lineEvidence := parseTestSourceFile(t, "src/line_ev.ts", "// @evidence docs/spec.md#a Line comment.\nexport const x = 1;\n")
    inv := scanTypeScriptInventory("src/line_ev.ts", lineEvidence)
    if len(inv.Unreadable) != 1 || !strings.Contains(inv.Unreadable[0], "Unreadable @evidence") {
      t.Fatalf("expected unreadable // @evidence without /** to still report, got %v", inv.Unreadable)
    }
    // Without /** in the file, collectTypeScriptDeclarations must not allocate
    // semanticHostsByNode / docs maps or walk every AST node.
    unitNodes := map[string][]*shimast.Node{}
    for index, stmt := range noJsdoc.Statements.Nodes {
      unitNodes["u"+decimal(index)] = []*shimast.Node{stmt}
    }
    declAllocs := testing.AllocsPerRun(10, func() {
      target := &artifactInventory{
        Source:    noJsdoc,
        Type:      artifactTypeScript,
        UnitNodes: unitNodes,
      }
      collectTypeScriptDeclarations(noJsdoc, "src/no_jsdoc.ts", "src/no_jsdoc.ts", target, nil)
    })
    if declAllocs > 2 {
      t.Fatalf("collectTypeScriptDeclarations on 100-statement file without /** did %v allocs/run, want <= 2", declAllocs)
    }
    // todoRule on a file with // @todo and zero /** must report nothing and skip the AST walk.
    reporter := &capturedFileReporter{}
    ctx := rule.NewContext(noJsdoc, nil, rule.SeverityError, nil, reporter)
    todoAllocs := testing.AllocsPerRun(20, func() {
      reporter.messages = nil
      todoRule{}.Check(ctx, noJsdoc.AsNode())
    })
    if len(reporter.messages) != 0 {
      t.Fatalf("todoRule reported on line comment without JSDoc: %v", reporter.messages)
    }
    if todoAllocs != 0 {
      t.Fatalf("todoRule on file with // @todo and no /** did %v allocs/run, want 0 (no AST walk)", todoAllocs)
    }
    // Positive control: real /** @todo */ must still report.
    withJsdoc := parseTestSourceFile(t, "src/real_todo.ts", "/** @todo implement */\nexport const y = 1;\n")
    todoReporter := &capturedFileReporter{}
    todoRule{}.Check(rule.NewContext(withJsdoc, nil, rule.SeverityError, nil, todoReporter), withJsdoc.AsNode())
    if len(todoReporter.messages) != 1 || !strings.Contains(todoReporter.messages[0], "implement") {
      t.Fatalf("todoRule missed real JSDoc @todo: %v", todoReporter.messages)
    }
  })

  t.Run("typeScriptSourcePaths.resolveFile skips per-file EvalSymlinks for settled regular files", func(t *testing.T) {
    root := t.TempDir()
    srcDir := filepath.Join(root, "src")
    if err := os.MkdirAll(srcDir, 0o755); err != nil {
      t.Fatal(err)
    }
    for i := range 10 {
      if err := os.WriteFile(filepath.Join(srcDir, "f"+decimal(i)+".ts"), []byte("export const x = 1;\n"), 0o644); err != nil {
        t.Fatal(err)
      }
    }
    tildePath := filepath.Join(srcDir, "mod~1.ts")
    if err := os.WriteFile(tildePath, []byte("export const t = 1;\n"), 0o644); err != nil {
      t.Fatal(err)
    }
    counter := &countingEvalSymlinksReader{}
    paths := newTypeScriptSourcePaths(root, evidenceInputReader{host: counter})
    // Warm srcDir once so directory resolution cost is separated from per-file resolution.
    paths.resolveDirectory(srcDir)
    evalsBeforeRegular := counter.evalCalls
    for i := range 10 {
      file := parseTestSource(filepath.Join(srcDir, "f"+decimal(i)+".ts"), "export const x = 1;\n")
      resolved := paths.resolveFile(file)
      if !strings.HasSuffix(resolved, "/src/f"+decimal(i)+".ts") {
        t.Fatalf("resolveFile(f%d.ts) = %q", i, resolved)
      }
    }
    if delta := counter.evalCalls - evalsBeforeRegular; delta != 0 {
      t.Fatalf("resolveFile called EvalSymlinks %d times for 10 regular files in a settled directory, want 0", delta)
    }
    // Tilde-bearing filename must still expand via EvalSymlinks.
    evalsBeforeTilde := counter.evalCalls
    tildeFile := parseTestSource(tildePath, "export const t = 1;\n")
    if resolved := paths.resolveFile(tildeFile); !strings.HasSuffix(resolved, "/src/mod~1.ts") {
      t.Fatalf("resolveFile(mod~1.ts) = %q", resolved)
    }
    if counter.evalCalls <= evalsBeforeTilde {
      t.Fatalf("expected tilde-bearing filename to consult EvalSymlinks, calls stayed %d", counter.evalCalls)
    }
  })

  t.Run("scanMarkdownRegions avoids redundant AST walks and plain-line allocations", func(t *testing.T) {
    var plainBuilder strings.Builder
    plainBuilder.WriteString("# Specification\n\n")
    for i := range 200 {
      plainBuilder.WriteString("Line " + decimal(i) + " describes the contract requirement clearly.\n")
    }
    plainContent := plainBuilder.String()
    plainLines := strings.Split(plainContent, "\n")

    plainBaseline := testing.AllocsPerRun(5, func() {
      _ = parser.New().Parse([]byte(plainContent))
    })
    plainAllocs := testing.AllocsPerRun(5, func() {
      lexical, spans := scanMarkdownRegions(plainContent, plainLines)
      if len(lexical) != len(plainLines) || len(spans) != 0 {
        t.Fatalf("unexpected plain scan result: lines=%d spans=%d", len(lexical), len(spans))
      }
    })
    // Unrepaired scanMarkdownRegions added > 800 allocations above Goldmark's
    // baseline parse (2 []byte + 2 string copies per line for 200 plain lines)
    // plus a second baseline AST walk; lazy plain-line reuse adds O(1) allocs.
    if overhead := plainAllocs - plainBaseline; overhead > 30 {
      t.Fatalf("scanMarkdownRegions plain overhead above Goldmark parse = %v allocs/run (total=%v, baseline=%v), want <= 30", overhead, plainAllocs, plainBaseline)
    }

    var commentedBuilder strings.Builder
    commentedBuilder.WriteString("# Specification\n<!-- @evidence docs/spec.md#a Checked. -->\n")
    for i := range 200 {
      commentedBuilder.WriteString("Paragraph line " + decimal(i) + " with no inline markup.\n")
    }
    commentedContent := commentedBuilder.String()
    commentedLines := strings.Split(commentedContent, "\n")

    commentedBaseline := testing.AllocsPerRun(5, func() {
      _ = parser.New().Parse([]byte(commentedContent))
    })
    commentedAllocs := testing.AllocsPerRun(5, func() {
      lexical, spans := scanMarkdownRegions(commentedContent, commentedLines)
      if len(lexical) != len(commentedLines) || len(spans) != 1 {
        t.Fatalf("unexpected commented scan result: lines=%d spans=%d", len(lexical), len(spans))
      }
    })
    if overhead := commentedAllocs - commentedBaseline; overhead > 45 {
      t.Fatalf("scanMarkdownRegions HTML-commented overhead above Goldmark parse = %v allocs/run (total=%v, baseline=%v), want <= 45", overhead, commentedAllocs, commentedBaseline)
    }

    // Exact parity across code spans, fenced blocks, escapes, comments, <pre>,
    // MDX template carriers, and CRLF line endings.
    mixed := "# Title\r\n" +
      "See `a` and `b` plus \\*escaped\\*.\r\n" +
      "<!-- one --> and <!-- two -->\r\n" +
      "```ts\r\nconst code = 1;\r\n```\r\n" +
      "<pre>\r\n# not a heading\r\n</pre>\r\n" +
      "<Widget code={`# hidden`} />\r\n"
    mixedLines := strings.Split(mixed, "\n")
    lexical, spans := scanMarkdownRegions(mixed, mixedLines)
    if len(spans) != 2 {
      t.Fatalf("mixed scanMarkdownRegions spans = %v, want 2 comment spans", spans)
    }
    if lexical[0].Heading != "# Title" || lexical[0].Prose != "# Title" {
      t.Fatalf("plain heading line mutated: %+v", lexical[0])
    }
    if !strings.Contains(lexical[1].Heading, "`a`") || strings.Contains(lexical[1].Prose, "`a`") {
      t.Fatalf("inline code span visibility mismatch: %+v", lexical[1])
    }
    if strings.TrimSpace(lexical[2].Heading) != "and" || strings.TrimSpace(lexical[2].Prose) != "and" {
      t.Fatalf("double HTML comment line mismatch: %+v", lexical[2])
    }
    if strings.TrimSpace(lexical[4].Heading) != "" {
      t.Fatalf("fenced code line not masked in Heading: %+v", lexical[4])
    }
    if strings.Contains(lexical[7].Heading, "# not a heading") {
      t.Fatalf("<pre> continuation line leaked heading: %+v", lexical[7])
    }
    if strings.Contains(lexical[9].Prose, "# hidden") {
      t.Fatalf("MDX template carrier leaked prose: %+v", lexical[9])
    }
  })
}
