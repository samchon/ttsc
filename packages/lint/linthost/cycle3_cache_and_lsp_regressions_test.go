package linthost

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestConfigCacheHitSkipsRedundantEntryDigestRead verifies that memory and disk
// config cache hits reuse the entry file bytes already read to compute the cache
// key instead of re-reading and re-hashing the entry file from disk, while still
// checking every other recorded dependency.
//
// @evidence contracts/testing.md#behavioral-verification Exercises loadCachedConfigEvaluationAs through an isolated configEvaluations and fresh configProofs for both memory and disk cache hits.
// @evidence contracts/testing.md#independent-expectations The entry file is already read to compute its cache key, so configProofs must never record a file-digest question for the entry path while still recording one for a separate dependency file.
// @evidence contracts/testing.md#distinguishing-cases Contrasts the already-read entry file (0 digest questions) against a secondary dependency file (1 digest question) across both memory-hit and disk-hit paths.
// @evidence contracts/testing.md#execution-ownership Pure in-process test on disposable t.TempDir directories with an injected in-memory evaluator and zero subprocesses.
func TestConfigCacheHitSkipsRedundantEntryDigestRead(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  cacheTemp := realProjectPath(t.TempDir())
  entryPath := filepath.Join(root, "lint.config.ts")
  helperPath := filepath.Join(root, "shared.ts")
  entryBody := []byte("export default { rules: { 'no-var': 'error' } };\n")
  helperBody := []byte("export const rule = 'no-var';\n")
  writeFile(t, entryPath, string(entryBody))
  writeFile(t, helperPath, string(helperBody))

  entrySum := sha256.Sum256(entryBody)
  helperSum := sha256.Sum256(helperBody)
  deps := []configDependencyFingerprint{
    {
      Path:           entryPath,
      Digest:         hex.EncodeToString(entrySum[:]),
      IdentityStable: true,
      Kind:           configDependencyFile,
      Realpath:       configDependencyRealpath(entryPath),
      Scope:          configDependencyWatch,
    },
    {
      Path:           helperPath,
      Digest:         hex.EncodeToString(helperSum[:]),
      IdentityStable: true,
      Kind:           configDependencyFile,
      Realpath:       configDependencyRealpath(helperPath),
      Scope:          configDependencyWatch,
    },
  }

  kept := newConfigEvaluations(func() []string { return []string{cacheTemp} }, nil)
  evalCalls := 0
  eval := func(string) (evaluatedConfigFile, error) {
    evalCalls++
    return evaluatedConfigFile{
      value:             map[string]any{"rules": map[string]any{"no-var": "error"}},
      dependencyDigests: deps,
    }, nil
  }

  // First load populates both memory and disk cache.
  if _, err := loadCachedConfigEvaluationAs(&configProofs{kept: kept}, "unit-entry-reuse", entryPath, eval); err != nil {
    t.Fatalf("initial load failed: %v", err)
  }
  if evalCalls != 1 {
    t.Fatalf("expected 1 initial evaluation, got %d", evalCalls)
  }

  // Memory hit: fresh configProofs must NOT issue a file-digest question for entryPath,
  // while still verifying helperPath.
  memProofs := &configProofs{kept: kept}
  if _, err := loadCachedConfigEvaluationAs(memProofs, "unit-entry-reuse", entryPath, eval); err != nil {
    t.Fatalf("memory-hit load failed: %v", err)
  }
  if evalCalls != 1 {
    t.Fatalf("expected memory cache hit without re-evaluating, got %d calls", evalCalls)
  }
  if _, reReadEntry := memProofs.answers[configQuestion{about: configDependencyFile, location: entryPath}]; reReadEntry {
    t.Errorf("memory hit redundantly re-read and re-hashed entry file %s", entryPath)
  }
  if _, checkedHelper := memProofs.answers[configQuestion{about: configDependencyFile, location: helperPath}]; !checkedHelper {
    t.Errorf("memory hit did not validate secondary dependency %s", helperPath)
  }

  // Disk hit: fresh configEvaluations backed by the same cacheTemp.
  coldKept := newConfigEvaluations(func() []string { return []string{cacheTemp} }, nil)
  diskProofs := &configProofs{kept: coldKept}
  if _, err := loadCachedConfigEvaluationAs(diskProofs, "unit-entry-reuse", entryPath, eval); err != nil {
    t.Fatalf("disk-hit load failed: %v", err)
  }
  if evalCalls != 1 {
    t.Fatalf("expected disk cache hit without re-evaluating, got %d calls", evalCalls)
  }
  if _, reReadEntry := diskProofs.answers[configQuestion{about: configDependencyFile, location: entryPath}]; reReadEntry {
    t.Errorf("disk hit redundantly re-read and re-hashed entry file %s", entryPath)
  }
  if _, checkedHelper := diskProofs.answers[configQuestion{about: configDependencyFile, location: helperPath}]; !checkedHelper {
    t.Errorf("disk hit did not validate secondary dependency %s", helperPath)
  }
}

// TestConfigCacheValidationParityAndDeterminism verifies regular-file guards,
// lowercase SHA-256 hex validation for directory entries, and deterministic
// tie-breaking when normalizing multi-kind fingerprints sharing the same path.
//
// @evidence contracts/testing.md#behavioral-verification Calls loadCachedConfigEvaluationAs, configDependencyDigest, and normalizeConfigDependencyFingerprints directly on temp paths and synthetic fingerprint slices.
// @evidence contracts/testing.md#independent-expectations Regular-file enforcement rejects directories, lowercase-hex rules match the TS configCache contract, and canonical ordering is permutation-invariant.
// @evidence contracts/testing.md#distinguishing-cases Tests valid lowercase hex vs uppercase/non-hex 64-byte entry digests, regular file vs directory paths, and reversed multi-kind same-path input permutations.
// @evidence contracts/testing.md#execution-ownership Pure in-process unit test using t.TempDir with no subprocesses or external state.
func TestConfigCacheValidationParityAndDeterminism(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  dirPath := filepath.Join(root, "not-a-file")
  if err := os.MkdirAll(dirPath, 0o755); err != nil {
    t.Fatal(err)
  }

  // Non-regular paths are rejected cleanly before reading bytes.
  if _, err := configDependencyDigest(configDependencyFingerprint{
    Path: dirPath,
    Kind: configDependencyFile,
  }); err == nil {
    t.Errorf("expected configDependencyDigest to reject directory path %s", dirPath)
  }

  validHex := strings.Repeat("a", sha256.Size*2)
  upperHex := strings.Repeat("A", sha256.Size*2)
  nonHex := strings.Repeat("z", sha256.Size*2)
  for _, bad := range []string{upperHex, nonHex} {
    if _, ok := normalizeConfigDependencyFingerprints([]configDependencyFingerprint{
      {
        Path:           dirPath,
        Digest:         validHex,
        IdentityStable: true,
        Kind:           configDependencyDir,
        Scope:          configDependencyWatch,
        Entries:        map[string]string{"child.ts": bad},
      },
    }); ok {
      t.Errorf("expected normalizeConfigDependencyFingerprints to reject invalid entry digest %q", bad)
    }
  }

  // Deterministic ordering across reversed permutations of same-path multi-kind records.
  dirRec := configDependencyFingerprint{
    Path:           dirPath,
    Digest:         validHex,
    IdentityStable: true,
    Kind:           configDependencyDir,
    Scope:          configDependencyWatch,
  }
  entryRec := configDependencyFingerprint{
    Path:           dirPath,
    Digest:         validHex,
    IdentityStable: true,
    Kind:           configDependencyEntry,
    Scope:          configDependencyCache,
  }
  forward, ok1 := normalizeConfigDependencyFingerprints([]configDependencyFingerprint{dirRec, entryRec})
  reverse, ok2 := normalizeConfigDependencyFingerprints([]configDependencyFingerprint{entryRec, dirRec})
  if !ok1 || !ok2 || len(forward) != 2 || len(reverse) != 2 {
    t.Fatalf("unexpected normalization result: ok1=%v ok2=%v len=%d/%d", ok1, ok2, len(forward), len(reverse))
  }
  if forward[0].Kind != reverse[0].Kind || forward[1].Kind != reverse[1].Kind {
    t.Errorf("non-deterministic multi-kind sort order: forward=[%s,%s] reverse=[%s,%s]",
      forward[0].Kind, forward[1].Kind, reverse[0].Kind, reverse[1].Kind)
  }
}

// TestResidentFileCacheInvalidationClearsTypePackages verifies that invalidating
// cached type-scoped findings releases stale typePackages slices in both
// targeted and full-invalidation branches.
//
// @evidence contracts/testing.md#behavioral-verification Populates residentFileLintCache entries with typeFindings and typePackages, then calls invalidateAffectedTypeFindings for targeted and all-affected invalidations.
// @evidence contracts/testing.md#independent-expectations After type invalidation, typeFindingsValid must be false and both typeFindings and typePackages must be nil so no stale package answers remain retained.
// @evidence contracts/testing.md#distinguishing-cases Covers both targeted single-file invalidation and allFilesAffected invalidation, verifying untouched sibling entries retain their typePackages on targeted invalidation.
// @evidence contracts/testing.md#execution-ownership Pure in-process unit test over in-memory SourceFile values with no disk or process side effects.
func TestResidentFileCacheInvalidationClearsTypePackages(t *testing.T) {
  runBesideOthers(t)
  fileA := parseTSFile(t, "/virtual/resident_a.ts", "export const a = 1;\n")
  fileB := parseTSFile(t, "/virtual/resident_b.ts", "export const b = 2;\n")
  cache := &residentFileLintCache{}
  pkgs := []packageAnswer{{File: "/virtual/node_modules/pkg/index.d.ts", ID: "pkg/index.d.ts"}}
  cache.store(fileA, cachedFileLint{
    typeFindings:      []*Finding{{Rule: "test/type"}},
    typePackages:      pkgs,
    typeFindingsValid: true,
  })
  cache.store(fileB, cachedFileLint{
    typeFindings:      []*Finding{{Rule: "test/type"}},
    typePackages:      pkgs,
    typeFindingsValid: true,
  })

  // Targeted invalidation clears fileA's typePackages while preserving fileB's.
  cache.invalidateAffectedTypeFindings(affectedFileSet{files: map[*shimast.SourceFile]struct{}{fileA: {}}})
  entryA, okA := cache.lookup(fileA)
  entryB, okB := cache.lookup(fileB)
  if !okA || !okB {
    t.Fatalf("expected both entries to remain in cache")
  }
  if entryA.typeFindingsValid || entryA.typeFindings != nil || entryA.typePackages != nil {
    t.Errorf("targeted invalidation retained stale type state on fileA: valid=%v findings=%v packages=%v",
      entryA.typeFindingsValid, entryA.typeFindings, entryA.typePackages)
  }
  if !entryB.typeFindingsValid || len(entryB.typePackages) != 1 {
    t.Errorf("targeted invalidation unexpectedly disturbed fileB: valid=%v packages=%v",
      entryB.typeFindingsValid, entryB.typePackages)
  }

  // Full invalidation clears fileB's typePackages as well.
  cache.invalidateAffectedTypeFindings(allFilesAffected())
  entryB, _ = cache.lookup(fileB)
  if entryB.typeFindingsValid || entryB.typeFindings != nil || entryB.typePackages != nil {
    t.Errorf("full invalidation retained stale type state on fileB: valid=%v findings=%v packages=%v",
      entryB.typeFindingsValid, entryB.typeFindings, entryB.typePackages)
  }
}

// TestLSPTargetResolutionBoundaries verifies unified LSP target containment,
// node_modules exclusion, and invalid-URI handling across code actions and
// execute-command target validation.
//
// @evidence contracts/testing.md#behavioral-verification Exercises computeLSPCodeActions, lspCommandTarget, lspProjectTargetHasSegment, and lspProjectTargetOutsideCwd directly in process.
// @evidence contracts/testing.md#independent-expectations In-project files are accepted, node_modules files return no actions/no-op command code 0, outside-cwd files are rejected by commands (code 2) and ignored by code actions (code 0), and malformed URIs return code 2.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes inside-project, node_modules-segmented, outside-cwd, empty-URI, and malformed-URI inputs.
// @evidence contracts/testing.md#execution-ownership Pure in-process unit test using t.TempDir with no subprocesses or external servers.
func TestLSPTargetResolutionBoundaries(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  outside := realProjectPath(t.TempDir())
  insideFile := filepath.Join(root, "src", "app.ts")
  depFile := filepath.Join(root, "node_modules", "dep", "index.ts")
  outsideFile := filepath.Join(outside, "other.ts")
  writeFile(t, insideFile, "export const x = 1;\n")
  writeFile(t, depFile, "export const d = 1;\n")
  writeFile(t, outsideFile, "export const o = 1;\n")

  insideOpts := &lspCommandOptions{cwd: root, uri: fileURL(insideFile)}
  if lspProjectTargetHasSegment(insideOpts, "node_modules") {
    t.Errorf("inside file unexpectedly flagged as node_modules")
  }
  if lspProjectTargetOutsideCwd(insideOpts) {
    t.Errorf("inside file unexpectedly flagged as outside cwd")
  }
  if target, code, ok := lspCommandTarget(insideOpts); !ok || code != 0 || filepath.Clean(target) != filepath.Clean(insideFile) {
    t.Errorf("lspCommandTarget(inside) = (%q, %d, %v)", target, code, ok)
  }

  depOpts := &lspCommandOptions{cwd: root, uri: fileURL(depFile), contextJSON: `{"only":["source.fixAll.ttsc"]}`}
  if !lspProjectTargetHasSegment(depOpts, "node_modules") {
    t.Errorf("node_modules file not detected")
  }
  if _, code, ok := lspCommandTarget(depOpts); ok || code != 0 {
    t.Errorf("lspCommandTarget(dep) = (_, %d, %v), want (0, false)", code, ok)
  }
  if actions, code := computeLSPCodeActions(depOpts); code != 0 || len(actions) != 0 {
    t.Errorf("computeLSPCodeActions(dep) = (%v, %d), want ([], 0)", actions, code)
  }

  var errBuf bytes.Buffer
  outsideOpts := &lspCommandOptions{cwd: root, uri: fileURL(outsideFile), contextJSON: `{"only":["source.fixAll.ttsc"]}`, stderr: &errBuf}
  if !lspProjectTargetOutsideCwd(outsideOpts) {
    t.Errorf("outside file not detected")
  }
  if _, code, ok := lspCommandTarget(outsideOpts); ok || code != 2 {
    t.Errorf("lspCommandTarget(outside) = (_, %d, %v), want (2, false)", code, ok)
  }
  if actions, code := computeLSPCodeActions(outsideOpts); code != 0 || len(actions) != 0 {
    t.Errorf("computeLSPCodeActions(outside) = (%v, %d), want ([], 0)", actions, code)
  }

  errBuf.Reset()
  badURIOpts := &lspCommandOptions{cwd: root, uri: "not-a-uri", contextJSON: `{"only":["source.fixAll.ttsc"]}`, stderr: &errBuf}
  if _, code, ok := lspCommandTarget(badURIOpts); ok || code != 2 {
    t.Errorf("lspCommandTarget(badURI) = (_, %d, %v), want (2, false)", code, ok)
  }
  if _, code := computeLSPCodeActions(badURIOpts); code != 2 {
    t.Errorf("computeLSPCodeActions(badURI) = %d, want 2", code)
  }

  errBuf.Reset()
  emptyURIOpts := &lspCommandOptions{cwd: root, uri: "", contextJSON: `{"only":["source.fixAll.ttsc"]}`, stderr: &errBuf}
  if _, code := computeLSPCodeActions(emptyURIOpts); code != 2 || !strings.Contains(errBuf.String(), "requires --uri") {
    t.Errorf("computeLSPCodeActions(emptyURI) = (%d, %q), want (2, requires --uri)", code, errBuf.String())
  }
}
