package lspserver

import (
  "encoding/json"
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
//  1. Hand the host, as the launcher's wire JSON, a project manifest named as a
//     discovery manifest beside a descriptor that is not one. The selection is
//     current, and edits of `scripts`, `description` and the formatting outside
//     the discovery members, and a leading UTF-8 byte order mark, keep it.
//  2. Edit `dependencies`, add `devDependencies`, duplicate `exports`, add a
//     `Main` member, break the JSON, append a second value and write invalid
//     UTF-8, cut the object short and remove the file: each ends the selection,
//     also when only a folder above it is reported; restoring the bytes makes it
//     current.
//  3. Edit the descriptor that is not a discovery manifest outside any member,
//     and construct from a manifest whose bytes moved after the launcher's
//     digest: each keeps its whole digest, so the edit ends the selection.
//  4. Name discovery manifests without their members: construction refuses.
//
// @evidence contracts/testing.md#behavioral-verification The real wire decoding, newPluginSelectionInputs, current and matchesChange run over owned native files with digests from the host's own projectInputReloadFileDigest, as the launcher records them. A host without the projection decodes the same JSON, ignoring the names it lacks, and fails step 1 on the defect itself.
// @evidence contracts/testing.md#independent-expectations Each edit's expected verdict follows from whether it touches a member discovery reads, written literally in the case, not from the projection's code.
// @evidence contracts/testing.md#distinguishing-cases Unread-member, formatting and byte-order-mark edits keep the selection; a read member's value, an added read member, a duplicate, a case variant, invalid JSON, trailing text and invalid UTF-8 end it; a non-discovery descriptor, a manifest moved before construction and a member-less wire keep the whole-digest or refusal behavior.
// @evidence contracts/testing.md#execution-ownership A discoverable Go unit over t.TempDir files; no session, sidecar or editor is started.
func TestPluginSelectionHoldsADiscoveryManifestByWhatDiscoveryReads(t *testing.T) {
  root := t.TempDir()
  manifest := filepath.Join(root, "package.json")
  descriptor := filepath.Join(root, "ttsc.config.json")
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
  // The launcher's wire, decoded as the host decodes its plugin manifest, with
  // the manifest digest the launcher recorded.
  construct := func(
    members []string,
    recorded string,
  ) (pluginSelectionInputs, error) {
    t.Helper()
    text, err := json.Marshal(map[string]any{
      "descriptorFiles": map[string]map[string]string{
        root: {
          "package.json":     recorded,
          "ttsc.config.json": projectInputReloadFileDigest(descriptor),
        },
      },
      "discoveryManifests":       []string{manifest},
      "discoveryManifestMembers": members,
    })
    if err != nil {
      t.Fatal(err)
    }
    var wire NativePluginSelectionInputs
    if err := json.Unmarshal(text, &wire); err != nil {
      t.Fatal(err)
    }
    return newPluginSelectionInputs(wire)
  }
  members := []string{
    "dependencies", "devDependencies", "exports", "imports", "main", "name", "type",
  }
  inputs, err := construct(members, projectInputReloadFileDigest(manifest))
  if err != nil {
    t.Fatal(err)
  }

  // 1. The baseline holds, and so do members discovery never reads.
  if !inputs.current() {
    t.Fatal("the recorded selection is current")
  }
  for _, edit := range []struct{ name, text string }{
    {"scripts", strings.Replace(original, `"ttsc"`, `"ttsc --watch"`, 1)},
    {"description", strings.Replace(original, `"name": "app",`, `"name": "app", "description": "x",`, 1)},
    {"formatting", strings.ReplaceAll(original, "\n  ", "\n    ")},
    {"a byte order mark", "\xEF\xBB\xBF" + original},
  } {
    write(manifest, edit.text)
    if !inputs.current() || inputs.matchesChange(newProjectInputProbes(), manifest) {
      t.Fatalf("an edit of %s keeps the selection", edit.name)
    }
  }

  // 2. Members discovery reads, and text it cannot read as one object.
  for _, edit := range []struct{ name, text string }{
    {"a dependency", strings.Replace(original, `"1.0.0"`, `"2.0.0"`, 1)},
    {"an added devDependencies", strings.Replace(original, `"name": "app",`, `"name": "app", "devDependencies": {},`, 1)},
    {"a duplicate exports", strings.Replace(original, `"exports": "./index.js"`, `"exports": "./index.js", "exports": "./index.js"`, 1)},
    {"a case variant of main", strings.Replace(original, `"name": "app",`, `"name": "app", "Main": "x.js",`, 1)},
    {"invalid JSON", strings.Replace(original, `"name": "app",`, `"name": "app"`, 1)},
    {"a second value", original + "{}\n"},
    {"an array", `[]`},
    {"a member without a value", `{"name":`},
    {"an object without an end", `{"name":"app"`},
    {"invalid UTF-8", strings.Replace(original, `"ttsc"`, "\"\xff\"", 1)},
  } {
    write(manifest, edit.text)
    if inputs.current() || !inputs.matchesChange(newProjectInputProbes(), manifest) {
      t.Fatalf("an edit of %s ends the selection", edit.name)
    }
  }
  if err := os.Remove(manifest); err != nil {
    t.Fatal(err)
  }
  if inputs.current() || !inputs.matchesChange(newProjectInputProbes(), manifest) {
    t.Fatal("removing the manifest ends the selection")
  }
  // A client may report a whole tree as one change, and one elsewhere says
  // nothing about the manifest.
  for location, ends := range map[string]bool{
    root:                                 true,
    filepath.Dir(root):                   true,
    root + "-other":                      false,
    filepath.Join(root, "lib", "a.json"): false,
    filepath.Join(root+"-other", "a"):    false,
  } {
    if inputs.matchesChange(newProjectInputProbes(), location) != ends {
      t.Fatalf("a change at %s ends the selection: want %v", location, ends)
    }
  }
  write(manifest, original)
  if !inputs.current() {
    t.Fatal("the restored manifest is current again")
  }

  // 3. A descriptor that is not a discovery manifest, and a manifest whose
  // bytes moved before construction, keep their whole digests.
  write(descriptor, `{"plugins": []}`)
  if inputs.current() || !inputs.matchesChange(newProjectInputProbes(), descriptor) {
    t.Fatal("a descriptor edit ends the selection")
  }
  write(descriptor, `{"plugins":[]}`)
  recorded := projectInputReloadFileDigest(manifest)
  moved := strings.Replace(original, `"app"`, `"other"`, 1)
  write(manifest, moved)
  stale, err := construct(members, recorded)
  if err != nil {
    t.Fatal(err)
  }
  // The members still say what construction met, which the launcher never read.
  if stale.current() {
    t.Fatal("bytes the launcher never recorded passed as the selection")
  }
  write(manifest, strings.Replace(moved, `"ttsc"`, `"ttsc --watch"`, 1))
  if stale.current() || !stale.matchesChange(newProjectInputProbes(), manifest) {
    t.Fatal("a manifest moved before construction keeps its whole digest")
  }
  write(manifest, original)
  // A discovery manifest that the launcher recorded no digest for adds nothing.
  unrecorded, err := newPluginSelectionInputs(NativePluginSelectionInputs{
    DescriptorFiles:          map[string]map[string]string{root: {"ttsc.config.json": projectInputReloadFileDigest(descriptor)}},
    DiscoveryManifests:       []string{manifest},
    DiscoveryManifestMembers: members,
  })
  if err != nil || !unrecorded.current() {
    t.Fatalf("an unrecorded manifest: %v", err)
  }

  // 4. Manifests without members are refused.
  if _, err := construct(nil, projectInputReloadFileDigest(manifest)); err == nil {
    t.Fatal("discovery manifests without members are refused")
  }
}
