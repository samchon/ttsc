package lspserver

import (
  "encoding/base64"
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestPluginSelectionInputsJudgeEveryEntry verifies what the host admits as a
// plugin selection, and what each later entry of a source directory means.
//
// An admitted record that names no real entry is never seen to change, so the
// session would run an outdated plugin. An entry judged by the wrong rule ends
// every session, or hides a new plugin source.
//
//  1. Refuse each malformed directory, file, digest, raw path, workspace entry
//     and discovery manifest, beside the well-formed one it was made from.
//  2. Add one entry to an unchanged source directory and require its verdict.
//     Require a missing source directory to end the selection.
//     Change the last of 513 workspace entries and require the second poll to
//     see it, since one poll checks 512.
//  3. Install another compiler step by step: the session outlives the time
//     without one and ends when two polls see the same finished files. A
//     compiler that appears in a nearer, once absent place ends it as well.
//     Install another version where each has a folder of its own: the removed
//     folder of the former one is not waited for, a standing one is.
//  4. Remove a plugin binary: the session ends when two polls in a row miss it
//     while the compiler stands, and never for a command without a file.
//
// @evidence contracts/testing.md#behavioral-verification The real constructor, currentness check and poll decide over wire values and real entries.
// @evidence contracts/testing.md#independent-expectations Refusals follow from the documented wire shape, verdicts from the build's own rules for the files it reads.
// @evidence contracts/testing.md#distinguishing-cases Each refusal changes one field of an admitted value; each entry is added alone to a directory that was current before it.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary directories; it starts no process.
func TestPluginSelectionInputsJudgeEveryEntry(t *testing.T) {
  root := t.TempDir()
  digest := strings.Repeat("0a", 32)
  encode := func(text string) string { return base64.StdEncoding.EncodeToString([]byte(text)) }
  descriptor := func(directory, name, digest string) NativePluginSelectionInputs {
    return NativePluginSelectionInputs{DescriptorFiles: map[string]map[string]string{directory: {name: digest}}}
  }
  source := func(name, digest string) NativePluginSelectionInputs {
    return NativePluginSelectionInputs{SourceFiles: map[string]map[string]string{root: {name: digest}}}
  }
  raw := func(encoded, digest string) NativePluginSelectionInputs {
    return NativePluginSelectionInputs{RawDescriptorFiles: map[string]string{encoded: digest}}
  }
  workspace := func(file NativePluginWorkspaceFile) NativePluginSelectionInputs {
    return NativePluginSelectionInputs{WorkspaceFiles: []NativePluginWorkspaceFile{file}}
  }
  manifest := func(location string, members ...string) NativePluginSelectionInputs {
    return NativePluginSelectionInputs{DiscoveryManifests: []string{location}, DiscoveryManifestMembers: members}
  }
  file, mode := encode(filepath.Join(root, "file")), uint32(0o100600)
  posix := runtime.GOOS != "windows"
  bytesPath := root + "/raw-\xff"
  for _, row := range []struct {
    name   string
    inputs NativePluginSelectionInputs
    valid  bool
  }{
    {"descriptor", descriptor(root, "package.json", digest), true},
    {"relative directory", descriptor("plugin", "package.json", digest), false},
    {"blank directory", descriptor(" ", "package.json", digest), false},
    {"empty name", descriptor(root, "", digest), false},
    {"directory itself", descriptor(root, ".", digest), false},
    {"parent", descriptor(root, "..", digest), false},
    {"nested name", descriptor(root, "lib/package.json", digest), false},
    {"name with a null byte", descriptor(root, "package\x00.json", digest), false},
    {"backslash in a name", descriptor(root, `lib\package.json`, digest), posix},
    {"short digest", descriptor(root, "package.json", digest[1:]), false},
    {"source", source("rule.go", digest), true},
    {"source without a digest", source("rule.go", ""), false},
    {"raw path", raw(encode(bytesPath), digest), posix},
    {"raw path in broken base64", raw("%", digest), false},
    {"raw path in base64 with a line break", raw(encode(bytesPath)+"\n", digest), false},
    {"raw path in valid text", raw(encode(root+"/raw"), digest), false},
    {"raw path with a parent component", raw(encode(root+"/../raw-\xff"), digest), false},
    {"relative raw path", raw(encode("raw-\xff"), digest), false},
    {"raw path without a digest", raw(encode(bytesPath), ""), false},
    {"stat", workspace(NativePluginWorkspaceFile{Path: file, Kind: "stat"}), true},
    {"relative workspace path", workspace(NativePluginWorkspaceFile{Path: encode("file"), Kind: "stat"}), false},
    {"workspace path in broken base64", workspace(NativePluginWorkspaceFile{Path: "%", Kind: "stat"}), false},
    {"workspace path in base64 with a line break", workspace(NativePluginWorkspaceFile{Path: file + "\n", Kind: "stat"}), false},
    {"target in base64 with a line break", workspace(NativePluginWorkspaceFile{Path: file, Kind: "link", Mode: &mode, Target: encode("target") + "\n"}), false},
    {"physical path in base64 with a line break", workspace(NativePluginWorkspaceFile{Path: file, Kind: "directory", Mode: &mode, Physical: file + "\n"}), false},
    {"compiler file", NativePluginSelectionInputs{CompilerFiles: []NativePluginWorkspaceFile{{Path: file, Kind: "stat"}}}, true},
    {"relative compiler file", NativePluginSelectionInputs{CompilerFiles: []NativePluginWorkspaceFile{{Path: encode("file"), Kind: "stat"}}}, false},
    {"unknown kind", workspace(NativePluginWorkspaceFile{Path: file, Kind: "file"}), false},
    {"link", workspace(NativePluginWorkspaceFile{Path: file, Kind: "link", Mode: &mode, Target: encode("target")}), true},
    {"missing link", workspace(NativePluginWorkspaceFile{Path: file, Kind: "link"}), true},
    {"link without a target", workspace(NativePluginWorkspaceFile{Path: file, Kind: "link", Mode: &mode}), false},
    {"target of a file", workspace(NativePluginWorkspaceFile{Path: file, Kind: "stat", Mode: &mode, Target: encode("target")}), false},
    {"target in broken base64", workspace(NativePluginWorkspaceFile{Path: file, Kind: "link", Mode: &mode, Target: "%"}), false},
    {"directory", workspace(NativePluginWorkspaceFile{Path: file, Kind: "directory", Mode: &mode, Physical: file}), true},
    {"physical path of a file", workspace(NativePluginWorkspaceFile{Path: file, Kind: "stat", Mode: &mode, Physical: file}), false},
    {"physical path of a missing directory", workspace(NativePluginWorkspaceFile{Path: file, Kind: "directory", Physical: file}), false},
    {"relative physical path", workspace(NativePluginWorkspaceFile{Path: file, Kind: "directory", Mode: &mode, Physical: encode("file")}), false},
    {"physical path in broken base64", workspace(NativePluginWorkspaceFile{Path: file, Kind: "directory", Mode: &mode, Physical: "%"}), false},
    {"discovery manifest", manifest(filepath.Join(root, "package.json"), "dependencies"), true},
    {"relative discovery manifest", manifest("package.json", "dependencies"), false},
    {"discovery manifest without members", manifest(filepath.Join(root, "package.json")), false},
  } {
    if _, err := newPluginSelectionInputs(row.inputs); (err == nil) != row.valid {
      t.Errorf("%s: %v", row.name, err)
    }
  }

  target := t.TempDir()
  write := func(t *testing.T, location string) {
    t.Helper()
    if err := os.WriteFile(location, []byte("package rules\n"), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  mkdir := func(t *testing.T, location string) {
    t.Helper()
    if err := os.Mkdir(location, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  link := func(t *testing.T, location string) {
    t.Helper()
    create := windowsjunction.Create
    if posix {
      create = func(link, target string) error { return os.Symlink(target, link) }
    }
    if err := create(location, target); err != nil {
      t.Fatal(err)
    }
  }
  for _, row := range []struct {
    name    string
    add     func(*testing.T, string)
    current bool
  }{
    {"added.go", write, false},
    {"go.work", write, true},
    {"rule.go~", write, true},
    {"nested", mkdir, false},
    {"node_modules", mkdir, true},
    {"linked", link, false},
    {"vendor", link, true},
    {"descriptors", mkdir, false},
    {"sources", mkdir, true},
  } {
    t.Run(row.name, func(t *testing.T) {
      directory := t.TempDir()
      rule := filepath.Join(directory, "rule.go")
      write(t, rule)
      // A directory that only descriptors were read from is no plugin source.
      selection, err := newPluginSelectionInputs(NativePluginSelectionInputs{
        DescriptorFiles: map[string]map[string]string{filepath.Join(directory, "descriptors"): {}},
        SourceFiles: map[string]map[string]string{
          directory: {"rule.go": projectInputReloadFileDigest(rule)},
        },
        OmittedNames:         []string{"go.work"},
        OmittedSuffixes:      []string{"~"},
        PrunedDirectoryNames: []string{"node_modules", "vendor"},
      })
      if err != nil {
        t.Fatal(err)
      }
      if row.name == "sources" {
        known := filepath.Join(selection.directories[pathidentity.Key(pathidentity.Real(directory))].path, row.name)
        selection.directories[pathidentity.Key(known)] = &pluginSelectionDirectory{path: known, listing: true}
        row.add(t, known)
      } else {
        if !selection.current() {
          t.Fatal("an unchanged directory is not current")
        }
        row.add(t, filepath.Join(directory, row.name))
      }
      if got := selection.current(); got != row.current {
        t.Fatalf("the selection is current: %t", got)
      }
      if err := os.RemoveAll(directory); err != nil {
        t.Fatal(err)
      }
      if selection.current() {
        t.Fatal("a missing source directory is current")
      }
    })
  }

  // Few file systems hold a name outside UTF-8, so an ordinary one stands for it.
  t.Run("raw file", func(t *testing.T) {
    location := filepath.Join(t.TempDir(), "raw")
    write(t, location)
    selection := pluginSelectionInputs{rawFiles: map[string]string{location: projectInputReloadFileDigest(location)}}
    if !selection.current() || !selection.rawSelectionCurrent() {
      t.Fatal("an unchanged raw file is not current")
    }
    if err := os.WriteFile(location, []byte("package other\n"), 0o644); err != nil {
      t.Fatal(err)
    }
    if selection.current() || selection.rawSelectionCurrent() {
      t.Fatal("a changed raw file is current")
    }
  })

  t.Run("empty source directory", func(t *testing.T) {
    directory := filepath.Join(t.TempDir(), "rules")
    mkdir(t, directory)
    selection, err := newPluginSelectionInputs(NativePluginSelectionInputs{SourceFiles: map[string]map[string]string{directory: {}}})
    if err != nil || !selection.current() {
      t.Fatalf("an empty source directory is not current: %v", err)
    }
    if err := os.Remove(directory); err != nil {
      t.Fatal(err)
    }
    if selection.current() {
      t.Fatal("a source directory without files disappeared unseen")
    }
  })

  t.Run("poll", func(t *testing.T) {
    last := filepath.Join(t.TempDir(), "last")
    wires := make([]NativePluginWorkspaceFile, 513)
    for index := range wires {
      wires[index] = NativePluginWorkspaceFile{Path: file, Kind: "stat"}
    }
    wires[512].Path = encode(last)
    selection, err := newPluginSelectionInputs(NativePluginSelectionInputs{WorkspaceFiles: wires})
    if err != nil {
      t.Fatal(err)
    }
    current := (&NativePluginSource{selection: selection}).polledPluginSelectionCheck()
    write(t, last)
    if !current() {
      t.Fatal("the first poll checked more than 512 entries")
    }
    if current() {
      t.Fatal("the entry after the first 512 is never polled")
    }
  })

  t.Run("compiler", func(t *testing.T) {
    directory := t.TempDir()
    manifest, binary := filepath.Join(directory, "package.json"), filepath.Join(directory, "tsc")
    nearer := filepath.Join(directory, "nearer")
    write(t, manifest)
    write(t, binary)
    selection, err := newPluginSelectionInputs(NativePluginSelectionInputs{CompilerFiles: []NativePluginWorkspaceFile{
      {Path: encode(nearer), Kind: "stat"},
      observeWorkspaceFile(t, manifest, "stat", ""),
      observeWorkspaceFile(t, binary, "stat", ""),
    }})
    if err != nil {
      t.Fatal(err)
    }
    poll := func() func() bool {
      return (&NativePluginSource{selection: selection}).polledPluginSelectionCheck()
    }
    replace := func(location, text string) {
      t.Helper()
      if err := os.WriteFile(location, []byte(text), 0o644); err != nil {
        t.Fatal(err)
      }
    }
    current := poll()
    for _, step := range []struct {
      name    string
      change  func()
      current bool
    }{
      {"unchanged", func() {}, true},
      {"still unchanged", func() {}, true},
      {"manifest replaced, executable removed", func() {
        replace(manifest, "another version")
        if err := os.Remove(binary); err != nil {
          t.Fatal(err)
        }
      }, true},
      {"executable still missing", func() {}, true},
      {"executable begun", func() { replace(binary, "half") }, true},
      {"executable grown", func() { replace(binary, "half and half") }, true},
      {"install finished", func() {}, false},
    } {
      step.change()
      if got := current(); got != step.current {
        t.Fatalf("%s: the selection is current: %t", step.name, got)
      }
    }
    if !selection.current() {
      t.Fatal("a replaced compiler refuses the start of a session")
    }

    selection.compilerFiles = selection.compilerFiles[:1]
    current = poll()
    if !current() || !current() {
      t.Fatal("an absent place ends the session")
    }
    write(t, nearer)
    if !current() || current() {
      t.Fatal("a nearer compiler does not end the session at the second poll")
    }
  })

  t.Run("compiler in a folder of its version", func(t *testing.T) {
    modules := filepath.Join(t.TempDir(), "node_modules")
    version := filepath.Join(modules, ".pnpm", "typescript@1")
    manifest := filepath.Join(modules, "typescript", "package.json")
    binary := filepath.Join(version, "node_modules", "platform", "tsc")
    install := func(location, text string) {
      t.Helper()
      if err := os.MkdirAll(filepath.Dir(location), 0o755); err != nil {
        t.Fatal(err)
      }
      if err := os.WriteFile(location, []byte(text), 0o644); err != nil {
        t.Fatal(err)
      }
    }
    remove := func(location string) {
      t.Helper()
      if err := os.RemoveAll(location); err != nil {
        t.Fatal(err)
      }
    }
    install(manifest, "version 1")
    install(binary, "version 1")
    selection, err := newPluginSelectionInputs(NativePluginSelectionInputs{CompilerFiles: []NativePluginWorkspaceFile{
      observeWorkspaceFile(t, manifest, "stat", ""),
      observeWorkspaceFile(t, binary, "stat", ""),
    }})
    if err != nil {
      t.Fatal(err)
    }
    current := (&NativePluginSource{selection: selection}).polledPluginSelectionCheck()
    for _, step := range []struct {
      name    string
      change  func()
      current bool
    }{
      {"everything removed", func() { remove(modules) }, true},
      {"everything still missing", func() {}, true},
      {"another version installed", func() { install(manifest, "version 10") }, true},
      {"install finished", func() {}, false},
      {"former folder without its executable", func() { install(filepath.Join(filepath.Dir(binary), "readme"), "") }, true},
      {"executable still missing", func() {}, true},
      {"former folder pruned", func() { remove(version) }, true},
      {"prune finished", func() {}, false},
    } {
      step.change()
      if got := current(); got != step.current {
        t.Fatalf("%s: the selection is current: %t", step.name, got)
      }
    }
  })

  t.Run("plugin binary", func(t *testing.T) {
    directory := t.TempDir()
    first, second := filepath.Join(directory, "first"), filepath.Join(directory, "second")
    compiler := filepath.Join(directory, "tsc")
    remove := func(location string) {
      t.Helper()
      if err := os.Remove(location); err != nil {
        t.Fatal(err)
      }
    }
    write(t, first)
    write(t, second)
    write(t, compiler)
    named := &NativePluginSource{plugins: []NativeLSPPluginEntry{{Binary: "ttsc-plugin"}, {}}}
    if named.polledPluginSelectionCheck() != nil {
      t.Fatal("a plugin without a file is polled")
    }
    source := &NativePluginSource{plugins: []NativeLSPPluginEntry{{Binary: "ttsc-plugin"}, {Binary: first}, {Binary: second}}}
    current := source.polledPluginSelectionCheck()
    if current == nil {
      t.Fatal("plugin binaries alone are not polled")
    }
    for _, step := range []struct {
      name    string
      change  func()
      current bool
    }{
      {"standing", func() {}, true},
      {"still standing", func() {}, true},
      {"removed", func() { remove(second) }, true},
      {"put back", func() { write(t, second) }, true},
      {"removed again", func() { remove(second) }, true},
      {"still removed", func() {}, false},
    } {
      step.change()
      if got := current(); got != step.current {
        t.Fatalf("%s: the selection is current: %t", step.name, got)
      }
    }

    selection, err := newPluginSelectionInputs(NativePluginSelectionInputs{CompilerFiles: []NativePluginWorkspaceFile{
      observeWorkspaceFile(t, compiler, "stat", ""),
    }})
    if err != nil {
      t.Fatal(err)
    }
    source.selection = selection
    if current = source.polledPluginSelectionCheck(); !current() || current() {
      t.Fatal("a removed binary does not end the session beside a standing compiler")
    }
    remove(compiler)
    if current = source.polledPluginSelectionCheck(); !current() || !current() || !current() {
      t.Fatal("a removed binary ends the session while no compiler is installed")
    }
  })
}
