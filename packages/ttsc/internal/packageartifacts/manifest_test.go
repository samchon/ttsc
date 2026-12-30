package packageartifacts

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "strings"
  "testing"
)

// TestParseTrustedManifest verifies release-pinned producer authority and the full-key schema.
//
// Verifies: only an authenticated, complete Go action association is admitted.
// 1. Decode a valid publisher record with archive and opaque bodies.
// 2. Change trust, schema, identities, mappings, provenance and pack bounds independently.
// 3. Require the refusal that names the changed property.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production decoder and asserts success or rejection of complete serialized publisher records, including an opaque zero-byte body.
// @evidence contracts/testing.md#independent-expectations The release digest is independently computed over serialized bytes; Go's protocol requires full 32-byte keys and SHA-256 output bodies, and schema one requires effective CGO_ENABLED=0.
// @evidence contracts/testing.md#distinguishing-cases Every refused record differs from the accepted one in one property, and its reason is a literal, so no other rule can refuse it. The longest pack name and a loopback URL are accepted.
// @evidence contracts/testing.md#execution-ownership This is a Go unit test discovered by go test under internal/packageartifacts; no build, package installation or host process runs.
func TestParseTrustedManifest(t *testing.T) {
  const a = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  const b = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  const c = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
  valid := Manifest{
    Schema:       1,
    Release:      "0.32.1",
    SourceCommit: strings.Repeat("d", 40),
    Tuple: Tuple{
      GoVersion:     "go1.26.0",
      GoToolSHA256:  a,
      GOOS:          "windows",
      GOARCH:        "amd64",
      Architecture:  map[string]string{"GOAMD64": "v1"},
      CGOEnabled:    "0",
      BuildFlags:    []string{"-trimpath"},
      ToolIDsSHA256: b,
    },
    GraphSHA256: c,
    Packs: []Pack{{
      Name: "base-1", URL: "https://example.org/base-1.zip", SHA256: a, Length: 100, DecodedBytes: 4, FileCount: 2,
    }},
    Actions: []Action{
      {
        ActionID: a, OutputID: b, BodySHA256: b, BodyLength: 4,
        Pack: "base-1", Kind: "archive", PackagePath: "example.org/compiler/ast",
        ModulePath: "example.org/compiler", ModuleVersion: "v1.0.0",
        ModuleRole: "dependency", SelectedSourceSHA: c, CommandSHA256: a,
        DirectInputs: []string{c},
      },
      {
        ActionID: c, OutputID: emptyBodySHA256, BodySHA256: emptyBodySHA256, BodyLength: 0,
        Pack: "base-1", Kind: "opaque",
      },
    },
  }
  decode := func(value Manifest) error {
    t.Helper()
    raw, err := json.Marshal(value)
    if err != nil {
      t.Fatal(err)
    }
    digest := sha256.Sum256(raw)
    _, err = ParseTrustedManifest(raw, hex.EncodeToString(digest[:]))
    return err
  }
  if err := decode(valid); err != nil {
    t.Fatalf("valid publisher manifest rejected: %v", err)
  }
  duplicate := func(m *Manifest, change func(*Action)) {
    action := m.Actions[0]
    change(&action)
    m.Actions = append(m.Actions, action)
  }
  other := strings.Repeat("d", 64)
  for name, row := range map[string]struct {
    mutate func(*Manifest)
    reason string
  }{
    "unknown schema":     {func(m *Manifest) { m.Schema = 2 }, "unsupported artifact manifest schema 2"},
    "no release":         {func(m *Manifest) { m.Release = "" }, "incomplete release provenance"},
    "short commit":       {func(m *Manifest) { m.SourceCommit = m.SourceCommit[1:] }, "incomplete release provenance"},
    "commit digits":      {func(m *Manifest) { m.SourceCommit = strings.Repeat("g", 40) }, "incomplete release provenance"},
    "graph digits":       {func(m *Manifest) { m.GraphSHA256 = strings.Repeat("C", 64) }, "incomplete release provenance"},
    "unsupported cgo":    {func(m *Manifest) { m.Tuple.CGOEnabled = "1" }, "incomplete Go tuple"},
    "no build flags":     {func(m *Manifest) { m.Tuple.BuildFlags = nil }, "incomplete Go tuple"},
    "no packs":           {func(m *Manifest) { m.Packs = nil }, "pack or action count policy"},
    "no actions":         {func(m *Manifest) { m.Actions = nil }, "pack or action count policy"},
    "too many packs":     {func(m *Manifest) { m.Packs = make([]Pack, 65) }, "pack or action count policy"},
    "empty pack name":    {func(m *Manifest) { m.Packs[0].Name = "" }, "invalid artifact pack"},
    "long pack name":     {func(m *Manifest) { m.Packs[0].Name = strings.Repeat("a", 81) }, "invalid artifact pack"},
    "unsafe pack name":   {func(m *Manifest) { m.Packs[0].Name = "../base" }, "invalid artifact pack"},
    "untrusted pack URL": {func(m *Manifest) { m.Packs[0].URL = "http://example.org/base-1.zip" }, "invalid artifact pack"},
    "pack URL with user": {func(m *Manifest) { m.Packs[0].URL = "https://user@example.org/base-1.zip" }, "invalid artifact pack"},
    "malformed pack URL": {func(m *Manifest) { m.Packs[0].URL = "https://exa mple.org/" }, "invalid artifact pack"},
    "oversized pack":     {func(m *Manifest) { m.Packs[0].Length = 512<<20 + 1 }, "invalid artifact pack"},
    "repeated pack":      {func(m *Manifest) { m.Packs = append(m.Packs, m.Packs[0]) }, "duplicate artifact pack"},
    "short action":       {func(m *Manifest) { m.Actions[0].ActionID = a[:40] }, "invalid full action/output identity"},
    "bad body association": {
      func(m *Manifest) { m.Actions[0].BodySHA256 = c }, "invalid full action/output identity",
    },
    "negative length":         {func(m *Manifest) { m.Actions[0].BodyLength = -1 }, "invalid full action/output identity"},
    "empty body of an output": {func(m *Manifest) { m.Actions[0].BodyLength = 0 }, "invalid empty body identity"},
    "unknown kind":            {func(m *Manifest) { m.Actions[0].Kind = "object" }, "unsupported cache body kind"},
    "missing source evidence": {func(m *Manifest) { m.Actions[0].SelectedSourceSHA = "" }, "incomplete package evidence"},
    "unknown pack":            {func(m *Manifest) { m.Actions[0].Pack = "absent" }, "names unknown pack"},
    "malformed input":         {func(m *Manifest) { m.Actions[0].DirectInputs = []string{c, c[1:]} }, "malformed direct input"},
    "repeated action":         {func(m *Manifest) { duplicate(m, func(*Action) {}) }, "duplicate publisher action"},
    "conflicting action": {func(m *Manifest) {
      duplicate(m, func(action *Action) { action.OutputID, action.BodySHA256 = c, c })
    }, "conflicting publisher mapping"},
    "conflicting body length": {func(m *Manifest) {
      duplicate(m, func(action *Action) { action.ActionID, action.BodyLength = other, 5 })
    }, "conflicting body length"},
    "duplicate output across packs": {func(m *Manifest) {
      m.Packs = append(m.Packs, Pack{
        Name: "other", URL: "https://example.org/other.zip", SHA256: c,
        Length: 100, DecodedBytes: 4, FileCount: 1,
      })
      duplicate(m, func(action *Action) { action.ActionID, action.Pack = other, "other" })
    }, "duplicated across packs"},
    "fewer decoded bytes": {func(m *Manifest) { m.Packs[0].DecodedBytes-- }, "exceeds its decoded byte count"},
    "more decoded bytes":  {func(m *Manifest) { m.Packs[0].DecodedBytes++ }, "inconsistent decoded counts"},
    "wrong file count":    {func(m *Manifest) { m.Packs[0].FileCount++ }, "inconsistent decoded counts"},
    "longest name and loopback": {func(m *Manifest) {
      m.Packs[0].Name, m.Packs[0].URL = strings.Repeat("a", 80), "http://127.0.0.1:1/base.zip"
      m.Actions[0].Pack, m.Actions[1].Pack = m.Packs[0].Name, m.Packs[0].Name
    }, ""},
  } {
    t.Run(name, func(t *testing.T) {
      copy := valid
      copy.Packs = append([]Pack(nil), valid.Packs...)
      copy.Actions = append([]Action(nil), valid.Actions...)
      row.mutate(&copy)
      err := decode(copy)
      if row.reason == "" {
        if err != nil {
          t.Fatalf("a manifest at the limits was refused: %v", err)
        }
      } else if err == nil || !strings.Contains(err.Error(), row.reason) {
        t.Fatalf("expected %q, got %v", row.reason, err)
      }
    })
  }
  raw, err := json.Marshal(valid)
  if err != nil {
    t.Fatal(err)
  }
  for name, input := range map[string][]byte{
    "unknown field":  append(append([]byte(nil), raw[:len(raw)-1]...), []byte(`,"requiredLater":true}`)...),
    "trailing value": append(append([]byte(nil), raw...), []byte(` {}`)...),
  } {
    t.Run(name, func(t *testing.T) {
      digest := sha256.Sum256(input)
      if _, err := ParseTrustedManifest(input, hex.EncodeToString(digest[:])); err == nil {
        t.Fatal("invalid publisher JSON was accepted")
      }
    })
  }
  digest := sha256.Sum256(raw)
  trusted := hex.EncodeToString(digest[:])
  for name, row := range map[string]struct {
    raw    []byte
    digest string
    reason string
  }{
    "another digest": {raw, a, "differs from trusted release digest"},
    "short digest":   {raw, trusted[1:], "no valid trusted digest"},
    "upper case":     {raw, strings.ToUpper(trusted), "no valid trusted digest"},
    "nothing":        {nil, trusted, "length 0"},
    "too long":       {make([]byte, 16<<20+1), trusted, "length 16777217"},
  } {
    if _, err := ParseTrustedManifest(row.raw, row.digest); err == nil || !strings.Contains(err.Error(), row.reason) {
      t.Errorf("%s: expected %q, got %v", name, row.reason, err)
    }
  }
}
