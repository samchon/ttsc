package main

import (
  "archive/zip"
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// publishedAction is one action of a publisher build. key and command are
// hexadecimal digits, repeated to a full identity.
type publishedAction struct{ key, body, command string }

// writePublisher writes the manifest and the pack of one publisher build, and
// returns the manifest's path and digest. rename changes the ZIP's entry names.
func writePublisher(t *testing.T, name string, actions []publishedAction, change func(*packageartifacts.Manifest), rename func(string) string) (string, string) {
  t.Helper()
  directory := t.TempDir()
  var archive bytes.Buffer
  writer := zip.NewWriter(&archive)
  manifest := packageartifacts.Manifest{
    Schema: 1, Release: "1.0.0", SourceCommit: strings.Repeat("f", 40), GraphSHA256: strings.Repeat("0", 64),
    Tuple: packageartifacts.Tuple{
      GoVersion: "go1.26.0", GoToolSHA256: strings.Repeat("1", 64), GOOS: "linux", GOARCH: "amd64",
      CGOEnabled: "0", BuildFlags: []string{"-trimpath"}, ToolIDsSHA256: strings.Repeat("2", 64),
    },
  }
  var decoded int64
  for _, action := range actions {
    output := digestBytes([]byte(action.body))
    location := "bodies/" + output
    if rename != nil {
      location = rename(location)
    }
    entry, err := writer.Create(location)
    if err != nil {
      t.Fatal(err)
    }
    if _, err := entry.Write([]byte(action.body)); err != nil {
      t.Fatal(err)
    }
    decoded += int64(len(action.body))
    manifest.Actions = append(manifest.Actions, packageartifacts.Action{
      ActionID: strings.Repeat(action.key, 64)[:64], OutputID: output, BodySHA256: output,
      BodyLength: int64(len(action.body)), Pack: name, Kind: "archive",
      PackagePath: "example.org/" + action.key, ModulePath: "example.org/fixture", ModuleRole: "main",
      SelectedSourceSHA: strings.Repeat("d", 64), CommandSHA256: strings.Repeat(action.command, 64),
      DirectInputs: []string{},
    })
  }
  if err := writer.Close(); err != nil {
    t.Fatal(err)
  }
  digest := digestBytes(archive.Bytes())
  manifest.Packs = []packageartifacts.Pack{{
    Name: name, URL: "http://127.0.0.1:1/" + name, SHA256: digest,
    Length: int64(archive.Len()), DecodedBytes: decoded, FileCount: len(actions),
  }}
  if change != nil {
    change(&manifest)
  }
  if err := os.WriteFile(filepath.Join(directory, name+"-"+digest+".zip"), archive.Bytes(), 0600); err != nil {
    t.Fatal(err)
  }
  raw, err := json.Marshal(manifest)
  if err != nil {
    t.Fatal(err)
  }
  location := filepath.Join(directory, "manifest.json")
  if err := os.WriteFile(location, raw, 0600); err != nil {
    t.Fatal(err)
  }
  return location, digestBytes(raw)
}

// TestMergePolicies verifies what a release union refuses, and how it names and
// describes what only some inputs share.
//
//  1. Merge a second input of another release, commit or tuple, with a missing
//     or changed pack, or with an undeclared ZIP entry.
//  2. Merge plans with an unsafe input, an unsupported shape or extra data.
//  3. Merge three inputs in two orders, and read the packs and commands.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production merger on serialized plans, manifests and ZIPs, and parses the catalog it writes.
// @evidence contracts/testing.md#independent-expectations The reasons of refusal are literals, and the shared pack's name follows from the digest of its literal member names.
// @evidence contracts/testing.md#distinguishing-cases Every refused union differs in one property from the accepted one, and the smaller command digest comes first in one order and second in the other.
// @evidence contracts/testing.md#execution-ownership Every input and output is a temporary file; no server or process is started.
func TestMergePolicies(t *testing.T) {
  type member map[string]any
  first, firstDigest := writePublisher(t, "alpha", []publishedAction{{"a", "common", "9"}, {"b", "pair", "9"}, {"c", "alpha", "9"}}, nil, nil)
  second := []publishedAction{{"a", "common", "3"}, {"b", "pair", "3"}, {"e", "beta", "3"}}
  input := func(name, manifest, digest string) member {
    return member{"name": name, "manifest": manifest, "sha256": digest}
  }
  merge := func(t *testing.T, change func(plan member), suffix string, inputs ...member) (string, error) {
    t.Helper()
    directory := t.TempDir()
    output := filepath.Join(directory, "merged")
    plan := member{"schema": 1, "inputs": inputs, "packURLBase": "http://127.0.0.1:1/release", "outputDir": output}
    if change != nil {
      change(plan)
    }
    raw, err := json.Marshal(plan)
    if err != nil {
      t.Fatal(err)
    }
    location := filepath.Join(directory, "plan.json")
    if err := os.WriteFile(location, append(raw, suffix...), 0600); err != nil {
      t.Fatal(err)
    }
    err = MergeRecordedPacks(location)
    if err != nil {
      if _, statErr := os.Stat(output); !os.IsNotExist(statErr) {
        t.Errorf("a refused merge left an output: %v", statErr)
      }
    }
    return output, err
  }
  refused := func(t *testing.T, err error, reason string) {
    t.Helper()
    if err == nil || !strings.Contains(err.Error(), reason) {
      t.Errorf("expected %q, got %v", reason, err)
    }
  }

  for name, row := range map[string]struct {
    change func(*packageartifacts.Manifest)
    rename func(string) string
    damage func(pack string) error
    reason string
  }{
    "release": {change: func(manifest *packageartifacts.Manifest) { manifest.Release = "1.0.1" }, reason: "another release or Go tuple"},
    "commit":  {change: func(manifest *packageartifacts.Manifest) { manifest.SourceCommit = strings.Repeat("e", 40) }, reason: "another release or Go tuple"},
    "tuple":   {change: func(manifest *packageartifacts.Manifest) { manifest.Tuple.GOARCH = "arm64" }, reason: "another release or Go tuple"},
    "absent":  {damage: os.Remove, reason: "missing or corrupt pack"},
    "changed": {damage: func(pack string) error { return os.WriteFile(pack, []byte("other"), 0600) }, reason: "missing or corrupt pack"},
    "entry":   {rename: func(name string) string { return strings.Replace(name, "bodies/", "other/", 1) }, reason: "unexpected ZIP body"},
  } {
    t.Run(name, func(t *testing.T) {
      location, digest := writePublisher(t, "beta", second, row.change, row.rename)
      if row.damage != nil {
        packs, err := filepath.Glob(filepath.Join(filepath.Dir(location), "*.zip"))
        if err != nil || len(packs) != 1 {
          t.Fatalf("publisher packs: %v %v", packs, err)
        }
        if err := row.damage(packs[0]); err != nil {
          t.Fatal(err)
        }
      }
      _, err := merge(t, nil, "", input("alpha", first, firstDigest), input("beta", location, digest))
      refused(t, err, row.reason)
    })
  }

  location, digest := writePublisher(t, "beta", second, nil, nil)
  alpha := input("alpha", first, firstDigest)
  for name, other := range map[string]member{
    "duplicate": input("alpha", location, digest),
    "common":    input("common", location, digest),
    "unsafe":    input("../beta", location, digest),
    "relative":  input("beta", "manifest.json", digest),
    "digest":    input("beta", location, digest[1:]),
  } {
    t.Run("input "+name, func(t *testing.T) {
      _, err := merge(t, nil, "", alpha, other)
      refused(t, err, "unsafe name, path or digest")
    })
  }
  for name, row := range map[string]struct {
    change func(member)
    suffix string
    reason string
  }{
    "schema":   {change: func(plan member) { plan["schema"] = 2 }, reason: "unsupported inputs or output"},
    "alone":    {change: func(plan member) { plan["inputs"] = []member{alpha} }, reason: "unsupported inputs or output"},
    "output":   {change: func(plan member) { plan["outputDir"] = "merged" }, reason: "unsupported inputs or output"},
    "url":      {change: func(plan member) { plan["packURLBase"] = "" }, reason: "unsupported inputs or output"},
    "member":   {change: func(plan member) { plan["future"] = true }, reason: "unknown field"},
    "trailing": {suffix: "{}", reason: "trailing data"},
  } {
    t.Run("plan "+name, func(t *testing.T) {
      _, err := merge(t, row.change, row.suffix, alpha, input("beta", location, digest))
      refused(t, err, row.reason)
    })
  }
  refused(t, MergeRecordedPacks("plan.json"), "must be absolute")

  third, thirdDigest := writePublisher(t, "gamma", []publishedAction{{"a", "common", "9"}}, nil, nil)
  beta, gamma := input("beta", location, digest), input("gamma", third, thirdDigest)
  for pair, inputs := range map[string][]member{
    "alpha,beta": {alpha, beta, gamma},
    "beta,alpha": {beta, alpha, gamma},
  } {
    t.Run(pair, func(t *testing.T) {
      output, err := merge(t, nil, "", inputs...)
      if err != nil {
        t.Fatal(err)
      }
      raw, err := os.ReadFile(filepath.Join(output, "manifest.json"))
      if err != nil {
        t.Fatal(err)
      }
      merged, err := packageartifacts.ParseTrustedManifest(raw, digestBytes(raw))
      if err != nil {
        t.Fatal(err)
      }
      shared := "shared-" + digestBytes([]byte(pair))[:16]
      expected := map[string][2]string{
        "a": {"common", "3"}, "b": {shared, "3"}, "c": {"alpha", "9"}, "e": {"beta", "3"},
      }
      if len(merged.Actions) != len(expected) || len(merged.Packs) != len(expected) {
        t.Fatalf("merged %d actions into %d packs", len(merged.Actions), len(merged.Packs))
      }
      for _, action := range merged.Actions {
        want := expected[action.ActionID[:1]]
        if action.Pack != want[0] || action.CommandSHA256 != strings.Repeat(want[1], 64) {
          t.Errorf("action %s went to %s with command %s", action.ActionID[:1], action.Pack, action.CommandSHA256[:1])
        }
      }
    })
  }
}
