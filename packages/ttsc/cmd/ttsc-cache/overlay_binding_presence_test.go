package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestOverlayBindingPresence verifies that a damaged binding cannot select
// a base pack through the compatibility path for older overlays (#3342).
//
//  1. Admit the same output in a pack and in the overlay.
//  2. Compare damaged bindings with the original two-field record.
//  3. Replace that record with a put and check lookup and sealing again.
//
// @evidence contracts/testing.md#behavioral-verification The lookup and publisher read the same edited index through the store.
// @evidence contracts/testing.md#independent-expectations The old writer stored only outputID and size. The two independently named body files identify which layer served a hit.
// @evidence contracts/testing.md#distinguishing-cases A matching pack exposes an accidental fallback for empty, null or misspelled bindings. Only the old record can use it. A subsequent put restores publication.
// @evidence contracts/testing.md#execution-ownership This Go unit authors an admitted pack on disk and invokes the readers without a network request or process.
func TestOverlayBindingPresence(t *testing.T) {
  pack := packageartifacts.Pack{Name: "base", SHA256: strings.Repeat("a", 64), FileCount: 1}
  action := packageartifacts.Action{
    Pack: pack.Name, ActionID: strings.Repeat("b", 64),
    OutputID: digestBytes([]byte("body")), BodyLength: 4,
  }
  store, err := openArtifactStore(t.TempDir(), &packageartifacts.Manifest{
    Packs: []packageartifacts.Pack{pack}, Actions: []packageartifacts.Action{action},
  })
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  folder := filepath.Join(store.path, "base", "packs", pack.Name+"-"+pack.SHA256)
  base := filepath.Join(folder, "bodies", action.OutputID)
  if err := os.MkdirAll(filepath.Dir(base), 0700); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(base, []byte("body"), 0600); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(folder, ".complete"), []byte(pack.SHA256+"\n"), 0600); err != nil {
    t.Fatal(err)
  }
  publish := func() {
    t.Helper()
    overlay, err := store.put(action.ActionID, action.OutputID, 4, strings.NewReader("body"))
    if err != nil {
      t.Fatal(err)
    }
    value, path, hit, err := store.get(action.ActionID)
    records, sealErr := readRecordedMappings(store)
    if err != nil || !hit || path != overlay || path == base || sealErr != nil || records[action.ActionID] != value {
      t.Fatalf("bound overlay: path=%q hit=%v err=%v seal=%v", path, hit, err, sealErr)
    }
  }
  publish()
  write := func(suffix string) {
    t.Helper()
    record := `{"outputID":"` + action.OutputID + `","size":4` + suffix + `}`
    if err := store.root.WriteFile("overlay/actions/"+action.ActionID, []byte(record), 0600); err != nil {
      t.Fatal(err)
    }
  }
  for _, suffix := range []string{`,"binding":""`, `,"binding":null`, `,"bindin":""`} {
    write(suffix)
    _, path, hit, err := store.get(action.ActionID)
    _, sealErr := readRecordedMappings(store)
    if err == nil || hit || path != "" || sealErr == nil {
      t.Errorf("damaged binding received legacy fallback: %s path=%q hit=%v err=%v seal=%v", suffix, path, hit, err, sealErr)
    }
  }
  write("")
  _, path, hit, err := store.get(action.ActionID)
  _, sealErr := readRecordedMappings(store)
  if err != nil || !hit || path != base || sealErr == nil {
    t.Fatalf("legacy overlay: path=%q hit=%v err=%v seal=%v", path, hit, err, sealErr)
  }
  publish()
}
