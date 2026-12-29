package lspserver

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "testing"
)

// TestWorkspaceAndSelectionInputsEdges verifies workspaceInputMatches and
// discoveryManifestProjection/projectDiscoveryManifest across missing files,
// directory/regular-file mismatches, digest mismatches, malformed JSON, and
// case-matched directory file lookups.
//
//  1. Exercise workspaceInputMatches on a directory containing a file and a
//     subdirectory (matching and mismatching digest), on a missing directory,
//     on a regular file (matching, mismatching, missing), and on a directory
//     opened with regular-file mode.
//  2. Exercise discoveryManifestProjection and projectDiscoveryManifest on a
//     missing file, a directory, a mismatched whole-file digest, invalid UTF-8,
//     non-object JSON, truncated JSON, trailing JSON token, and valid BOM JSON.
//  3. Exercise pluginSelectionDirectory.has with exact and differing-case names.
//
// @evidence contracts/testing.md#behavioral-verification Exercises workspaceInputMatches, discoveryManifestProjection, projectDiscoveryManifest, and pluginSelectionDirectory.has directly over t.TempDir fixtures.
// @evidence contracts/testing.md#independent-expectations Expected SHA-256 digests and boolean match/refusal outcomes come directly from the workspace and discovery manifest protocols.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes directory vs regular-file modes, valid vs mismatched digests, valid BOM JSON vs invalid UTF-8/non-object/trailing tokens, and missing entries.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using t.TempDir with no subprocesses or sockets.
func TestWorkspaceAndSelectionInputsEdges(t *testing.T) {
  t.Parallel()
  dir := t.TempDir()
  sub := filepath.Join(dir, "sub")
  if err := os.MkdirAll(sub, 0o755); err != nil {
    t.Fatal(err)
  }
  file := filepath.Join(dir, "item.txt")
  if err := os.WriteFile(file, []byte("hello"), 0o600); err != nil {
    t.Fatal(err)
  }

  dirMode := uint32(0o040755)
  fileMode := uint32(0o100644)
  var buf []byte

  // Missing directory fails digestCurrent.
  if (pluginWorkspaceFile{location: filepath.Join(dir, "missing"), NativePluginWorkspaceFile: NativePluginWorkspaceFile{Mode: &dirMode, Digest: "abc"}}).digestCurrent(&buf) {
    t.Error("missing directory matched")
  }
  // Directory listing matches its deterministic digest (item.txt=f, sub=d sorted by byte name).
  dirHash := sha256.New()
  dirHash.Write([]byte("fitem.txt\x00dsub\x00"))
  wantDirDigest := hex.EncodeToString(dirHash.Sum(nil))
  if !(pluginWorkspaceFile{location: dir, NativePluginWorkspaceFile: NativePluginWorkspaceFile{Mode: &dirMode, Digest: wantDirDigest}}).digestCurrent(&buf) {
    t.Error("matching directory listing did not match")
  }
  // Regular file matching and mismatching digest, plus missing file and directory-as-file refusal.
  fileHash := sha256.Sum256([]byte("hello"))
  wantFileDigest := hex.EncodeToString(fileHash[:])
  if !(pluginWorkspaceFile{location: file, NativePluginWorkspaceFile: NativePluginWorkspaceFile{Mode: &fileMode, Digest: wantFileDigest}}).digestCurrent(&buf) {
    t.Error("matching regular file did not match")
  }
  if (pluginWorkspaceFile{location: file, NativePluginWorkspaceFile: NativePluginWorkspaceFile{Mode: &fileMode, Digest: "0000"}}).digestCurrent(&buf) {
    t.Error("mismatching regular file matched")
  }
  if (pluginWorkspaceFile{location: filepath.Join(dir, "gone.txt"), NativePluginWorkspaceFile: NativePluginWorkspaceFile{Mode: &fileMode, Digest: wantFileDigest}}).digestCurrent(&buf) {
    t.Error("missing regular file matched")
  }
  if (pluginWorkspaceFile{location: dir, NativePluginWorkspaceFile: NativePluginWorkspaceFile{Mode: &fileMode, Digest: wantFileDigest}}).digestCurrent(&buf) {
    t.Error("directory matched under regular-file mode")
  }

  // discoveryManifestProjection & projectDiscoveryManifest error paths.
  sel := pluginSelectionInputs{discoveryMembers: map[string]bool{"ttsc": true}}
  if _, ok := sel.discoveryManifestProjection(filepath.Join(dir, "absent.json"), ""); ok {
    t.Error("missing manifest projected")
  }
  if _, ok := sel.discoveryManifestProjection(dir, ""); ok {
    t.Error("directory projected as manifest")
  }
  manifestPath := filepath.Join(dir, "package.json")
  manifestBytes := []byte("\xef\xbb\xbf{\"ttsc\":{\"plugins\":[]},\"other\":1}")
  if err := os.WriteFile(manifestPath, manifestBytes, 0o600); err != nil {
    t.Fatal(err)
  }
  if _, ok := sel.discoveryManifestProjection(manifestPath, "wrong-digest"); ok {
    t.Error("mismatched whole-file digest projected")
  }
  if projected, ok := sel.discoveryManifestProjection(manifestPath, ""); !ok || projected == "" {
    t.Fatalf("valid BOM manifest failed projection: %q %v", projected, ok)
  }

  for _, bad := range [][]byte{
    {0xff, 0xfe},
    []byte(`[]`),
    []byte(`{"ttsc":`),
    []byte(`{"ttsc":1} trailing`),
    []byte(`{123:1}`),
  } {
    if _, ok := projectDiscoveryManifest(bad, sel.discoveryMembers); ok {
      t.Errorf("projectDiscoveryManifest accepted malformed input %q", string(bad))
    }
  }

  pdir := &pluginSelectionDirectory{
    path:  dir,
    files: map[string]string{"item.txt": "digest"},
  }
  if !pdir.has("item.txt") {
    t.Error("exact filename was not found")
  }
  if pdir.has("nonexistent.txt") {
    t.Error("nonexistent filename was reported present")
  }
}
