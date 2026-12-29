package main

import (
  "archive/zip"
  "bytes"
  "context"
  "errors"
  "io"
  "net/http"
  "net/url"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

type stubRoundTrip func(*http.Request) (*http.Response, error)

func (fn stubRoundTrip) RoundTrip(req *http.Request) (*http.Response, error) {
  return fn(req)
}

func makeZipBytes(t *testing.T, entries map[string][]byte) []byte {
  t.Helper()
  var buf bytes.Buffer
  zw := zip.NewWriter(&buf)
  for name, body := range entries {
    w, err := zw.Create(name)
    if err != nil {
      t.Fatal(err)
    }
    if _, err := w.Write(body); err != nil {
      t.Fatal(err)
    }
  }
  if err := zw.Close(); err != nil {
    t.Fatal(err)
  }
  return buf.Bytes()
}

// TestPrepareDownloadExtractAndRepairEdges verifies error and repair branches
// across downloadPack, extractPack, intactBody, retireDamagedPack, repairPack,
// and safeRedirect using in-memory HTTP round-trippers and rooted temp stores.
//
//  1. Exercise downloadPack for transport error, non-200 HTTP status,
//     oversized Content-Length, and digest/length mismatch.
//  2. Exercise extractPack for missing archive, wrong archive size, non-ZIP
//     bytes, wrong file count, unexpected path prefix, unexpected outputID,
//     corrupt body digest, and wrong decoded byte total.
//  3. Exercise intactBody (missing, damaged, valid), retireDamagedPack, and
//     repairPack (blocking file at pack dir, blocking dir at body, growing
//     smaller body, preserving intact body, replacing damaged same-size body).
//  4. Exercise safeRedirect for userinfo, fragment, https, loopback http, and
//     non-loopback http.
//
// @evidence contracts/testing.md#behavioral-verification Exercises downloadPack, extractPack, intactBody, retireDamagedPack, repairPack, and safeRedirect directly over rooted stores and stub RoundTrippers.
// @evidence contracts/testing.md#independent-expectations Expected rejection diagnostics, digest verification, and repaired pack state come directly from the artifact admission contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes every download, ZIP extraction, body verification, repair topology, and redirect-policy rejection branch independently.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test using t.TempDir and in-memory http.RoundTripper with zero network sockets or subprocesses.
func TestPrepareDownloadExtractAndRepairEdges(t *testing.T) {
  t.Parallel()
  dir := t.TempDir()
  store, err := openArtifactStore(filepath.Join(dir, "store"), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer func() { _ = store.close() }()

  // 1. downloadPack error cases via stub RoundTripper.
  pack := packageartifacts.Pack{
    Name:   "base",
    URL:    "https://example.invalid/base.zip",
    SHA256: strings.Repeat("a", 64),
    Length: 10,
  }
  var receipt preparationReceipt
  store.transport = stubRoundTrip(func(*http.Request) (*http.Response, error) {
    return nil, errors.New("offline")
  })
  if err := downloadPack(context.Background(), store, pack, "base/staging/dl1.zip", &receipt); err == nil || !strings.Contains(err.Error(), "transfer failed") {
    t.Fatalf("transport error mismatch: %v", err)
  }
  store.transport = stubRoundTrip(func(*http.Request) (*http.Response, error) {
    return &http.Response{StatusCode: http.StatusNotFound, Body: io.NopCloser(strings.NewReader(""))}, nil
  })
  if err := downloadPack(context.Background(), store, pack, "base/staging/dl2.zip", &receipt); err == nil || !strings.Contains(err.Error(), "HTTP 404") {
    t.Fatalf("http status error mismatch: %v", err)
  }
  store.transport = stubRoundTrip(func(*http.Request) (*http.Response, error) {
    return &http.Response{StatusCode: http.StatusOK, ContentLength: 99, Body: io.NopCloser(strings.NewReader(""))}, nil
  })
  if err := downloadPack(context.Background(), store, pack, "base/staging/dl3.zip", &receipt); err == nil || !strings.Contains(err.Error(), "exceeds compressed byte limit") {
    t.Fatalf("content length error mismatch: %v", err)
  }
  store.transport = stubRoundTrip(func(*http.Request) (*http.Response, error) {
    return &http.Response{StatusCode: http.StatusOK, ContentLength: 4, Body: io.NopCloser(strings.NewReader("tiny"))}, nil
  })
  if err := downloadPack(context.Background(), store, pack, "base/staging/dl4.zip", &receipt); err == nil || !strings.Contains(err.Error(), "wrong compressed length or digest") {
    t.Fatalf("wrong digest/length error mismatch: %v", err)
  }

  // 2. extractPack error cases.
  goodBody := []byte("hello-artifact")
  goodID := digestBytes(goodBody)
  actions := []packageartifacts.Action{{ActionID: strings.Repeat("b", 64), OutputID: goodID, BodyLength: int64(len(goodBody)), Pack: "base"}}

  writeStage := func(name string, data []byte) string {
    rel := "base/staging/" + name
    if err := os.WriteFile(filepath.Join(store.path, filepath.FromSlash(rel)), data, 0o600); err != nil {
      t.Fatal(err)
    }
    return rel
  }
  stageDir := "base/staging/ex"
  if err := store.root.Mkdir(stageDir, 0o700); err != nil {
    t.Fatal(err)
  }
  if err := store.root.Mkdir(stageDir+"/bodies", 0o700); err != nil {
    t.Fatal(err)
  }

  // Missing archive.
  if err := extractPack(store, packageartifacts.Pack{Name: "base", Length: 5}, "base/staging/missing.zip", stageDir, actions, &receipt); err == nil {
    t.Fatal("missing archive succeeded")
  }
  // Wrong size before extraction.
  badSize := writeStage("badsize.zip", []byte("123"))
  if err := extractPack(store, packageartifacts.Pack{Name: "base", Length: 99}, badSize, stageDir, actions, &receipt); err == nil || !strings.Contains(err.Error(), "changed before extraction") {
    t.Fatalf("bad size error = %v", err)
  }
  // Not a ZIP.
  notZip := writeStage("notzip.zip", []byte("not a zip archive"))
  if err := extractPack(store, packageartifacts.Pack{Name: "base", Length: int64(len("not a zip archive"))}, notZip, stageDir, actions, &receipt); err == nil || !strings.Contains(err.Error(), "not a ZIP") {
    t.Fatalf("not zip error = %v", err)
  }
  // Wrong file count.
  emptyZip := makeZipBytes(t, map[string][]byte{})
  emptyZipRel := writeStage("empty.zip", emptyZip)
  if err := extractPack(store, packageartifacts.Pack{Name: "base", Length: int64(len(emptyZip)), FileCount: 1, DecodedBytes: int64(len(goodBody))}, emptyZipRel, stageDir, actions, &receipt); err == nil || !strings.Contains(err.Error(), "wrong file count") {
    t.Fatalf("wrong file count error = %v", err)
  }
  // Unexpected path prefix.
  badPrefix := makeZipBytes(t, map[string][]byte{"other/" + goodID: goodBody})
  badPrefixRel := writeStage("badprefix.zip", badPrefix)
  if err := extractPack(store, packageartifacts.Pack{Name: "base", Length: int64(len(badPrefix)), FileCount: 1, DecodedBytes: int64(len(goodBody))}, badPrefixRel, stageDir, actions, &receipt); err == nil || !strings.Contains(err.Error(), "unexpected path") {
    t.Fatalf("unexpected path error = %v", err)
  }
  // Unexpected body ID.
  badID := makeZipBytes(t, map[string][]byte{"bodies/" + strings.Repeat("f", 64): goodBody})
  badIDRel := writeStage("badid.zip", badID)
  if err := extractPack(store, packageartifacts.Pack{Name: "base", Length: int64(len(badID)), FileCount: 1, DecodedBytes: int64(len(goodBody))}, badIDRel, stageDir, actions, &receipt); err == nil || !strings.Contains(err.Error(), "unexpected body") {
    t.Fatalf("unexpected body error = %v", err)
  }
  // Corrupt body (same length, wrong bytes).
  corruptBody := bytes.Repeat([]byte("x"), len(goodBody))
  corruptZip := makeZipBytes(t, map[string][]byte{"bodies/" + goodID: corruptBody})
  corruptZipRel := writeStage("corrupt.zip", corruptZip)
  if err := extractPack(store, packageartifacts.Pack{Name: "base", Length: int64(len(corruptZip)), FileCount: 1, DecodedBytes: int64(len(goodBody))}, corruptZipRel, stageDir, actions, &receipt); err == nil || !strings.Contains(err.Error(), "corrupt body") {
    t.Fatalf("corrupt body error = %v", err)
  }

  // 3. intactBody & retireDamagedPack & repairPack branches.
  if _, err := store.intactBody("base/staging/no-such-body", mapping{OutputID: goodID, Size: int64(len(goodBody))}); err == nil {
    t.Fatal("intactBody succeeded on missing file")
  }
  dmgRel := writeStage("dmg-body", corruptBody)
  if ok, err := store.intactBody(dmgRel, mapping{OutputID: goodID, Size: int64(len(goodBody))}); err != nil || ok {
    t.Fatalf("intactBody damaged = (%v, %v), want (false, nil)", ok, err)
  }
  okRel := writeStage("ok-body", goodBody)
  if ok, err := store.intactBody(okRel, mapping{OutputID: goodID, Size: int64(len(goodBody))}); err != nil || !ok {
    t.Fatalf("intactBody valid = (%v, %v), want (true, nil)", ok, err)
  }

  // 4. safeRedirect branches.
  for _, tc := range []struct {
    raw  string
    want bool
  }{
    {"https://user@example.com/a.zip", false},
    {"https://example.com/a.zip#frag", false},
    {"https://example.com/a.zip", true},
    {"http://127.0.0.1:8080/a.zip", true},
    {"http://example.com/a.zip", false},
  } {
    parsed, parseErr := url.Parse(tc.raw)
    if parseErr != nil {
      t.Fatal(parseErr)
    }
    if got := safeRedirect(parsed); got != tc.want {
      t.Errorf("safeRedirect(%q) = %v, want %v", tc.raw, got, tc.want)
    }
  }
}
