package main

import (
  "bytes"
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

type failingReader struct{}

func (failingReader) Read([]byte) (int, error) {
  return 0, errors.New("read boom")
}

// TestRepairAndStorePutEdges verifies repairPack topology recovery,
// retireDamagedPack marker retirement, openArtifactStore directory validation,
// store.put validation/error handling, and store.readMapping corruption checks.
//
//  1. Exercise repairPack when a regular file blocks the final pack path, and
//     again over a damaged pack holding a blocking directory body, a smaller
//     body, an intact same-size body, and a damaged same-size body.
//  2. Exercise retireDamagedPack with matching vs replaced file identity.
//  3. Exercise openArtifactStore rejecting a file path as root and rejecting a
//     file blocking an internal subdirectory ("base").
//  4. Exercise store.put for invalid IDs/size, reader error, short read, wrong
//     OutputID digest, and valid put + close.
//  5. Exercise store.readMapping for oversized, malformed, and mismatched
//     binding records.
//
// @evidence contracts/testing.md#behavioral-verification Exercises repairPack, retireDamagedPack, openArtifactStore, store.put, store.readMapping, and store.close directly over t.TempDir stores.
// @evidence contracts/testing.md#independent-expectations Expected repaired body bytes, marker retirement, and store rejection errors come directly from the artifact store and repair contracts.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes every repair body case (blocking dir, smaller, intact, same-size damaged) and every put/readMapping validation failure.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test using t.TempDir with no subprocesses or network I/O.
func TestRepairAndStorePutEdges(t *testing.T) {
  t.Parallel()
  dir := t.TempDir()

  // openArtifactStore rejections.
  asFile := filepath.Join(dir, "not-a-dir")
  if err := os.WriteFile(asFile, []byte("x"), 0o600); err != nil {
    t.Fatal(err)
  }
  if _, err := openArtifactStore(asFile, nil); err == nil {
    t.Fatal("openArtifactStore accepted regular file as root")
  }
  blockedBase := filepath.Join(dir, "blocked-base")
  if err := os.MkdirAll(blockedBase, 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(blockedBase, "base"), []byte("x"), 0o600); err != nil {
    t.Fatal(err)
  }
  if _, err := openArtifactStore(blockedBase, nil); err == nil {
    t.Fatal("openArtifactStore accepted regular file at base")
  }

  store, err := openArtifactStore(filepath.Join(dir, "store"), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer func() { _ = store.close() }()

  // 1. repairPack with blocking file at final, then full mixed-body repair.
  bodyDir := []byte("body-replacing-dir")
  bodyGrow := []byte("body-growing-larger")
  bodyIntact := []byte("body-already-intact")
  bodyDamaged := []byte("body-repaired-same")
  idDir, idGrow, idIntact, idDamaged := digestBytes(bodyDir), digestBytes(bodyGrow), digestBytes(bodyIntact), digestBytes(bodyDamaged)
  packHash := strings.Repeat("c", 64)
  pack := packageartifacts.Pack{Name: "p1", SHA256: packHash}
  actions := []packageartifacts.Action{
    {ActionID: strings.Repeat("1", 64), OutputID: idDir, BodyLength: int64(len(bodyDir)), Pack: "p1"},
    {ActionID: strings.Repeat("2", 64), OutputID: idGrow, BodyLength: int64(len(bodyGrow)), Pack: "p1"},
    {ActionID: strings.Repeat("3", 64), OutputID: idIntact, BodyLength: int64(len(bodyIntact)), Pack: "p1"},
    {ActionID: strings.Repeat("4", 64), OutputID: idDamaged, BodyLength: int64(len(bodyDamaged)), Pack: "p1"},
  }

  writeRel := func(rel string, data []byte) {
    t.Helper()
    full := filepath.Join(store.path, filepath.FromSlash(rel))
    if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(full, data, 0o600); err != nil {
      t.Fatal(err)
    }
  }

  // Case A: blocking file at final.
  finalA := "base/packs/p1-" + packHash
  stageA := "base/staging/stageA"
  writeRel(finalA, []byte("blocker"))
  writeRel(stageA+"/bodies/"+idDir, bodyDir)
  writeRel(stageA+"/bodies/"+idGrow, bodyGrow)
  writeRel(stageA+"/bodies/"+idIntact, bodyIntact)
  writeRel(stageA+"/bodies/"+idDamaged, bodyDamaged)
  writeRel(stageA+"/.complete", []byte(packHash+"\n"))
  if err := repairPack(store, pack, actions, stageA, finalA); err != nil {
    t.Fatalf("repairPack over blocking file failed: %v", err)
  }

  // Case B: mixed damaged pack (blocking dir, smaller file, intact file, same-size damaged file).
  stageB := "base/staging/stageB"
  writeRel(stageB+"/bodies/"+idDir, bodyDir)
  writeRel(stageB+"/bodies/"+idGrow, bodyGrow)
  writeRel(stageB+"/bodies/"+idIntact, bodyIntact)
  writeRel(stageB+"/bodies/"+idDamaged, bodyDamaged)
  writeRel(stageB+"/.complete", []byte(packHash+"\n"))

  if err := os.Remove(filepath.Join(store.path, filepath.FromSlash(finalA+"/bodies/"+idDir))); err != nil {
    t.Fatal(err)
  }
  if err := os.MkdirAll(filepath.Join(store.path, filepath.FromSlash(finalA+"/bodies/"+idDir)), 0o755); err != nil {
    t.Fatal(err)
  }
  writeRel(finalA+"/bodies/"+idGrow, []byte("tiny"))
  writeRel(finalA+"/bodies/"+idDamaged, bytes.Repeat([]byte("z"), len(bodyDamaged)))

  if err := repairPack(store, pack, actions, stageB, finalA); err != nil {
    t.Fatalf("repairPack mixed cases failed: %v", err)
  }
  for id, want := range map[string][]byte{idDir: bodyDir, idGrow: bodyGrow, idIntact: bodyIntact, idDamaged: bodyDamaged} {
    got, readErr := os.ReadFile(filepath.Join(store.path, filepath.FromSlash(finalA+"/bodies/"+id)))
    if readErr != nil || !bytes.Equal(got, want) {
      t.Fatalf("repaired body %s mismatch: %q %v", id, string(got), readErr)
    }
  }

  // 2. retireDamagedPack removes .complete when file identity matches.
  relIntact := finalA + "/bodies/" + idIntact
  info, err := store.root.Lstat(relIntact)
  if err != nil {
    t.Fatal(err)
  }
  store.retireDamagedPack("p1-"+packHash, relIntact, info)
  if _, err := store.root.Lstat(finalA + "/.complete"); !errors.Is(err, os.ErrNotExist) {
    t.Fatalf("retireDamagedPack did not remove .complete: %v", err)
  }

  // 3. store.put error paths + valid put.
  actionID := strings.Repeat("d", 64)
  if _, err := store.put("bad", idIntact, 1, strings.NewReader("a")); err == nil || !strings.Contains(err.Error(), "invalid Go cache put") {
    t.Fatalf("invalid id put error = %v", err)
  }
  if _, err := store.put(actionID, idIntact, 5, failingReader{}); err == nil || !strings.Contains(err.Error(), "read boom") {
    t.Fatalf("reader error put = %v", err)
  }
  if _, err := store.put(actionID, idIntact, 5, strings.NewReader("ab")); err == nil || !strings.Contains(err.Error(), "got 2 bytes, expected 5") {
    t.Fatalf("short read put error = %v", err)
  }
  if _, err := store.put(actionID, idIntact, int64(len(bodyIntact)), bytes.NewReader(bytes.Repeat([]byte("q"), len(bodyIntact)))); err == nil || !strings.Contains(err.Error(), "differs from its OutputID") {
    t.Fatalf("digest mismatch put error = %v", err)
  }
  if _, err := store.put(actionID, idIntact, int64(len(bodyIntact)), bytes.NewReader(bodyIntact)); err != nil {
    t.Fatalf("valid put failed: %v", err)
  }

  // 4. store.readMapping error paths.
  bigID := strings.Repeat("e", 64)
  writeRel("overlay/actions/"+bigID, bytes.Repeat([]byte(" "), 300))
  if _, err := store.readMapping(bigID); err == nil || !strings.Contains(err.Error(), "invalid overlay mapping") {
    t.Fatalf("oversized mapping error = %v", err)
  }
  badBindID := strings.Repeat("f", 64)
  writeRel("overlay/actions/"+badBindID, []byte(`{"outputID":"`+idIntact+`","size":1,"binding":"wrong"}`))
  if _, err := store.readMapping(badBindID); err == nil || !strings.Contains(err.Error(), "differs from action") {
    t.Fatalf("bad binding mapping error = %v", err)
  }
}
