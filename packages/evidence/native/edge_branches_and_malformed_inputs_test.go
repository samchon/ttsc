package evidence

import (
  "encoding/json"
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies malformed JSON decoders, nil-safe round/trace receivers, tilde-named
 * path expansion, shorthand ambient modules, aliased hidden units, Prisma
 * file-link refusal, traced Prisma refusal IDs, and deduplicated host tags.
 *
 *  1. Exercise nil `checkRounds` and nil `evidenceBridgeTrace` receivers without panicking.
 *  2. Pass malformed JSON slices to `decodeReferences`, `decodeSymbols`, `decodeGraphSeverity`, and `jsonMembers` and require exact failure diagnostics or empty parses.
 *  3. Scan a source opening at offset 0 with a string literal, a `.d.ts` shorthand ambient module (`declare module "ext";`), and a shared JSDoc variable statement under `reviewRule`.
 *  4. Resolve tilde-containing directory and regular-file paths through `typeScriptSourcePaths` and `typeScriptLoader`, refuse file-qualified links on a Prisma declaration, index aliases on withdrawn units, deduplicate `reportProblems`, and trace a refused Prisma schema ID.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises checkRounds, evidenceBridgeTrace, decodeReferences, decodeSymbols, decodeGraphSeverity, jsonMembers, forEachComment, scanTypeScriptInventory, reviewRule.Check, typeScriptSourcePaths.resolveDirectory, typeScriptLoader.physicalPath, resolveFileLinkDeclaration, indexEvidenceAddresses, reportProblems, and normalizePrismaSet directly in process.
 * @evidence contracts/testing.md#independent-expectations Malformed JSON inputs must yield explicit configuration diagnostics or nil member lists; nil receivers must behave as safe no-ops; shorthand ambient modules must not drop sibling declarations; aliased hidden targets must resolve to the withdrawn unit; Prisma file links must be refused as unsupported; duplicate problems must report once; traced Prisma rejections must list `"schema"` in `problemIds`.
 * @evidence contracts/testing.md#distinguishing-cases Malformed JSON arrays/strings/objects vs valid values; nil vs active receivers; tilde-bearing directory/file names; bodyless ambient module beside an exported interface; aliased `@internal` barrel export; Prisma vs TypeScript file-link host; duplicate vs distinct problem strings.
 * @evidence contracts/testing.md#execution-ownership TestEdgeBranchesAndMalformedInputs is a Go unit entry in packages/evidence/native running in process with in-memory sources, a supplied fake bridge function, and one t.TempDir for tilde-path and trace-file assertions.
 */
func TestEdgeBranchesAndMalformedInputs(t *testing.T) {
  t.Run("nil receivers are safe no-ops", func(t *testing.T) {
    var rounds *checkRounds
    rounds.begin("/repo")
    if got := rounds.current(); got != 0 {
      t.Fatalf("nil checkRounds.current() = %d, want 0", got)
    }
    var trace *evidenceBridgeTrace
    trace.record("noop", 0, map[string]any{"k": "v"})
  })

  t.Run("malformed JSON decoders report exact failures", func(t *testing.T) {
    if _, problems := decodeReferences(artifactTypeScript, json.RawMessage("[bad"), "reference"); len(problems) != 1 || !strings.Contains(problems[0], "expected one reference object or an array") {
      t.Fatalf("decodeReferences malformed array = %v", problems)
    }
    if _, problems := decodeSymbols(json.RawMessage(`"bad`), artifactTypeScript, false, graphRuleName, "symbol"); len(problems) != 1 || !strings.Contains(problems[0], "expected a supported symbol string or array") {
      t.Fatalf("decodeSymbols malformed string = %v", problems)
    }
    if _, problems := decodeGraphSeverity(json.RawMessage("{"), "severity"); len(problems) != 1 || !strings.Contains(problems[0], "expected a lint severity value") {
      t.Fatalf("decodeGraphSeverity malformed = %v", problems)
    }
    if members := jsonMembers(json.RawMessage("{1}")); members != nil {
      t.Fatalf("jsonMembers non-string key = %v, want nil", members)
    }
    if members := jsonMembers(json.RawMessage(`{"a":}`)); members != nil {
      t.Fatalf("jsonMembers truncated value = %v, want nil", members)
    }
  })

  t.Run("zero-gap leading opaque token, shorthand ambient module, and deduplicated review JSDoc", func(t *testing.T) {
    leadingLiteral := parseTestSourceFile(t, "src/directive.ts", `"use strict";`+"\n// @evidence docs/a.md#a trailing\nexport const ok = 1;\n")
    comments := 0
    forEachComment(leadingLiteral, func(_ shimast.Kind, _ int, _ int) { comments++ })
    if comments != 1 {
      t.Fatalf("forEachComment saw %d comments, want 1", comments)
    }

    ambient := parseTestSourceFile(t, "src/ambient.d.ts", "declare module \"ext\";\nexport interface Keep {}\n")
    inventory := scanTypeScriptInventory("src/ambient.d.ts", ambient)
    if len(inventory.Units) != 1 || inventory.Units[0].Target != "Keep" {
      t.Fatalf("shorthand ambient module units = %+v, want [Keep]", inventory.Units)
    }

    reviewedVar := parseTestSourceFile(t, "src/value.ts", "/**\n * @evidence docs/a.md#a Covers value.\n * @evidenceReview docs/a.md#a Checked value.\n */\nexport const value = 1;\n")
    reporter := &capturedFileReporter{}
    reviewRule{cache: newFileRuleCleanCache()}.Check(rule.NewContext(reviewedVar, nil, rule.SeverityError, nil, reporter), reviewedVar.AsNode())
    if len(reporter.messages) != 0 {
      t.Fatalf("reviewed variable statement reported unexpected findings: %v", reporter.messages)
    }
  })

  t.Run("tilde paths, aliased hidden units, Prisma file-link refusal, duplicate problem reporting, and traced Prisma refusal", func(t *testing.T) {
    root := t.TempDir()
    tildeDir := filepath.Join(root, "v1~draft")
    if err := os.MkdirAll(tildeDir, 0o755); err != nil {
      t.Fatal(err)
    }
    tildeFile := filepath.Join(tildeDir, "mod~1.ts")
    if err := os.WriteFile(tildeFile, []byte("export interface Tilde {}\n"), 0o644); err != nil {
      t.Fatal(err)
    }
    inputs := evidenceInputReader{}
    paths := newTypeScriptSourcePaths(root, inputs)
    resolvedDir := paths.resolveDirectory(tildeDir)
    if !strings.HasSuffix(resolvedDir, "/v1~draft") {
      t.Fatalf("resolveDirectory(%q) = %q", tildeDir, resolvedDir)
    }
    loader := newTypeScriptLoader(root, nil, inputs)
    resolvedFile, ok := loader.physicalPath(tildeFile)
    if !ok || filepath.Base(resolvedFile) != "mod~1.ts" {
      t.Fatalf("physicalPath(%q) = %q, %v", tildeFile, resolvedFile, ok)
    }

    hidden := &evidenceUnit{ID: "typescript:mod:Hidden", Target: "Hidden", Aliases: []string{"AliasedHidden"}, Hidden: "@internal"}
    addresses := indexEvidenceAddresses([]claimState{{
      References: []referenceState{{Hidden: []*evidenceUnit{hidden}}},
    }})
    if addresses.hidden["AliasedHidden"] != hidden {
      t.Fatalf("indexEvidenceAddresses did not index hidden alias: %+v", addresses.hidden)
    }

    _, problem := resolveFileLinkDeclaration(&evidenceDeclaration{
      Type:   artifactPrisma,
      Target: "../src/sale.ts#ISale",
      Path:   "prisma/schema.prisma",
      Line:   1,
    }, nil, loader, nil, "Claim 1")
    if !strings.Contains(problem, "Unsupported file-qualified evidence target") {
      t.Fatalf("Prisma file-link refusal = %q", problem)
    }

    projReporter := &capturedProjectReporter{}
    ctx := rule.NewProjectContext(rule.ProjectIdentity{PhysicalProjectRoot: root}, nil, nil, rule.SeverityError, nil, projReporter)
    reportProblems(ctx, []string{"dup", "other", "dup"})
    if !slices.Equal(projReporter.messages, []string{"dup", "other"}) {
      t.Fatalf("reportProblems = %q, want [dup other]", projReporter.messages)
    }

    traceDir := t.TempDir()
    t.Setenv("TTSC_E2E_TRACE", traceDir)
    trace := (&evidenceTraceSink{}).open("prisma")
    edge := evidenceBridgeEdge{
      lookPath: noProcess.lookPath,
      run: func(command *exec.Cmd) error {
        command.Process, command.ProcessState = &os.Process{Pid: 9}, &os.ProcessState{}
        _, err := io.WriteString(command.Stdout, `{"documents":[],"problems":[{"id":"schema","message":"bad schema","digest":"abc"}]}`)
        return err
      },
    }
    if _, err := normalizePrismaSet(edge, root, []string{"prisma/a.prisma"}, trace); err != nil {
      t.Fatalf("normalizePrismaSet failed: %v", err)
    }
    events := readTrace(t, traceDir)
    last := events[len(events)-1].Data
    problemIDs, _ := last["problemIds"].([]any)
    if !slices.Equal(problemIDs, []any{"schema"}) {
      t.Fatalf("traced Prisma problemIds = %v, want [schema]", problemIDs)
    }
  })
}
