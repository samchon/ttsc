package main

import (
  "errors"
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestArtifactMarkerReplacement verifies that a peer can finish repair
// between the marker's directory lookup and its open without failing a build.
//
//  1. Observe the marker and withdraw it before opening it.
//  2. Publish identical bytes under the same timestamp and require a miss
//     followed by a hit on the new publication.
//  3. Repeat with damaged bytes and, where supported, a link to a valid marker.
//
// @evidence contracts/testing.md#behavioral-verification The rooted marker reader takes the actual entry observed before a rename. A full lookup then opens the published body.
// @evidence contracts/testing.md#independent-expectations Only a lookup begun under the new publication may hit it. A legitimate publication must let Go continue on a miss.
// @evidence contracts/testing.md#distinguishing-cases A different file with the same content and date isolates identity. Damaged bytes and a redirected name must remain errors.
// @evidence contracts/testing.md#execution-ownership This Go unit orders the two observations around local file changes without concurrent tasks or elapsed-time assumptions.
func TestArtifactMarkerReplacement(t *testing.T) {
  pack := pendingPublicationPack()
  body := []byte("body")
  action := packageartifacts.Action{
    Pack: pack.Name, ActionID: digestBytes([]byte("action")), OutputID: digestBytes(body), BodyLength: int64(len(body)),
  }
  store, err := openArtifactStore(t.TempDir(), &packageartifacts.Manifest{
    Packs: []packageartifacts.Pack{pack}, Actions: []packageartifacts.Action{action},
  })
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  publishPeerPack(t, store, pack, body)
  owner := "base/packs/" + pack.Name + "-" + pack.SHA256
  name := owner + "/.complete"
  marker := filepath.Join(store.path, name)
  before, err := store.root.Lstat(name)
  if err != nil {
    t.Fatal(err)
  }
  if err := os.Rename(marker, marker+".old"); err != nil {
    t.Fatal(err)
  }
  check := func(reason string, miss bool) {
    t.Helper()
    opened, err := store.openPackMarker(name, pack, before)
    if opened != nil || err == nil || errors.Is(err, os.ErrNotExist) != miss {
      if miss {
        t.Errorf("%s marker was not a miss: opened=%v err=%v", reason, opened, err)
      } else {
        t.Errorf("%s marker was not refused: opened=%v err=%v", reason, opened, err)
      }
    }
  }
  check("withdrawn", true)
  if err := os.WriteFile(marker, []byte(pack.SHA256+"\n"), 0600); err != nil {
    t.Fatal(err)
  }
  if err := os.Chtimes(marker, before.ModTime(), before.ModTime()); err != nil {
    t.Fatal(err)
  }
  check("republished", true)
  if value, _, hit, err := store.get(action.ActionID); !hit || err != nil || value.OutputID != action.OutputID {
    t.Fatalf("next lookup: value=%v hit=%v err=%v", value, hit, err)
  }
  if err := os.Rename(marker, marker+".new"); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(marker, []byte(digestBytes([]byte("other"))+"\n"), 0600); err != nil {
    t.Fatal(err)
  }
  check("damaged", false)
  if err := os.Remove(marker); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(".complete.new", marker); err == nil {
    check("linked", false)
  }
}
