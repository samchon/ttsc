package main

import (
  "context"
  "net/http"
  "net/http/httptest"
  "net/url"
  "os"
  "path/filepath"
  "strings"
  "sync/atomic"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestPreparePolicies verifies the limits a preparation enforces on its
// selection, its redirects, its storage and the counts of a pack.
//
//  1. Select no pack, nine packs, an unknown pack and one pack twice.
//  2. Follow each kind of redirect, through the client and as a value.
//  3. Take the storage totals to each limit and one byte past it.
//  4. Declare one body or one byte more than the pack holds.
//  5. Serve bytes that are longer than the declared pack or no ZIP, and declare
//     a body the pack does not hold.
//  6. Prepare without a staging folder of the overlay, and repair a pack whose
//     body belongs to two actions.
//
// @evidence contracts/testing.md#behavioral-verification Runs the production preparation against loopback servers that count what reaches them.
// @evidence contracts/testing.md#independent-expectations Eight packs, five requests, 8 GiB admitted and 5 GiB in preparation are written out as literals.
// @evidence contracts/testing.md#distinguishing-cases Each limit has a value on both sides, and each refused redirect differs from an accepted one in one property.
// @evidence contracts/testing.md#execution-ownership The test owns temporary stores and loopback servers, contacts no other host and starts no process.
func TestPreparePolicies(t *testing.T) {
  ctx := context.Background()
  fixture := newPackFixture(t, "first archive", "second archive")

  nine := strings.Split(strings.Repeat("base,", 9), ",")[:9]
  for name, row := range map[string]struct {
    names   []string
    refusal string
  }{
    "none":     {nil, "between one and eight"},
    "nine":     {nine, "between one and eight"},
    "eight":    {nine[:8], "unknown or repeated"},
    "unknown":  {[]string{"other"}, "unknown or repeated"},
    "repeated": {[]string{"base", "base"}, "unknown or repeated"},
  } {
    receipt, err := preparePacks(ctx, fixture.open(t, t.TempDir()), fixture.manifest, row.names)
    if err == nil || !strings.Contains(err.Error(), row.refusal) || receipt.Requests != 0 {
      t.Errorf("%s selection: %+v %v", name, receipt, err)
    }
  }
  if fixture.requests.Load() != 0 {
    t.Errorf("a refused selection sent %d requests", fixture.requests.Load())
  }

  for location, safe := range map[string]bool{
    "https://example.com/pack":       true,
    "http://127.0.0.1:80/pack":       true,
    "http://[::1]/pack":              true,
    "http://example.com/pack":        false,
    "http://192.0.2.1/pack":          false,
    "http://localhost/pack":          false,
    "ftp://127.0.0.1/pack":           false,
    "https://user@example.com/pack":  false,
    "https://example.com/pack#part":  false,
    "http://user@127.0.0.1:80/pack":  false,
    "http://127.0.0.1:80/pack#other": false,
  } {
    target, err := url.Parse(location)
    if err != nil {
      t.Fatal(err)
    }
    if safeRedirect(target) != safe {
      t.Errorf("redirect to %s: safe=%v", location, !safe)
    }
  }
  var reached atomic.Int64
  target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached.Add(1) }))
  defer target.Close()
  refused := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
    http.Redirect(w, r, strings.Replace(target.URL, "http://", "http://user@", 1), http.StatusFound)
  }))
  defer refused.Close()
  var circled atomic.Int64
  circle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
    circled.Add(1)
    http.Redirect(w, r, "/again", http.StatusFound)
  }))
  defer circle.Close()
  for _, row := range []struct {
    name, location string
    requests       int
  }{{"refused", refused.URL, 1}, {"endless", circle.URL, 5}} {
    redirected := newPackFixture(t, "archive")
    redirected.manifest.Packs[0].URL = row.location
    receipt, err := preparePacks(ctx, redirected.open(t, t.TempDir()), redirected.manifest, []string{"base"})
    if err == nil || receipt.Requests != row.requests {
      t.Errorf("%s redirect: %+v %v", row.name, receipt, err)
    }
  }
  if reached.Load() != 0 || circled.Load() != 5 {
    t.Errorf("redirects reached %d refused targets and %d repeated ones", reached.Load(), circled.Load())
  }

  pack := fixture.manifest.Packs[0]
  pack.DecodedBytes, pack.Length = 100, 10
  for _, row := range []struct {
    name     string
    base     int64
    staging  int64
    exceeded bool
  }{
    {"at both limits", 8<<30 - 165, 5<<30 - 165, false},
    {"admitted bytes", 8<<30 - 164, 0, true},
    {"bytes in preparation", 0, 5<<30 - 164, true},
  } {
    if exceedsRetainedBytes(artifactAccounting{BaseBytes: row.base, StagingBytes: row.staging}, pack) != row.exceeded {
      t.Errorf("%s: exceeded=%v", row.name, !row.exceeded)
    }
  }

  counted := newPackFixture(t, "archive")
  counted.manifest.Packs[0].DecodedBytes++
  if _, err := preparePacks(ctx, counted.open(t, t.TempDir()), counted.manifest, []string{"base"}); err == nil || !strings.Contains(err.Error(), "wrong decoded byte count") {
    t.Errorf("a pack one byte short of its declaration: %v", err)
  }
  counted.manifest.Packs[0].DecodedBytes--
  store := counted.open(t, t.TempDir())
  if _, err := preparePacks(ctx, store, counted.manifest, []string{"base"}); err != nil {
    t.Fatal(err)
  }
  declared := counted.manifest.Packs[0]
  if !admittedPack(store, declared, counted.manifest.Actions) {
    t.Error("a complete pack is not admitted")
  }
  declared.FileCount = 2
  if admittedPack(store, declared, counted.manifest.Actions) {
    t.Error("a pack that declares another body is admitted")
  }

  for name, row := range map[string]struct {
    change   func(*packageartifacts.Manifest)
    reason   string
    requests int
  }{
    "address": {func(manifest *packageartifacts.Manifest) { manifest.Packs[0].URL = "http://127.0.0.1\x7f/" }, "invalid artifact pack URL", 0},
    "longer":  {func(manifest *packageartifacts.Manifest) { manifest.Packs[0].Length-- }, "exceeds compressed byte limit", 1},
    "body":    {func(manifest *packageartifacts.Manifest) { manifest.Actions[0].OutputID = strings.Repeat("0", 64) }, "contains an unexpected body", 1},
    "no ZIP": {func(manifest *packageartifacts.Manifest) {
      server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("no archive")) }))
      t.Cleanup(server.Close)
      pack := &manifest.Packs[0]
      pack.URL, pack.SHA256, pack.Length = server.URL, digestBytes([]byte("no archive")), int64(len("no archive"))
    }, "is not a ZIP", 1},
  } {
    changed := newPackFixture(t, "archive")
    row.change(&changed.manifest)
    store := changed.open(t, t.TempDir())
    receipt, err := preparePacks(ctx, store, changed.manifest, []string{"base"})
    if err == nil || !strings.Contains(err.Error(), row.reason) || receipt.Requests != row.requests || receipt.DownloadedPacks != 0 {
      t.Errorf("%s: %+v %v", name, receipt, err)
    }
    if packs, err := os.ReadDir(filepath.Join(store.path, "base", "packs")); err != nil || len(packs) != 0 {
      t.Errorf("%s: a refused pack left %v: %v", name, packs, err)
    }
  }

  shared := newPackFixture(t, "archive")
  other := shared.manifest.Actions[0]
  other.ActionID = strings.Repeat("e", 64)
  foreign := other
  foreign.ActionID, foreign.OutputID, foreign.Pack = strings.Repeat("d", 64), strings.Repeat("0", 64), "foreign"
  shared.manifest.Actions = append(shared.manifest.Actions, other, foreign)
  repaired := shared.open(t, t.TempDir())
  if err := repaired.root.Remove("overlay/staging"); err != nil {
    t.Fatal(err)
  }
  for _, damage := range []bool{true, false} {
    if _, err := preparePacks(ctx, repaired, shared.manifest, []string{"base"}); err != nil {
      t.Fatal(err)
    }
    if damage {
      if err := repaired.root.Remove("base/packs/base-" + shared.manifest.Packs[0].SHA256 + "/bodies/" + shared.outputs[0]); err != nil {
        t.Fatal(err)
      }
    }
  }
  if shared.requests.Load() != 2 {
    t.Errorf("a preparation and a repair sent %d requests", shared.requests.Load())
  }
  for _, action := range []string{shared.actions[0], other.ActionID} {
    if _, location, found, err := repaired.get(action); err != nil || !found {
      t.Errorf("action %s after the repair: %v %v", action[:1], found, err)
    } else if body, err := os.ReadFile(location); err != nil || string(body) != "archive" {
      t.Errorf("action %s holds %q: %v", action[:1], body, err)
    }
  }
}
