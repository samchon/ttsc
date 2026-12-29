package linthost

import (
  "runtime"
  "slices"
  "strings"
  "sync/atomic"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/ttsc/driver/globalinputs"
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

// programGeneration is one checked Program as the dependency graph reads it.
type programGeneration struct {
  program *shimcompiler.Program
  // movedDeclarations answers which files' declaration output differs from the
  // generation base names. A nil function, or an unknown answer, makes every
  // edited file count as changed for its importers.
  movedDeclarations DeclarationHistory
  // checker lends a checker that can read file. A nil function makes every
  // program-wide declaration count as changed once its file is reached.
  checker borrowFileChecker
}

// DeclarationHistory answers which files of the current generation have other
// declarations than in the generation base names, and whether that is known.
//
// @evidence contracts/common.md#principled-implementation The host that type-checked both generations already compared their declaration signatures; the answer names the pair it is valid for.
// @evidence contracts/common.md#clear-and-simple-design One function carries the decision from the diagnostic owner to the lint cycle.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown answer is explicit and withdraws reuse.
// @evidence contracts/common.md#meaningful-documentation Native prose defines the two generations and the unknown answer.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Path keys come from the compiler.
// @evidenceExclude contracts/performance.md#efficient-algorithms A function type performs no work.
// @evidence contracts/performance.md#reuse-equivalent-work The signatures of the diagnostic stage are read instead of emitting declarations again.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function belongs to one synchronous cycle.
type DeclarationHistory func(base weak.Pointer[shimcompiler.Program]) (moved map[shimtspath.PathKey]struct{}, known bool)

// graphNode is one Program file and its resolved references. Nodes persist
// across generations, so an edge is a pointer and stores no path.
type graphNode struct {
  key    shimtspath.PathKey
  file   *shimast.SourceFile
  format shimast.SourceFileMetaData
  // order is the node's creation number, which gives targets a stable order.
  order int
  // seen is the generation that last held the file.
  seen uint64
  // global marks a file whose declarations reach files that name no reference
  // to it. Only resolved references are edges, so the many files that declare
  // ambient modules cost no edge per Program file.
  global bool
  // bindings masks only those names whose targets the Program left out.
  // A nil view uses the graph's own resolution maps.
  bindings *shimcompiler.ProgramResolutions
  // missing marks a reference that resolved to a file the Program left out. The
  // file can enter later without changing this node's resolutions.
  missing   bool
  targets   []*graphNode
  importers map[*graphNode]struct{}
}

// residentProgramGraph maintains the reverse dependency graph of one resident
// Program across generations, so type-aware lint rules re-run only on the files
// an edit can affect. A resident host's cost of an edit follows the edit, not
// the project:
//
//   - References come from the resolutions the Program recorded. They are read
//     again only for new and edited files and for files whose resolutions moved.
//   - An edited file that kept its declarations affects only itself.
//   - A reached file with program-wide declarations affects every file only if
//     one of those declarations depends on what changed.
//
// The graph holds the active generation's SourceFiles and resolved names. It
// keeps no Program, so a retired generation and its checkers are collectable.
type residentProgramGraph struct {
  base        weak.Pointer[shimcompiler.Program]
  generation  uint64
  files       []*shimast.SourceFile
  nodes       map[shimtspath.PathKey]*graphNode
  libraries   []string
  resolutions shimcompiler.ProgramResolutions
  created     int
  // referenceReads counts files whose references were read.
  referenceReads atomic.Int64
}

func (g *residentProgramGraph) reset() {
  if g == nil {
    return
  }
  g.base, g.files, g.nodes, g.libraries = weak.Pointer[shimcompiler.Program]{}, nil, nil, nil
  g.resolutions = shimcompiler.ProgramResolutions{}
}

// follow has the graph describe next if it described previous. Both must hold the
// same files and resolutions.
func (g *residentProgramGraph) follow(previous, next *shimcompiler.Program) {
  if g != nil && g.base == weak.Make(previous) {
    g.base = weak.Make(next)
  }
}

// graphChange collects what one generation changed.
type graphChange struct {
  // edited holds each node whose SourceFile was replaced, with the old file.
  edited map[*graphNode]graphEdit
  // moved holds every node whose types other files may now see differently.
  moved map[*graphNode]struct{}
  // everything is set when the change can reach files without a reference.
  everything bool
}

type graphEdit struct {
  file   *shimast.SourceFile
  global bool
  format shimast.SourceFileMetaData
}

// update advances the graph to next and returns the files whose type-scoped
// findings must be recomputed.
func (g *residentProgramGraph) update(next programGeneration) affectedFileSet {
  program := next.program
  if g == nil || program == nil {
    return allFilesAffected()
  }
  current := weak.Make(program)
  if g.nodes != nil && g.base == current {
    return affectedFileSet{}
  }
  files, resolutions := program.SourceFiles(), shimcompiler.ResolutionsOf(program)
  base, previous := g.base, g.resolutions
  change := graphChange{edited: map[*graphNode]graphEdit{}, moved: map[*graphNode]struct{}{}}
  if g.nodes == nil {
    g.nodes = make(map[shimtspath.PathKey]*graphNode, len(files))
    change.everything = true
  }
  if !g.replaceInPlace(program, files, resolutions, &change) {
    g.compareFiles(program, files, resolutions, &change)
  }
  g.base, g.files, g.resolutions = current, files, resolutions
  if change.everything {
    return allFilesAffected()
  }

  var history map[shimtspath.PathKey]struct{}
  known := false
  if next.movedDeclarations != nil && len(change.edited) != 0 {
    history, known = next.movedDeclarations(base)
  }
  withComments := program.Options().RemoveComments.IsTrue()
  for node, edit := range change.edited {
    if _, already := change.moved[node]; already {
      continue
    }
    if _, differs := history[node.key]; known && !differs &&
      edit.global == node.global && edit.format == node.format &&
      previous.Agree(resolutions, node.key) &&
      declarationDetails(edit.file, withComments) == declarationDetails(node.file, withComments) {
      continue
    }
    // What the old file declared for every file has left with it. A new such
    // declaration is found below, where the moved file is reached.
    if edit.global {
      return allFilesAffected()
    }
    change.moved[node] = struct{}{}
  }
  return g.affected(change, next.checker)
}

// replaceInPlace advances the graph over a generation that kept the file list
// and every resolution, as UpdateProgram does for an edit that keeps its
// imports. It reports false, having changed nothing, for any other generation.
func (g *residentProgramGraph) replaceInPlace(
  program *shimcompiler.Program,
  files []*shimast.SourceFile,
  resolutions shimcompiler.ProgramResolutions,
  change *graphChange,
) bool {
  if len(g.files) != len(files) || !g.resolutions.Shared(resolutions) {
    return false
  }
  var nodes []*graphNode
  var replacements []*shimast.SourceFile
  for i, file := range files {
    old := g.files[i]
    if old == file {
      continue
    }
    if old == nil || file == nil || old.FileName() != file.FileName() {
      return false
    }
    node := g.nodes[shimast.SourceFilePathKey(file)]
    if node == nil || node.file != old {
      return false
    }
    nodes, replacements = append(nodes, node), append(replacements, file)
  }
  for i, node := range nodes {
    g.replace(program, node, replacements[i], change)
  }
  g.readReferences(program, nodes, change)
  return true
}

// replace points node at the generation's own SourceFile.
func (g *residentProgramGraph) replace(program *shimcompiler.Program, node *graphNode, file *shimast.SourceFile, change *graphChange) {
  change.edited[node] = graphEdit{file: node.file, global: node.global, format: node.format}
  node.file = file
  node.format = program.GetSourceFileMetaData(node.key)
  node.global = globalinputs.AffectsProgramWideTypes(file)
}

// compareFiles advances the graph over a generation with another file list or
// other resolutions, as after an import change or a reload.
func (g *residentProgramGraph) compareFiles(
  program *shimcompiler.Program,
  files []*shimast.SourceFile,
  resolutions shimcompiler.ProgramResolutions,
  change *graphChange,
) {
  g.generation++
  var libraries []string
  var added, replaced, kept []*graphNode
  for _, file := range files {
    if file == nil {
      continue
    }
    if isBundledSourceFile(file) {
      libraries = append(libraries, string(file.FileName()))
      continue
    }
    key := shimast.SourceFilePathKey(file)
    node := g.nodes[key]
    switch {
    case node == nil:
      g.created++
      node = &graphNode{key: key, file: file, order: g.created}
      g.nodes[key] = node
      added = append(added, node)
    case node.file != file:
      g.replace(program, node, file, change)
      replaced = append(replaced, node)
    default:
      kept = append(kept, node)
    }
    node.seen = g.generation
  }
  slices.Sort(libraries)
  if !slices.Equal(g.libraries, libraries) {
    g.libraries = libraries
    change.everything = true
  }
  parallelEach(program, added, func(node *graphNode) {
    node.format = program.GetSourceFileMetaData(node.key)
    node.global = globalinputs.AffectsProgramWideTypes(node.file)
  })
  for _, node := range added {
    change.moved[node] = struct{}{}
    change.everything = change.everything || node.global
  }

  // A kept file reads its references again only if a name it asks for resolves
  // elsewhere, a target left the Program, or its references never depended on
  // resolved names alone.
  stale := make(map[*graphNode]struct{})
  for key, node := range g.nodes {
    if node.seen == g.generation {
      continue
    }
    for importer := range node.importers {
      stale[importer] = struct{}{}
    }
    g.setTargets(node, nil)
    change.everything = change.everything || node.global
    delete(g.nodes, key)
  }
  remapped := make([]bool, len(kept))
  index := make([]int, len(kept))
  for i := range index {
    index[i] = i
  }
  parallelEach(program, index, func(i int) {
    node := kept[i]
    remapped[i] = !g.resolutions.Same(resolutions, node.key)
  })
  reread := append(added, replaced...)
  for i, node := range kept {
    _, importedRemoved := stale[node]
    if remapped[i] || node.missing || len(node.file.ReferencedFiles) != 0 || importedRemoved {
      reread = append(reread, node)
    }
    if format := program.GetSourceFileMetaData(node.key); format != node.format {
      node.format = format
      change.moved[node] = struct{}{}
      change.everything = change.everything || node.global
    }
  }
  g.readReferences(program, reread, change)
}

// readReferences stores the current targets of nodes. A node whose SourceFile
// stayed and whose targets differ resolves elsewhere now, so its types moved.
func (g *residentProgramGraph) readReferences(program *shimcompiler.Program, nodes []*graphNode, change *graphChange) {
  type result struct {
    targets  []*graphNode
    bindings *shimcompiler.ProgramResolutions
    moved    bool
    missing  bool
  }
  resolutions := shimcompiler.ResolutionsOf(program)
  results := make([]result, len(nodes))
  index := make([]int, len(nodes))
  for i := range index {
    index[i] = i
  }
  parallelEach(program, index, func(i int) {
    node := nodes[i]
    refs, missing, bindings := resolutions.BoundReferences(program, node.file)
    results[i] = result{targets: g.targetsOf(node, refs), bindings: bindings, missing: missing}
    // Two names can exchange targets without changing the edges (#3225).
    // A script outside the Program changes only the disk observation, even
    // when another import in this same file binds a Program file (#2170).
    if _, moved := change.moved[node]; moved {
      return
    }
    if _, edited := change.edited[node]; edited {
      return
    }
    before, after := g.resolutions, resolutions
    if node.bindings != nil {
      before = *node.bindings
    }
    if bindings != nil {
      after = *bindings
    }
    results[i].moved = !before.SameBindings(after, node.key)
  })
  g.referenceReads.Add(int64(len(nodes)))
  for i, node := range nodes {
    node.bindings, node.missing = results[i].bindings, results[i].missing
    sameTargets := slices.Equal(node.targets, results[i].targets)
    if !results[i].moved && sameTargets {
      continue
    }
    if _, edited := change.edited[node]; !edited || len(node.file.ReferencedFiles) != 0 || len(change.edited[node].file.ReferencedFiles) != 0 {
      change.moved[node] = struct{}{}
      change.everything = change.everything || node.global
    }
    if !sameTargets {
      g.setTargets(node, results[i].targets)
    }
  }
}

// targetsOf returns the nodes node's file references, sorted by creation order
// and without repeats, libraries or the node itself.
func (g *residentProgramGraph) targetsOf(node *graphNode, references []*shimast.SourceFile) []*graphNode {
  targets := make([]*graphNode, 0, len(references))
  for _, reference := range references {
    if target := g.nodes[shimast.SourceFilePathKey(reference)]; target != nil && target != node {
      targets = append(targets, target)
    }
  }
  slices.SortFunc(targets, func(a, b *graphNode) int { return a.order - b.order })
  targets = slices.Compact(targets)
  if len(targets) == 0 {
    return nil
  }
  return slices.Clip(targets)
}

func (g *residentProgramGraph) setTargets(node *graphNode, targets []*graphNode) {
  for _, target := range node.targets {
    delete(target.importers, node)
  }
  node.targets = targets
  for _, target := range targets {
    if target.importers == nil {
      target.importers = make(map[*graphNode]struct{}, 2)
    }
    target.importers[node] = struct{}{}
  }
}

// affected expands the moved files over their importers and adds the edited
// files. Reaching a file with program-wide declarations affects everything if
// one of those declarations depends on what moved.
func (g *residentProgramGraph) affected(change graphChange, borrow borrowFileChecker) affectedFileSet {
  reached := make(map[*graphNode]struct{}, len(change.moved))
  queue := make([]*graphNode, 0, len(change.moved))
  for node := range change.moved {
    reached[node] = struct{}{}
    queue = append(queue, node)
  }
  var providers []*graphNode
  for len(queue) > 0 {
    node := queue[len(queue)-1]
    queue = queue[:len(queue)-1]
    if node.global {
      providers = append(providers, node)
    }
    for importer := range node.importers {
      if _, seen := reached[importer]; !seen {
        reached[importer] = struct{}{}
        queue = append(queue, importer)
      }
    }
  }
  for _, provider := range providers {
    if g.providedDeclarationsMoved(provider, change.moved, reached, borrow) {
      return allFilesAffected()
    }
  }
  files := make(map[*shimast.SourceFile]struct{}, len(reached)+len(change.edited))
  for node := range reached {
    files[node.file] = struct{}{}
  }
  for node := range change.edited {
    files[node.file] = struct{}{}
  }
  return affectedFileSet{files: files}
}

// providedDeclarationsMoved reports whether a program-wide declaration of
// provider can have another type now. Provider itself kept its text and its
// resolutions.
func (g *residentProgramGraph) providedDeclarationsMoved(
  provider *graphNode,
  moved, reached map[*graphNode]struct{},
  borrow borrowFileChecker,
) bool {
  if _, own := moved[provider]; own || borrow == nil {
    return true
  }
  checker, release := borrow(provider.file)
  if release != nil {
    defer release()
  }
  if checker == nil {
    return true
  }
  in := func(set map[*graphNode]struct{}, file *shimast.SourceFile) bool {
    node := g.nodes[shimast.SourceFilePathKey(file)]
    if node == nil {
      return !isBundledSourceFile(file)
    }
    _, ok := set[node]
    return ok
  }
  dependencies := globalinputs.Dependencies{
    Checker: checker,
    Names:   func(file *shimast.SourceFile) bool { return in(moved, file) },
    Closure: func(file *shimast.SourceFile) bool { return in(reached, file) },
  }
  return dependencies.Of(provider.file)
}

func isBundledSourceFile(file *shimast.SourceFile) bool {
  return strings.HasPrefix(string(file.FileName()), "bundled:///")
}

// parallelEach runs work once per item on the available processors, or in
// order when program is single-threaded or the items are few.
func parallelEach[T any](program *shimcompiler.Program, items []T, work func(T)) {
  const block = 64
  blocks := (len(items) + block - 1) / block
  workers := min(runtime.GOMAXPROCS(0), blocks)
  if workers < 2 || program.SingleThreaded() {
    for _, item := range items {
      work(item)
    }
    return
  }
  runWorkers(workers, blocks, func(index int) {
    start := index * block
    for _, item := range items[start:min(start+block, len(items))] {
      work(item)
    }
  })
}
