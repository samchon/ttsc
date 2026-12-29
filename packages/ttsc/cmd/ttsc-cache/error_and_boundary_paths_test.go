package main

import (
  "archive/zip"
  "bufio"
  "bytes"
  "context"
  "errors"
  "io"
  "net/http"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

type failingStream struct{}

func (failingStream) Read([]byte) (int, error)  { return 0, errors.New("read failed") }
func (failingStream) Write([]byte) (int, error) { return 0, errors.New("write failed") }

type failingNamedFiles struct {
  linkErr   error
  lstatErr  error
  renameErr error
}

func (f failingNamedFiles) Link(string, string) error         { return f.linkErr }
func (f failingNamedFiles) Lstat(string) (os.FileInfo, error) { return nil, f.lstatErr }
func (f failingNamedFiles) Rename(string, string) error       { return f.renameErr }

type staticRoundTripper struct {
  payload []byte
}

func (rt staticRoundTripper) RoundTrip(*http.Request) (*http.Response, error) {
  return &http.Response{
    StatusCode:    http.StatusOK,
    ContentLength: int64(len(rt.payload)),
    Body:          io.NopCloser(bytes.NewReader(rt.payload)),
  }, nil
}

// TestCacheErrorAndBoundaryPaths verifies error handling and boundary policies
// across artifact store accounting, framing, preparation, extraction, guards,
// tuple probing, publisher helpers and usage receipts.
//
//  1. Exercise putFrame re-read after completion and writeResponse stream write
//     failure.
//  2. Exercise store opening under a file parent, publishNew Lstat error,
//     verifyBody reader failure, pinBody zero-maxPins fallback, closed-pin
//     accounting/close failures, and directory-blocked preparation guards.
//  3. Exercise prepareSelectedPack context cancellation while waiting on a held
//     guard, downloadPack invalid URL, extractPack missing/count/decoded-size
//     errors, downloadAndAdmitPack racing an already-admitted pack, publishPack
//     missing root, readGoTupleFrom probe failure, goProbe missing binary and
//     writeUsageReceipt over-1-MiB refusal.
//
// @evidence contracts/testing.md#behavioral-verification Exercises putFrame, writeResponse, openArtifactStore, publishNew, verifyBody, pinBody, holdPreparation, writeUsageReceipt, downloadPack, extractPack, downloadAndAdmitPack, prepareSelectedPack, publishPack, readGoTupleFrom, goProbe, accountArtifactStore and store.close directly.
// @evidence contracts/testing.md#independent-expectations Each error, EOF, cancellation, size-cap and already-admitted-race outcome follows directly from the cache framing, byte-policy, locking and digest-integrity contracts.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes completed frame re-reads, stream write failures, file-parent store/guard refusals, Lstat/reader/pin-close errors, maxPins=0 default, >1 MiB receipts, bad pack URLs, missing/count/decoded-byte ZIP errors, concurrent admission races, cancelled lock waits and probe failures.
// @evidence contracts/testing.md#execution-ownership Pure Go unit test owned by cmd/ttsc-cache using in-memory transports/streams and t.TempDir without launching a real Go toolchain or external server.
func TestCacheErrorAndBoundaryPaths(t *testing.T) {
  // 1. Framing and response writer boundaries (main.go:271, 298).
  frame := &putFrame{complete: true}
  if n, err := frame.Read(make([]byte, 8)); n != 0 || !errors.Is(err, io.EOF) {
    t.Errorf("completed putFrame.Read = (%d, %v), want (0, io.EOF)", n, err)
  }
  if err := writeResponse(bufio.NewWriterSize(failingStream{}, 1), response{ID: 1}); err == nil {
    t.Error("writeResponse to failing writer = nil, want error")
  }

  // 2. Store, pin, accounting and guard boundaries.
  dir := t.TempDir()
  blocker := filepath.Join(dir, "file-parent")
  if err := os.WriteFile(blocker, []byte("x"), 0o644); err != nil {
    t.Fatal(err)
  }
  if _, err := openArtifactStore(filepath.Join(blocker, "child"), nil); err == nil {
    t.Error("openArtifactStore under file parent = nil, want error")
  }

  if err := publishNew(failingNamedFiles{linkErr: errors.New("no link"), lstatErr: errors.New("lstat boom")}, "a", "b"); err == nil || !strings.Contains(err.Error(), "lstat boom") {
    t.Errorf("publishNew(lstat error) = %v, want joined lstat error", err)
  }
  if err := verifyBody(failingStream{}, mapping{OutputID: strings.Repeat("a", 64), Size: 4}); err == nil || !strings.Contains(err.Error(), "read failed") {
    t.Errorf("verifyBody(failing reader) = %v, want read error", err)
  }

  storeDir := filepath.Join(dir, "store")
  store, err := openArtifactStore(storeDir, nil)
  if err != nil {
    t.Fatalf("openArtifactStore: %v", err)
  }

  body := []byte("cached-body-bytes")
  bodyID := digestBytes(body)
  actionID := digestBytes([]byte("action-1"))
  store.maxPins = 0
  if _, err := store.put(actionID, bodyID, int64(len(body)), bytes.NewReader(body)); err != nil {
    t.Fatalf("store.put with maxPins=0: %v", err)
  }

  // Directory at guard path exercises lockPreparation OpenFile failure + artifactEntryDeletePending.
  if err := store.root.Mkdir(preparationGuardPath("dir-guard"), 0o700); err != nil {
    t.Fatal(err)
  }
  if _, err := holdPreparation(store, "dir-guard"); err == nil {
    t.Error("holdPreparation(directory guard) = nil, want error")
  }

  // Usage receipt over 1 MiB.
  store.receiptName = strings.Repeat("a", 32)
  bigUsage := usageReceipt{BaseActionIDs: make([]string, 20000)}
  for i := range bigUsage.BaseActionIDs {
    bigUsage.BaseActionIDs[i] = actionID
  }
  if err := writeUsageReceipt(store, bigUsage); err == nil || !strings.Contains(err.Error(), "one MiB") {
    t.Errorf("writeUsageReceipt(>1MiB) = %v, want one MiB error", err)
  }

  // 3. Preparation, extraction, download, tuple and publisher boundaries.
  if err := downloadPack(context.Background(), store, packageartifacts.Pack{Name: "p", URL: "http://example.com/\x7f"}, "base/staging/bad.zip", &preparationReceipt{}); err == nil || !strings.Contains(err.Error(), "invalid artifact pack URL") {
    t.Errorf("downloadPack(invalid URL) = %v, want invalid URL error", err)
  }

  if err := extractPack(store, packageartifacts.Pack{Name: "p"}, "base/staging/absent.zip", "base/staging/s", nil, &preparationReceipt{}); err == nil {
    t.Error("extractPack(missing archive) = nil, want error")
  }

  // Build a valid 1-entry ZIP pack in memory.
  var zipBuf bytes.Buffer
  zw := zip.NewWriter(&zipBuf)
  entry, err := zw.Create("bodies/" + bodyID)
  if err != nil {
    t.Fatal(err)
  }
  if _, err := entry.Write(body); err != nil {
    t.Fatal(err)
  }
  if err := zw.Close(); err != nil {
    t.Fatal(err)
  }
  zipBytes := zipBuf.Bytes()
  zipSHA := digestBytes(zipBytes)
  actions := []packageartifacts.Action{{
    ActionID:   actionID,
    OutputID:   bodyID,
    BodySHA256: bodyID,
    BodyLength: int64(len(body)),
    Pack:       "sample",
  }}
  pack := packageartifacts.Pack{
    Name:         "sample",
    URL:          "https://example.invalid/sample.zip",
    SHA256:       zipSHA,
    Length:       int64(len(zipBytes)),
    DecodedBytes: int64(len(body)),
    FileCount:    1,
  }

  // Write archive for extractPack count and decoded-bytes mismatches.
  if err := store.root.Mkdir("base/staging/check", 0o700); err != nil {
    t.Fatal(err)
  }
  if err := store.root.Mkdir("base/staging/check/bodies", 0o700); err != nil {
    t.Fatal(err)
  }
  archiveFile, err := store.root.OpenFile("base/staging/check/pack.zip", os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
  if err != nil {
    t.Fatal(err)
  }
  if _, err := archiveFile.Write(zipBytes); err != nil {
    archiveFile.Close()
    t.Fatal(err)
  }
  if err := archiveFile.Close(); err != nil {
    t.Fatal(err)
  }

  wrongCountPack := pack
  wrongCountPack.FileCount = 2
  if err := extractPack(store, wrongCountPack, "base/staging/check/pack.zip", "base/staging/check", actions, &preparationReceipt{}); err == nil || !strings.Contains(err.Error(), "wrong file count") {
    t.Errorf("extractPack(wrong file count) = %v, want wrong file count", err)
  }

  wrongDecodedPack := pack
  wrongDecodedPack.DecodedBytes = int64(len(body)) + 5
  if err := extractPack(store, wrongDecodedPack, "base/staging/check/pack.zip", "base/staging/check", actions, &preparationReceipt{}); err == nil || !strings.Contains(err.Error(), "wrong decoded byte count") {
    t.Errorf("extractPack(wrong decoded bytes) = %v, want wrong decoded byte count", err)
  }
  _ = store.root.RemoveAll("base/staging/check")

  // downloadAndAdmitPack racing an already-admitted final pack (prepare.go:231).
  store.transport = staticRoundTripper{payload: zipBytes}
  if err := downloadAndAdmitPack(context.Background(), store, pack, actions, &preparationReceipt{}, "base/staging/first.stage"); err != nil {
    t.Fatalf("first downloadAndAdmitPack: %v", err)
  }
  if err := downloadAndAdmitPack(context.Background(), store, pack, actions, &preparationReceipt{}, "base/staging/second.stage"); err != nil {
    t.Fatalf("second downloadAndAdmitPack against admitted pack: %v", err)
  }

  // prepareSelectedPack cancelled while waiting on held guard (prepare.go:155).
  heldName := "held-" + zipSHA
  guard, err := holdPreparation(store, heldName)
  if err != nil {
    t.Fatalf("holdPreparation: %v", err)
  }
  defer guard.Close()
  ctx, cancel := context.WithCancel(context.Background())
  never := make(chan time.Time)
  store.lookAgain = func() <-chan time.Time {
    cancel()
    return never
  }
  heldPack := pack
  heldPack.Name = "held"
  if _, err := prepareSelectedPack(ctx, store, heldPack, nil, &preparationReceipt{}); !errors.Is(err, context.Canceled) {
    t.Errorf("prepareSelectedPack(cancelled wait) = %v, want context.Canceled", err)
  }

  // publishPack with nonexistent directory (seal.go:292).
  if err := publishPack(filepath.Join(dir, "absent-dir", "stage.zip"), "out.zip", fileDigest{}, "conflict"); err == nil {
    t.Error("publishPack(missing dir) = nil, want error")
  }

  // readGoTupleFrom probe error (tuple.go:49) and goProbe missing executable (tuple.go:111).
  fakeGo := filepath.Join(dir, "fake-go")
  if err := os.WriteFile(fakeGo, []byte("go-binary"), 0o644); err != nil {
    t.Fatal(err)
  }
  if _, err := readGoTupleFrom(fakeGo, func(string, ...string) ([]byte, error) {
    return nil, errors.New("probe refused")
  }); err == nil || !strings.Contains(err.Error(), "probe refused") {
    t.Errorf("readGoTupleFrom(failing probe) = %v, want probe refused", err)
  }
  if _, err := goProbe(exec.Command(filepath.Join(dir, "no-such-go-exe"), "env")); err == nil {
    t.Error("goProbe(missing exe) = nil, want error")
  }

  // Closed pinned FD triggers accountArtifactStore pin failure (account.go:175) and store.close() error (store.go:152).
  for _, pin := range store.pins {
    _ = pin.file.Close()
  }
  if _, err := accountArtifactStore(store); err == nil || !strings.Contains(err.Error(), "pinned body accounting failed") {
    t.Errorf("accountArtifactStore(closed pin) = %v, want pinned body accounting failed", err)
  }
  if err := store.close(); err == nil {
    t.Error("store.close(already-closed pin) = nil, want close error")
  }
}
