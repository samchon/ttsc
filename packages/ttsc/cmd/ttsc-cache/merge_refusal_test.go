package main

import (
  "archive/zip"
  "bytes"
  "encoding/json"
  "errors"
  "fmt"
  "hash/crc32"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestMergeRefusals verifies what a release union refuses after its plan was
// accepted, and what each refusal leaves on the disk.
//
//  1. Merge without a plan or a manifest, with another digest, and with a pack
//     whose catalog or body contradicts its manifest.
//  2. Merge an input that carries the name of a shared pack.
//  3. Spread 64 bodies over 64 memberships, then one body more.
//  4. Merge again over the same output, over a manifest and over a changed pack.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production merger on serialized plans, manifests and ZIPs, and reads its output directory.
// @evidence contracts/testing.md#independent-expectations The reasons are literals, 64 packs are written out as a literal, and a refused manifest must keep literal bytes.
// @evidence contracts/testing.md#distinguishing-cases Each input breaks one property of an accepted union, and the sixty-fifth membership is the first one refused.
// @evidence contracts/testing.md#execution-ownership Every input and output is a temporary file; no server or process is started.
func TestMergeRefusals(t *testing.T) {
  type input struct{ name, manifest, digest string }
  merge := func(t *testing.T, output, urlBase string, inputs ...input) error {
    t.Helper()
    members := []map[string]any{}
    for _, member := range inputs {
      members = append(members, map[string]any{"name": member.name, "manifest": member.manifest, "sha256": member.digest})
    }
    raw, err := json.Marshal(map[string]any{"schema": 1, "inputs": members, "packURLBase": urlBase, "outputDir": output})
    if err != nil {
      t.Fatal(err)
    }
    location := filepath.Join(t.TempDir(), "plan.json")
    if err := os.WriteFile(location, raw, 0600); err != nil {
      t.Fatal(err)
    }
    return MergeRecordedPacks(location)
  }
  publish := func(t *testing.T, name string, actions []publishedAction, change func(*packageartifacts.Manifest), rename func(string) string) input {
    t.Helper()
    manifest, digest := writePublisher(t, name, actions, change, rename)
    return input{name, manifest, digest}
  }
  refused := func(t *testing.T, err error, reason string) {
    t.Helper()
    if err == nil || !strings.Contains(err.Error(), reason) || strings.Contains(err.Error(), "%!") {
      t.Errorf("expected %q, got %v", reason, err)
    }
  }
  absent := func(t *testing.T, output string) {
    t.Helper()
    if _, err := os.Stat(output); !os.IsNotExist(err) {
      t.Errorf("a refused merge left an output: %v", err)
    }
  }
  const release = "http://127.0.0.1:1/release"
  alpha := publish(t, "alpha", []publishedAction{{"a", "common", "9"}, {"b", "pair", "9"}}, nil, nil)
  beta := publish(t, "beta", []publishedAction{{"a", "common", "9"}, {"b", "pair", "9"}}, nil, nil)

  if err := MergeRecordedPacks(filepath.Join(t.TempDir(), "plan.json")); !errors.Is(err, os.ErrNotExist) {
    t.Errorf("a missing plan: %v", err)
  }
  missing := beta
  missing.manifest += ".other"
  if err := merge(t, filepath.Join(t.TempDir(), "merged"), release, alpha, missing); !errors.Is(err, os.ErrNotExist) {
    t.Errorf("a missing manifest: %v", err)
  }
  other := beta
  other.digest = alpha.digest
  output := filepath.Join(t.TempDir(), "merged")
  refused(t, merge(t, output, release, alpha, other), "merge input beta: artifact manifest differs")
  absent(t, output)

  // The body of beta claims the identity of alpha's, with another length.
  common := digestBytes([]byte("common"))
  shorter := publish(t, "beta", []publishedAction{{"e", "xx", "9"}}, func(manifest *packageartifacts.Manifest) {
    manifest.Actions[0].OutputID, manifest.Actions[0].BodySHA256 = common, common
  }, func(string) string { return "bodies/" + common })
  refused(t, merge(t, output, release, alpha, shorter), "conflicting publisher body "+common)
  absent(t, output)

  // A manifest can also name a second pack, whose bytes this test forges.
  forged := strings.Repeat("f", 64)
  entry := func(method uint16, body string, length uint64) []byte {
    var archive bytes.Buffer
    writer := zip.NewWriter(&archive)
    raw, err := writer.CreateRaw(&zip.FileHeader{
      Name: "bodies/" + forged, Method: method, CRC32: crc32.ChecksumIEEE([]byte(body)),
      CompressedSize64: uint64(len(body)), UncompressedSize64: length,
    })
    if err != nil {
      t.Fatal(err)
    }
    if _, err := raw.Write([]byte(body)); err != nil {
      t.Fatal(err)
    }
    if err := writer.Close(); err != nil {
      t.Fatal(err)
    }
    return archive.Bytes()
  }
  for name, row := range map[string]struct {
    pack    []byte
    length  int64
    written bool
    reason  string
  }{
    "catalog":  {[]byte("no archive"), 3, false, "invalid ZIP catalog"},
    "method":   {entry(99, "abc", 3), 3, true, "unsupported compression algorithm"},
    "body":     {entry(zip.Store, "abc", 3), 3, true, "failed verification: artifact body differs from its record"},
    "too long": {entry(zip.Store, "abc", 4<<30), 4 << 30, true, "exceeds decoded byte policy"},
  } {
    t.Run(name, func(t *testing.T) {
      digest := digestBytes(row.pack)
      gamma := publish(t, "gamma", []publishedAction{{"c", "gamma", "9"}}, func(manifest *packageartifacts.Manifest) {
        manifest.Packs = append(manifest.Packs, packageartifacts.Pack{
          Name: "forged", URL: release + "/forged.zip", SHA256: digest,
          Length: int64(len(row.pack)), DecodedBytes: row.length, FileCount: 1,
        })
        action := manifest.Actions[0]
        action.ActionID, action.OutputID, action.BodySHA256 = strings.Repeat("d", 64), forged, forged
        action.BodyLength, action.Pack = row.length, "forged"
        manifest.Actions = append(manifest.Actions, action)
      }, nil)
      if err := os.WriteFile(filepath.Join(filepath.Dir(gamma.manifest), "forged-"+digest+".zip"), row.pack, 0600); err != nil {
        t.Fatal(err)
      }
      output := filepath.Join(t.TempDir(), "merged")
      refused(t, merge(t, output, release, alpha, gamma), row.reason)
      if !row.written {
        absent(t, output)
        return
      }
      // Packs written before the refusal can stay; they are named by digest.
      for _, pattern := range []string{"manifest.json", "gamma-*", ".ttsc-merge-*"} {
        if left, err := filepath.Glob(filepath.Join(output, pattern)); err != nil || len(left) != 0 {
          t.Errorf("a refused merge left %v: %v", left, err)
        }
      }
    })
  }

  pair := "shared-" + digestBytes([]byte("alpha,beta"))[:16]
  collision := publish(t, pair, []publishedAction{{"c", "own", "9"}}, nil, nil)
  refused(t, merge(t, output, release, alpha, beta, collision), "merged pack name "+pair+" collides")
  absent(t, output)

  for bodies, reason := range map[int]string{64: "", 65: "exceeds pack policy"} {
    inputs := []input{}
    for index := range 7 {
      actions := []publishedAction{}
      for body := 1; body <= bodies; body++ {
        if body&(1<<index) != 0 {
          actions = append(actions, publishedAction{fmt.Sprintf("%02x", body), fmt.Sprintf("body %d", body), "9"})
        }
      }
      inputs = append(inputs, publish(t, "input-"+fmt.Sprint(index), actions, nil, nil))
    }
    output := filepath.Join(t.TempDir(), "merged")
    err := merge(t, output, release, inputs...)
    if reason != "" {
      refused(t, err, reason)
      absent(t, output)
    } else if packs, globErr := filepath.Glob(filepath.Join(output, "*.zip")); err != nil || globErr != nil || len(packs) != 64 {
      t.Errorf("64 memberships became %d packs: %v %v", len(packs), err, globErr)
    }
  }

  // Every body is common to both inputs, so the union has one pack.
  output = filepath.Join(t.TempDir(), "merged")
  if err := merge(t, output, release, alpha, beta); err != nil {
    t.Fatal(err)
  }
  manifest := filepath.Join(output, "manifest.json")
  if err := os.WriteFile(manifest, []byte("published"), 0600); err != nil {
    t.Fatal(err)
  }
  if err := merge(t, output, release, alpha, beta); !errors.Is(err, os.ErrExist) {
    t.Errorf("a merge over a manifest: %v", err)
  }
  if raw, err := os.ReadFile(manifest); err != nil || string(raw) != "published" {
    t.Errorf("a refused merge changed the manifest: %q %v", raw, err)
  }
  if err := os.Remove(manifest); err != nil {
    t.Fatal(err)
  }
  if err := merge(t, output, release, alpha, beta); err != nil {
    t.Errorf("a merge over its own pack: %v", err)
  }
  packs, err := filepath.Glob(filepath.Join(output, "common-*.zip"))
  if err != nil || len(packs) != 1 {
    t.Fatalf("merged packs: %v %v", packs, err)
  }
  if err := errors.Join(os.Remove(manifest), os.WriteFile(packs[0], []byte("other"), 0600)); err != nil {
    t.Fatal(err)
  }
  refused(t, merge(t, output, release, alpha, beta), "existing merged pack differs from verified bytes")
  if err := merge(t, filepath.Join(packs[0], "merged"), release, alpha, beta); err == nil {
    t.Error("a merge wrote below a file")
  }
  output = filepath.Join(t.TempDir(), "merged")
  refused(t, merge(t, output, "ftp://127.0.0.1", alpha, beta), "invalid artifact pack")
  if _, err := os.Stat(filepath.Join(output, "manifest.json")); !os.IsNotExist(err) {
    t.Errorf("a refused manifest was written: %v", err)
  }
}
