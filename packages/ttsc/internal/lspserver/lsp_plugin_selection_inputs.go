package lspserver

import (
  "bytes"
  "crypto/sha256"
  "encoding/base64"
  "encoding/hex"
  "encoding/json"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "unicode/utf8"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// NativePluginSelectionInputs carries the launcher-declared selection baseline
// in the plugin manifest. Host comparisons of reported changes can request a
// restart; the value itself neither observes changes nor authenticates capture.
//
// Both kinds of input travel by directory, each directory with the names of
// the files in it and the digest each had (projectInputReloadFileDigest). A
// descriptor can include missing resolution candidates, while source entries
// describe selected file populations. Normalization resolves directories per
// lane group rather than each filename; a directory occurring in both lanes
// can be queried again. A source directory's listing is an input as
// well, counted by the build's own rule, which the launcher hands over as data
// rather than the host keeping a copy of it.
// Workspace inputs travel with metadata and required digests and add no editor
// watch directories. The project manifest that plugin discovery alone read is
// named with the members discovery reads, which travel as data like the
// build's rules, so an edit of any other member, such as `scripts`, keeps the
// session as it keeps a `ttsc` plugin load.
//
// @evidence contracts/common.md#principled-implementation Directory-grouped filename/digest maps distinguish descriptor candidates from source populations. Workspace entries preserve native metadata and are admitted to the periodic check. A discovery manifest's projection is taken from the bytes its recorded digest names and keeps every occurrence of a discovery member, so it moves whenever what discovery reads may move.
// @evidence contracts/common.md#clear-and-simple-design Build-owned omission and pruning rules travel as data rather than duplicated host build policy.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Launcher-observed inputs and source rules supply the baseline instead of a fixed package-specific list. The wire shape does not prove producer completeness or capture freshness; host normalization and comparisons own its admission.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain directory grouping, missing candidates and listing ownership, with separated member prose under the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation The host validates absolute local directories and recorded file-entry names, then attempts native directory identity with lexical/unknown-case fallback. Base64 preserves POSIX entry bytes outside UTF-8 and exact workspace spellings for native checks. Policy-name lists remain literal entry filters, and sequential comparisons are not an atomic filesystem capture.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
// @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
type NativePluginSelectionInputs struct {
  // DescriptorFiles maps every directory holding a file the plugin load read
  // or probed to the name of each such file, with its digest: the project's
  // config chain, the manifests plugin discovery reads, the descriptors, and
  // what they resolved. Only those files count; the rest of the directory is
  // not an input.
  DescriptorFiles map[string]map[string]string `json:"descriptorFiles,omitempty"`

  // DiscoveryManifests are the descriptor files plugin discovery alone read,
  // the project manifest: each stands while the members of
  // DiscoveryManifestMembers keep their text, though its digest moves.
  DiscoveryManifests []string `json:"discoveryManifests,omitempty"`

  // DiscoveryManifestMembers are the top-level members, lower-cased, that
  // plugin discovery reads from DiscoveryManifests.
  DiscoveryManifestMembers []string `json:"discoveryManifestMembers,omitempty"`

  // RawDescriptorFiles maps base64-encoded POSIX paths that contain non-UTF-8
  // bytes to their entry fingerprints.
  RawDescriptorFiles map[string]string `json:"rawDescriptorFiles,omitempty"`

  // WorkspaceFiles retain external Go toolchain observations for polling.
  WorkspaceFiles []NativePluginWorkspaceFile `json:"workspaceFiles,omitempty"`

  // CompilerFiles are the installed files, and the absent places, that decided
  // which TypeScript compiler the session runs. They are polled alone, because
  // a package manager removes them before it writes their successors.
  CompilerFiles []NativePluginWorkspaceFile `json:"compilerFiles,omitempty"`

  // SourceFiles maps every plugin source directory to the name of every file
  // directly inside it that the build keys on, with its digest. A directory
  // with no such file is present with an empty map.
  SourceFiles map[string]map[string]string `json:"sourceFiles,omitempty"`

  // OmittedNames are the names of files the build never keys on.
  OmittedNames []string `json:"omittedNames,omitempty"`

  // OmittedSuffixes are the suffixes of files the build never keys on.
  OmittedSuffixes []string `json:"omittedSuffixes,omitempty"`

  // PrunedDirectoryNames are the names of directories the build passes over.
  PrunedDirectoryNames []string `json:"prunedDirectoryNames,omitempty"`
}

// pluginSelectionInputs groups accepted entries by attempted directory identity;
// repeated lane groups can perform native queries before sharing the record.
type pluginSelectionInputs struct {
  directories     map[string]*pluginSelectionDirectory
  rawDirectories  []*pluginSelectionDirectory
  rawFiles        map[string]string
  workspaceFiles  []pluginWorkspaceFile
  compilerFiles   []pluginWorkspaceFile
  omittedNames    []string
  omittedSuffixes []string
  prunedNames     []string

  // discoveryMembers are the members a discovery manifest's projection keeps.
  discoveryMembers map[string]bool
}

type pluginSelectionDirectory struct {
  path string

  // files are the recorded digests by name.
  files map[string]string

  // projections are the discovery projections of the files plugin discovery
  // alone read, taken at construction from the bytes their digest names.
  projections map[string]string

  // listing marks a plugin source directory, whose entries are an input by
  // the build's rule, beside the recorded files.
  listing bool
}

// newPluginSelectionInputs resolves inputs. A directory named by both kinds
// holds the files of both and is a source directory.
func newPluginSelectionInputs(
  inputs NativePluginSelectionInputs,
) (pluginSelectionInputs, error) {
  out := pluginSelectionInputs{
    directories:     map[string]*pluginSelectionDirectory{},
    omittedNames:    append([]string(nil), inputs.OmittedNames...),
    omittedSuffixes: append([]string(nil), inputs.OmittedSuffixes...),
    prunedNames:     append([]string(nil), inputs.PrunedDirectoryNames...),
  }
  add := func(lane map[string]map[string]string, listing bool) error {
    for directory, files := range lane {
      if strings.TrimSpace(directory) == "" ||
        !isAbsoluteLocalLSPProjectInputPath(directory, runtime.GOOS) {
        return fmt.Errorf(
          "plugin selection directory %q is not an absolute local path",
          directory,
        )
      }
      resolved := pathidentity.Real(directory)
      key := pathidentity.Key(resolved)
      entry := out.directories[key]
      if entry == nil {
        entry = &pluginSelectionDirectory{
          path:  resolved,
          files: map[string]string{},
        }
        out.directories[key] = entry
        if !utf8.ValidString(resolved) {
          out.rawDirectories = append(out.rawDirectories, entry)
        }
      }
      entry.listing = entry.listing || listing
      for name, digest := range files {
        if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\x00") ||
          (runtime.GOOS == "windows" && strings.ContainsRune(name, '\\')) {
          return fmt.Errorf(
            "plugin selection file %q in %q is not a file name",
            name,
            directory,
          )
        }
        if !validProjectInputFingerprint(digest) {
          return fmt.Errorf(
            "plugin selection file %q in %q has an invalid fingerprint",
            name,
            directory,
          )
        }
        entry.files[name] = digest
      }
    }
    return nil
  }
  if err := add(inputs.DescriptorFiles, false); err != nil {
    return pluginSelectionInputs{}, err
  }
  if err := add(inputs.SourceFiles, true); err != nil {
    return pluginSelectionInputs{}, err
  }
  if err := out.holdDiscoveryManifests(inputs); err != nil {
    return pluginSelectionInputs{}, err
  }
  if len(inputs.RawDescriptorFiles) != 0 {
    out.rawFiles = make(map[string]string, len(inputs.RawDescriptorFiles))
  }
  for encoded, digest := range inputs.RawDescriptorFiles {
    decoded, err := base64.StdEncoding.DecodeString(encoded)
    location := string(decoded)
    if err != nil || base64.StdEncoding.EncodeToString(decoded) != encoded ||
      runtime.GOOS == "windows" || utf8.ValidString(location) ||
      !isAbsoluteLocalLSPProjectInputPath(location, runtime.GOOS) ||
      filepath.Clean(location) != location || !validProjectInputFingerprint(digest) {
      return pluginSelectionInputs{}, fmt.Errorf("invalid raw plugin selection fingerprint for %q", encoded)
    }
    out.rawFiles[location] = digest
  }
  for _, wire := range inputs.WorkspaceFiles {
    file, err := newPluginWorkspaceFile(wire)
    if err != nil {
      return pluginSelectionInputs{}, err
    }
    out.workspaceFiles = append(out.workspaceFiles, file)
  }
  for _, wire := range inputs.CompilerFiles {
    file, err := newPluginWorkspaceFile(wire)
    if err != nil {
      return pluginSelectionInputs{}, err
    }
    out.compilerFiles = append(out.compilerFiles, file)
  }
  return out, nil
}

// watchDirectories are the directories whose entries an observer of the
// selection has to hear.
func (inputs pluginSelectionInputs) watchDirectories() []string {
  out := make([]string, 0, len(inputs.directories))
  for _, directory := range inputs.directories {
    if utf8.ValidString(directory.path) {
      out = append(out, directory.path)
    }
  }
  return out
}

// current reports whether every directory still holds what the selection was
// loaded from. The compiler files are left to compilerReplacement: refusing a
// session over them at its start would leave the editor without a server in the
// middle of an install.
func (inputs pluginSelectionInputs) current() bool {
  for _, directory := range inputs.directories {
    if !inputs.directoryCurrent(directory) {
      return false
    }
  }
  if !inputs.rawFilesCurrent() {
    return false
  }
  var buffer []byte
  for _, file := range inputs.workspaceFiles {
    if !file.currentWithBuffer(&buffer) {
      return false
    }
  }
  return true
}

// rawSelectionCurrent checks the directory groups and files that cannot be
// watched through Unicode LSP notifications.
func (inputs pluginSelectionInputs) rawSelectionCurrent() bool {
  for _, directory := range inputs.rawDirectories {
    if !inputs.directoryCurrent(directory) {
      return false
    }
  }
  return inputs.rawFilesCurrent()
}

// rawFilesCurrent checks the individually transported POSIX byte paths.
func (inputs pluginSelectionInputs) rawFilesCurrent() bool {
  for location, digest := range inputs.rawFiles {
    if projectInputReloadFileDigest(location) != digest {
      return false
    }
  }
  return true
}

// matchesChange reports whether a change to location changes the selection:
// whether a directory it can affect no longer holds what the selection was
// loaded from. A change affects the directory holding location, and every
// directory at or below location, which a client may report as one change
// when a tree appears or disappears at once.
//
// probes holds each directory's verdict, so changes to one directory read it
// once.
func (inputs pluginSelectionInputs) matchesChange(probes *projectInputProbes, location string) bool {
  if len(inputs.directories) == 0 {
    return false
  }
  native := pathidentity.Plain(location)
  changed := probes.pathKey(probes.realPath(native))
  parent := probes.pathKey(probes.realPath(filepath.Dir(native)))
  within := strings.TrimRight(changed, "/") + "/"
  for key, directory := range inputs.directories {
    if key != parent && key != changed && !strings.HasPrefix(key, within) {
      continue
    }
    if !probeOnce(probes, probes.directories, directory, func() bool { return inputs.directoryCurrent(directory) }) {
      return true
    }
  }
  return false
}

// directoryCurrent reports whether directory holds what the selection was
// loaded from: every recorded file with its digest, a missing one still
// missing, and for a source directory, by the build's rule, no other file the
// build keys on and no subdirectory the build would read that was not a
// source directory then.
func (inputs pluginSelectionInputs) directoryCurrent(
  directory *pluginSelectionDirectory,
) bool {
  for name, digest := range directory.files {
    location := filepath.Join(directory.path, name)
    if projectInputReloadFileDigest(location) == digest {
      continue
    }
    // A manifest discovery alone read stands while what discovery reads holds.
    if projection, ok := directory.projections[name]; ok {
      if current, ok := inputs.discoveryManifestProjection(location, ""); ok &&
        current == projection {
        continue
      }
    }
    return false
  }
  if !directory.listing {
    return true
  }
  entries, err := os.ReadDir(directory.path)
  if err != nil {
    return false
  }
  for _, entry := range entries {
    name := entry.Name()
    link := projectInputEntryIsLink(
      filepath.Join(directory.path, name),
      entry.Type(),
    )
    // A directory, or a link standing where one would, that the build
    // passes over, as its own walk skips it.
    if (entry.IsDir() || link) && inputs.pruned(name) {
      continue
    }
    if entry.IsDir() {
      if !inputs.knownSource(filepath.Join(directory.path, name)) {
        return false
      }
      continue
    }
    if inputs.omitted(name) {
      continue
    }
    // Any other link is one the build refuses, which a new selection has to
    // report; any other irregular entry is none the build reads.
    if link {
      return false
    }
    if !entry.Type().IsRegular() {
      continue
    }
    if !directory.has(name) {
      return false
    }
  }
  return true
}

// holdDiscoveryManifests records the discovery projection of each descriptor
// file plugin discovery alone read, from bytes whose digest is still the one
// the launcher recorded. A manifest whose bytes moved before construction, a
// link, or text that has no projection keeps its whole digest, so its next
// change ends the session as any input's does.
func (inputs *pluginSelectionInputs) holdDiscoveryManifests(
  wire NativePluginSelectionInputs,
) error {
  if len(wire.DiscoveryManifests) == 0 {
    return nil
  }
  if len(wire.DiscoveryManifestMembers) == 0 {
    return fmt.Errorf("discovery manifests arrived without their members")
  }
  inputs.discoveryMembers = make(map[string]bool, len(wire.DiscoveryManifestMembers))
  for _, member := range wire.DiscoveryManifestMembers {
    inputs.discoveryMembers[strings.ToLower(member)] = true
  }
  for _, manifest := range wire.DiscoveryManifests {
    if strings.TrimSpace(manifest) == "" ||
      !isAbsoluteLocalLSPProjectInputPath(manifest, runtime.GOOS) {
      return fmt.Errorf(
        "discovery manifest %q is not an absolute local path",
        manifest,
      )
    }
    directory := inputs.directories[pathidentity.Key(
      pathidentity.Real(filepath.Dir(manifest)),
    )]
    name := filepath.Base(manifest)
    if directory == nil {
      continue
    }
    digest, ok := directory.files[name]
    if !ok {
      continue
    }
    projection, ok := inputs.discoveryManifestProjection(
      filepath.Join(directory.path, name),
      digest,
    )
    if !ok {
      continue
    }
    if directory.projections == nil {
      directory.projections = map[string]string{}
    }
    directory.projections[name] = projection
  }
  return nil
}

// discoveryManifestProjection is the discovery projection of the regular file
// at location, or false when it is missing, a link or not projectable, or when
// digest is given and its bytes no longer have it (projectInputReloadFileDigest
// of a regular file). The digest and the projection come from one read of one
// opened file, opened as the digest opens it, so a FIFO swapped in never
// blocks the host and a file replaced after the lstat is refused.
func (inputs pluginSelectionInputs) discoveryManifestProjection(
  location string,
  digest string,
) (string, bool) {
  native := pathidentity.Plain(location)
  info, err := os.Lstat(native)
  if err != nil || !info.Mode().IsRegular() ||
    projectInputEntryIsLink(native, info.Mode()) {
    return "", false
  }
  file, err := openProjectInputFingerprintFile(native)
  if err != nil {
    return "", false
  }
  defer file.Close()
  opened, err := file.Stat()
  if err != nil || !opened.Mode().IsRegular() || !os.SameFile(info, opened) {
    return "", false
  }
  content, err := io.ReadAll(file)
  if err != nil {
    return "", false
  }
  if digest != "" {
    whole := sha256.New()
    whole.Write([]byte("file\x00"))
    whole.Write(content)
    if hex.EncodeToString(whole.Sum(nil)) != digest {
      return "", false
    }
  }
  return projectDiscoveryManifest(content, inputs.discoveryMembers)
}

// projectDiscoveryManifest hashes the text of every top-level member of a JSON
// object whose name, lower-cased, is one of members, in source order with
// duplicates kept, or reports false for text that is not exactly one JSON
// object. Any edit inside such a member changes it, under any letter case,
// escape or duplicate rule its reader applies, so only a member the reader
// never reads can change without changing it. A leading UTF-8 byte order mark
// is skipped, as the launcher's projection skips it; text that is not valid
// UTF-8, UTF-16 included, has none there and none here.
func projectDiscoveryManifest(
  content []byte,
  members map[string]bool,
) (string, bool) {
  content = bytes.TrimPrefix(content, []byte{0xEF, 0xBB, 0xBF})
  if !utf8.Valid(content) {
    return "", false
  }
  decoder := json.NewDecoder(bytes.NewReader(content))
  if token, err := decoder.Token(); err != nil || token != json.Delim('{') {
    return "", false
  }
  digest := sha256.New()
  for decoder.More() {
    token, err := decoder.Token()
    if err != nil {
      return "", false
    }
    // The decoder takes nothing but a string for a name.
    name, _ := token.(string)
    var value json.RawMessage
    if err := decoder.Decode(&value); err != nil {
      return "", false
    }
    if members[strings.ToLower(name)] {
      fmt.Fprintf(digest, "%d:%s%d:", len(name), name, len(value))
      digest.Write(value)
    }
  }
  if token, err := decoder.Token(); err != nil || token != json.Delim('}') {
    return "", false
  }
  if _, err := decoder.Token(); err != io.EOF {
    return "", false
  }
  return hex.EncodeToString(digest.Sum(nil)), true
}

// knownSource reports whether location is one of the source directories.
func (inputs pluginSelectionInputs) knownSource(location string) bool {
  directory, ok := inputs.directories[pathidentity.Key(
    pathidentity.Real(location),
  )]
  return ok && directory.listing
}

func (inputs pluginSelectionInputs) omitted(name string) bool {
  for _, omitted := range inputs.omittedNames {
    if name == omitted {
      return true
    }
  }
  for _, suffix := range inputs.omittedSuffixes {
    if strings.HasSuffix(name, suffix) {
      return true
    }
  }
  return false
}

func (inputs pluginSelectionInputs) pruned(name string) bool {
  for _, pruned := range inputs.prunedNames {
    if name == pruned {
      return true
    }
  }
  return false
}

// has reports whether a file is recorded under the name a listing spells, by
// the case semantics of the directory itself (pathidentity.Key): a Windows
// directory opted into case sensitivity, or a case-sensitive macOS volume,
// holds Foo.go and foo.go as two files, and folding by platform alone would take
// a new foo.go for the recorded Foo.go.
func (directory *pluginSelectionDirectory) has(name string) bool {
  if _, ok := directory.files[name]; ok {
    return true
  }
  key := pathidentity.Key(filepath.Join(directory.path, name))
  for candidate := range directory.files {
    if pathidentity.Key(filepath.Join(directory.path, candidate)) == key {
      return true
    }
  }
  return false
}
