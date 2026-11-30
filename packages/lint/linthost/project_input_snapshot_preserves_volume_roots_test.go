package linthost

import (
  "path/filepath"
  "reflect"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestProjectInputSnapshotPreservesVolumeRoots verifies a published volume root
// stays an absolute path instead of collapsing into a drive-relative spelling.
//
// The lint config loader walks node_modules search levels up to the filesystem
// root, so the root directory itself reaches ReloadDirectories. Cleaning `D:/`
// with slash-path rules turned it into `D:`, which the ttsc watch rejects as
// "not an absolute local path" and so failed every cycle (samchon/ttsc#1955).
//
//  1. Normalize drive, UNC and extended-length roots, plus `..` at a volume
//     boundary, under Windows path rules.
//  2. Publish the temporary directory's own volume root as a config
//     resolution directory through the real snapshot collector.
//  3. Assert every root keeps its separator and remains absolute on the host.
//
// @evidence contracts/testing.md#behavioral-verification uniqueProjectInputPatternsForFilesystem keeps drive, UNC and extended roots absolute and confines `..` to the volume; collectProjectInputs then publishes the host's real volume root in ReloadDirectories with its separator, the exact spelling the ttsc snapshot parser must admit.
// @evidence contracts/testing.md#independent-expectations Windows expectations are literal strings matching filepath.Clean on a Windows host; the host case derives its root from the standard library's EvalSymlinks and VolumeName, not from the producer's normalizer.
// @evidence contracts/testing.md#distinguishing-cases Bare and trailing-separator roots, `..` climbing past a drive or share, UNC and extended forms and an ordinary nested path separate volume-aware cleaning from both the old segment-blind clean and from leaving input untouched.
// @evidence contracts/testing.md#execution-ownership This single named Go unit runs the normalizer on strings and the bound resolver plus snapshot collector in-process with restored state over an isolated temporary root; it starts no watcher, native producer or consumer install.
func TestProjectInputSnapshotPreservesVolumeRoots(t *testing.T) {
  rows := []struct {
    input string
    want  string
  }{
    {`D:\`, "D:/"},
    {`c:/`, "c:/"},
    {`C:\Repo\..`, "C:/"},
    {`C:\..\Repo\.\Docs`, "C:/Repo/Docs"},
    {`C:\Repo\Docs\Spec.md`, "C:/Repo/Docs/Spec.md"},
    {`\\server\share`, "//server/share"},
    {`\\server\share\`, "//server/share/"},
    {`\\server\share\..\Repo`, "//server/share/Repo"},
    {`\\?\C:\`, "//?/C:/"},
    {`\\?\C:\Repo\..\..`, "//?/C:/"},
    {`\\?\UNC\server\share\Repo\..`, "//?/UNC/server/share/"},
  }
  for _, row := range rows {
    got := uniqueProjectInputPatternsForFilesystem([]string{row.input}, true)
    if !reflect.DeepEqual(got, []string{row.want}) {
      t.Errorf("Windows-normalized %q = %#v, want %q", row.input, got, row.want)
    }
  }

  root := t.TempDir()
  physical, err := filepath.EvalSymlinks(root)
  if err != nil {
    t.Fatal(err)
  }
  volumeRoot := filepath.VolumeName(physical) + string(filepath.Separator)
  resolver := &ConfigStore{
    paths:       []string{filepath.Join(root, "lint.config.ts")},
    directories: []string{volumeRoot},
    entries:     []ConfigEntry{{BaseDir: root, Rules: RuleConfig{}}},
  }
  bound, err := bindProjectRuleResolver(resolver)
  if err != nil {
    t.Fatalf("bind project rules: %v", err)
  }
  snapshot, err := collectProjectInputs(bound, publicrule.ProjectIdentity{
    InvocationCwd:       root,
    LogicalProjectRoot:  root,
    PhysicalProjectRoot: root,
  })
  if err != nil {
    t.Fatalf("collect project inputs: %v", err)
  }
  want := []string{filepath.ToSlash(volumeRoot)}
  if !reflect.DeepEqual(snapshot.ReloadDirectories, want) {
    t.Fatalf("reload directories = %#v, want %#v", snapshot.ReloadDirectories, want)
  }
  if !filepath.IsAbs(filepath.FromSlash(snapshot.ReloadDirectories[0])) {
    t.Fatalf("published volume root %q is not absolute", snapshot.ReloadDirectories[0])
  }
}
