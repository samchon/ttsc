package main

import (
  "context"
  "net/http"
  "net/http/httptest"
  "net/url"
  "strings"
  "sync/atomic"
  "testing"
)

// TestPreparePolicies verifies the limits a preparation enforces on its
// selection, its redirects, its storage and the counts of a pack.
//
//  1. Select no pack, nine packs, an unknown pack and one pack twice.
//  2. Follow each kind of redirect, through the client and as a value.
//  3. Take the storage totals to each limit and one byte past it.
//  4. Declare one body or one byte more than the pack holds.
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
}
