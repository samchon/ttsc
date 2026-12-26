package lspserver

import (
  "crypto/sha256"
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// TestLSPWorkspaceSDKFallbacksSurvivePolling verifies that a matching stat
// cannot conceal a changed SDK file or directory from the editor (#3382).
//
//  1. Send the actual metadata with a prior digest over the wire.
//  2. Check registration and the first live poll with old and current digests.
//  3. Reject malformed digests and proofs without a matching operation.
//
// @evidence contracts/testing.md#behavioral-verification Decodes the selection and calls both startup and periodic checks on real files. Current metadata with prior digests models an unchanged timestamp.
// @evidence contracts/testing.md#independent-expectations Authored byte strings and direct names in byte order specify the expected file and listing digests.
// @evidence contracts/testing.md#distinguishing-cases The wrong file bytes have equal length. Listing variants omit a name or change its kind. Metadata alone remains valid. Another unit checks rotation beyond 512 entries.
// @evidence contracts/testing.md#execution-ownership The Go unit uses a temporary SDK and an in-process source without starting a server.
func TestLSPWorkspaceSDKFallbacksSurvivePolling(t *testing.T) {
  root := t.TempDir()
  must := func(err error) {
    t.Helper()
    if err != nil {
      t.Fatal(err)
    }
  }
  file := filepath.Join(root, "unit.go")
  must(os.WriteFile(file, []byte("two"), 0o644))
  must(os.WriteFile(filepath.Join(root, "\ue000"), nil, 0o644))
  must(os.Mkdir(filepath.Join(root, "\U00010000"), 0o755))
  regular := observeWorkspaceFile(t, file, "stat", "")
  directory := observeWorkspaceFile(t, root, "directory", "")
  directory.Kind = "stat"
  hash := func(text string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(text))) }
  decode := func(row NativePluginWorkspaceFile, digest string) (pluginSelectionInputs, error) {
    encoded, err := json.Marshal(struct {
      NativePluginWorkspaceFile
      Digest string `json:"digest,omitempty"`
    }{row, digest})
    must(err)
    var input NativePluginWorkspaceFile
    must(json.Unmarshal(encoded, &input))
    return newPluginSelectionInputs(NativePluginSelectionInputs{WorkspaceFiles: []NativePluginWorkspaceFile{input}})
  }
  for _, row := range []struct {
    name    string
    input   NativePluginWorkspaceFile
    digest  string
    current bool
  }{
    {"stale SDK file", regular, hash("one"), false},
    {"current SDK file", regular, hash("two"), true},
    {"ordinary stat", regular, "", true},
    {"added entry", directory, hash("funit.go\x00f\ue000\x00"), false},
    {"changed kind", directory, hash("funit.go\x00f\ue000\x00f\U00010000\x00"), false},
    {"unchanged listing", directory, hash("funit.go\x00f\ue000\x00d\U00010000\x00"), true},
  } {
    selection, err := decode(row.input, row.digest)
    must(err)
    poll := (&NativePluginSource{selection: selection}).polledPluginSelectionCheck()
    if selection.current() != row.current {
      t.Errorf("%s accepted at registration = %v", row.name, !row.current)
    }
    if poll() != row.current {
      t.Errorf("%s accepted by the native poll = %v", row.name, !row.current)
    }
  }
  if _, err := decode(regular, "bad"); err == nil {
    t.Error("accepted a malformed SDK digest")
  }
  regular.Mode = nil
  if _, err := decode(regular, hash("")); err == nil {
    t.Error("accepted a digest for a missing file")
  }
  directory.Kind = "directory"
  if _, err := decode(directory, hash("")); err == nil {
    t.Error("accepted a listing for a directory identity")
  }
}
