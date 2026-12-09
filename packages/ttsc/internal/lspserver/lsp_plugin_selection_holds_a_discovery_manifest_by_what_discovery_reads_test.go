package lspserver

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestPluginSelectionHoldsADiscoveryManifestByWhatDiscoveryReads verifies the
// native host keeps a session's plugin selection across an edit of a project
// manifest member plugin discovery never reads, and ends it for every edit that
// may change what discovery reads.
//
// A plugin load holds the project manifest discovery alone read by the members
// discovery reads (DiscoveryManifestProjection), so editing `scripts` keeps it.
// The host compared that manifest's whole digest, so the same edit ended the
// language-server session and started its plugin host again.
//
//  1. Hand the host a project manifest named as a discovery manifest beside a
//     descriptor that is not one, and assert the selection is current.
//  2. Edit `scripts`, `description` and the formatting outside the discovery
//     members: the selection stays current and no change matches.
//  3. Edit `dependencies`, add `devDependencies`, duplicate `exports`, add a
//     `Main` member, which the projection keeps under any letter case as it
//     keeps duplicates, break the JSON and append a second value: each ends the
//     selection; restoring the bytes makes it current again.
//  4. Edit the descriptor that is not a discovery manifest outside any member:
//     it ends the selection, as its whole digest still stands for it.
//  5. Construct from a manifest whose bytes moved after the launcher's digest:
//     no projection is taken, so even a `scripts` edit ends the selection.
//  6. Name discovery manifests without their members: construction refuses.
//
// @evidence contracts/testing.md#behavioral-verification The real newPluginSelectionInputs, current and matchesChange run over owned native files with digests from the host's own projectInputReloadFileDigest, as the launcher records them.
// @evidence contracts/testing.md#independent-expectations Each edit's expected verdict follows from whether it touches a member discovery reads, written literally in the case, not from the projection's code.
// @evidence contracts/testing.md#distinguishing-cases Unread-member and formatting edits keep the selection; a read member's value, an added read member, a duplicate, a case variant, invalid JSON and trailing text end it; a non-discovery descriptor, a manifest moved before construction and a member-less wire keep the whole-digest or refusal behavior.
// @evidence contracts/testing.md#execution-ownership A discoverable Go unit over t.TempDir files; no session, sidecar or editor is started.
func TestPluginSelectionHoldsADiscoveryManifestByWhatDiscoveryReads(t *testing.T) {
  root := t.TempDir()
  manifest := filepath.Join(root, "package.json")
  descriptor := filepath.Join(root, "ttsc.config.json")
  members := []string{
    "dependencies", "devdependencies", "exports", "imports", "main", "name", "type",
  }
  original := `{
  "name": "app",
  "scripts": { "build": "ttsc" },
  "dependencies": { "plugin": "1.0.0" },
  "exports": "./index.js"
}
`
  write := func(file, text string) {
    t.Helper()
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  write(manifest, original)
  write(descriptor, `{"plugins":[]}`)
  wire := func(manifests []string, memberList []string) NativePluginSelectionInputs {
    return NativePluginSelectionInputs{
      DescriptorFiles: map[string]map[string]string{
        root: {
          "package.json":     projectInputReloadFileDigest(manifest),
          "ttsc.config.json": projectInputReloadFileDigest(descriptor),
        },
      },
      DiscoveryManifests:       manifests,
      DiscoveryManifestMembers: memberList,
    }
  }
  inputs, err := newPluginSelectionInputs(wire([]string{manifest}, members))
  if err != nil {
    t.Fatal(err)
  }

  // 1. The baseline holds.
  if !inputs.current() {
    t.Fatal("the recorded selection is current")
  }

  // 2. Members discovery never reads.
  for _, edit := range []struct{ name, text string }{
    {"scripts", strings.Replace(original, `"ttsc"`, `"ttsc --watch"`, 1)},
    {"description", strings.Replace(original, `"name": "app",`, `"name": "app", "description": "x",`, 1)},
    {"formatting", strings.ReplaceAll(original, "\n  ", "\n    ")},
  } {
    write(manifest, edit.text)
    if !inputs.current() || inputs.matchesChange(manifest) {
      t.Fatalf("an edit of %s keeps the selection", edit.name)
    }
  }

  // 3. Members discovery reads, and text it cannot read as one object.
  for _, edit := range []struct{ name, text string }{
    {"a dependency", strings.Replace(original, `"1.0.0"`, `"2.0.0"`, 1)},
    {"an added devDependencies", strings.Replace(original, `"name": "app",`, `"name": "app", "devDependencies": {},`, 1)},
    {"a duplicate exports", strings.Replace(original, `"exports": "./index.js"`, `"exports": "./index.js", "exports": "./index.js"`, 1)},
    {"a case variant of main", strings.Replace(original, `"name": "app",`, `"name": "app", "Main": "x.js",`, 1)},
    {"invalid JSON", strings.Replace(original, `"name": "app",`, `"name": "app"`, 1)},
    {"a second value", original + "{}\n"},
  } {
    write(manifest, edit.text)
    if inputs.current() || !inputs.matchesChange(manifest) {
      t.Fatalf("an edit of %s ends the selection", edit.name)
    }
  }
  write(manifest, original)
  if !inputs.current() {
    t.Fatal("the restored manifest is current again")
  }

  // 4. A descriptor that is not a discovery manifest keeps its whole digest.
  write(descriptor, `{"plugins": []}`)
  if inputs.current() || !inputs.matchesChange(descriptor) {
    t.Fatal("a descriptor edit ends the selection")
  }
  write(descriptor, `{"plugins":[]}`)

  // 5. Bytes that moved before construction are not projected.
  moved := wire([]string{manifest}, members)
  write(manifest, strings.Replace(original, `"app"`, `"other"`, 1))
  stale, err := newPluginSelectionInputs(moved)
  if err != nil {
    t.Fatal(err)
  }
  write(manifest, strings.Replace(original, `"ttsc"`, `"ttsc --watch"`, 1))
  if stale.current() || !stale.matchesChange(manifest) {
    t.Fatal("a manifest moved before construction keeps its whole digest")
  }
  write(manifest, original)

  // 6. Manifests without members are refused.
  if _, err := newPluginSelectionInputs(wire([]string{manifest}, nil)); err == nil {
    t.Fatal("discovery manifests without members are refused")
  }
}
