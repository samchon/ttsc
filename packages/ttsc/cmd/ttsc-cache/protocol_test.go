package main

import (
  "bytes"
  "crypto/sha256"
  "encoding/base64"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCacheProtocol verifies the Go 1.26 and 1.27 request framing and response contract.
//
// Verifies: the helper advertises capabilities, echoes IDs, returns local hits and misses, writes a bounded usage receipt, and refuses malformed body transport.
// 1. Send real Go-style request headers and separate base64 body values through the in-process server.
// 2. Read every response and compare IDs, capabilities, paths and body metadata.
// 3. Break headers, base64 and framing with matching and mismatched digests. Reopen the store and require the earlier hit. Check that lookup errors leave the receipt consistent.
// 4. Break the response of a hit, and require its error and the same hit afterwards.
// 5. Break the startup and the closing response.
// 6. Close with storage that cannot be counted, and with receipts that cannot be written.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production protocol loop against an actual temporary store, parses its public JSON responses, reads the post-close local usage receipt and reopens the store after a failure.
// @evidence contracts/testing.md#independent-expectations The cacheprog Request and Response fields, identical in Go 1.26 and 1.27, the extra request separator, and SHA-256 of literal bytes define expected framing and identities.
// @evidence contracts/testing.md#distinguishing-cases Covers startup, two misses, a large put/hit, empty body, unknown command, close, malformed JSON, bad base64, a body that ends early and a response nobody reads.
// @evidence contracts/testing.md#execution-ownership This Go unit test calls serve directly without compiling a helper or launching a Go client; the failures share one temporary store whose earlier hit they must not damage.
func TestCacheProtocol(t *testing.T) {
  action := bytes.Repeat([]byte{0x1a}, 32)
  missing := bytes.Repeat([]byte{0x2b}, 32)
  body := bytes.Repeat([]byte("archive-data-"), 350000)
  outputID := sha256.Sum256(body)
  emptyID := sha256.Sum256(nil)
  requestLine := func(id int64, command string, key, output []byte, size int64) string {
    encoded, err := json.Marshal(request{ID: id, Command: command, ActionID: key, OutputID: output, BodySize: size})
    if err != nil {
      t.Fatal(err)
    }
    return string(encoded) + "\n\n"
  }
  input := requestLine(1, "get", missing, nil, 0) +
    requestLine(2, "put", action, outputID[:], int64(len(body))) +
    "\"" + base64.StdEncoding.EncodeToString(body) + "\"\n" +
    requestLine(3, "get", action, nil, 0) +
    requestLine(4, "get", missing, nil, 0) +
    requestLine(5, "put", missing, emptyID[:], 0) +
    requestLine(6, "get", missing, nil, 0) +
    requestLine(7, "future", nil, nil, 0) +
    requestLine(8, "close", nil, nil, 0)
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  store.receiptName = strings.Repeat("a", 32)
  var output bytes.Buffer
  if err := serve(strings.NewReader(input), &output, store); err != nil {
    t.Fatal(err)
  }
  lines := strings.Split(strings.TrimSpace(output.String()), "\n")
  if len(lines) != 9 {
    t.Fatalf("expected startup and eight responses, got %d", len(lines))
  }
  responses := make([]response, len(lines))
  for i, line := range lines {
    if err := json.Unmarshal([]byte(line), &responses[i]); err != nil {
      t.Fatal(err)
    }
  }
  if responses[0].ID != 0 || fmt.Sprint(responses[0].KnownCommands) != "[get put close]" {
    t.Fatalf("incorrect startup capabilities: %+v", responses[0])
  }
  for i := 1; i < len(responses); i++ {
    if responses[i].ID != int64(i) {
      t.Fatalf("response %d lost request ID: %+v", i, responses[i])
    }
  }
  if !responses[1].Miss || !responses[4].Miss || responses[2].DiskPath == "" || responses[3].DiskPath != responses[2].DiskPath || responses[3].Size != int64(len(body)) || !bytes.Equal(responses[3].OutputID, outputID[:]) {
    t.Fatalf("large body get/put contract failed: %+v", responses)
  }
  if responses[5].DiskPath == "" || responses[6].DiskPath != responses[5].DiskPath || !bytes.Equal(responses[6].OutputID, emptyID[:]) || responses[7].Err == "" || responses[8].Err != "" {
    t.Fatalf("empty body, unknown command or close contract failed: %+v", responses)
  }
  receiptRaw, err := os.ReadFile(filepath.Join(store.path, "receipts", store.receiptName))
  if err != nil {
    t.Fatal(err)
  }
  if !bytes.Contains(receiptRaw, []byte(`"baseActionIDs":[]`)) {
    t.Fatalf("unused action identity list was not an empty JSON array: %s", receiptRaw)
  }
  var usage usageReceipt
  if err := json.Unmarshal(receiptRaw, &usage); err != nil {
    t.Fatal(err)
  }
  if usage.Gets != 4 || usage.OverlayHits != 2 || usage.BaseHits != 0 || usage.Misses != 2 || usage.Puts != 2 || usage.PutBytes != int64(len(body)) {
    t.Fatalf("usage receipt did not distinguish exact hits and misses: %+v", usage)
  }
  if usage.Storage == nil || usage.Storage.OverlayBytes < int64(len(body)) || usage.Storage.PinnedBytes < int64(len(body)) || usage.Storage.StagingBytes != 0 {
    t.Fatalf("usage receipt omitted settled storage populations: %+v", usage.Storage)
  }
  if usage.Truncated || len(usage.MissActionIDs) != 2 || len(usage.OverlayActionIDs) != 2 || len(usage.PutActionIDs) != 2 || usage.MissActionIDs[0] != fmt.Sprintf("%x", missing) || usage.OverlayActionIDs[0] != fmt.Sprintf("%x", action) || usage.PutActionIDs[0] != fmt.Sprintf("%x", action) {
    t.Fatalf("usage receipt lost full requested action identities: %+v", usage)
  }

  t.Run("one header value", func(t *testing.T) {
    header := strings.TrimSpace(requestLine(1, "close", nil, nil, 0))
    for _, suffix := range []string{" {}", "!", " \t\r"} {
      var stream bytes.Buffer
      err := serve(strings.NewReader(header+suffix+"\n"), &stream, store)
      if (err == nil) != (suffix == " \t\r") {
        t.Errorf("header suffix %q: %v", suffix, err)
      }
    }
  })
  t.Run("failed lookups", func(t *testing.T) {
    broken := bytes.Repeat([]byte{0x3c}, 32)
    absent := bytes.Repeat([]byte{0x4d}, 32)
    index := filepath.Join(store.path, "overlay", "actions", fmt.Sprintf("%x", broken))
    if err := os.WriteFile(index, []byte("invalid"), 0600); err != nil {
      t.Fatal(err)
    }
    store.receiptName = strings.Repeat("b", 32)
    input := requestLine(1, "get", broken, nil, 0) +
      requestLine(2, "get", broken[:31], nil, 0) +
      requestLine(3, "get", absent, nil, 0) +
      requestLine(4, "get", action, nil, 0) +
      requestLine(5, "close", nil, nil, 0)
    var stream bytes.Buffer
    if err := serve(strings.NewReader(input), &stream, store); err != nil {
      t.Fatal(err)
    }
    decoder := json.NewDecoder(&stream)
    for id := range 6 {
      var answer response
      if err := decoder.Decode(&answer); err != nil || answer.ID != int64(id) ||
        (answer.Err != "") != (id == 1 || id == 2) || answer.Miss != (id == 3) {
        t.Fatalf("response %d: %+v %v", id, answer, err)
      }
    }
    raw, err := os.ReadFile(filepath.Join(store.path, "receipts", store.receiptName))
    if err != nil {
      t.Fatal(err)
    }
    var usage usageReceipt
    if err := json.Unmarshal(raw, &usage); err != nil {
      t.Fatal(err)
    }
    if usage.Gets != 2 || usage.BaseHits != 0 || usage.OverlayHits != 1 || usage.Misses != 1 ||
      len(usage.MissActionIDs) != 1 || usage.MissActionIDs[0] != fmt.Sprintf("%x", absent) ||
      len(usage.OverlayActionIDs) != 1 || usage.OverlayActionIDs[0] != fmt.Sprintf("%x", action) {
      t.Fatalf("failed reads changed the hit and miss totals: %+v", usage)
    }
  })

  for _, frame := range []struct {
    name    string
    payload string
    claimed string
  }{
    {"missing quote", "\"YXJj", "arc"},
    {"bad terminator", "\"YXJj\"x", "arc"},
    {"extra decoded bytes", "\"YXJj\"\n", "a"},
    {"bad padding", "\"YR==\"\n", "a"},
  } {
    t.Run(frame.name, func(t *testing.T) {
      root := t.TempDir()
      writer, err := openArtifactStore(root, nil)
      if err != nil {
        t.Fatal(err)
      }
      digest := sha256.Sum256([]byte(frame.claimed))
      input := requestLine(1, "put", action, emptyID[:], 0) +
        requestLine(2, "put", action, digest[:], int64(len(frame.claimed))) +
        frame.payload + requestLine(3, "close", nil, nil, 0)
      err = serve(strings.NewReader(input), io.Discard, writer)
      if closeErr := writer.close(); closeErr != nil {
        t.Fatal(closeErr)
      }
      if err == nil {
        t.Error("accepted a broken put frame")
      }
      reader, err := openArtifactStore(root, nil)
      if err != nil {
        t.Fatal(err)
      }
      defer reader.close()
      value, _, hit, err := reader.get(fmt.Sprintf("%x", action))
      if err != nil || !hit || value.OutputID != fmt.Sprintf("%x", emptyID) {
        t.Fatalf("invalid frame displaced the existing action: %+v hit=%v err=%v", value, hit, err)
      }
    })
  }

  root := t.TempDir()
  settled := func(t *testing.T) {
    t.Helper()
    reader, err := openArtifactStore(root, nil)
    if err != nil {
      t.Fatal(err)
    }
    defer reader.close()
    if _, _, found, err := reader.get(fmt.Sprintf("%x", missing)); err != nil || found {
      t.Fatalf("an unfinished put became a hit: %v %v", found, err)
    }
    value, _, found, err := reader.get(fmt.Sprintf("%x", action))
    if err != nil || !found || value.OutputID != fmt.Sprintf("%x", emptyID) {
      t.Fatalf("a failure damaged the earlier hit: %+v %v %v", value, found, err)
    }
  }
  fail := func(t *testing.T, source io.Reader, destination io.Writer) error {
    t.Helper()
    caseStore, err := openArtifactStore(root, nil)
    if err != nil {
      t.Fatal(err)
    }
    defer caseStore.close()
    err = serve(source, destination, caseStore)
    if err == nil {
      t.Fatal("a broken exchange was accepted")
    }
    settled(t)
    return err
  }
  if err := fail(t, strings.NewReader(requestLine(1, "put", action, emptyID[:], 0)), io.Discard); !errors.Is(err, io.EOF) {
    t.Fatalf("a client that leaves without closing returned %v", err)
  }
  for name, broken := range map[string]struct{ request, refusal string }{
    "json":       {"{not json}\n", "decoding Go cache request"},
    "member":     {`{"ID":1,"Command":"close","Future":true}` + "\n", "unknown field"},
    "oversized":  {requestLine(1, "put", missing, outputID[:], 512<<20+1), "identity or body size"},
    "negative":   {requestLine(1, "put", missing, outputID[:], -1), "identity or body size"},
    "identity":   {requestLine(1, "put", missing, outputID[:31], 3), "identity or body size"},
    "separator":  {strings.TrimSuffix(requestLine(1, "put", missing, outputID[:], 3), "\n") + "\"YXJj\"\n", "request separator"},
    "unquoted":   {requestLine(1, "put", missing, outputID[:], 3) + "YXJj\"\n", "missing Go cache body framing"},
    "unended":    {requestLine(1, "put", missing, outputID[:], 3) + "\"YXJjZ\n", "truncated Go cache body framing"},
    "terminator": {requestLine(1, "put", missing, outputID[:], 3) + "\"YXJj\"x", "body terminator"},
    "base64":     {requestLine(1, "put", missing, outputID[:], 3) + "\"!!!\"\n", ""},
    "truncated":  {requestLine(1, "put", missing, outputID[:], 3) + "\"YQ==", ""},
  } {
    t.Run(name, func(t *testing.T) {
      if err := fail(t, strings.NewReader(broken.request), io.Discard); !strings.Contains(err.Error(), broken.refusal) {
        t.Fatalf("refused for another reason: %v", err)
      }
    })
  }
  t.Run("another body", func(t *testing.T) {
    // The frame is whole, so the exchange goes on; only this put is refused.
    var output bytes.Buffer
    fail(t, strings.NewReader(requestLine(1, "put", missing, outputID[:], 3)+"\"YXJj\"\n"+requestLine(2, "get", missing[:31], nil, 0)), &output)
    lines := strings.Split(strings.TrimSpace(output.String()), "\n")
    if len(lines) != 3 {
      t.Fatalf("expected startup and two responses, got %q", lines)
    }
    for index, reason := range []string{"differs from its OutputID", "invalid full Go ActionID"} {
      var answer response
      if err := json.Unmarshal([]byte(lines[index+1]), &answer); err != nil || answer.ID != int64(index+1) || !strings.Contains(answer.Err, reason) || answer.DiskPath != "" || answer.Miss {
        t.Errorf("a refused request was answered %s", lines[index+1])
      }
    }
  })
  t.Run("killed", func(t *testing.T) {
    // The state while the body arrives is what a killed helper leaves.
    observed := false
    arriving := readFunc(func([]byte) (int, error) {
      staged, err := os.ReadDir(filepath.Join(root, "overlay", "staging"))
      if err != nil || len(staged) != 1 {
        t.Fatalf("the arriving body is not staged: %v %v", staged, err)
      }
      settled(t)
      observed = true
      return 0, io.EOF
    })
    fail(t, io.MultiReader(strings.NewReader(requestLine(1, "put", missing, outputID[:], int64(len(body)))+"\"YXJj"), arriving), io.Discard)
    if !observed {
      t.Fatal("the unfinished put was not observed")
    }
  })
  t.Run("response", func(t *testing.T) {
    broken := errors.New("client response pipe closed")
    answers := 0
    destination := writeFunc(func(value []byte) (int, error) {
      if answers++; answers == 2 {
        return 0, broken
      }
      return len(value), nil
    })
    if err := fail(t, strings.NewReader(requestLine(2, "get", action, nil, 0)), destination); !errors.Is(err, broken) {
      t.Fatalf("a broken response returned %v", err)
    }
  })
  for name, last := range map[string]int{"startup": 1, "closing": 2} {
    t.Run(name, func(t *testing.T) {
      broken, answers := errors.New("client response pipe closed"), 0
      destination := writeFunc(func(value []byte) (int, error) {
        if answers++; answers == last {
          return 0, broken
        }
        return len(value), nil
      })
      if err := fail(t, strings.NewReader(requestLine(1, "close", nil, nil, 0)), destination); !errors.Is(err, broken) || answers != last {
        t.Fatalf("a broken response returned %v after %d answers", err, answers)
      }
    })
  }
  t.Run("receipt", func(t *testing.T) {
    // A build never fails for its diagnostics.
    caseStore, err := openArtifactStore(root, nil)
    if err != nil {
      t.Fatal(err)
    }
    defer caseStore.close()
    caseStore.receiptName, caseStore.maxEntries = strings.Repeat("c", 32), 0
    closing := func() {
      t.Helper()
      var output bytes.Buffer
      if err := serve(strings.NewReader(requestLine(1, "close", nil, nil, 0)), &output, caseStore); err != nil || !strings.Contains(output.String(), `{"ID":1}`) {
        t.Fatalf("a close was answered %q: %v", output.String(), err)
      }
    }
    closing()
    written := filepath.Join(caseStore.path, "receipts", caseStore.receiptName)
    var usage usageReceipt
    if raw, err := os.ReadFile(written); err != nil || json.Unmarshal(raw, &usage) != nil || usage.Storage != nil {
      t.Fatalf("a receipt without storage totals: %s %v", raw, err)
    }
    if err := os.RemoveAll(filepath.Dir(written)); err != nil {
      t.Fatal(err)
    }
    closing()
    if _, err := os.Stat(written); !os.IsNotExist(err) {
      t.Fatalf("a receipt was written without its folder: %v", err)
    }
  })
}

type readFunc func([]byte) (int, error)

func (read readFunc) Read(buffer []byte) (int, error) { return read(buffer) }

type writeFunc func([]byte) (int, error)

func (write writeFunc) Write(value []byte) (int, error) { return write(value) }
