package lspserver

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "os"
  "path/filepath"
  "testing"
)

// TestWorkspaceDigestAndSelectionEdgeCases verifies error and boundary branches
// in workspace digest checking, discovery manifest projection, directory name
// lookup and completion default materialization.
//
//  1. Exercise pluginWorkspaceFile.digestCurrent for a missing directory, a
//     missing regular file, a directory misclassified as regular and a directory
//     containing a symlink entry.
//  2. Exercise projectDiscoveryManifest with truncated/invalid object endings
//     and pluginSelectionDirectory.has with equivalent cleaned spellings.
//  3. Exercise materializeCompletionDefault with a non-object JSON item.
//
// @evidence contracts/testing.md#behavioral-verification Exercises digestCurrent, projectDiscoveryManifest, pluginSelectionDirectory.has and materializeCompletionDefault directly on minimal temp fixtures.
// @evidence contracts/testing.md#independent-expectations Missing/mismatched-kind digests return false, symlink directory entries hash with kind 'l', malformed JSON/non-object items fail closed and cleaned path keys match.
// @evidence contracts/testing.md#distinguishing-cases Covers missing dir, missing file, directory-as-regular-file, symlinked directory entry, truncated/trailing JSON manifests, equivalent relative path lookup and invalid completion item JSON.
// @evidence contracts/testing.md#execution-ownership Pure Go unit test owned by package lspserver using t.TempDir without spawning any subprocess or sidecar.
func TestWorkspaceDigestAndSelectionEdgeCases(t *testing.T) {
  dir := t.TempDir()
  zeroDigest := hex.EncodeToString(sha256.New().Sum(nil))
  dirMode := uint32(0o040755)
  fileMode := uint32(0o100644)

  var buf []byte
  missingDir := pluginWorkspaceFile{
    NativePluginWorkspaceFile: NativePluginWorkspaceFile{Kind: "stat", Mode: &dirMode, Digest: zeroDigest},
    location:                  filepath.Join(dir, "missing-dir"),
  }
  if missingDir.digestCurrent(&buf) {
    t.Error("digestCurrent(missing dir) = true, want false")
  }

  missingFile := pluginWorkspaceFile{
    NativePluginWorkspaceFile: NativePluginWorkspaceFile{Kind: "stat", Mode: &fileMode, Digest: zeroDigest},
    location:                  filepath.Join(dir, "missing-file.js"),
  }
  if missingFile.digestCurrent(&buf) {
    t.Error("digestCurrent(missing file) = true, want false")
  }

  dirAsFile := pluginWorkspaceFile{
    NativePluginWorkspaceFile: NativePluginWorkspaceFile{Kind: "stat", Mode: &fileMode, Digest: zeroDigest},
    location:                  dir,
  }
  if dirAsFile.digestCurrent(&buf) {
    t.Error("digestCurrent(directory with regular mode) = true, want false")
  }

  linkDir := filepath.Join(dir, "with-link")
  if err := os.Mkdir(linkDir, 0o755); err != nil {
    t.Fatal(err)
  }
  target := filepath.Join(dir, "target.txt")
  if err := os.WriteFile(target, []byte("ok"), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(target, filepath.Join(linkDir, "alias")); err == nil {
    sum := sha256.New()
    sum.Write([]byte{'l'})
    sum.Write([]byte("alias"))
    sum.Write([]byte{0})
    want := hex.EncodeToString(sum.Sum(nil))
    withLink := pluginWorkspaceFile{
      NativePluginWorkspaceFile: NativePluginWorkspaceFile{Kind: "stat", Mode: &dirMode, Digest: want},
      location:                  linkDir,
    }
    if !withLink.digestCurrent(&buf) {
      t.Error("digestCurrent(directory with symlink) = false, want true")
    }
  }

  members := map[string]bool{"name": true}
  if _, ok := projectDiscoveryManifest([]byte(`{"name":"a"`), members); ok {
    t.Error("projectDiscoveryManifest(unterminated object) = true, want false")
  }
  if _, ok := projectDiscoveryManifest([]byte(`{"name":"a"} trailing`), members); ok {
    t.Error("projectDiscoveryManifest(trailing tokens) = true, want false")
  }

  selDir := &pluginSelectionDirectory{
    path:  dir,
    files: map[string]string{"./entry.go": zeroDigest},
  }
  if !selDir.has("entry.go") {
    t.Error("pluginSelectionDirectory.has(cleaned equivalent) = false, want true")
  }

  if _, ok := materializeCompletionDefault([]json.RawMessage{json.RawMessage(`"not-an-object"`)}, "data", json.RawMessage(`{}`)); ok {
    t.Error("materializeCompletionDefault(non-object item) = true, want false")
  }
}
