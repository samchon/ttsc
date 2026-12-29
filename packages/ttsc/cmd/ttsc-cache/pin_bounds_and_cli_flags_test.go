package main

import (
  "bytes"
  "context"
  "io"
  "net/http"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
  return fn(req)
}

// TestPinBodyBoundsOpenDescriptorsAndRunReturnsFlagErrors verifies LRU open-FD
// eviction in artifactStore.pinBody, clean flag.ContinueOnError reporting in
// run(), and in-process RoundTripper download policy verification.
//
//  1. Open a store with maxPins=4, put and get 10 distinct overlay outputs,
//     and require len(store.pins) <= 4 after every operation while evicted
//     outputs remain readable on subsequent get calls.
//  2. Call run with an unknown CLI flag and require an error return (no exit).
//  3. Call downloadPack with an injected http.RoundTripper (no loopback TCP
//     server) and verify 200 success, non-200 failure, ContentLength overflow,
//     and unsafe redirect refusal.
//
// @evidence contracts/testing.md#behavioral-verification Exercises artifactStore.putOverlay/get, run flag parsing, and downloadPack directly on temporary roots and an in-memory RoundTripper.
// @evidence contracts/testing.md#independent-expectations Open pin count stays at or below maxPins, unknown flags return parse errors, and HTTP policy checks enforce status, ContentLength and safeRedirect rules.
// @evidence contracts/testing.md#distinguishing-cases Covers LRU eviction plus re-read after eviction, invalid CLI flags, and 200 / 404 / over-limit / unsafe-redirect transport responses.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test over t.TempDir with zero loopback sockets or child processes.
func TestPinBodyBoundsOpenDescriptorsAndRunReturnsFlagErrors(t *testing.T) {
  root := t.TempDir()
  store, err := openArtifactStore(root, nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  store.maxPins = 4

  type savedEntry struct {
    actionID string
    outputID string
    body     []byte
  }
  saved := make([]savedEntry, 0, 10)
  for i := range 10 {
    body := []byte("bounded-pin-body-" + string(rune('a'+i)))
    actionID := digestBytes([]byte("action-" + string(rune('a'+i))))
    outputID := digestBytes(body)
    if _, err := store.put(actionID, outputID, int64(len(body)), bytes.NewReader(body)); err != nil {
      t.Fatalf("put %d: %v", i, err)
    }
    if len(store.pins) > store.maxPins {
      t.Fatalf("open pins %d exceeded maxPins %d after put %d", len(store.pins), store.maxPins, i)
    }
    saved = append(saved, savedEntry{actionID: actionID, outputID: outputID, body: body})
  }
  // Evicted early entries must still verify and return cleanly on get.
  for _, item := range saved {
    got, diskPath, hit, err := store.get(item.actionID)
    if err != nil || !hit || got.OutputID != item.outputID || got.Size != int64(len(item.body)) || diskPath == "" {
      t.Fatalf("get(%s) after eviction: hit=%t mapping=%+v path=%q err=%v", item.actionID, hit, got, diskPath, err)
    }
    if len(store.pins) > store.maxPins {
      t.Fatalf("open pins %d exceeded maxPins %d after get", len(store.pins), store.maxPins)
    }
  }

  // run() must return flag parse error rather than exiting the process.
  var out bytes.Buffer
  if err := run([]string{"-definitely-unknown-flag"}, strings.NewReader(""), &out); err == nil || !strings.Contains(err.Error(), "flag provided but not defined") {
    t.Fatalf("expected flag parse error from run(), got %v", err)
  }

  // downloadPack via pure in-memory http.RoundTripper (no loopback TCP server).
  payload := []byte("pack-zip-bytes")
  pack := packageartifacts.Pack{
    Name:   "core",
    URL:    "https://artifacts.example.test/core.zip",
    SHA256: digestBytes(payload),
    Length: int64(len(payload)),
  }
  if err := store.root.Mkdir("base/staging/rt-test", 0o700); err != nil {
    t.Fatal(err)
  }
  store.transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
    return &http.Response{
      StatusCode:    http.StatusOK,
      ContentLength: int64(len(payload)),
      Body:          io.NopCloser(bytes.NewReader(payload)),
      Header:        make(http.Header),
      Request:       req,
    }, nil
  })
  var receipt preparationReceipt
  if err := downloadPack(context.Background(), store, pack, "base/staging/rt-test/ok.zip", &receipt); err != nil {
    t.Fatalf("in-memory downloadPack 200 failed: %v", err)
  }
  if receipt.Requests != 1 || receipt.CompressedBytes != int64(len(payload)) {
    t.Fatalf("unexpected receipt: %+v", receipt)
  }

  store.transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
    return &http.Response{
      StatusCode: http.StatusNotFound,
      Body:       io.NopCloser(strings.NewReader("missing")),
      Header:     make(http.Header),
      Request:    req,
    }, nil
  })
  if err := downloadPack(context.Background(), store, pack, "base/staging/rt-test/404.zip", &receipt); err == nil || !strings.Contains(err.Error(), "HTTP 404") {
    t.Fatalf("expected HTTP 404 error, got %v", err)
  }

  store.transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
    return &http.Response{
      StatusCode:    http.StatusOK,
      ContentLength: pack.Length + 10,
      Body:          io.NopCloser(bytes.NewReader(payload)),
      Header:        make(http.Header),
      Request:       req,
    }, nil
  })
  if err := downloadPack(context.Background(), store, pack, "base/staging/rt-test/big.zip", &receipt); err == nil || !strings.Contains(err.Error(), "exceeds compressed byte limit") {
    t.Fatalf("expected ContentLength limit error, got %v", err)
  }

  store.transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
    return &http.Response{
      StatusCode: http.StatusFound,
      Header:     http.Header{"Location": []string{"http://untrusted.example.test/evil.zip"}},
      Body:       io.NopCloser(strings.NewReader("")),
      Request:    req,
    }, nil
  })
  if err := downloadPack(context.Background(), store, pack, "base/staging/rt-test/redir.zip", &receipt); err == nil || !strings.Contains(err.Error(), "transfer failed") {
    t.Fatalf("expected unsafe redirect failure, got %v", err)
  }

  // Zero maxPins falls back to maxPinnedBodies cleanly.
  store.maxPins = 0
  if _, _, hit, err := store.get(saved[0].actionID); err != nil || !hit {
    t.Fatalf("get with maxPins=0 fallback: hit=%t err=%v", hit, err)
  }

  // Invalid URL, duplicate destination (O_EXCL), body read failure, and wrong digest.
  badURLPack := pack
  badURLPack.URL = "https://example.test/\x7fbad"
  if err := downloadPack(context.Background(), store, badURLPack, "base/staging/rt-test/badurl.zip", &receipt); err == nil || !strings.Contains(err.Error(), "invalid artifact pack URL") {
    t.Fatalf("expected invalid URL error, got %v", err)
  }
  store.transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
    return &http.Response{
      StatusCode:    http.StatusOK,
      ContentLength: int64(len(payload)),
      Body:          io.NopCloser(bytes.NewReader(payload)),
      Header:        make(http.Header),
      Request:       req,
    }, nil
  })
  if err := downloadPack(context.Background(), store, pack, "base/staging/rt-test/ok.zip", &receipt); err == nil {
    t.Fatal("expected O_EXCL error writing duplicate destination")
  }
  store.transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
    return &http.Response{
      StatusCode:    http.StatusOK,
      ContentLength: int64(len(payload)),
      Body:          io.NopCloser(bytes.NewReader([]byte("wrong-payload!"))),
      Header:        make(http.Header),
      Request:       req,
    }, nil
  })
  if err := downloadPack(context.Background(), store, pack, "base/staging/rt-test/wronghash.zip", &receipt); err == nil || !strings.Contains(err.Error(), "wrong compressed length or digest") {
    t.Fatalf("expected wrong digest error, got %v", err)
  }

  // extractPack refusal paths: missing archive, non-ZIP archive.
  if err := extractPack(store, pack, "base/staging/rt-test/missing.zip", "base/staging/rt-test", nil, &receipt); err == nil {
    t.Fatal("expected error extracting missing archive")
  }
  if err := extractPack(store, pack, "base/staging/rt-test/ok.zip", "base/staging/rt-test", nil, &receipt); err == nil || !strings.Contains(err.Error(), "not a ZIP") {
    t.Fatalf("expected not-a-ZIP error, got %v", err)
  }

  // openArtifactStore refuses an existing regular file.
  regularFile := filepath.Join(root, "not-a-dir")
  if err := store.root.WriteFile("not-a-dir", []byte("x"), 0o600); err != nil {
    t.Fatal(err)
  }
  if _, err := openArtifactStore(regularFile, nil); err == nil {
    t.Fatal("openArtifactStore must refuse a regular file")
  }

  // readGoTupleFrom refusal paths: relative binary, missing binary, bad JSON, missing GOOS.
  if _, err := readGoTupleFrom("relative/go", nil); err == nil {
    t.Fatal("expected relative go binary refusal")
  }
  if _, err := readGoTupleFrom(filepath.Join(root, "missing-go"), nil); err == nil {
    t.Fatal("expected missing go binary refusal")
  }
  if _, err := readGoTupleFrom(regularFile, func(string, ...string) ([]byte, error) {
    return []byte("{"), nil
  }); err == nil || !strings.Contains(err.Error(), "decode Go tuple") {
    t.Fatalf("expected bad JSON error, got %v", err)
  }
  if _, err := readGoTupleFrom(regularFile, func(string, ...string) ([]byte, error) {
    return []byte(`{"GOVERSION":"go1.26.0","CGO_ENABLED":"0","GOFLAGS":"","GOOS":"","GOARCH":"amd64"}`), nil
  }); err == nil || !strings.Contains(err.Error(), "complete artifact tuple") {
    t.Fatalf("expected incomplete tuple error, got %v", err)
  }

  // run() with -prepare and unknown pack returns preparePacks error.
  manifest, trusted := writePublisher(t, "alpha", []publishedAction{{"a", "archive", "1"}}, nil, nil)
  if err := run([]string{"-root", t.TempDir(), "-prepare", "-manifest", manifest, "-manifest-sha256", trusted, "-packs", "nonexistent"}, strings.NewReader(""), &out); err == nil || !strings.Contains(err.Error(), "unknown or repeated artifact pack") {
    t.Fatalf("expected unknown pack error from run -prepare, got %v", err)
  }
}
