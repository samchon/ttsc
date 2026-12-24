package evidence

import (
  "encoding/json"
  "sort"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

/**
 * Verifies span-aware TypeScript unit digesting matches full AST stripping and
 * samePrismaPopulations distinguishes identical from differing Prisma scopes.
 *
 * Skipping nested JSDoc stripping when a declaration has no internal JSDoc
 * spans and reusing claim-side Prisma inventories when references add no extra
 * Prisma populations must never change a unit's digest or miss a Prisma loader.
 *
 *  1. Parse a TypeScript source containing declarations with no JSDoc, outer JSDoc, and inner JSDoc.
 *  2. Assert typeScriptUnitDigestWithDocs equals typeScriptUnitDigest for every top-level declaration.
 *  3. Compare samePrismaPopulations on matching Prisma-only configs versus configs adding a Prisma reference.
 *
 * @evidence contracts/testing.md#behavioral-verification typeScriptUnitDigestWithDocs produces identical digests to typeScriptUnitDigest with and without internal JSDoc spans, and samePrismaPopulations returns true only when Prisma populations match.
 * @evidence contracts/testing.md#independent-expectations Digest outputs are compared directly against the unoptimized full-walk typeScriptUnitDigest reference, and Prisma equality cases use explicit JSON configs with distinct reference sets.
 * @evidence contracts/testing.md#distinguishing-cases A plain function, a function with leading JSDoc, and a class with an internal JSDoc method exercise both the fast zero-inner-doc path and the stripped path; adding a Prisma reference flips samePrismaPopulations from true to false.
 * @evidence contracts/testing.md#execution-ownership TestTypeScriptDigestWithDocSpansMatchesFullWalk is a selectable native Go unit entry. It parses one in-memory TypeScript snippet and decodes two JSON configs in-process without disk I/O or external processes.
 */
func TestTypeScriptDigestWithDocSpansMatchesFullWalk(t *testing.T) {
  source := `export function plain(x: number): number {
  return x + 1;
}

/** Outer documentation on exported function. */
export function documented(x: number): number {
  return x * 2;
}

/** Class documentation. */
export class Service {
  /** Inner member documentation. */
  run(): string {
    return "ok";
  }
}
`
  file := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute("/project/src/sample.ts")},
    source,
    shimcore.ScriptKindTS,
  )
  var docSpans []sourceSpan
  walkTypeScriptNode(file.AsNode(), func(node *shimast.Node) {
    for _, doc := range node.JSDoc(file) {
      if doc != nil {
        docSpans = append(docSpans, sourceSpan{pos: doc.Pos(), end: doc.End()})
      }
    }
  })
  sort.Slice(docSpans, func(left, right int) bool {
    if docSpans[left].pos != docSpans[right].pos {
      return docSpans[left].pos < docSpans[right].pos
    }
    return docSpans[left].end < docSpans[right].end
  })
  if file.Statements == nil || len(file.Statements.Nodes) != 3 {
    t.Fatalf("expected 3 statements, got %v", file.Statements)
  }
  for _, statement := range file.Statements.Nodes {
    nodes := []*shimast.Node{statement}
    fast := typeScriptUnitDigestWithDocs(file, nodes, docSpans, true)
    full := typeScriptUnitDigest(file, nodes)
    if fast != full {
      t.Fatalf("digest mismatch for statement: fast=%q full=%q", fast, full)
    }
  }

  sameRaw := json.RawMessage(`{
    "claims": [
      {
        "name": "schema",
        "type": "prisma",
        "files": ["prisma/**/*.prisma"],
        "symbol": "model",
        "reference": {
          "type": "markdown",
          "files": ["docs/**/*.md"],
          "symbol": "h2"
        }
      }
    ]
  }`)
  sameConfig, problems := decodeGraphConfig(sameRaw)
  if len(problems) != 0 {
    t.Fatalf("decode sameRaw: %v", problems)
  }
  resolveGraphBases(newMemoryProject("", nil).root, &sameConfig)
  if !samePrismaPopulations(claimPopulationConfig(sameConfig, artifactPrisma), sameConfig) {
    t.Fatal("expected Prisma claim config and active config with no Prisma references to match")
  }

  diffRaw := json.RawMessage(`{
    "claims": [
      {
        "name": "code",
        "type": "typescript",
        "files": ["src/**/*.ts"],
        "symbol": "function",
        "reference": {
          "type": "prisma",
          "files": ["prisma/**/*.prisma"],
          "symbol": "model"
        }
      }
    ]
  }`)
  diffConfig, problems := decodeGraphConfig(diffRaw)
  if len(problems) != 0 {
    t.Fatalf("decode diffRaw: %v", problems)
  }
  resolveGraphBases(newMemoryProject("", nil).root, &diffConfig)
  if samePrismaPopulations(claimPopulationConfig(diffConfig, artifactPrisma), diffConfig) {
    t.Fatal("expected Prisma claim config and active config with an extra Prisma reference to differ")
  }
}
