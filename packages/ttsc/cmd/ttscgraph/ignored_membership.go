package main

import (
  "crypto/sha256"
  "maps"
  "os"
  "path/filepath"
  "slices"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// ignoredMembership is what Git last answered about a session's sources, with
// the state of the files that decided it. No compiler input stands for those
// files, so without them an unchanged request would keep the flags of an older
// .gitignore (samchon/ttsc#2352) or Git configuration (samchon/ttsc#2409).
type ignoredMembership struct {
  // project is the folder whose own place marks none of its sources. The rules
  // that judge it are among those of the sources below it.
  project string

  // files holds each source asked about and whether Git ignores it.
  files map[string]bool

  // answered holds the sources of the last projection, which are a part of
  // files when that projection was partial.
  answered []string

  // rules is the state each deciding file had before Git was asked.
  rules map[string]ignoreRule

  // folders is where each folder on the way to a source led before Git was
  // asked, empty for a plain one. A folder replaced by a link can hold the same
  // text and no rules, while Git judges the source at another place
  // (samchon/ttsc#2500).
  folders map[string]string

  // configurations is what Git's configuration adds for each worktree.
  configurations map[string]graph.GitConfiguration

  // system is where Git keeps the system's configuration, once asked.
  system []string

  // git is the command that answers.
  git graph.GitCommand

  // environment is the variable lookup Git's own process inherits.
  environment func(string) string

  // read reads a configuration or user-wide ignore file.
  read func(string) ([]byte, error)
}

// ignoreRule is one deciding file as it was before Git was asked.
type ignoreRule struct {
  metadata diskMetadata

  // hash is the content of a user-wide file. Such a file can lie on a device
  // whose clock no reference covers, where metadata alone never stands for it.
  hash   [sha256.Size]byte
  hashed bool
}

func newIgnoredMembership(project string) ignoredMembership {
  return ignoredMembership{project: project, git: graph.RunGit, environment: os.Getenv, read: os.ReadFile}
}

// answer asks Git about the sources of a graph being published. A full
// projection replaces what is known; a partial one adds its own sources.
func (m *ignoredMembership) answer(built *graph.Graph, full bool) map[string]bool {
  if full || m.files == nil {
    m.forget()
  }
  sources := graph.PhysicalSources(built)
  m.answered = sources
  ignored := m.judge(sources)
  for _, source := range sources {
    m.files[source] = ignored[source]
  }
  return ignored
}

// forget drops what is known, so that the next question starts anew.
func (m *ignoredMembership) forget() {
  m.files = map[string]bool{}
  m.rules = map[string]ignoreRule{}
  m.folders = map[string]string{}
  m.configurations = map[string]graph.GitConfiguration{}
}

// confirm takes over what another process recorded of its sources, and reports
// whether each folder still leads where it did and Git still answers the same.
func (m *ignoredMembership) confirm(files map[string]bool, folders map[string]string) bool {
  m.forget()
  m.files = files
  if !m.agrees(m.judge(slices.Sorted(maps.Keys(files)))) {
    return false
  }
  for folder, link := range m.folders {
    if folders[folder] != link {
      return false
    }
  }
  return true
}

// agrees reports whether an answer for every known source is the known one.
func (m *ignoredMembership) agrees(ignored map[string]bool) bool {
  for source, known := range m.files {
    if ignored[source] != known {
      return false
    }
  }
  return true
}

// judge records what decides the sources, then asks Git about them.
func (m *ignoredMembership) judge(sources []string) map[string]bool {
  unknown := map[string]bool{}
  for _, source := range sources {
    for folder := filepath.Dir(source); !unknown[folder]; folder = filepath.Dir(folder) {
      if _, known := m.folders[folder]; known {
        break
      }
      unknown[folder] = true
    }
  }
  maps.Copy(m.folders, readLinksOf(slices.Collect(maps.Keys(unknown))))
  paths, worktrees := graph.GitIgnoreInputs(sources)
  for _, top := range worktrees {
    if _, known := m.configurations[top]; !known {
      m.configure(top)
    }
  }
  m.observe(paths, false)
  return graph.GitIgnoredPaths(m.project, sources, m.git)
}

// configure learns the configuration of a worktree. Git names files the
// session did not know, such as an include. Their state is taken and Git is
// asked again, so an edit between the two cannot pass unseen.
func (m *ignoredMembership) configure(top string) {
  if m.system == nil {
    m.system = graph.GitSystemConfiguration(m.git)
  }
  m.observe(graph.GitConfigurationFiles(top, m.system, m.variable), true)
  for {
    configuration := graph.ReadGitConfiguration(top, m.system, m.git, m.variable)
    if m.observe(configuration.Files, true) == 0 {
      m.observe(configuration.Excludes, true)
      m.configurations[top] = configuration
      return
    }
  }
}

// observe records the state of each file not known yet, and counts them. A
// known one keeps its older state: the other sources were judged by it, so a
// move since then must still be found.
func (m *ignoredMembership) observe(paths []string, content bool) int {
  unknown := []string{}
  for _, path := range paths {
    if _, known := m.rules[path]; !known {
      unknown = append(unknown, path)
    }
  }
  for path, metadata := range readDiskMetadataOf(unknown) {
    rule := ignoreRule{metadata: metadata}
    if content && metadata.status == diskFile {
      rule.hash, rule.hashed = m.hash(path)
    }
    m.rules[path] = rule
  }
  return len(unknown)
}

// moved reports whether the published graph may say of a known source what no
// longer holds: whether the current rules judge it differently, or a folder on
// the way to it leads elsewhere. The graph names a source by its physical path,
// so such a folder moves the name whatever Git answers (samchon/ttsc#2750).
//
// Git is asked only when a deciding file is no longer the object it was or was
// written too recently for its metadata to prove that.
func (m *ignoredMembership) moved(disk *diskWitness) bool {
  if len(m.files) == 0 {
    return false
  }
  if !maps.Equal(m.folders, readLinksOf(slices.Collect(maps.Keys(m.folders)))) {
    return true
  }
  moved := map[string]bool{}
  for path, metadata := range readDiskMetadataOf(slices.Collect(maps.Keys(m.rules))) {
    if !m.stands(path, metadata, disk) {
      moved[path] = true
    }
  }
  if len(moved) == 0 {
    return false
  }

  // The files that decide can be others now: a configuration can name another
  // exclude file, and a new repository has rules of its own. A configuration
  // none of whose files moved is not asked for again.
  next := *m
  next.rules = map[string]ignoreRule{}
  next.folders = map[string]string{}
  next.configurations = map[string]graph.GitConfiguration{}
  for top, configuration := range m.configurations {
    if slices.ContainsFunc(configuration.Files, func(path string) bool { return moved[path] }) {
      continue
    }
    next.configurations[top] = configuration
    for _, path := range configuration.Files {
      next.rules[path] = m.rules[path]
    }
    next.observe(configuration.Excludes, true)
  }
  if !m.agrees(next.judge(slices.Sorted(maps.Keys(m.files)))) {
    return true
  }
  *m = next
  return false
}

// stands reports whether a deciding file still is what Git was asked with.
func (m *ignoredMembership) stands(path string, metadata diskMetadata, disk *diskWitness) bool {
  rule := m.rules[path]
  if metadata != rule.metadata || metadata.status == diskUnknown {
    return false
  }
  if metadata.status != diskFile || disk != nil && disk.separable(metadata) {
    return true
  }
  if !rule.hashed {
    return false
  }
  hash, ok := m.hash(path)
  return ok && hash == rule.hash
}

func (m *ignoredMembership) hash(path string) ([sha256.Size]byte, bool) {
  if m.read == nil {
    return [sha256.Size]byte{}, false
  }
  content, err := m.read(path)
  return sha256.Sum256(content), err == nil
}

// variable is a variable of the environment, which a supplied host may lack.
func (m *ignoredMembership) variable(name string) string {
  if m.environment == nil {
    return ""
  }
  return m.environment(name)
}

// readLinksOf reads where each folder leads, empty for one that is no link.
func readLinksOf(folders []string) map[string]string {
  results := make([]string, len(folders))
  forEachConcurrently(len(folders), func(index int) {
    // The error is the answer of a plain or absent folder.
    results[index], _ = os.Readlink(folders[index])
  })
  links := make(map[string]string, len(folders))
  for index, folder := range folders {
    links[folder] = results[index]
  }
  return links
}

func readDiskMetadataOf(paths []string) map[string]diskMetadata {
  results := make([]diskMetadata, len(paths))
  forEachConcurrently(len(paths), func(index int) {
    results[index] = readDiskMetadata(paths[index])
  })
  metadata := make(map[string]diskMetadata, len(paths))
  for index, path := range paths {
    metadata[path] = results[index]
  }
  return metadata
}

// invalidateIgnored records that the next projection must be a full one when
// the ignore rules moved a known source. The Program is reused, as for a
// replaced artifact set, because no compiler input moved.
func (s *graphSession) invalidateIgnored() {
  if s.pending != nil && s.pending.full {
    return
  }
  if s.ignored.moved(s.disk) {
    s.pending = &graphChange{mode: serveModeRebuild, full: true}
  }
}
