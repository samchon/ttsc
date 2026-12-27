package main

import (
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestRetainedPackBytes verifies which bytes survive beside a repair (#3246).
//
//  1. Reference one output twice and leave its pack without a marker.
//  2. Add unrelated files next to the output, in another pack and in staging.
//  3. Count with and without a damaged marker and a directory blocking a body.
//
// @evidence contracts/testing.md#behavioral-verification The rooted storage walk performs both full and prospective accounting over real files.
// @evidence contracts/testing.md#independent-expectations The repair covers one output and one marker. Unrelated payloads total six bytes in base and four in staging.
// @evidence contracts/testing.md#distinguishing-cases Repeated references cannot discount a body twice, and a repair cannot discount a whole directory or another pack.
// @evidence contracts/testing.md#execution-ownership This unit owns one temporary store and calls neither a command nor a server.
func TestRetainedPackBytes(t *testing.T) {
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  pack := pendingPublicationPack()
  output := digestBytes([]byte("body"))
  actions := []packageartifacts.Action{
    {ActionID: digestBytes([]byte("a")), OutputID: output, Pack: pack.Name, BodyLength: 4},
    {ActionID: digestBytes([]byte("b")), OutputID: output, Pack: pack.Name, BodyLength: 4},
  }
  final := "base/packs/" + pack.Name + "-" + pack.SHA256
  body := final + "/bodies/" + output
  write := func(name, content string) {
    t.Helper()
    if err := store.root.WriteFile(name, []byte(content), 0600); err != nil {
      t.Fatal(err)
    }
  }
  check := func(total int64) {
    t.Helper()
    full, err := accountArtifactStore(store)
    if err != nil || full.BaseBytes != total {
      t.Fatalf("full accounting: %+v, %v", full, err)
    }
    kept, err := accountBeforePack(store, pack, actions)
    if err != nil || kept.BaseBytes != 6 || kept.StagingBytes != 4 || kept.BaseFiles != 3 {
      t.Fatalf("beside the incoming pack: %+v, %v", kept, err)
    }
  }
  if err := store.root.MkdirAll(final+"/bodies", 0700); err != nil {
    t.Fatal(err)
  }
  write(body, "body")
  write(body+"-other", "x")
  write(final+"/other", "xx")
  write(final+"-other", "xxx")
  write("base/staging/other", "xxxx")
  check(10)
  write(final+"/.complete", "bad")
  check(13)
  if err := store.root.Remove(body); err != nil {
    t.Fatal(err)
  }
  if err := store.root.Mkdir(body, 0700); err != nil {
    t.Fatal(err)
  }
  write(body+"/child", "child")
  check(14)
}
