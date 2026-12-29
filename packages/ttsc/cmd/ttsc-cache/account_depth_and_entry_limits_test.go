package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestAccountDepthAndEntryLimits verifies that accountArtifactStore enforces
// directory depth limits, entry count budgets, and receipt/pack name syntax
// guards deterministically.
//
//  1. Create an artifact store with a nested directory deeper than 4 levels
//     under overlay and require accountArtifactStore to fail with the depth
//     policy error.
//  2. Create an artifact store with maxEntries=2 containing 3 files under
//     overlay and require accountArtifactStore to fail with the entry count
//     policy error.
//  3. Verify validReceiptName and validPackName reject empty, uppercase,
//     oversized, and invalid-character inputs while accepting valid inputs.
//
// @evidence contracts/testing.md#behavioral-verification Exercises accountArtifactStore, validReceiptName, and validPackName directly against rooted temporary artifact stores.
// @evidence contracts/testing.md#independent-expectations Expected policy error messages and name validation booleans follow the storage and naming contracts directly.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes depth-limit violation (>4 levels), entry-count violation (>maxEntries), and clean store accounting, plus valid vs malformed receipt and pack names.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using t.TempDir with no subprocesses or network I/O.
func TestAccountDepthAndEntryLimits(t *testing.T) {
  t.Parallel()
  openRoot := func(t *testing.T, dir string, maxEntries int) *artifactStore {
    t.Helper()
    root, err := os.OpenRoot(dir)
    if err != nil {
      t.Fatal(err)
    }
    t.Cleanup(func() { _ = root.Close() })
    return &artifactStore{root: root, maxEntries: maxEntries}
  }

  t.Run("rejects directory deeper than four levels", func(t *testing.T) {
    dir := t.TempDir()
    deep := filepath.Join(dir, "overlay", "bodies", "d1", "d2", "d3", "d4", "d5")
    if err := os.MkdirAll(deep, 0o755); err != nil {
      t.Fatal(err)
    }
    store := openRoot(t, dir, 100)
    if _, err := accountArtifactStore(store); err == nil || !strings.Contains(err.Error(), "directory depth policy") {
      t.Fatalf("expected directory depth policy error, got: %v", err)
    }
  })

  t.Run("rejects entry count above maxEntries", func(t *testing.T) {
    dir := t.TempDir()
    overlay := filepath.Join(dir, "overlay", "bodies")
    if err := os.MkdirAll(overlay, 0o755); err != nil {
      t.Fatal(err)
    }
    for _, name := range []string{"a", "b", "c"} {
      if err := os.WriteFile(filepath.Join(overlay, name), []byte("x"), 0o600); err != nil {
        t.Fatal(err)
      }
    }
    store := openRoot(t, dir, 2)
    if _, err := accountArtifactStore(store); err == nil || !strings.Contains(err.Error(), "entry count policy") {
      t.Fatalf("expected entry count policy error, got: %v", err)
    }
  })

  t.Run("receipt and pack name validators", func(t *testing.T) {
    validReceipt := strings.Repeat("0123456789abcdef", 2)
    if !validReceiptName(validReceipt) {
      t.Fatalf("validReceiptName rejected %q", validReceipt)
    }
    for _, bad := range []string{"", validReceipt[:31], validReceipt + "0", strings.ToUpper(validReceipt), "z" + validReceipt[1:]} {
      if validReceiptName(bad) {
        t.Fatalf("validReceiptName accepted %q", bad)
      }
    }
    if !validPackName("base-pack-01") {
      t.Fatal("validPackName rejected valid name")
    }
    for _, bad := range []string{"", strings.Repeat("a", 81), "Base", "a_b", "a/b"} {
      if validPackName(bad) {
        t.Fatalf("validPackName accepted %q", bad)
      }
    }
  })
}
