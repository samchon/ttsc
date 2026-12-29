package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "path/filepath"
  "testing"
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
