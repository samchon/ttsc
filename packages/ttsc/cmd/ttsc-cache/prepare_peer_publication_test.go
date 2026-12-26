package main

import (
  "context"
  "os"
  "path/filepath"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestPrepareSelectedPackWaitsForPublication verifies that a waiter accepts
// a peer's complete pack even while the peer still holds its guard.
//
//  1. Hold the guard without publishing a pack.
//  2. Supply the body and marker on the first request to look again.
//  3. Require exactly one retry and no transfer.
//
// @evidence contracts/testing.md#behavioral-verification The real lock and preparation loop consult a temporary store before and after publication.
// @evidence contracts/testing.md#independent-expectations The peer publishes one file with the declared bytes. No pack exists at the first observation.
// @evidence contracts/testing.md#distinguishing-cases An early return misses the wake. Another wait after publication fails immediately. Windows also exercises a delete-pending guard.
// @evidence contracts/testing.md#execution-ownership A closed channel advances this store alone. The test owns its files and guard and uses no timer or server.
func TestPrepareSelectedPackWaitsForPublication(t *testing.T) {
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  pack := pendingPublicationPack()
  guard, err := holdPreparation(store, pack.Name+"-"+pack.SHA256)
  if err != nil {
    t.Fatal(err)
  }
  defer guard.Close()
  requirePeerPublication(t, store, pack)
}

func pendingPublicationPack() packageartifacts.Pack {
  return packageartifacts.Pack{Name: "pending", SHA256: digestBytes([]byte("pack")), FileCount: 1, DecodedBytes: 4}
}

// requirePeerPublication supplies the same one-step publication for either
// kind of busy guard. No wall clock bounds a failed admission in the test.
func requirePeerPublication(t *testing.T, store *artifactStore, pack packageartifacts.Pack) {
  t.Helper()
  body := []byte("body")
  output := digestBytes(body)
  actions := []packageartifacts.Action{{
    ActionID: digestBytes([]byte("action")), Pack: pack.Name, OutputID: output,
    BodySHA256: output, BodyLength: int64(len(body)), Kind: "archive",
  }}
  published := false
  store.lookAgain = func() <-chan time.Time {
    if published {
      t.Fatal("waited again after the peer published a complete pack")
    }
    published = true
    return publishPeerPack(t, store, pack, body)
  }
  var receipt preparationReceipt
  downloaded, err := prepareSelectedPack(context.Background(), store, pack, actions, &receipt)
  if err != nil || !published || downloaded || receipt.Requests != 0 {
    t.Fatalf("peer publication: published=%v downloaded=%v requests=%d error=%v", published, downloaded, receipt.Requests, err)
  }
}

func publishPeerPack(t *testing.T, store *artifactStore, pack packageartifacts.Pack, body []byte) <-chan time.Time {
  t.Helper()
  folder := filepath.Join(store.path, "base", "packs", pack.Name+"-"+pack.SHA256)
  if err := os.MkdirAll(filepath.Join(folder, "bodies"), 0700); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(folder, "bodies", digestBytes(body)), body, 0600); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(folder, ".complete"), []byte(pack.SHA256+"\n"), 0600); err != nil {
    t.Fatal(err)
  }
  ready := make(chan time.Time)
  close(ready)
  return ready
}
