package main

import (
  "archive/zip"
  "bytes"
  "context"
  "crypto/sha256"
  "encoding/hex"
  "net/http"
  "net/http/httptest"
  "os"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestPrepareFailurePreservesBase verifies that a rejected newer pack does not
// remove an admitted older generation or turn its mapping into a partial hit.
//
// Verifies: a successful pack remains readable after a later corrupt transfer,
// offline endpoint, or disallowed redirect at the same artifact root.
// 1. Admit one authenticated pack into a temporary artifact root.
// 2. Attempt a newer generation through each failing endpoint.
// 3. Reopen the original generation and compare its stored body after each failure.
//
// @evidence contracts/testing.md#behavioral-verification Reopens the same owned root with its earlier authenticated catalog after each failed real HTTP preparation and reads the original body.
// @evidence contracts/testing.md#independent-expectations Literal body SHA-256 and ZIP bytes define the first generation; a distinct transport digest defines the rejected generation.
// @evidence contracts/testing.md#distinguishing-cases Transfer corruption, an offline endpoint and a redirect outside the allowed loopback/HTTPS policy all leave the previous generation intact.
// @evidence contracts/testing.md#execution-ownership The test uses private temporary storage and local HTTP servers only; each server and store settles before the root is deleted.
func TestPrepareFailurePreservesBase(t *testing.T) {
  root := t.TempDir()
  item := []byte("admitted body")
  outputSum := sha256.Sum256(item)
  outputID := hex.EncodeToString(outputSum[:])
  var archive bytes.Buffer
  writer := zip.NewWriter(&archive)
  entry, err := writer.Create("bodies/" + outputID)
  if err != nil {
    t.Fatal(err)
  }
  if _, err := entry.Write(item); err != nil {
    t.Fatal(err)
  }
  if err := writer.Close(); err != nil {
    t.Fatal(err)
  }
  packSum := sha256.Sum256(archive.Bytes())
  packHash := hex.EncodeToString(packSum[:])
  actionID := strings.Repeat("a", 64)
  server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
    _, _ = w.Write(archive.Bytes())
  }))
  defer server.Close()
  old := packageartifacts.Manifest{
    Packs: []packageartifacts.Pack{{
      Name: "generation", URL: server.URL, SHA256: packHash,
      Length: int64(archive.Len()), DecodedBytes: int64(len(item)), FileCount: 1,
    }},
    Actions: []packageartifacts.Action{{
      ActionID: actionID, OutputID: outputID, BodySHA256: outputID,
      BodyLength: int64(len(item)), Pack: "generation", Kind: "archive",
    }},
  }
  initial, err := openArtifactStore(root, &old)
  if err != nil {
    t.Fatal(err)
  }
  if _, err := preparePacks(context.Background(), initial, old, []string{"generation"}); err != nil {
    t.Fatal(err)
  }
  if err := initial.close(); err != nil {
    t.Fatal(err)
  }
  redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
    http.Redirect(w, r, "http://user@127.0.0.1:1/disallowed", http.StatusFound)
  }))
  defer redirect.Close()
  offline := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
  offlineURL := offline.URL
  offline.Close()
  for name, endpoint := range map[string]string{
    "corrupt":  server.URL,
    "offline":  offlineURL,
    "redirect": redirect.URL,
  } {
    t.Run(name, func(t *testing.T) {
      bad := old
      bad.Packs = append([]packageartifacts.Pack(nil), old.Packs...)
      bad.Packs[0].SHA256 = strings.Repeat("b", 64)
      bad.Packs[0].URL = endpoint
      store, err := openArtifactStore(root, &bad)
      if err != nil {
        t.Fatal(err)
      }
      if _, err := preparePacks(context.Background(), store, bad, []string{"generation"}); err == nil {
        t.Fatal("rejected generation was admitted")
      }
      if err := store.close(); err != nil {
        t.Fatal(err)
      }
      previous, err := openArtifactStore(root, &old)
      if err != nil {
        t.Fatal(err)
      }
      defer previous.close()
      _, location, found, err := previous.get(actionID)
      if err != nil || !found {
        t.Fatalf("previous generation disappeared: %v %v", found, err)
      }
      read, err := os.ReadFile(location)
      if err != nil || !bytes.Equal(read, item) {
        t.Fatalf("previous body changed: %q %v", read, err)
      }
    })
  }
}
