package linthost

import (
  "io/fs"
  "os"
  "path/filepath"
  "runtime"
)

// physicalPaths resolves Program files to their physical paths. Files share far
// fewer directories, so it resolves each directory once and reads which of its
// entries are links; every other file is its directory joined with its name.
//
// The answers survive an update that rebuilds the Program. Nothing reports every
// link a path runs through, so the first use in the next generation asks each
// path component once whether it is a link now, and resolves a directory again
// only if one is or was. A reload starts with a new index.
type physicalPaths struct {
  generation  uint64
  directories map[string]*physicalDirectory
  // files holds the files that no directory answers: links, missing files and
  // spellings that differ from the directory entry.
  files map[string]string
  // links holds this generation's answers per path component.
  links map[string]bool
  work  physicalPathWork
  // prepared and preparedGeneration name the generation prepare answered.
  prepared           bool
  preparedGeneration uint64
}

// physicalPathWork counts the filesystem work of a physicalPaths.
type physicalPathWork struct{ directories, files, components int }

type physicalDirectory struct {
  // generation last confirmed physical.
  generation uint64
  physical   string
  // linked marks a path that some component changes.
  linked bool
  // plain holds the entries that are no links, as the directory spells them.
  plain map[string]struct{}
}

func newPhysicalPaths() *physicalPaths {
  return &physicalPaths{
    directories: map[string]*physicalDirectory{},
    files:       map[string]string{},
    links:       map[string]bool{},
  }
}

// advance starts a generation, whose first use confirms what it reuses.
func (p *physicalPaths) advance() {
  p.generation++
  clear(p.files)
  clear(p.links)
}

// forget drops the answer of one file that an event named.
func (p *physicalPaths) forget(absolute string) {
  delete(p.files, absolute)
  if directory := p.directories[filepath.Dir(absolute)]; directory != nil {
    delete(directory.plain, filepath.Base(absolute))
  }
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
  if _, plain := directory.plain[name]; !plain {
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
  p.work.files++
  resolved := realProjectPath(absolute)
  p.files[absolute] = resolved
  return resolved
}

// prepare answers every file of one Program on at most workers goroutines and
// drops the directories none of them is in.
func (p *physicalPaths) prepare(files []string, workers int) {
  seen := make(map[string]struct{}, len(p.directories))
  var parents []string
  for _, file := range files {
    parent := filepath.Dir(file)
    if _, ok := seen[parent]; !ok {
      seen[parent] = struct{}{}
      parents = append(parents, parent)
    }
  }
  p.confirm(parents, workers)
  for parent := range p.directories {
    if _, ok := seen[parent]; !ok {
      delete(p.directories, parent)
    }
  }
  var rest []string
  for _, file := range files {
    if _, ok := p.known(file); !ok {
      rest = append(rest, file)
    }
  }
  resolved := make([]string, len(rest))
  runWorkers(workers, len(rest), func(i int) { resolved[i] = realProjectPath(rest[i]) })
  p.work.files += len(rest)
  for i, file := range rest {
    p.files[file] = resolved[i]
  }
  p.prepared, p.preparedGeneration = true, p.generation
}

// confirm makes the answer of each directory one of this generation.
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
  links := make([]bool, len(components))
  runWorkers(workers, len(components), func(i int) {
    _, err := os.Readlink(components[i])
    links[i] = err == nil
  })
  p.work.components += len(components)
  for i, component := range components {
    p.links[component] = links[i]
  }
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
    } else {
      directory.generation = p.generation
    }
  }
  resolved := make([]*physicalDirectory, len(unresolved))
  runWorkers(workers, len(unresolved), func(i int) {
    resolved[i] = readPhysicalDirectory(unresolved[i])
  })
  p.work.directories += len(unresolved)
  for i, parent := range unresolved {
    resolved[i].generation = p.generation
    p.directories[parent] = resolved[i]
  }
}

func readPhysicalDirectory(path string) *physicalDirectory {
  directory := &physicalDirectory{physical: realProjectPath(path), plain: map[string]struct{}{}}
  directory.linked = directory.physical != path
  // Without the entries, each file resolves on its own.
  entries, err := os.ReadDir(path)
  if err != nil {
    return directory
  }
  for _, entry := range entries {
    if entry.Type()&(fs.ModeSymlink|fs.ModeIrregular|fs.ModeDir) == 0 {
      directory.plain[entry.Name()] = struct{}{}
    }
  }
  return directory
}

// physicalPathWorkers bounds the concurrent filesystem walks.
func physicalPathWorkers() int { return min(runtime.GOMAXPROCS(0), 8) }
