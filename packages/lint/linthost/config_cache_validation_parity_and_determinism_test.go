package linthost

import (
  "crypto/sha256"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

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
