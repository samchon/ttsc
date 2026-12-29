package lspserver

import (
  "crypto/sha256"
  "fmt"
  "net/url"
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// TestLSPReloadDirectoriesCountNamedEntries verifies an editor change in a
// reload directory restarts the plugin selection only for an entry its producer
// counts there (samchon/ttsc#2146).
//
// The host compared the whole listing, so any file created beside a lint config
// restarted the session.
//
//  1. Normalize a directory with one present and one missing name: the digest is
//     the frame the launcher's own test also writes out.
//     Create another entry: no reload. Create the missing one: a reload.
//  2. Merge a second producer that counts another name: both names count. A
//     change that landed before the merge is still reported after it. Beside a
//     producer that counts every entry, all of them count.
//  3. Refresh the producer repeatedly, with other names and with the same ones:
//     an unchanged directory stays current, and a change the old names saw is
//     kept.
//  4. Refuse a path in place of a name.
//
// @evidence contracts/testing.md#behavioral-verification The host's normalizer, merge, refresh and matcher decide changes made to real files.
// @evidence contracts/testing.md#independent-expectations The digest is framed by hand from the physical directory, the entry's name and its kind; the authored names decide each match.
// @evidence contracts/testing.md#distinguishing-cases Counted and uncounted creations share one directory; a merge and a refresh each run with and without a change before them.
// @evidence contracts/testing.md#execution-ownership In-process calls over temporary directories; no server or client starts.
func TestLSPReloadDirectoriesCountNamedEntries(t *testing.T) {
  created := 1
  digest := func(text string) string {
    return fmt.Sprintf("%x", sha256.Sum256([]byte(text)))
  }
  uri := func(location string) string {
    slashed := filepath.ToSlash(location)
    if filepath.VolumeName(location) != "" {
      slashed = "/" + slashed
    }
    return (&url.URL{Scheme: "file", Path: slashed}).String()
  }
  write := func(t *testing.T, location string) {
    t.Helper()
    if err := os.WriteFile(location, nil, 0o644); err != nil {
      t.Fatal(err)
    }
  }
  snapshot := func(t *testing.T, root string, names ...string) LSPProjectInputSnapshot {
    t.Helper()
    normalized, err := normalizeLSPProjectInputSnapshot(LSPProjectInputSnapshot{
      Root:                   root,
      ReloadDirectories:      []string{root},
      ReloadDirectoryEntries: map[string][]string{root: names},
    }, root)
    if err != nil {
      t.Fatal(err)
    }
    return normalized
  }
  // host merges one snapshot per producer, as the running server does.
  host := func(snapshots ...LSPProjectInputSnapshot) *NativePluginSource {
    source := &NativePluginSource{pluginProjectInputs: map[string]projectInputRecord{}}
    for index, accepted := range snapshots {
      plugin := NativeLSPPluginEntry{Binary: fmt.Sprintf("producer-%d", index), ProjectInputs: true}
      source.plugins = append(source.plugins, plugin)
      source.pluginProjectInputs[pluginKey(plugin, "")] = projectInputRecord{snapshot: accepted}
    }
    source.projectInputs = source.flattenProjectInputsLocked()
    return source
  }

  t.Run("one producer", func(t *testing.T) {
    root := t.TempDir()
    write(t, filepath.Join(root, "present.ts"))
    if err := os.Mkdir(filepath.Join(root, "folder"), 0o755); err != nil {
      t.Fatal(err)
    }
    accepted := snapshot(t, root, "present.ts", "folder", "absent.ts")
    key := pathidentity.Key(accepted.ReloadDirectories[0])
    want := digest("directory\x00" + projectInputPhysicalPathKey(root) + "\x00" + digest("folder\x00directory\x00\x00present.ts\x00file\x00"))
    if got := accepted.ReloadDirectoryDigests[key]; got != want {
      t.Fatalf("digest = %s, want %s", got, want)
    }
    source := host(accepted)
    unrelated := filepath.Join(root, "debug.log")
    write(t, unrelated)
    if source.ProjectInputReloadMatchesChange(uri(unrelated), &created) {
      t.Error("an entry nobody counts reloaded the selection")
    }
    if !projectInputReloadFingerprintsAreCurrent(source.projectInputs) {
      t.Error("an entry nobody counts made the selection stale")
    }
    counted := filepath.Join(root, "absent.ts")
    write(t, counted)
    if !source.ProjectInputReloadMatchesChange(uri(counted), &created) {
      t.Error("a counted entry did not reload the selection")
    }
  })

  for _, early := range []bool{false, true} {
    t.Run(fmt.Sprintf("two producers, changed before the merge %t", early), func(t *testing.T) {
      root := t.TempDir()
      first, second := snapshot(t, root, "first.ts"), snapshot(t, root, "second.ts")
      if early {
        write(t, filepath.Join(root, "first.ts"))
      }
      source := host(first, second)
      if got := projectInputReloadFingerprintsAreCurrent(source.projectInputs); got == early {
        t.Errorf("the merged selection is current: %t", got)
      }
      for _, name := range []string{"first.ts", "second.ts"} {
        location := filepath.Join(root, name)
        write(t, location)
        if !source.ProjectInputReloadMatchesChange(uri(location), &created) {
          t.Errorf("the merge lost %s", name)
        }
      }
    })
    t.Run(fmt.Sprintf("other names, changed before the refresh %t", early), func(t *testing.T) {
      root := t.TempDir()
      baseline := snapshot(t, root, "first.ts")
      if early {
        write(t, filepath.Join(root, "first.ts"))
      }
      for _, name := range []string{"second.ts", "second.ts", "third.ts"} {
        refreshed := snapshot(t, root, name)
        preserveProjectInputReloadFingerprints(baseline, &refreshed)
        if got := projectInputReloadFingerprintsAreCurrent(refreshed); got == early {
          t.Errorf("the selection refreshed with %s is current: %t", name, got)
        }
        baseline = refreshed
      }
    })
  }

  // The union then looks as the first producer left it, but the second one's
  // entry is gone.
  t.Run("two producers, an entry deleted before the merge", func(t *testing.T) {
    root := t.TempDir()
    location := filepath.Join(root, "second.ts")
    write(t, location)
    first, second := snapshot(t, root, "first.ts"), snapshot(t, root, "second.ts")
    if err := os.Remove(location); err != nil {
      t.Fatal(err)
    }
    if projectInputReloadFingerprintsAreCurrent(host(first, second).projectInputs) {
      t.Error("the merge accepted the deletion as its baseline")
    }
  })

  // Beside a producer that counts every entry, a list of names narrows nothing,
  // and neither does an empty list.
  for _, names := range [][]string{{"first.ts"}, {}} {
    t.Run(fmt.Sprintf("every entry beside %d names", len(names)), func(t *testing.T) {
      root := t.TempDir()
      source := host(snapshot(t, root), snapshot(t, root, names...))
      if !projectInputReloadFingerprintsAreCurrent(source.projectInputs) {
        t.Error("the unchanged directory is not current")
      }
      location := filepath.Join(root, "unnamed.ts")
      write(t, location)
      if !source.ProjectInputReloadMatchesChange(uri(location), &created) {
        t.Error("the merge lost an entry that only one producer counts")
      }
    })
  }

  t.Run("a path is no entry", func(t *testing.T) {
    root := t.TempDir()
    for _, name := range []string{"", "..", "nested/entry.ts"} {
      if _, err := normalizeLSPProjectInputSnapshot(LSPProjectInputSnapshot{
        Root:                   root,
        ReloadDirectories:      []string{root},
        ReloadDirectoryEntries: map[string][]string{root: {name}},
      }, root); err == nil {
        t.Errorf("%q was accepted as an entry", name)
      }
    }
  })
}
