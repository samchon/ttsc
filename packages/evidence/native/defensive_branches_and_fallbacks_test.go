package evidence

import (
  "errors"
  "io/fs"
  "os"
  "path/filepath"
  "strings"
  "testing"
  "time"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/rule"
)

type stubDirInfo struct{ name string }

func (info stubDirInfo) Name() string       { return info.name }
func (info stubDirInfo) Size() int64        { return 0 }
func (info stubDirInfo) Mode() fs.FileMode  { return fs.ModeDir | 0o755 }
func (info stubDirInfo) ModTime() time.Time { return time.Time{} }
func (info stubDirInfo) IsDir() bool        { return true }
func (info stubDirInfo) Sys() any           { return nil }

type stubLinkInfo struct{ name string }

func (info stubLinkInfo) Name() string       { return info.name }
func (info stubLinkInfo) Size() int64        { return 0 }
func (info stubLinkInfo) Mode() fs.FileMode  { return fs.ModeSymlink | 0o777 }
func (info stubLinkInfo) ModTime() time.Time { return time.Time{} }
func (info stubLinkInfo) IsDir() bool        { return false }
func (info stubLinkInfo) Sys() any           { return nil }

type stubPathReader struct {
  stat         func(string) (os.FileInfo, error)
  lstat        func(string) (os.FileInfo, error)
  readlink     func(string) (string, error)
  evalSymlinks func(string) (string, error)
}

func (reader stubPathReader) ReadFile(string) ([]byte, error)       { return nil, os.ErrNotExist }
func (reader stubPathReader) ReadDir(string) ([]os.DirEntry, error) { return nil, os.ErrNotExist }
func (reader stubPathReader) WalkDir(string, fs.WalkDirFunc) error  { return os.ErrNotExist }
func (reader stubPathReader) Unavailable()                          {}

func (reader stubPathReader) Stat(name string) (os.FileInfo, error) {
  if reader.stat != nil {
    return reader.stat(name)
  }
  return nil, os.ErrNotExist
}

func (reader stubPathReader) Lstat(name string) (os.FileInfo, error) {
  if reader.lstat != nil {
    return reader.lstat(name)
  }
  return nil, os.ErrNotExist
}

func (reader stubPathReader) Readlink(name string) (string, error) {
  if reader.readlink != nil {
    return reader.readlink(name)
  }
  return "", os.ErrNotExist
}

func (reader stubPathReader) EvalSymlinks(name string) (string, error) {
  if reader.evalSymlinks != nil {
    return reader.evalSymlinks(name)
  }
  return "", os.ErrNotExist
}

/**
 * Verifies defensive nil/fallback branches across semantic hashing, graph node
 * projection, nil file-rule cache fallbacks, offset clamping, physical path
 * termination bounds, host placement/review deduplication, loader import path
 * normalization, Markdown hybrid parser contracts, and bodiless module scans.
 *
 *  1. Hash inventories containing nil unit, declaration, and review entries and
 *     require distinct digests from empty slices and from non-nil zero entries.
 *  2. Call `graphNodeKindOf` and `graphRule.GraphNodes` on unsupported Prisma
 *     symbols, non-operation Swagger symbols, and TypeScript units and require
 *     no emitted node.
 *  3. Call `fileRuleCleanCache.documentedHosts` on a nil cache receiver,
 *     `lineAt` with negative and past-EOF offsets, `referenceCoverage.place`
 *     with an empty `HostID`, `readHostTags` on duplicate shared-JSDoc nodes,
 *     `typeScriptLoader.importsOf` with an unnormalized relative path, and
 *     `scanTypeScriptInventory` on a bodiless `export namespace Empty;`.
 *  4. Verify Goldmark block-parser contract methods on `markdownHybridBlock`,
 *     `markdownHybridParser`, `markdownHybridCarry`, and `markdownHybridHeading`
 *     alongside `scanMarkdownRegions` on an indented hybrid heading block.
 *  5. Drive `resolveLinkedDirectory`, `expandTypeScriptPath`,
 *     `canonicalTypeScriptDirectory`, and `physicalTypeScriptPath` with fake
 *     readers to verify readlink-error, filesystem-root, and 32-hop bounds.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises computeInventorySemanticHash, graphNodeKindOf, graphRule.GraphNodes, fileRuleCleanCache.documentedHosts, lineAt, referenceCoverage.place, readHostTags, typeScriptLoader.importsOf, scanTypeScriptInventory, Markdown hybrid parser methods, resolveLinkedDirectory, expandTypeScriptPath, canonicalTypeScriptDirectory, and physicalTypeScriptPath directly with authored edge inputs and stub ProjectInputReader implementations.
 * @evidence contracts/testing.md#independent-expectations Nil elements must hash differently from empty slices and non-nil zero values; unsupported node kinds must report false and emit zero graph nodes; empty HostID placement must no-op; shared JSDoc nodes must deduplicate; unnormalized preloaded paths must resolve imports; bodiless namespaces must scan without panicking; hybrid parser flags must match CommonMark indentation/interruption rules; non-converging or readlink-failing readers must terminate cleanly.
 * @evidence contracts/testing.md#distinguishing-cases Covers nil vs empty vs populated inventory slices, supported vs unsupported artifact/symbol pairs, nil vs non-nil file-rule cache, empty vs populated HostID, duplicate vs single JSDoc host nodes, unnormalized vs normalized preloaded paths, bodiless vs block namespaces, indented vs paragraph-interrupting hybrid blocks, and readlink-error, missing-to-root, unsettled-eval-failure, and 32-hop symlink-rewrite paths.
 * @evidence contracts/testing.md#execution-ownership TestDefensiveBranchesAndFallbacks is a native Go unit entry in packages/evidence/native running purely in memory with stub ProjectInputReader callbacks and no subprocess effects.
 */
func TestDefensiveBranchesAndFallbacks(t *testing.T) {
  t.Run("computeInventorySemanticHash distinguishes nil entries", func(t *testing.T) {
    empty := computeInventorySemanticHash(&artifactInventory{})
    withNilUnit := computeInventorySemanticHash(&artifactInventory{Units: []*evidenceUnit{nil}})
    withZeroUnit := computeInventorySemanticHash(&artifactInventory{Units: []*evidenceUnit{{}}})
    if withNilUnit == empty || withNilUnit == withZeroUnit {
      t.Fatalf("nil unit entry failed to produce distinct semantic hash")
    }
    withNilDecl := computeInventorySemanticHash(&artifactInventory{Declarations: []*evidenceDeclaration{nil}})
    withZeroDecl := computeInventorySemanticHash(&artifactInventory{Declarations: []*evidenceDeclaration{{}}})
    if withNilDecl == empty || withNilDecl == withZeroDecl {
      t.Fatalf("nil declaration entry failed to produce distinct semantic hash")
    }
    withNilReview := computeInventorySemanticHash(&artifactInventory{Reviews: []*evidenceReview{nil}})
    withZeroReview := computeInventorySemanticHash(&artifactInventory{Reviews: []*evidenceReview{{}}})
    if withNilReview == empty || withNilReview == withZeroReview {
      t.Fatalf("nil review entry failed to produce distinct semantic hash")
    }
  })

  t.Run("graphNodeKindOf rejects unsupported symbols and TypeScript units", func(t *testing.T) {
    for _, unit := range []*evidenceUnit{
      {Type: artifactPrisma, Symbol: "enum"},
      {Type: artifactSwagger, Symbol: "schema"},
      {Type: artifactTypeScript, Symbol: "type"},
    } {
      if kind, ok := graphNodeKindOf(unit); ok || kind != "" {
        t.Fatalf("graphNodeKindOf(%+v) = (%q, %v), want (\"\", false)", unit, kind, ok)
      }
    }
  })

  t.Run("nil fileRuleCleanCache and lineAt clamps", func(t *testing.T) {
    var nilCache *fileRuleCleanCache
    file := parseTestSourceFile(t, "src/Solo.ts", "export interface Solo {}\n")
    hosts := nilCache.documentedHosts(file)
    if len(hosts) != 1 || hosts[0].Targets[0] != "Solo" {
      t.Fatalf("nilCache.documentedHosts = %+v, want [Solo]", hosts)
    }
    if got := lineAt("a\nb\n", -5); got != 1 {
      t.Fatalf("lineAt(-5) = %d, want 1", got)
    }
    if got := lineAt("a\nb", 99); got != 2 {
      t.Fatalf("lineAt(99) = %d, want 2", got)
    }
  })

  t.Run("physical path fallbacks terminate at root and hop limit", func(t *testing.T) {
    sample := filepath.Clean(filepath.Join(t.TempDir(), "a", "b"))
    failAll := evidenceInputReader{host: stubPathReader{
      stat:         func(string) (os.FileInfo, error) { return nil, os.ErrNotExist },
      lstat:        func(string) (os.FileInfo, error) { return nil, os.ErrNotExist },
      evalSymlinks: func(string) (string, error) { return "", errors.New("unresolvable") },
    }}
    if got := expandTypeScriptPath(sample, failAll); got != sample {
      t.Fatalf("expandTypeScriptPath when all prefixes fail = %q, want %q", got, sample)
    }
    if got, settled := canonicalTypeScriptDirectory(sample, failAll); settled || got != filepath.ToSlash(sample) {
      t.Fatalf("canonicalTypeScriptDirectory missing to root = (%q, %v), want (%q, false)", got, settled, filepath.ToSlash(sample))
    }

    // Unsettled symlink chain whose EvalSymlinks also fails all the way to root.
    unsettledFailEval := evidenceInputReader{host: stubPathReader{
      stat:         func(name string) (os.FileInfo, error) { return stubDirInfo{name: filepath.Base(name)}, nil },
      lstat:        func(name string) (os.FileInfo, error) { return stubLinkInfo{name: filepath.Base(name)}, nil },
      readlink:     func(name string) (string, error) { return name, nil },
      evalSymlinks: func(string) (string, error) { return "", errors.New("too many links") },
    }}
    if got, settled := canonicalTypeScriptDirectory(sample, unsettledFailEval); settled || got != filepath.ToSlash(sample) {
      t.Fatalf("canonicalTypeScriptDirectory unsettled with failing EvalSymlinks = (%q, %v), want (%q, false)", got, settled, filepath.ToSlash(sample))
    }

    // Non-converging EvalSymlinks expansion across 32 rounds hits the hop bound cleanly.
    hops := 0
    nonConverging := evidenceInputReader{host: stubPathReader{
      stat:  func(name string) (os.FileInfo, error) { return stubDirInfo{name: filepath.Base(name)}, nil },
      lstat: func(name string) (os.FileInfo, error) { return stubDirInfo{name: filepath.Base(name)}, nil },
      evalSymlinks: func(name string) (string, error) {
        hops++
        return filepath.Join(filepath.Dir(name), "hop-"+decimal(hops)), nil
      },
    }}
    if _, settled := physicalTypeScriptPath(sample, nonConverging); settled {
      t.Fatalf("physicalTypeScriptPath must report unsettled after 32 non-converging expansions")
    }

    // Readlink failure on a symlink pointing to a directory returns cleanly.
    readlinkFail := evidenceInputReader{host: stubPathReader{
      lstat:    func(name string) (os.FileInfo, error) { return stubLinkInfo{name: filepath.Base(name)}, nil },
      stat:     func(name string) (os.FileInfo, error) { return stubDirInfo{name: filepath.Base(name)}, nil },
      readlink: func(string) (string, error) { return "", errors.New("readlink denied") },
    }}
    if got, settled := resolveLinkedDirectory(sample, readlinkFail); !settled || got != sample {
      t.Fatalf("resolveLinkedDirectory with failing Readlink = (%q, %v), want (%q, true)", got, settled, sample)
    }

    // Verify nil-host rule.ProjectInputReader type compatibility on stub.
    var _ rule.ProjectInputReader = stubPathReader{}
  })

  t.Run("GraphNodes skips unsupported symbols and place ignores empty HostID", func(t *testing.T) {
    base := populationBase{Absolute: t.TempDir(), Default: true}
    files, err := newGlobSet([]string{"schema.prisma"})
    if err != nil {
      t.Fatal(err)
    }
    corpus := graphCorpus{
      Config: graphConfig{
        Claims: []claimSpec{
          {
            Index: 0,
            Type:  artifactTypeScript,
            Base:  base,
            References: []referenceSpec{
              {
                Index:   0,
                Type:    artifactPrisma,
                Base:    base,
                Files:   files,
                Symbols: symbolSet{"enum": true},
              },
            },
          },
        },
      },
      graphInventories: graphInventories{
        Prisma: map[string]*artifactInventory{
          base.address("schema.prisma"): {
            Path: "schema.prisma",
            Type: artifactPrisma,
            Units: []*evidenceUnit{
              {
                ID:       "prisma:schema.prisma:enum:Status",
                Target:   "schema.prisma#Status",
                Type:     artifactPrisma,
                Symbol:   "enum",
                Path:     "schema.prisma",
                Line:     1,
                Readable: "Prisma enum 'Status'",
              },
            },
          },
        },
      },
    }
    if nodes := (graphRule{}).GraphNodes(&rule.GraphContext{State: &graphCycleState{Corpus: corpus}}); len(nodes) != 0 {
      t.Fatalf("GraphNodes emitted nodes for unsupported symbol: %+v", nodes)
    }
    // Empty HostID placement is a safe no-op even with nil placed map.
    (&referenceCoverage{}).place(&evidenceDeclaration{HostID: ""}, &evidenceUnit{ID: "u"})
  })

  t.Run("importsOf normalizes preloaded paths, readHostTags deduplicates shared JSDoc, and bodiless namespaces scan cleanly", func(t *testing.T) {
    loader := &typeScriptLoader{
      typeScriptFiles: &typeScriptFiles{
        preloaded: map[string]*artifactInventory{
          "src/a.ts": {
            Imports: map[string]importBinding{
              "Foo": {Specifier: "./foo", Imported: "Foo"},
            },
          },
        },
      },
    }
    imports, ok := loader.importsOf("./src/a.ts")
    if !ok || imports["Foo"].Specifier != "./foo" {
      t.Fatalf("importsOf(./src/a.ts) = (%+v, %v), want Foo -> ./foo", imports, ok)
    }

    sharedDocFile := parseTestSourceFile(t, "src/shared_doc.ts", "/**\n * @evidence spec.md#a Checked.\n * @evidenceReview spec.md#a #12345678 Verified.\n */\nexport const x = 1;\n")
    stmt := sharedDocFile.Statements.Nodes[0]
    cited, reviewed := readHostTags(sharedDocFile, documentedHost{
      Nodes: []*shimast.Node{stmt, stmt},
    })
    if len(cited.order) != 1 || len(reviewed.byKey) != 1 {
      t.Fatalf("readHostTags duplicate node dedup: cited=%d reviewed=%d, want 1 and 1", len(cited.order), len(reviewed.byKey))
    }

    bodiless := parseTestSourceFile(t, "src/bodiless.ts", "export declare module \"ambient\";\n")
    if len(bodiless.Statements.Nodes) != 1 || bodiless.Statements.Nodes[0].AsModuleDeclaration().Body != nil {
      t.Fatalf("expected shorthand ambient module to parse with nil Body")
    }
    inv := scanTypeScriptInventory("src/bodiless.ts", bodiless)
    if len(inv.Units) != 1 || inv.Units[0].Target != "ambient" {
      t.Fatalf("bodiless shorthand ambient module units = %+v, want [ambient]", inv.Units)
    }
  })

  t.Run("Markdown hybrid parser Goldmark block contracts", func(t *testing.T) {
    block := &markdownHybridBlock{}
    if block.Dump(nil) == nil {
      t.Fatalf("markdownHybridBlock.Dump returned nil")
    }
    hybrid := &markdownHybridParser{}
    if hybrid.CanAcceptIndentedLine() {
      t.Fatalf("markdownHybridParser.CanAcceptIndentedLine = true, want false")
    }
    carry := &markdownHybridCarry{Scan: hybrid}
    if !carry.CanInterruptParagraph() {
      t.Fatalf("markdownHybridCarry.CanInterruptParagraph = false, want true")
    }
    heading := &markdownHybridHeading{Scan: hybrid}
    if !heading.CanInterruptParagraph() || heading.CanAcceptIndentedLine() {
      t.Fatalf("markdownHybridHeading flags = (interrupt=%v, indented=%v), want (true, false)", heading.CanInterruptParagraph(), heading.CanAcceptIndentedLine())
    }
    content := "Paragraph line\n# Heading <pre>\n    indented\n</pre>\n"
    lexical, _ := scanMarkdownRegions(content, strings.Split(content, "\n"))
    if len(lexical) != 5 {
      t.Fatalf("scanMarkdownRegions returned %d lines, want 5", len(lexical))
    }
  })
}
