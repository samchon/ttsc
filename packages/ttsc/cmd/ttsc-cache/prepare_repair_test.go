package main

import (
  "archive/zip"
  "bytes"
  "context"
  "net/http"
  "net/http/httptest"
  "os"
  "path/filepath"
  "strings"
  "sync/atomic"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// packFixture is one served pack named "base" with one action per body.
type packFixture struct {
  manifest packageartifacts.Manifest
  actions  []string
  outputs  []string
  bodies   []string
  requests *atomic.Int64
}

func newPackFixture(t *testing.T, bodies ...string) packFixture {
  t.Helper()
  fixture := packFixture{bodies: bodies, requests: &atomic.Int64{}}
  var archive bytes.Buffer
  writer := zip.NewWriter(&archive)
  var decoded int64
  for index, body := range bodies {
    action, output := strings.Repeat("abcdef"[index:index+1], 64), digestBytes([]byte(body))
    entry, err := writer.Create("bodies/" + output)
    if err != nil {
      t.Fatal(err)
    }
    if _, err := entry.Write([]byte(body)); err != nil {
      t.Fatal(err)
    }
    decoded += int64(len(body))
    fixture.actions = append(fixture.actions, action)
    fixture.outputs = append(fixture.outputs, output)
    fixture.manifest.Actions = append(fixture.manifest.Actions, packageartifacts.Action{
      ActionID: action, OutputID: output, BodySHA256: output,
      BodyLength: int64(len(body)), Pack: "base", Kind: "archive",
    })
  }
  if err := writer.Close(); err != nil {
    t.Fatal(err)
  }
  server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
    fixture.requests.Add(1)
    _, _ = w.Write(archive.Bytes())
  }))
  t.Cleanup(server.Close)
  fixture.manifest.Packs = []packageartifacts.Pack{{
    Name: "base", URL: server.URL, SHA256: digestBytes(archive.Bytes()),
    Length: int64(archive.Len()), DecodedBytes: decoded, FileCount: len(bodies),
  }}
  return fixture
}

func (fixture packFixture) open(t *testing.T, root string) *artifactStore {
  t.Helper()
  store, err := openArtifactStore(root, &fixture.manifest)
  if err != nil {
    t.Fatal(err)
  }
  t.Cleanup(func() { store.close() })
  return store
}

// TestPrepareRepairsDamagedPack verifies that one preparation repairs an
// admitted pack that was damaged later.
//
//  1. Admit a pack of two bodies, and let a reader pin the second one.
//  2. Damage the marker, the first body or a folder.
//  3. Prepare again: one download, both bodies served, and the pinned body is
//     still the same file.
//  4. Prepare a third time, and require no request.
//
// @evidence contracts/testing.md#behavioral-verification Runs the production preparation over a loopback server and reads the bodies back through the production lookup.
// @evidence contracts/testing.md#independent-expectations Literal bodies are the expected bytes, and the server's own count is the expected number of transfers.
// @evidence contracts/testing.md#distinguishing-cases Each part of an admitted pack is missing, short, wrong or of another kind on its own; the untouched body tells a repair from a replacement.
// @evidence contracts/testing.md#execution-ownership The test owns temporary stores and one loopback server, and starts no process.
func TestPrepareRepairsDamagedPack(t *testing.T) {
  ctx := context.Background()
  write := func(t *testing.T, location, content string) {
    t.Helper()
    if err := os.WriteFile(location, []byte(content), 0600); err != nil {
      t.Fatal(err)
    }
  }
  remove := func(t *testing.T, location string) {
    t.Helper()
    if err := os.RemoveAll(location); err != nil {
      t.Fatal(err)
    }
  }
  folder := func(t *testing.T, location string) {
    t.Helper()
    remove(t, location)
    if err := os.MkdirAll(filepath.Join(location, "child"), 0700); err != nil {
      t.Fatal(err)
    }
  }
  for _, row := range []struct {
    name   string
    damage func(t *testing.T, pack, body string)
    // emptied rows remove the second body too, so nothing can be pinned.
    emptied bool
  }{
    {name: "marker gone", damage: func(t *testing.T, pack, _ string) { remove(t, filepath.Join(pack, ".complete")) }},
    {name: "marker of another pack", damage: func(t *testing.T, pack, _ string) {
      write(t, filepath.Join(pack, ".complete"), strings.Repeat("0", 64)+"\n")
    }},
    {name: "marker is a folder", damage: func(t *testing.T, pack, _ string) { folder(t, filepath.Join(pack, ".complete")) }},
    {name: "body gone", damage: func(t *testing.T, _, body string) { remove(t, body) }},
    {name: "body short", damage: func(t *testing.T, _, body string) { write(t, body, "firs") }},
    {name: "body is a folder", damage: func(t *testing.T, _, body string) { folder(t, body) }},
    {name: "bodies gone", emptied: true, damage: func(t *testing.T, _, body string) { remove(t, filepath.Dir(body)) }},
    {name: "bodies is a file", emptied: true, damage: func(t *testing.T, _, body string) {
      remove(t, filepath.Dir(body))
      write(t, filepath.Dir(body), "file")
    }},
    {name: "pack is a file", emptied: true, damage: func(t *testing.T, pack, _ string) {
      remove(t, pack)
      write(t, pack, "file")
    }},
  } {
    t.Run(row.name, func(t *testing.T) {
      fixture := newPackFixture(t, "first archive", "second archive")
      root := t.TempDir()
      store := fixture.open(t, root)
      if _, err := preparePacks(ctx, store, fixture.manifest, []string{"base"}); err != nil {
        t.Fatal(err)
      }
      pack := filepath.Join(store.path, "base", "packs", "base-"+fixture.manifest.Packs[0].SHA256)
      kept := filepath.Join(pack, "bodies", fixture.outputs[1])
      var before os.FileInfo
      if !row.emptied {
        if _, _, found, err := store.get(fixture.actions[1]); err != nil || !found {
          t.Fatalf("the body to keep was not pinned: %v %v", found, err)
        }
        var err error
        if before, err = os.Stat(kept); err != nil {
          t.Fatal(err)
        }
      }
      row.damage(t, pack, filepath.Join(pack, "bodies", fixture.outputs[0]))

      repairing := fixture.open(t, root)
      receipt, err := preparePacks(ctx, repairing, fixture.manifest, []string{"base"})
      if err != nil || receipt.DownloadedPacks != 1 || receipt.Storage.StagingBytes != 0 {
        t.Fatalf("the pack was not repaired: %+v %v", receipt, err)
      }
      for index, action := range fixture.actions {
        _, location, found, err := repairing.get(action)
        if err != nil || !found {
          t.Fatalf("body %d is no hit after the repair: %v %v", index, found, err)
        }
        if raw, err := os.ReadFile(location); err != nil || string(raw) != fixture.bodies[index] {
          t.Fatalf("body %d is %q after the repair: %v", index, raw, err)
        }
      }
      if !row.emptied {
        if after, err := os.Stat(kept); err != nil || !os.SameFile(before, after) {
          t.Fatalf("the repair replaced an intact body: %v", err)
        }
      }
      again, err := preparePacks(ctx, repairing, fixture.manifest, []string{"base"})
      if err != nil || again.Requests != 0 || fixture.requests.Load() != 2 {
        t.Fatalf("a repaired pack was downloaded again: %+v %v requests=%d", again, err, fixture.requests.Load())
      }
    })
  }
}
