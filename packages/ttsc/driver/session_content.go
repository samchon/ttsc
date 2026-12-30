package driver

import (
  "path/filepath"
  "slices"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// AdvanceContent moves the resident Program to the current disk text of paths,
// under the compilation-snapshot document of a new invocation. An empty
// document means the invocation has none. It returns the Program's own names
// of the files it moved, each once and in the order of paths, the edits' Program
// updates and reconstructions, and how many files it read.
//
// The caller certifies that nothing else the Program read has changed since
// its last load or advance: no other file, directory entry, link, config,
// package manifest or plugin input. ok is false, and the Program unmoved, when
// the Program cannot follow such an edit: Accepts refuses a path or it is
// unreadable, a content mapper parsed it, a plugin recorded inputs per file,
// or an earlier stage of the invocation saw another state. The caller then
// loads a Program.
//
// loads is not 0 when an edit moved an import. The Program then depends on
// inputs the caller's certificate could not name, and only an answer that names
// them lets the caller certify the next edit.
//
// @evidence contracts/common.md#principled-implementation The Program moves only by the certified files and refuses every edit it cannot follow, so the caller loads instead.
// @evidence contracts/common.md#clear-and-simple-design One function reads, overlays and reapplies; the snapshot and observers own their own updates.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A non-member, unreadable, mapped or per-file-input case returns false with the Program unmoved.
// @evidence contracts/common.md#meaningful-documentation The comment states the certificate and every refusal.
// @evidence contracts/portability.md#os-neutral-implementation Only absolute paths are accepted, and each is looked up and re-read under the Program's own file name.
// @evidence contracts/performance.md#efficient-algorithms Linear in the certified files and the Program's update.
// @evidence contracts/performance.md#reuse-equivalent-work Input observers and the compiler read the same installed batch. Unchanged files keep their parsed trees, observations and projections.
// @evidence contracts/performance.md#bound-retention-and-release-resources The overlay and any snapshot retain the latest text. An exact comparison with an unchanged parsed input lets those views release the redundant copy.
func (s *Session) AdvanceContent(paths []string, document string) (moved []string, updates, loads, reads int, ok bool) {
  p := s.prog
  if p == nil || p.TSProgram == nil || p.mapped || !p.astsClean() || !p.projectionsCanAdvance() {
    return nil, 0, 0, 0, false
  }
  var snapshot *compilationSnapshotFS
  if p.inputObserver != nil {
    snapshot, _ = p.inputObserver.FS.(*compilationSnapshotFS)
  }
  if (snapshot == nil) != (document == "") {
    return nil, 0, 0, 0, false
  }
  // Two spellings of one member, as a client path and the Program's name for
  // it, advance it once.
  if slices.ContainsFunc(paths, func(path string) bool { return !filepath.IsAbs(path) }) {
    return nil, 0, 0, 0, false
  }
  files := make([]tspath.RootedFilePath, 0, len(paths))
  members := make([]*ast.SourceFile, 0, len(paths))
  seen := make(map[tspath.RootedFilePath]struct{}, len(paths))
  if !s.accepts(paths, func(file *ast.SourceFile) {
    name := file.FileName()
    if _, ok := seen[name]; !ok {
      seen[name] = struct{}{}
      files = append(files, name)
      members = append(members, file)
    }
  }) {
    return nil, 0, 0, 0, false
  }
  disk := DefaultFS()
  if s.overlay != nil && s.overlay.disk() != nil {
    disk = compilerFS(s.overlay.disk())
  }
  var texts []string
  if snapshot != nil {
    if texts, ok = snapshot.advance(document, files, disk); !ok {
      return nil, 0, 0, 0, false
    }
    p.compilationSnapshot = snapshot
  } else {
    texts = make([]string, len(files))
    for index, file := range files {
      if texts[index], ok = disk.ReadFile(file); !ok {
        return nil, 0, 0, 0, false
      }
    }
  }
  moved = make([]string, len(files))
  edits := make([]SessionEdit, len(files))
  for index, file := range files {
    moved[index] = string(file)
    edits[index] = SessionEdit{Path: string(file), Content: texts[index]}
  }
  s.advancing = true
  defer func() { s.advancing = false }()
  s.install(edits)
  if p.inputObserver != nil {
    p.inputObserver.Reread(files)
  }
  if p.sourceInputs != nil {
    p.sourceInputs.Reread(files)
  }
  p.ResetSourceProjection()
  p.replacedInputs = nil
  updates, loads = s.applyInstalled(edits, members)
  if snapshot != nil {
    snapshot.invocation = compilationSnapshotData{}
  }
  return moved, updates, loads, len(files), true
}

// projectionsCanAdvance reports whether each projecting plugin's declarations
// stay exact when some files are projected again. One recorded for a single
// file would be joined by the new projection's, not replaced.
func (p *Program) projectionsCanAdvance() bool {
  for _, slot := range p.sourceTransforms {
    if p.plugins.declarations.lookup(slot.index).namesFiles() {
      return false
    }
  }
  return true
}
