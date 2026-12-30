package lspserver

import (
  "crypto/sha256"
  "encoding/base64"
  "encoding/hex"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "strings"
  "unicode/utf8"
)

// NativePluginWorkspaceFile carries one launcher observation. A stat can
// require SHA-256 of file bytes or of direct directory names and kinds.
// The base64 path can name an undecodable POSIX entry or retain meaningful
// lexical parent components. An absent mode denotes an unavailable observation.
//
// @evidence contracts/common.md#principled-implementation The operation and mode select metadata, file contents or a directory listing. Digest checks supplement the original metadata.
// @evidence contracts/common.md#clear-and-simple-design The launcher adds a digest to the same stat row only when the SDK clock cannot establish freshness.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Native polling compares the supplied baseline and does not replace it with a fresh baseline.
// @evidence contracts/common.md#meaningful-documentation Identifies the native path encoding and missing marker.
// @evidence contracts/portability.md#os-neutral-implementation Linux, macOS and Windows compare native file identity and change time. Other hosts compare their available portable facts and retain the observed Go file identity.
// @evidenceExclude contracts/performance.md#efficient-algorithms The wire shape chooses no computation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The wire shape stores one session baseline.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The session owns the transported entries.
type NativePluginWorkspaceFile struct {
  Path     string  `json:"path"`
  Kind     string  `json:"kind"`
  Digest   string  `json:"digest,omitempty"`
  Mode     *uint32 `json:"mode,omitempty"`
  Modified string  `json:"modified,omitempty"`
  Size     string  `json:"size,omitempty"`
  Changed  string  `json:"changed,omitempty"`
  Device   string  `json:"device,omitempty"`
  Inode    string  `json:"inode,omitempty"`
  Owner    string  `json:"owner,omitempty"`
  Group    string  `json:"group,omitempty"`
  Physical string  `json:"physical,omitempty"`
  Target   string  `json:"target,omitempty"`
}

type pluginWorkspaceFile struct {
  NativePluginWorkspaceFile
  location string
  physical string
  target   string
  initial  os.FileInfo
}

func (input pluginWorkspaceFile) current() bool {
  var buffer []byte
  return input.currentWithBuffer(&buffer)
}

// The launcher retains byte and listing checks on devices whose timestamps
// cannot distinguish successive writes (#3382). Only those rows require more
// than metadata. Each pass shares one lazy copy buffer across regular files.
func (input pluginWorkspaceFile) currentWithBuffer(buffer *[]byte) bool {
  if !input.metadataCurrent() {
    return false
  }
  return input.digestCurrent(buffer)
}

func (input pluginWorkspaceFile) digestCurrent(buffer *[]byte) bool {
  if input.Digest == "" {
    return true
  }
  digest := sha256.New()
  if *input.Mode&0o170000 == 0o040000 {
    // Match PluginBuildEnvironmentWitness.listingSignature. ReadDir sorts
    // native names by bytes. Keep the directory's original path spelling.
    entries, err := os.ReadDir(input.location)
    if err != nil {
      return false
    }
    for _, entry := range entries {
      kind := byte('o')
      switch {
      case entry.IsDir():
        kind = 'd'
      case entry.Type().IsRegular():
        kind = 'f'
      case projectInputEntryIsLink(input.location+string(os.PathSeparator)+entry.Name(), entry.Type()):
        kind = 'l'
      }
      digest.Write([]byte{kind})
      digest.Write([]byte(entry.Name()))
      digest.Write([]byte{0})
    }
  } else {
    file, err := openProjectInputFingerprintFile(input.location)
    if err != nil {
      return false
    }
    defer file.Close()
    if info, err := file.Stat(); err != nil || !info.Mode().IsRegular() {
      return false
    }
    if *buffer == nil {
      // io.Copy's default size. Hide File.WriteTo so it uses our buffer.
      *buffer = make([]byte, 32*1024)
    }
    if _, err := io.CopyBuffer(digest, struct{ io.Reader }{file}, *buffer); err != nil {
      return false
    }
  }
  return hex.EncodeToString(digest.Sum(nil)) == input.Digest
}

// compilerReplacement describes the compiler installed in place of the one the
// session runs, or is empty while there is none (samchon/ttsc#2832). A file
// that stood at the selection and is gone now belongs to an unfinished install,
// where a new session would find no compiler, unless its whole installation is
// gone. The caller compares two descriptions, since a file still being written
// changes between them.
func (inputs pluginSelectionInputs) compilerReplacement() string {
  var buffer []byte
  var replacement strings.Builder
  for _, file := range inputs.compilerFiles {
    if file.currentWithBuffer(&buffer) {
      continue
    }
    info, err := os.Stat(file.location)
    if err != nil {
      if file.Mode != nil && !installationRemoved(file.location) {
        return ""
      }
      continue
    }
    fmt.Fprintf(&replacement, "%s\x00%d\x00%d\x00", file.location, info.Size(), info.ModTime().UnixNano())
  }
  return replacement.String()
}

// compilerStands reports whether the compiler the session runs is still the
// installed one.
func (inputs pluginSelectionInputs) compilerStands() bool {
  var buffer []byte
  for _, file := range inputs.compilerFiles {
    if !file.currentWithBuffer(&buffer) {
      return false
    }
  }
  return true
}

// pluginBinaries returns the files of the session's plugins, each once. A
// command that the system looks up by name has no file to watch.
func (s *NativePluginSource) pluginBinaries() []string {
  var out []string
  for _, plugin := range s.plugins {
    if filepath.IsAbs(plugin.Binary) && !slices.Contains(out, plugin.Binary) {
      out = append(out, plugin.Binary)
    }
  }
  return out
}

func anyRemoved(files []string) bool {
  return slices.ContainsFunc(files, func(file string) bool {
    _, err := os.Stat(file)
    return os.IsNotExist(err)
  })
}

// installationRemoved reports whether the node_modules directory that held
// location is gone. pnpm gives each version one of its own, where the next
// version is never written (samchon/ttsc#2868).
func installationRemoved(location string) bool {
  for directory := filepath.Dir(location); ; {
    if filepath.Base(directory) == "node_modules" {
      _, err := os.Stat(directory)
      return os.IsNotExist(err)
    }
    parent := filepath.Dir(directory)
    if parent == directory {
      return false
    }
    directory = parent
  }
}

// Decode the exact absolute pathname without cleaning its parent components.
func newPluginWorkspaceFile(wire NativePluginWorkspaceFile) (pluginWorkspaceFile, error) {
  native, err := base64.StdEncoding.Strict().DecodeString(wire.Path)
  location := string(native)
  if err != nil || base64.StdEncoding.EncodeToString(native) != wire.Path ||
    !isAbsoluteLocalLSPProjectInputPath(location, runtime.GOOS) ||
    (runtime.GOOS == "windows" && !utf8.Valid(native)) {
    return pluginWorkspaceFile{}, fmt.Errorf("invalid workspace selection path %q", wire.Path)
  }
  if wire.Kind != "stat" && wire.Kind != "directory" && wire.Kind != "link" {
    return pluginWorkspaceFile{}, fmt.Errorf("invalid workspace selection kind %q", wire.Kind)
  }
  if wire.Digest != "" && (wire.Kind != "stat" || wire.Mode == nil ||
    (*wire.Mode&0o170000 != 0o100000 && *wire.Mode&0o170000 != 0o040000) ||
    !validProjectInputFingerprint(wire.Digest)) {
    return pluginWorkspaceFile{}, fmt.Errorf("invalid workspace selection digest for %q", wire.Path)
  }
  target, err := base64.StdEncoding.Strict().DecodeString(wire.Target)
  if err != nil || base64.StdEncoding.EncodeToString(target) != wire.Target ||
    (wire.Mode != nil && wire.Kind == "link" && len(target) == 0) ||
    (wire.Kind != "link" && wire.Target != "") {
    return pluginWorkspaceFile{}, fmt.Errorf("invalid workspace selection link for %q", wire.Path)
  }
  physical, err := base64.StdEncoding.Strict().DecodeString(wire.Physical)
  if err != nil || base64.StdEncoding.EncodeToString(physical) != wire.Physical ||
    (wire.Physical != "" && (wire.Kind != "directory" || wire.Mode == nil ||
      !isAbsoluteLocalLSPProjectInputPath(string(physical), runtime.GOOS) ||
      (runtime.GOOS == "windows" && !utf8.Valid(physical)))) {
    return pluginWorkspaceFile{}, fmt.Errorf("invalid workspace selection physical path for %q", wire.Path)
  }
  out := pluginWorkspaceFile{NativePluginWorkspaceFile: wire, location: location, physical: string(physical), target: string(target)}
  out.initial = initialWorkspaceFileIdentity(out)
  return out, nil
}
