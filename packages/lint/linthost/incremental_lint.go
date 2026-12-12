package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// affectedFileSet describes which SourceFiles in the current Program generation
// may have changed TypeScript type environments relative to the immediately
// preceding checked generation.
type affectedFileSet struct {
  allAffected bool
  files       map[*shimast.SourceFile]struct{}
}

func allFilesAffected() affectedFileSet {
  return affectedFileSet{allAffected: true}
}

func (a affectedFileSet) contains(file *shimast.SourceFile) bool {
  if a.allAffected {
    return true
  }
  if file == nil || len(a.files) == 0 {
    return false
  }
  _, ok := a.files[file]
  return ok
}

func (a affectedFileSet) intersects(files []*shimast.SourceFile) bool {
  if a.allAffected {
    return true
  }
  if len(a.files) == 0 {
    return false
  }
  for _, file := range files {
    if _, ok := a.files[file]; ok {
      return true
    }
  }
  return false
}

// residentProgramGraph maintains the reverse module/reference dependency graph
// of one resident Program across incremental UpdateProgram generations so
// type-aware lint rules re-run only on files whose own AST or transitive
// dependency closure changed.
//
// Soundness relies exclusively on unmodified TypeScript-Go APIs:
//   - *ast.SourceFile pointer identity (reused only for unchanged sources);
//   - shimcompiler.GetReferencedFilePaths (imports, re-exports, path/type/lib
//     directives, ambient module references);
//   - shimcompiler.FileAffectsGlobalScope plus module augmentations and
//     ambient string-literal module declarations for program-wide invalidation.
//
// The graph holds only *ast.SourceFile pointers belonging to the active
// generation (replaced on every update and cleared on reset/close), never
// pinning retired Programs.
type residentProgramGraph struct {
  lastProgram      *shimcompiler.Program
  structureChanged bool
  filesByPath      map[shimtspath.PathKey]*shimast.SourceFile
  globalFiles      map[shimtspath.PathKey]bool
  forwardDeps      map[shimtspath.PathKey][]shimtspath.PathKey
  reverseDeps      map[shimtspath.PathKey]map[shimtspath.PathKey]struct{}
}

func (g *residentProgramGraph) markStructureChanged() {
  if g == nil {
    return
  }
  g.structureChanged = true
}

func (g *residentProgramGraph) reset() {
  if g == nil {
    return
  }
  g.lastProgram = nil
  g.structureChanged = false
  g.filesByPath = nil
  g.globalFiles = nil
  g.forwardDeps = nil
  g.reverseDeps = nil
}

// update advances the dependency graph to current and returns the sound set of
// files whose type-scoped lint findings must be recomputed.
//
// structureReused may be true only when UpdateProgram proved the module
// resolution topology did not change (in-place single-file edit). When false
// (e.g. imports changed or a borrowed Program arrived without UpdateProgram
// metadata), forward references are refreshed across current so any unchanged
// file whose resolved target changed is also marked affected.
func (g *residentProgramGraph) update(current *shimcompiler.Program, structureReused bool) affectedFileSet {
  if g == nil || current == nil {
    return allFilesAffected()
  }
  if g.structureChanged {
    structureReused = false
  }
  if g.lastProgram == current && g.filesByPath != nil {
    g.structureChanged = false
    return affectedFileSet{}
  }

  prevFiles := g.filesByPath
  prevGlobals := g.globalFiles
  prevForward := g.forwardDeps
  prevReverse := g.reverseDeps

  currentFiles := current.SourceFiles()
  nextFiles := make(map[shimtspath.PathKey]*shimast.SourceFile, len(currentFiles))
  for _, file := range currentFiles {
    if file == nil || strings.HasPrefix(string(file.FileName()), "bundled:///") {
      continue
    }
    nextFiles[shimcompiler.ProgramPathKey(current, file.FileName())] = file
  }

  // First checked generation: initialize the graph and mark every file affected.
  if prevFiles == nil {
    g.rebuildFull(current, nextFiles)
    return allFilesAffected()
  }

  globalImpact := false
  changedPaths := make(map[shimtspath.PathKey]struct{})

  // Detect removed files.
  for path := range prevFiles {
    if _, exists := nextFiles[path]; !exists {
      changedPaths[path] = struct{}{}
      if prevGlobals[path] {
        globalImpact = true
      }
    }
  }

  // Detect added or edited files (new *ast.SourceFile pointer).
  for path, file := range nextFiles {
    oldFile, existed := prevFiles[path]
    if !existed || oldFile != file {
      changedPaths[path] = struct{}{}
      if existed && prevGlobals[path] {
        globalImpact = true
      }
      if fileAffectsProgramWideTypes(file) {
        globalImpact = true
      }
    }
  }

  // Fast path: UpdateProgram reused the exact project structure and no file
  // changed at all (for example a no-op save).
  if len(changedPaths) == 0 && structureReused {
    g.lastProgram = current
    g.structureChanged = false
    return affectedFileSet{}
  }

  // Update forward and reverse dependency edges.
  if structureReused {
    // Structure was reused: only edited files can have changed outgoing edges,
    // and no files were added or removed. Update only changedPaths in place.
    nextGlobals := prevGlobals
    for path := range changedPaths {
      file := nextFiles[path]
      if file == nil {
        delete(nextGlobals, path)
        g.setForwardDeps(path, nil)
        continue
      }
      nextGlobals[path] = fileAffectsProgramWideTypes(file)
      g.setForwardDeps(path, sortedReferencedPaths(current, file))
    }
    g.lastProgram = current
    g.structureChanged = false
    g.filesByPath = nextFiles
    g.globalFiles = nextGlobals
    if globalImpact {
      return allFilesAffected()
    }
    return g.collectReverseClosure(changedPaths, nil)
  }

  // Structure may have changed: rebuild the full graph for current and detect
  // any unchanged file whose resolved references changed.
  g.rebuildFull(current, nextFiles)
  for path, file := range nextFiles {
    if _, already := changedPaths[path]; already {
      continue
    }
    if oldFile, existed := prevFiles[path]; existed && oldFile == file {
      if !slices.Equal(prevForward[path], g.forwardDeps[path]) {
        changedPaths[path] = struct{}{}
      }
    }
  }
  if globalImpact {
    return allFilesAffected()
  }
  if len(changedPaths) == 0 {
    return affectedFileSet{}
  }
  return g.collectReverseClosure(changedPaths, prevReverse)
}

func (g *residentProgramGraph) rebuildFull(
  current *shimcompiler.Program,
  files map[shimtspath.PathKey]*shimast.SourceFile,
) {
  globals := make(map[shimtspath.PathKey]bool, len(files))
  forward := make(map[shimtspath.PathKey][]shimtspath.PathKey, len(files))
  reverse := make(map[shimtspath.PathKey]map[shimtspath.PathKey]struct{}, len(files))
  for path, file := range files {
    globals[path] = fileAffectsProgramWideTypes(file)
    refs := sortedReferencedPaths(current, file)
    forward[path] = refs
    for _, target := range refs {
      importers := reverse[target]
      if importers == nil {
        importers = make(map[shimtspath.PathKey]struct{}, 2)
        reverse[target] = importers
      }
      importers[path] = struct{}{}
    }
  }
  g.lastProgram = current
  g.structureChanged = false
  g.filesByPath = files
  g.globalFiles = globals
  g.forwardDeps = forward
  g.reverseDeps = reverse
}

func (g *residentProgramGraph) setForwardDeps(owner shimtspath.PathKey, next []shimtspath.PathKey) {
  for _, oldTarget := range g.forwardDeps[owner] {
    if importers := g.reverseDeps[oldTarget]; importers != nil {
      delete(importers, owner)
      if len(importers) == 0 {
        delete(g.reverseDeps, oldTarget)
      }
    }
  }
  if len(next) == 0 {
    delete(g.forwardDeps, owner)
    return
  }
  g.forwardDeps[owner] = next
  for _, target := range next {
    importers := g.reverseDeps[target]
    if importers == nil {
      importers = make(map[shimtspath.PathKey]struct{}, 2)
      g.reverseDeps[target] = importers
    }
    importers[owner] = struct{}{}
  }
}

// collectReverseClosure runs reverse BFS over the current reverse edges (and
// optionally the previous generation's reverse edges so files whose deleted
// dependency disappeared are still visited).
func (g *residentProgramGraph) collectReverseClosure(
  seeds map[shimtspath.PathKey]struct{},
  prevReverse map[shimtspath.PathKey]map[shimtspath.PathKey]struct{},
) affectedFileSet {
  visited := make(map[shimtspath.PathKey]struct{}, len(seeds))
  queue := make([]shimtspath.PathKey, 0, len(seeds))
  for path := range seeds {
    visited[path] = struct{}{}
    queue = append(queue, path)
  }
  for len(queue) > 0 {
    current := queue[0]
    queue = queue[1:]
    for importer := range g.reverseDeps[current] {
      if _, seen := visited[importer]; !seen {
        visited[importer] = struct{}{}
        queue = append(queue, importer)
      }
    }
    if prevReverse != nil {
      for importer := range prevReverse[current] {
        if _, seen := visited[importer]; !seen {
          visited[importer] = struct{}{}
          queue = append(queue, importer)
        }
      }
    }
  }
  affected := make(map[*shimast.SourceFile]struct{}, len(visited))
  for path := range visited {
    if file := g.filesByPath[path]; file != nil {
      affected[file] = struct{}{}
    }
  }
  return affectedFileSet{files: affected}
}

func sortedReferencedPaths(program *shimcompiler.Program, file *shimast.SourceFile) []shimtspath.PathKey {
  raw := shimcompiler.GetReferencedFilePaths(program, file)
  if len(raw) == 0 {
    return nil
  }
  self := shimcompiler.ProgramPathKey(program, file.FileName())
  refs := make([]shimtspath.PathKey, 0, len(raw))
  for _, referenced := range raw {
    key := shimtspath.PathKey(referenced)
    if key == "" || key == self {
      continue
    }
    source := program.GetSourceFileByPath(key)
    if source == nil || strings.HasPrefix(string(source.FileName()), "bundled:///") {
      continue
    }
    refs = append(refs, shimcompiler.ProgramPathKey(program, source.FileName()))
  }
  slices.Sort(refs)
  return slices.Compact(refs)
}

// fileAffectsProgramWideTypes reports whether an edit to file can alter types
// observed by files that do not transitively reference it: global scripts,
// global augmentations, module augmentations, and ambient string-literal
// module declarations.
func fileAffectsProgramWideTypes(file *shimast.SourceFile) bool {
  if file == nil {
    return false
  }
  if shimcompiler.FileAffectsGlobalScope(file) {
    return true
  }
  if len(file.ModuleAugmentations) > 0 {
    return true
  }
  if file.Statements != nil {
    for _, stmt := range file.Statements.Nodes {
      if stmt != nil && stmt.Kind == shimast.KindModuleDeclaration {
        if name := stmt.Name(); name != nil && name.Kind == shimast.KindStringLiteral {
          return true
        }
      }
    }
  }
  return false
}
