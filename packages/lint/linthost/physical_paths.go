package linthost

import (
  "io/fs"
  "maps"
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "strings"
  "weak"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// physicalPaths resolves Program files to their physical paths. Files share far
// fewer directories, so it resolves each directory once and reads which of its
// entries are links; every other file is its directory joined with its name.
//
// The answers survive an update that rebuilds the Program. Nothing reports every
// link a path runs through, so the first use in the next generation asks each
// path component once whether it leads elsewhere now, and resolves a directory
// again only if one does or did. A reload starts with a new index.
type physicalPaths struct {
  generation  uint64
  directories map[string]*physicalDirectory
  // Only linked directories need a reverse entry. The physical spelling
  // itself is already indexed by directories (#3231).
  aliases map[string]map[string]*physicalDirectory
  // A change report names edits, not the imports of the next borrowed Program.
  borrowed weak.Pointer[shimcompiler.Program]
  // files holds the files that no directory answers: links, missing files and
  // spellings that differ from the directory entry.
  files map[string]string
  // open holds the files whose answer an event of this generation dropped.
  open map[string]struct{}
  // bases holds this generation's answers for the directories that config
  // patterns are relative to. They need no listing.
  bases map[string]string
  // links holds this generation's answers per path component.
  links map[string]bool
  work  physicalPathWork
  // prepared and preparedGeneration name the generation prepare answered.
  prepared           bool
  preparedGeneration uint64
  // snapshot is the last answer of current, which stands while settled.
  snapshot *pathLinks
  settled  bool
}

// physicalPathWork counts the filesystem work of a physicalPaths. A resolved
// directory is listed too, so listings counts only those of the kept ones. names
// counts the reported names asked what they are now, which a known source is not.
type physicalPathWork struct{ directories, listings, files, components, bases, names int }

// physicalEntry identifies one name in a directory reached by several paths.
// Distinct spellings of the name can coexist on a case-sensitive volume.
type physicalEntry struct{ directory, name string }

type physicalDirectory struct {
  // generation last confirmed physical.
  generation uint64
  physical   string
  // linked marks a path that some component changes.
  linked bool
  // plain holds the entries that were no links when listed, as the directory
  // spells them. False marks one that an event named since, which answers again
  // once it proved to be no link. The map is nil until confirm lists the
  // directory again.
  plain map[string]bool
}

func newPhysicalPaths() *physicalPaths {
  return &physicalPaths{
    directories: map[string]*physicalDirectory{},
    files:       map[string]string{},
    open:        map[string]struct{}{},
    bases:       map[string]string{},
    links:       map[string]bool{},
  }
}

// advance starts a generation, whose first use confirms what it reuses.
func (p *physicalPaths) advance() {
  p.generation++
  clear(p.files)
  clear(p.open)
  clear(p.bases)
  clear(p.links)
  p.settled = false
}

// advanceUnlisted starts a generation in which any known file can have become a
// link, so its first use also lists the directories it keeps.
func (p *physicalPaths) advanceUnlisted() {
  p.advance()
  for _, directory := range p.directories {
    directory.plain = nil
  }
}

// forget drops the answers of the files that events named, also under the other
// known paths of their directories, and those of the links that can lead through
// them. A link through a file has the answer of that file, in the letter case of
// its own text. One that answers itself can belong to a loop, and a file without
// an answer can be in the way of any link.
//
// It returns the dropped answers of the named files and of the links.
func (p *physicalPaths) forget(files ...string) map[string]string {
  if len(files) == 0 {
    return nil
  }
  p.settled = false
  before, known := make(map[string]string, len(files)), true
  targets, names := make(map[string]struct{}, len(files)), map[string][]string{}
  seen := map[physicalEntry]struct{}{}
  for _, file := range files {
    if answer, ok := p.known(file); ok {
      before[file] = answer
      targets[strings.ToLower(answer)] = struct{}{}
    } else {
      known = false
    }
    physical := filepath.Dir(file)
    if directory := p.directories[physical]; directory != nil {
      physical = directory.physical
    }
    // Visit all aliases once per distinct entry (#3231). A directory
    // without aliases needs no additional index.
    name := filepath.Base(file)
    if len(p.aliases[physical]) != 0 {
      key := physicalEntry{physical, name}
      if _, duplicate := seen[key]; duplicate {
        continue
      }
      seen[key] = struct{}{}
    }
    names[physical] = append(names[physical], name)
  }
  for file, answer := range p.files {
    if _, through := targets[strings.ToLower(answer)]; known && !through && answer != file {
      continue
    }
    before[file] = answer
    p.open[file] = struct{}{}
    delete(p.files, file)
  }
  for physical, reported := range names {
    p.eachDirectory(physical, func(path string, directory *physicalDirectory) {
      invalidate := func(name string) {
        directory.plain[name] = false
        p.open[filepath.Join(path, name)] = struct{}{}
      }
      var ambiguous map[string]struct{}
      for _, name := range reported {
        if _, listed := directory.plain[name]; listed {
          invalidate(name)
        } else if isLintSourceFileName(name) {
          // A watch can spell a file differently from its directory. Group
          // these misses so one batch walks the listing at most once.
          if ambiguous == nil {
            ambiguous = map[string]struct{}{}
          }
          ambiguous[strings.ToLower(name)] = struct{}{}
        }
      }
      if len(ambiguous) != 0 {
        for name := range directory.plain {
          if _, possible := ambiguous[strings.ToLower(name)]; possible {
            invalidate(name)
          }
        }
      }
    })
  }
  return before
}

// eachDirectory visits exactly the spellings of one physical directory.
func (p *physicalPaths) eachDirectory(physical string, visit func(string, *physicalDirectory)) {
  if directory := p.directories[physical]; directory != nil && !directory.linked {
    visit(physical, directory)
  }
  for path, alias := range p.aliases[physical] {
    visit(path, alias)
  }
}

// dropDirectory retires both directions together, including on link retargets.
func (p *physicalPaths) dropDirectory(path string) {
  if directory := p.directories[path]; directory != nil && directory.linked {
    aliases := p.aliases[directory.physical]
    delete(aliases, path)
    if len(aliases) == 0 {
      delete(p.aliases, directory.physical)
    }
  }
  delete(p.directories, path)
}

// follow admits a report of what changed since the last use. Each named path
// loses its own answer. A name that is or holds a known directory can move every
// path below it, so the next use confirms the directories again and lists those
// the name covers. Any other name that is no source confirms them too, unless it
// is a regular file, such as an edited config or document. So does a directory
// with the name of a source, such as the package chart.js. An incomplete report
// can hide a known file that became a link. So can a source of an unknown
// directory, which may be another path of a known one. The next use then lists
// them all.
//
// It reports whether the answer of a source can have moved. Where only the named
// files and the links through them can have, it resolves those again to tell.
func (p *physicalPaths) follow(complete bool, changed []string) (moved bool) {
  confirm, list := false, !complete
  names := make([]string, 0, len(changed))
  covered := make(map[string]bool, len(changed))
  for _, location := range changed {
    path, ok := residentCheckPath(location)
    if !ok {
      list = true
      continue
    }
    covered[path] = true
    names = append(names, path)
    parent := filepath.Dir(path)
    directory := p.directories[parent]
    if directory != nil && directory.linked {
      // A replaced subtree may only have members under its physical
      // spelling. Keep the entry name even if it disappeared (#3231).
      covered[filepath.Join(directory.physical, filepath.Base(path))] = true
    }
    if isLintSourceFileName(path) {
      if directory == nil {
        moved, list = true, true
      } else if _, known := p.known(path); !known {
        moved = true
        p.work.names++
        info, err := os.Stat(path)
        confirm = confirm || err != nil || info.IsDir()
      }
      continue
    }
    p.work.names++
    info, err := os.Lstat(path)
    if err == nil && info.Mode().IsRegular() {
      continue
    }
    confirm = true
    if directory == nil {
      // A parent outside the source set can alias a known directory.
      if physical := realProjectPath(parent); physical != parent {
        entry := filepath.Join(physical, filepath.Base(path))
        covered[entry] = true
        names = append(names, entry)
      }
    }
  }
  if len(covered) == 0 && !list {
    return false
  }
  before := p.forget(names...)
  if list {
    p.advanceUnlisted()
    return true
  }
  if p.unlist(covered) || confirm {
    p.advance()
    return true
  }
  if moved || len(before) == 0 {
    return moved
  }
  p.answer(slices.Collect(maps.Keys(before)), physicalPathWorkers())
  for file, answer := range before {
    if now, _ := p.known(file); now != answer {
      return true
    }
  }
  return false
}

// unlist drops the listing of each directory that a path of covered is or holds,
// and reports whether it covers a source directory or a base. It adds the paths
// it asked about to covered.
func (p *physicalPaths) unlist(covered map[string]bool) bool {
  if len(covered) == 0 {
    return false
  }
  var below func(path string) bool
  below = func(path string) bool {
    answer, asked := covered[path]
    if !asked {
      parent := filepath.Dir(path)
      answer = parent != path && below(parent)
      covered[path] = answer
    }
    return answer
  }
  found := false
  for path, directory := range p.directories {
    if below(path) || below(directory.physical) {
      directory.plain = nil
      found = true
    }
  }
  for path, physical := range p.bases {
    found = found || below(path) || below(physical)
  }
  return found
}

// known returns the current generation's answer without any filesystem work.
func (p *physicalPaths) known(absolute string) (string, bool) {
  if resolved, ok := p.files[absolute]; ok {
    return resolved, true
  }
  parent := filepath.Dir(absolute)
  directory := p.directories[parent]
  if directory == nil || directory.generation != p.generation {
    return "", false
  }
  name := filepath.Base(absolute)
  if !directory.plain[name] {
    return "", false
  }
  if directory.physical == parent {
    return absolute, true
  }
  return filepath.Join(directory.physical, name), true
}

func (p *physicalPaths) resolve(absolute string) string {
  if resolved, ok := p.known(absolute); ok {
    return resolved
  }
  p.confirm([]string{filepath.Dir(absolute)}, 1)
  if resolved, ok := p.known(absolute); ok {
    return resolved
  }
  p.answer([]string{absolute}, 1)
  resolved, _ := p.known(absolute)
  return resolved
}

// base returns the physical path of a directory that config patterns are
// relative to. It asks once per generation.
func (p *physicalPaths) base(directory string) string {
  if physical, ok := p.bases[directory]; ok {
    return physical
  }
  var physical string
  if source := p.directories[directory]; source != nil && source.generation == p.generation {
    physical = source.physical
  } else {
    physical = realProjectPath(directory)
    p.work.bases++
  }
  p.bases[directory] = physical
  if physical != directory {
    p.settled = false
  }
  return physical
}

// current returns the paths of this generation that differ from their names,
// and the same pointer while they do not move. Only a file that an event named,
// or one that no directory answers, can still be open, and the walk over the
// sources that precedes this call usually answered it.
func (p *physicalPaths) current() *pathLinks {
  if p.settled {
    return p.snapshot
  }
  var open []string
  for file := range p.open {
    if _, ok := p.known(file); !ok {
      open = append(open, file)
    }
  }
  clear(p.open)
  if len(open) != 0 {
    p.answer(open, physicalPathWorkers())
  }
  next := &pathLinks{Directories: map[string]string{}, Files: map[string]string{}}
  for path, physical := range p.bases {
    if physical != path {
      next.Directories[path] = physical
    }
  }
  for path, directory := range p.directories {
    if directory.generation == p.generation && directory.physical != path {
      next.Directories[path] = directory.physical
    }
  }
  for file, physical := range p.files {
    if next.file(file) != physical {
      next.Files[file] = physical
    }
  }
  if len(next.Directories) == 0 && len(next.Files) == 0 {
    next = nil
  }
  if !next.equal(p.snapshot) {
    p.snapshot = next
  }
  p.settled = true
  return p.snapshot
}

// answer resolves files that their directories, already confirmed, leave open.
// One that proved to be no link is none under the other known paths of its
// directory either.
func (p *physicalPaths) answer(files []string, workers int) {
  p.settled = false
  if len(files) < 2 || len(p.aliases) == 0 {
    p.answerEntries(files, workers)
    return
  }
  // All callers give us a private work list. Ask one spelling of a
  // previously ordinary entry first. Only a still-ordinary answer can
  // settle the other spellings. Links and missing files may differ.
  seen := map[physicalEntry]struct{}{}
  var pending []string
  first := files[:0]
  for _, file := range files {
    directory := p.directories[filepath.Dir(file)]
    if directory != nil && directory.generation == p.generation && len(p.aliases[directory.physical]) != 0 {
      name := filepath.Base(file)
      if _, listed := directory.plain[name]; listed {
        key := physicalEntry{directory.physical, name}
        if _, duplicate := seen[key]; duplicate {
          pending = append(pending, file)
          continue
        }
        seen[key] = struct{}{}
      }
    }
    first = append(first, file)
  }
  p.answerEntries(first, workers)
  pending = slices.DeleteFunc(pending, func(file string) bool {
    _, known := p.known(file)
    return known
  })
  if len(pending) != 0 {
    p.answerEntries(pending, workers)
  }
}

// answerEntries reads each unsettled spelling once and shares a confirmed
// ordinary entry across the listings of its physical directory.
func (p *physicalPaths) answerEntries(files []string, workers int) {
  resolved, plain := make([]string, len(files)), make([]bool, len(files))
  runWorkers(workers, len(files), func(i int) {
    resolved[i] = realProjectPath(files[i])
    info, err := os.Lstat(files[i])
    plain[i] = err == nil && info.Mode().IsRegular()
  })
  p.work.files += len(files)
  for i, file := range files {
    parent, name := filepath.Dir(file), filepath.Base(file)
    if directory := p.directories[parent]; plain[i] && directory != nil && resolved[i] == filepath.Join(directory.physical, name) {
      if directory.plain[name] {
        // A preceding answer in this batch already restored the entry.
        continue
      }
      if _, listed := directory.plain[name]; !listed {
        p.relist(parent, name)
      }
      if _, listed := directory.plain[name]; listed {
        p.eachDirectory(directory.physical, func(_ string, alias *physicalDirectory) {
          if _, listed := alias.plain[name]; listed {
            alias.plain[name] = true
          }
        })
        continue
      }
    }
    p.files[file] = resolved[i]
  }
}

// relist refreshes the directory when an import reaches a new ordinary file.
// Keep outstanding questions open until their own path resolution finishes.
// Retire deleted names on the same read so case checks and retained keys depend
// on the current listing even when generated sources rotate forever (#3334).
//
// @evidence contracts/common.md#principled-implementation Reconcile exact names on every listed alias. Preserve each existing entry's pending or confirmed state.
// @evidence contracts/common.md#clear-and-simple-design The index owns the listing and its reverse aliases. File exceptions remain with answerEntries.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The same listing rules apply to all callers and names.
// @evidence contracts/common.md#meaningful-documentation A generation mismatch or another case spelling leaves this file to its individual answer.
// @evidence contracts/portability.md#os-neutral-implementation ReadDir supplies each native spelling. EqualFold can avoid a read but cannot grant a plain answer for a different name.
// @evidence contracts/performance.md#efficient-algorithms One scan checks case variants. A refresh visits the old and new names once per listed spelling of this parent.
// @evidence contracts/performance.md#reuse-equivalent-work All aliases share one read. A listed name needs no refresh in answerEntries.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each refreshed map keeps only current ordinary names. The index drops the map when its directory leaves the Program.
func (p *physicalPaths) relist(path, name string) {
  directory := p.directories[path]
  if directory.generation != p.generation {
    return
  }
  for listed := range directory.plain {
    if strings.EqualFold(listed, name) {
      return
    }
  }
  entries := plainEntries(path)
  p.work.listings++
  // A successful listing of a stable directory includes the ordinary file
  // that prompted this read. An empty result can mean the read failed.
  if len(entries) == 0 {
    return
  }
  p.eachDirectory(directory.physical, func(_ string, alias *physicalDirectory) {
    if alias.plain == nil {
      return
    }
    for entry := range alias.plain {
      if !entries[entry] {
        delete(alias.plain, entry)
      }
    }
    for entry := range entries {
      if _, listed := alias.plain[entry]; !listed {
        alias.plain[entry] = true
      }
    }
  })
}

// prepare answers every file of one Program on at most workers goroutines and
// drops the directories none of them is in.
func (p *physicalPaths) prepare(files []string, workers int) {
  // A borrowed membership can change within a generation. Keep only the
  // exceptional answers and pending questions that still have a consumer.
  var departed map[string]struct{}
  if len(p.files)+len(p.open) != 0 {
    departed = make(map[string]struct{}, len(p.files)+len(p.open))
    for file := range p.files {
      departed[file] = struct{}{}
    }
    for file := range p.open {
      departed[file] = struct{}{}
    }
  }
  seen := make(map[string]struct{}, len(p.directories))
  var parents []string
  for _, file := range files {
    delete(departed, file)
    parent := filepath.Dir(file)
    if _, ok := seen[parent]; !ok {
      seen[parent] = struct{}{}
      parents = append(parents, parent)
    }
  }
  p.confirm(parents, workers)
  for parent := range p.directories {
    if _, ok := seen[parent]; !ok {
      p.dropDirectory(parent)
    }
  }
  for file := range departed {
    delete(p.files, file)
    delete(p.open, file)
  }
  var rest []string
  for _, file := range files {
    if _, ok := p.known(file); !ok {
      rest = append(rest, file)
    }
  }
  p.answer(rest, workers)
  p.prepared, p.preparedGeneration = true, p.generation
}

// ready reports whether prepare answered the current generation.
func (p *physicalPaths) ready() bool {
  return p.prepared && p.preparedGeneration == p.generation
}

// confirm makes the answer of each directory one of this generation. The
// snapshot names no directory that is its own physical path, so it stands while
// only such ones join. The siblings of a first check add theirs one by one.
func (p *physicalPaths) confirm(parents []string, workers int) {
  var components, unresolved []string
  var retained []*physicalDirectory
  var paths []string
  for _, parent := range parents {
    directory := p.directories[parent]
    switch {
    case directory == nil || directory.linked && directory.generation != p.generation:
      unresolved = append(unresolved, parent)
    case directory.generation != p.generation:
      retained, paths = append(retained, directory), append(paths, parent)
      for component := parent; ; component = filepath.Dir(component) {
        if _, asked := p.links[component]; asked {
          break
        }
        p.links[component] = false
        components = append(components, component)
        if component == filepath.Dir(component) {
          break
        }
      }
    }
  }
  if len(retained)+len(unresolved) == 0 {
    return
  }
  links := make([]bool, len(components))
  runWorkers(workers, len(components), func(i int) {
    links[i] = leadsElsewhere(components[i])
  })
  p.work.components += len(components)
  for i, component := range components {
    p.links[component] = links[i]
  }
  var unlisted []string
  for i, directory := range retained {
    linked := false
    for component := paths[i]; ; component = filepath.Dir(component) {
      linked = linked || p.links[component]
      if linked || component == filepath.Dir(component) {
        break
      }
    }
    if linked {
      unresolved = append(unresolved, paths[i])
      continue
    }
    directory.generation = p.generation
    if directory.plain == nil {
      unlisted = append(unlisted, paths[i])
    }
  }
  runWorkers(workers, len(unlisted), func(i int) {
    p.directories[unlisted[i]].plain = plainEntries(unlisted[i])
  })
  p.work.listings += len(unlisted)
  resolved := make([]*physicalDirectory, len(unresolved))
  runWorkers(workers, len(unresolved), func(i int) {
    resolved[i] = readPhysicalDirectory(unresolved[i])
  })
  p.work.directories += len(unresolved)
  for i, parent := range unresolved {
    resolved[i].generation = p.generation
    p.dropDirectory(parent)
    p.directories[parent] = resolved[i]
    if resolved[i].linked {
      if p.aliases == nil {
        p.aliases = map[string]map[string]*physicalDirectory{}
      }
      physical := resolved[i].physical
      if p.aliases[physical] == nil {
        p.aliases[physical] = map[string]*physicalDirectory{}
      }
      p.aliases[physical][parent] = resolved[i]
      p.settled = false
    }
  }
}

func readPhysicalDirectory(path string) *physicalDirectory {
  directory := &physicalDirectory{physical: realProjectPath(path)}
  directory.linked = directory.physical != path
  directory.plain = plainEntries(path)
  return directory
}

// plainEntries lists the entries of a directory that are no links. Without them,
// as where the listing fails, each file resolves on its own.
func plainEntries(path string) map[string]bool {
  plain := map[string]bool{}
  entries, err := os.ReadDir(path)
  if err != nil {
    return plain
  }
  for _, entry := range entries {
    if entry.Type()&(fs.ModeSymlink|fs.ModeIrregular|fs.ModeDir) == 0 {
      plain[entry.Name()] = true
    }
  }
  return plain
}

// physicalPathWorkers bounds the concurrent filesystem walks.
func physicalPathWorkers() int { return min(runtime.GOMAXPROCS(0), 8) }
