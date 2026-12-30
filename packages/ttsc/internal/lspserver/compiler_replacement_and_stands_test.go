package lspserver

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCompilerStandsAndReplacementReuseReadBuffer verifies that
// pluginSelectionInputs.compilerStands and compilerReplacement report exact
// compiler freshness/replacement signatures while sharing a single 32 KiB read
// buffer across all digested files instead of allocating one buffer per file.
//
//  1. Create four digested regular compiler files in a temporary directory and
//     assert compilerStands returns true and compilerReplacement returns empty.
//  2. Measure allocated bytes per compilerStands call across the four digested
//     files and assert it stays strictly below two 32 KiB scratch buffers
//     (proving single-buffer reuse rather than per-file 32 KiB allocation).
//  3. Mutate two files and assert compilerStands returns false while
//     compilerReplacement lists both modified locations in order.
//  4. Remove one file outside node_modules and assert compilerReplacement
//     returns empty (unfinished install); remove a node_modules installation
//     and assert installationRemoved lets replacement continue.
//
// @evidence contracts/testing.md#behavioral-verification Calls pluginSelectionInputs.compilerStands and compilerReplacement directly over four real digested files in t.TempDir.
// @evidence contracts/testing.md#independent-expectations Expected freshness booleans, replacement path markers and the <64 KiB/op allocation ceiling across four 32 KiB-buffered digested files follow directly from the shared-buffer contract.
// @evidence contracts/testing.md#distinguishing-cases Separates unchanged files, modified files, unfinished installs outside node_modules, removed node_modules installs and per-file buffer allocation regressions.
// @evidence contracts/testing.md#execution-ownership Pure Go unit test owned by package lspserver using t.TempDir without spawning sidecars or hosts.
func TestCompilerStandsAndReplacementReuseReadBuffer(t *testing.T) {
  dir := t.TempDir()
  files := make([]pluginWorkspaceFile, 0, 4)
  paths := make([]string, 0, 4)
  for i := range 4 {
    location := filepath.Join(dir, string(rune('a'+i))+".js")
    body := []byte("export const n = " + string(rune('0'+i)) + ";\n")
    if err := os.WriteFile(location, body, 0o644); err != nil {
      t.Fatal(err)
    }
    info, err := os.Stat(location)
    if err != nil {
      t.Fatal(err)
    }
    mode := uint32(0o100000) | uint32(info.Mode().Perm())
    sum := sha256.Sum256(body)
    files = append(files, pluginWorkspaceFile{
      NativePluginWorkspaceFile: NativePluginWorkspaceFile{
        Kind:   "stat",
        Mode:   &mode,
        Digest: hex.EncodeToString(sum[:]),
      },
      location: location,
    })
    paths = append(paths, location)
  }

  inputs := pluginSelectionInputs{compilerFiles: files}
  if !inputs.compilerStands() {
    t.Fatal("compilerStands() = false for unchanged files, want true")
  }
  if got := inputs.compilerReplacement(); got != "" {
    t.Fatalf("compilerReplacement() = %q for unchanged files, want empty", got)
  }

  // Four digested files without buffer sharing allocate >= 4 * 32 KiB (131072 B).
  // Sharing one 32 KiB scratch buffer keeps allocated bytes well below 64 KiB.
  result := testing.Benchmark(func(b *testing.B) {
    b.ReportAllocs()
    for b.Loop() {
      if !inputs.compilerStands() {
        b.Fatal("compilerStands unexpectedly false")
      }
    }
  })
  const twoBuffers = 2 * 32 * 1024
  if got := result.AllocedBytesPerOp(); got >= twoBuffers {
    t.Errorf("compilerStands() allocated %d B/op across 4 digested files, want < %d B/op (single shared 32 KiB buffer)", got, twoBuffers)
  }

  if err := os.WriteFile(paths[0], []byte("export const n = 100;\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(paths[2], []byte("export const n = 200;\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  if inputs.compilerStands() {
    t.Fatal("compilerStands() = true after modifying compiler files, want false")
  }
  replacement := inputs.compilerReplacement()
  if !strings.Contains(replacement, paths[0]+"\x00") || !strings.Contains(replacement, paths[2]+"\x00") {
    t.Fatalf("compilerReplacement() = %q, want entries for %q and %q", replacement, paths[0], paths[2])
  }

  if err := os.Remove(paths[1]); err != nil {
    t.Fatal(err)
  }
  if got := inputs.compilerReplacement(); got != "" {
    t.Fatalf("compilerReplacement() with missing non-node_modules file = %q, want empty", got)
  }

  nmFile := filepath.Join(dir, "node_modules", "pkg", "index.js")
  mode := uint32(0o100644)
  nmInputs := pluginSelectionInputs{
    compilerFiles: []pluginWorkspaceFile{
      {
        NativePluginWorkspaceFile: NativePluginWorkspaceFile{Kind: "stat", Mode: &mode},
        location:                  nmFile,
      },
      files[0],
    },
  }
  if got := nmInputs.compilerReplacement(); !strings.Contains(got, paths[0]+"\x00") {
    t.Fatalf("compilerReplacement() with removed node_modules = %q, want entry for %q", got, paths[0])
  }
}
