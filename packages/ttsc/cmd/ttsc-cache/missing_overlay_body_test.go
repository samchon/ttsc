package main

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "io"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestMissingOverlayBody verifies recovery of an identical admitted output.
//
//  1. Publish an action, close the store and remove only its overlay body.
//  2. Supply an identical base body and check its path, digest count and usage.
//  3. Withdraw admission, damage the marker and vary the bound action record.
//  4. Restore the overlay with damaged bytes, then with the original bytes.
//
// @evidence contracts/testing.md#behavioral-verification The store reads real action and admission records. The protocol writes a usage receipt for the second hit.
// @evidence contracts/testing.md#independent-expectations The SHA-256 and length of four literal bytes identify the original output in both stores.
// @evidence contracts/testing.md#distinguishing-cases A missing body permits exact reuse. A conflicting record, withdrawn marker or damaged file cannot authorize the same hit.
// @evidence contracts/testing.md#execution-ownership Temporary files and a counting verifier exercise direct lookups and the in-process protocol without a compiler.
func TestMissingOverlayBody(t *testing.T) {
  root := t.TempDir()
  pack := packageartifacts.Pack{Name: "base", SHA256: strings.Repeat("a", 64), FileCount: 1}
  key := sha256.Sum256([]byte("action"))
  sum := sha256.Sum256([]byte("good"))
  action := packageartifacts.Action{Pack: pack.Name, ActionID: hex.EncodeToString(key[:]), OutputID: hex.EncodeToString(sum[:]), BodyLength: 4}
  writer, err := openArtifactStore(root, nil)
  if err != nil {
    t.Fatal(err)
  }
  overlay, putErr := writer.put(action.ActionID, action.OutputID, 4, strings.NewReader("good"))
  if err := writer.close(); err != nil || putErr != nil {
    t.Fatalf("publish overlay: put=%v close=%v", putErr, err)
  }
  if err := os.Remove(overlay); err != nil {
    t.Fatal(err)
  }
  store, err := openArtifactStore(root, &packageartifacts.Manifest{
    Packs: []packageartifacts.Pack{pack}, Actions: []packageartifacts.Action{action},
  })
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  folder := filepath.Join(store.path, "base", "packs", pack.Name+"-"+pack.SHA256)
  if err := os.MkdirAll(filepath.Join(folder, "bodies"), 0700); err != nil {
    t.Fatal(err)
  }
  base := filepath.Join(folder, "bodies", action.OutputID)
  marker := filepath.Join(folder, ".complete")
  write := func(path, data string) {
    t.Helper()
    if err := os.WriteFile(path, []byte(data), 0600); err != nil {
      t.Fatal(err)
    }
  }
  write(base, "good")
  write(marker, pack.SHA256+"\n")
  checks := 0
  store.verifyBody = func(reader io.Reader, value mapping) error {
    checks++
    return verifyBody(reader, value)
  }
  expected := mapping{OutputID: action.OutputID, Size: 4}
  if value, path, hit, err := store.get(action.ActionID); err != nil || !hit || path != base || value != expected {
    t.Fatalf("missed the identical admitted base output: value=%v path=%q hit=%v err=%v", value, path, hit, err)
  }
  store.receiptName = strings.Repeat("c", 32)
  var input bytes.Buffer
  encoder := json.NewEncoder(&input)
  if err := encoder.Encode(request{ID: 1, Command: "get", ActionID: key[:]}); err != nil {
    t.Fatal(err)
  }
  if err := encoder.Encode(request{ID: 2, Command: "close"}); err != nil {
    t.Fatal(err)
  }
  if err := serve(&input, io.Discard, store); err != nil {
    t.Fatal(err)
  }
  raw, err := store.root.ReadFile("receipts/" + store.receiptName)
  if err != nil {
    t.Fatal(err)
  }
  var usage usageReceipt
  if err := json.Unmarshal(raw, &usage); err != nil {
    t.Fatal(err)
  }
  if checks != 1 || usage.BaseHits != 1 || usage.OverlayHits != 0 || usage.Misses != 0 ||
    len(usage.BaseActionIDs) != 1 || usage.BaseActionIDs[0] != action.ActionID {
    t.Fatalf("repeated lookup: checks=%d usage=%+v", checks, usage)
  }
  refuse := func(reason string, invalid bool) {
    t.Helper()
    if _, path, hit, err := store.get(action.ActionID); hit || path != "" || (err != nil) != invalid {
      t.Fatalf("%s: path=%q hit=%v err=%v", reason, path, hit, err)
    }
  }
  if err := os.Remove(marker); err != nil {
    t.Fatal(err)
  }
  refuse("withdrawn marker", false)
  write(marker, strings.Repeat("b", 64)+"\n")
  refuse("damaged marker", true)
  write(marker, pack.SHA256+"\n")
  write(filepath.Join(store.path, "overlay", "actions", action.ActionID), "{")
  refuse("damaged mapping", true)
  for _, value := range []mapping{{OutputID: strings.Repeat("b", 64), Size: 4}, {OutputID: action.OutputID, Size: 3}} {
    if err := store.publishMapping(action.ActionID, value); err != nil {
      t.Fatal(err)
    }
    refuse("different mapping", false)
  }
  if err := store.publishMapping(action.ActionID, expected); err != nil {
    t.Fatal(err)
  }
  write(overlay, "edit")
  refuse("damaged overlay", true)
  write(overlay, "good")
  if value, path, hit, err := store.get(action.ActionID); err != nil || !hit || path != overlay || value != expected || checks != 3 {
    t.Fatalf("restored overlay: value=%v path=%q hit=%v checks=%d err=%v", value, path, hit, checks, err)
  }
}
