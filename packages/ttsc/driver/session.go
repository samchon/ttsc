package driver

import (
  "context"
  "strings"

  "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/ttsc/driver/e2etrace"
  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// Session is a resident compiler host for incremental type-checking: it keeps a
// loaded program alive across single-file edits. Native ReuseProgram builds a new
// generation that shares the old one's data, or refuses, and the session then
// reconstructs the Program over the disk as it is now. A reused result does not
// mean the old Program object is returned.
//
// After an in-place check, apply or emit callback, the next changed edit
// rebuilds from the source texts. A source projection leaves the compiler's
// trees intact, so the session can still reuse them.
//
// Construct one per project (cwd absolute), feed file edits through Apply, and
// read the resident program's source through SourceText. Apply reuses the
// old program data when native file/parse/reference compatibility and package
// redirect checks permit it. Apply requires an edit that Accepts allows and
// the native single-changed-file precondition; config or broader filesystem
// changes require the caller's reload policy.
//
// @evidence contracts/common.md#principled-implementation A project anchor, overlay and Program represent one resident type-checking session; transformed mutable AST reuse is not its contract.
// @evidence contracts/common.md#clear-and-simple-design The session groups incremental state while filesystem overrides and compiler operations keep their own owners.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Reuse uses TypeScript-Go ReuseProgram rather than a fixture cache or patched checker method.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish type-check reuse from transforms and state anchor and edit behavior under documentation-skill guidance.
// @evidence contracts/portability.md#os-neutral-implementation The supplied absolute anchor and overlay use native lexical compiler paths and reported case policy; this representation performs no independent directory capability or physical-alias probe.
// @evidenceExclude contracts/performance.md#efficient-algorithms This type groups resident state; NewSession and Apply choose its processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The representation does not independently decide whether an edit can reuse a Program.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Resource acquisition and lease release belong to the session's constructor, Apply and Close operations.
type Session struct {
  cwd     string
  overlay *OverlayFS
  prog    *Program
  // missed are the files of the Program that its resolutions did not find.
  missed shimcompiler.MissedMembers
  // manifests shares the project and graph input identities across edits.
  manifests ManifestAliases
  // overridden holds the overlay keys installed by this session (#3107).
  overridden map[string]struct{}
  // advancing is true while AdvanceContent applies its edits.
  advancing bool
  // checkerLeases counts the checkers ApplyAll acquired.
  checkerLeases int
  // updateCtx, when non-nil, bounds fallback Program construction in update.
  updateCtx context.Context
}

// NewSession loads the project over an overlay filesystem and keeps the
// resulting program resident. cwd must be absolute; tsconfig may be relative.
// The session installs its own overlay over DefaultFS, or over the disk that
// options.ReadFile reads, replacing options.FS. A failed or absent program load
// returns no Session, with the load diagnostics.
//
// @evidence contracts/common.md#principled-implementation Loading over the same overlay retained by the session lets subsequent edits reach the compiler's filesystem.
// @evidence contracts/common.md#clear-and-simple-design Construction creates one overlay and delegates config and checker setup to LoadProgram.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A failed load returns diagnostics instead of manufacturing an empty resident Program.
// @evidence contracts/common.md#meaningful-documentation Native prose states resident ownership and absolute-cwd precondition following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation DefaultFS supplies native capabilities and the overlay uses that case policy without OS-name inference.
// @evidence contracts/performance.md#efficient-algorithms Construction adds a fresh native metadata-cache/overlay and delegates config parsing, input discovery, full program construction and checker setup. Config/source/path bytes and reached native entries drive loading work and retained state; delegation does not make compilation constant-cost.
// @evidence contracts/performance.md#reuse-equivalent-work One loaded Program serves later session edits; updates use its existing compiler state instead of loading on every request.
// @evidence contracts/performance.md#bound-retention-and-release-resources A successful session owns the current checker lease and retains its Program, native filesystem caches and overlay. Program data, metadata and distinct overridden text have no session-wide byte/population cap. Close releases the checker lease; dropping caller ownership allows remaining state to be reclaimed only when other aliases no longer retain it.
func NewSession(cwd, tsconfig string, options LoadProgramOptions) (*Session, []Diagnostic, error) {
  overlay := NewOverlayFS(readingFS(options.ReadFile))
  options.FS = overlay
  prog, diags, err := loadProgram(cwd, tsconfig, options, registeredPlugins(), nil)
  if err != nil {
    return nil, diags, err
  }
  if prog == nil {
    return nil, diags, nil
  }
  session := &Session{cwd: cwd, overlay: overlay, prog: prog}
  session.rememberMissed()
  return session, nil, nil
}

// NewSessionFromProgram keeps an already loaded Program resident. The caller
// must have loaded prog over overlay (LoadProgramOptions.FS), so later Apply
// edits reach the compiler, and must not use prog on its own afterwards: the
// session's Apply replaces its generation-specific fields. It lets a host that
// owns its own loading phases (linked-plugin manifest, diagnostics) still use
// the session's incremental updates. cwd must be absolute.
//
// A resident session must be single-checker by construction: its diagnostics
// must come from the checker its reads use. A pooled Program comes only from a
// one-shot no-emit batch load (TTSC_BATCH=1), which no resident host makes,
// since every resident host spawns with that marker cleared. Passing one is
// therefore a caller defect, and NewSessionFromProgram panics on it rather
// than changing its signature for every host that calls it correctly.
//
// @evidence contracts/common.md#principled-implementation The same overlay the Program was loaded over is retained, so Apply edits reach the compiler exactly as for NewSession; a pooled Program panics so a resident Session never mixes multi-checker diagnostics with single-checker reads.
// @evidence contracts/common.md#clear-and-simple-design A guarded constructor with its established signature; loading stays with the caller and pooled Programs are refused at the Session boundary.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No second Program is loaded, no compiler state is copied, and single-checker residency does not rely on callers clearing TTSC_BATCH.
// @evidence contracts/common.md#meaningful-documentation Native prose states the overlay precondition, ownership transfer and pooled-Program refusal.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The constructor stores supplied values and performs no native operation.
// @evidence contracts/performance.md#efficient-algorithms One pass over what the load observed and, if a lookup missed, one over the Program's files select the lookups that missed a member.
// @evidence contracts/performance.md#reuse-equivalent-work The caller's loaded Program serves later edits instead of a second load.
// @evidence contracts/performance.md#bound-retention-and-release-resources The session takes the Program's checker lease and Close releases it; a refused pooled Program stays owned by the caller.
func NewSessionFromProgram(cwd string, overlay *OverlayFS, prog *Program) *Session {
  if prog != nil && prog.pooled {
    panic("driver: cannot create a resident Session from a pooled Program: a resident session's diagnostics must come from the checker its reads use")
  }
  session := &Session{cwd: cwd, overlay: overlay, prog: prog}
  session.rememberMissed()
  return session
}

// rememberMissed refreshes the lookups that belong to this construction.
// The argument parser can read another response file from a response file.
func (s *Session) rememberMissed() {
  s.missed = shimcompiler.MissedMembers{}
  s.manifests = ManifestAliases{}
  if s.prog == nil || s.prog.TSProgram == nil {
    return
  }
  missed := s.prog.missedLookups()
  for _, input := range s.prog.compilerArguments {
    if input.read != nil && input.path != "" {
      s.manifests.Config = append(s.manifests.Config, shimtspath.RootedFilePathFromPath(input.path))
    }
  }
  s.manifests.Graph = missed.Manifests
  s.missed = missed.Members(s.prog.TSProgram, s.overlay.disk())
}

// missedLookups lists absent paths and manifest reads of the construction. A
// projecting Program is built through sourceInputs, whose answers join the
// observer's only when it is checked, so both are asked (samchon/ttsc#2925).
func (p *Program) missedLookups() shimcompiler.MissedLookups {
  var missed shimcompiler.MissedLookups
  read := func(held inputledger.Held) bool {
    return held.Observation.ReadFile != nil && held.Observation.ReadFile.OK
  }
  for held, before := range inputledger.Answers(p.inputObserver, p.sourceInputs) {
    noFile, noDirectory := held.NoFile && !before.NoFile, held.NoDirectory && !before.NoDirectory
    // The config parse and the module resolver have separate package
    // caches. Both leave their manifest reads here, even after renew (#3370).
    manifest := read(held) && !read(before) && strings.EqualFold(shimtspath.GetBaseFileName(held.Key), "package.json")
    if !noFile && !noDirectory && !manifest {
      continue
    }
    // A key is spelled in lower case only where the disk ignores case.
    path, ok := shimtspath.TryRootedPathFromNormalized(held.Key)
    if !ok {
      continue
    }
    if noFile {
      missed.Files = append(missed.Files, shimtspath.RootedFilePathFromPath(path))
    }
    if noDirectory {
      missed.Directories = append(missed.Directories, shimtspath.RootedDirectoryPathFromPath(path))
    }
    if manifest {
      missed.Manifests = append(missed.Manifests, shimtspath.RootedFilePathFromPath(path))
    }
  }
  return missed
}

// SessionEdit is the new content of one file of a resident Program.
//
// @evidence contracts/common.md#principled-implementation An edit is a path and its text, which is all the update's host needs to read the file.
// @evidence contracts/common.md#clear-and-simple-design Two fields name the pair ApplyAll consumes.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The type carries no reuse hint a caller could get wrong.
// @evidence contracts/common.md#meaningful-documentation Native prose states the unit of an edit.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type performs no operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type performs no operation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ApplyAll owns reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources ApplyAll documents what the overlay retains.
type SessionEdit struct {
  // Path identifies an existing resident member, as Apply's absPath does.
  Path string
  // Content is the file's whole new text.
  Content string
}

// Apply is ApplyAll for one file. True means the new generation reused old
// program data, or that the content equals the parsed text and the generation
// stays; false selects full reconstruction. Native parse, reference and
// package-redirect checks decide this, not import graph equality alone.
//
// @evidence contracts/common.md#principled-implementation One edit is a batch of one, so both entries follow the same update and reuse rules.
// @evidence contracts/common.md#clear-and-simple-design The method only translates ApplyAll's counts into the single result.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The compiler's update result determines reuse, with no filename-specific bypass or invented success.
// @evidence contracts/common.md#meaningful-documentation Native prose explains true and false reuse results.
// @evidenceExclude contracts/portability.md#os-neutral-implementation ApplyAll owns path handling.
// @evidenceExclude contracts/performance.md#efficient-algorithms ApplyAll owns the processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ApplyAll owns reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources ApplyAll owns generation replacement.
func (s *Session) Apply(absPath, content string) bool {
  _, loads := s.ApplyAll([]SessionEdit{{Path: absPath, Content: content}})
  return loads == 0
}

// MaxBatchReplacements limits how often one batch can copy the whole Program's
// file list and path index. Keep 64 body edits incremental even with
// stripInternal, bounding the copied payload per project file to 64 pointers
// and 64 index entries (about 2 KiB on a 64-bit host, samchon/ttsc#3076).
const MaxBatchReplacements = 64

// ApplyAll sets the in-memory content of every edited file and moves the
// resident Program to them, replacing its generation-specific fields. The
// driver facade itself remains stable. Each new generation starts with the
// linked apply pass pending, even if its predecessor failed.
//
// Every text is in the overlay before the first update, so an update that
// reconstructs the Program reads the whole batch at its final text, and the
// files after it already match and are skipped. A batch whose files change
// nothing else meanwhile therefore reconstructs the Program at most once. The
// checker is acquired once, over the last generation, and only when one was
// built. Each edit whose path is no longer a member, because an earlier update
// in the batch dropped it, is skipped. More than MaxBatchReplacements
// distinct changed members go directly to one reconstruction.
//
// A reconstruction asks the disk again for every file, directory and link, so
// it meets what was created, deleted or relinked meanwhile. The text of a file
// that leaves the Program leaves the overlay: nobody reports its later edits,
// and a return reads the disk.
//
// updates counts the edits that kept the Program's structure, unchanged texts
// included, and loads counts full reconstructions.
//
// @evidence contracts/common.md#principled-implementation All overrides are installed before the first update runs, so no generation combines new and old texts of one batch; a reconstruction keeps no answer of an earlier generation, and the replacement checker and host belong to the last one.
// @evidence contracts/common.md#clear-and-simple-design One operation owns buffer updates, incremental compiler updates and checker-lease replacement for any number of files.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Only compiler-approved replacements count as reuse of a changed member. Equal saves consume no replacements.
// @evidence contracts/common.md#meaningful-documentation Native prose states the install order, the single reconstruction and checker, the skipped members and both counts.
// @evidence contracts/portability.md#os-neutral-implementation Resident member spelling, the Program's base directory and its case policy produce the native path key; these are lexical compiler keys, not independent physical-alias or directory capability proofs.
// @evidence contracts/performance.md#efficient-algorithms Each edit costs one override, indexed membership checks and a text comparison. A batch copies the file list and path index at most MaxBatchReplacements times. A reconstruction resolves imports again and borrows unchanged trees unless a hook could have changed them. Only the final generation acquires a checker.
// @evidence contracts/performance.md#reuse-equivalent-work Native parse options, import/reference/augmentation/ambient-name compatibility and package-redirect checks determine data reuse; a member a reconstruction already read at its new text is not updated again.
// @evidence contracts/performance.md#bound-retention-and-release-resources The old checker lease is released before its Program is replaced. The overlay holds one text per edited member. An exact match found during comparison reuses parsed storage.
func (s *Session) ApplyAll(edits []SessionEdit) (updates, loads int) {
  members := make([]*ast.SourceFile, len(edits))
  for index, edit := range edits {
    // SourceFile would dispatch a pending ProgramPlugin and mutate the
    // generation being updated. Use the raw index throughout the batch.
    members[index] = s.sourceFile(edit.Path)
  }
  s.install(edits)
  return s.applyInstalled(edits, members)
}

// install publishes the entire batch before any observation or compiler read.
func (s *Session) install(edits []SessionEdit) {
  if s.overridden == nil {
    s.overridden = map[string]struct{}{}
  }
  for _, edit := range edits {
    key := s.overlay.set(edit.Path, edit.Content)
    s.overridden[key] = struct{}{}
  }
}

// applyInstalled receives the original member for each installed edit.
func (s *Session) applyInstalled(edits []SessionEdit, members []*ast.SourceFile) (updates, loads int) {
  changes, rebuild := s.planReplacements(edits, members)
  replaced := false
  for index, edit := range edits {
    file := members[index]
    if loads != 0 && file != nil {
      // The construction saw the final overlay. A dropped member no longer
      // contributes an update.
      if s.Contains(edit.Path) {
        updates++
      }
      continue
    }
    if changes != nil && file != nil {
      if !changes[index] {
        updates++
        continue
      }
    } else {
      if replaced && !s.advancing {
        file = s.sourceFile(edit.Path)
      }
      if file != nil && s.parsedCurrentText(file, edit) {
        updates++
        continue
      }
    }
    name := edit.Path
    if file != nil {
      name = string(file.FileName())
    }
    built, reused := s.update(name, rebuild)
    replaced = replaced || built
    if reused {
      updates++
    } else if built {
      loads++
    }
  }
  if replaced {
    s.prog.Checker, s.prog.checkerRelease = s.prog.TSProgram.GetTypeChecker(context.Background())
    s.checkerLeases++
  }
  if replaced && loads != 0 {
    s.dropDepartedOverrides()
  }
  return updates, loads
}

// planReplacements compares the final overlay once per distinct member when
// the batch could exceed the copy budget. Only the first occurrence of a
// changed file calls update. Smaller batches compare as they go (#3147).
func (s *Session) planReplacements(edits []SessionEdit, members []*ast.SourceFile) (changes []bool, rebuild bool) {
  if len(members) <= MaxBatchReplacements {
    return nil, false
  }
  var seen map[*ast.SourceFile]struct{}
  if !s.advancing {
    seen = make(map[*ast.SourceFile]struct{}, MaxBatchReplacements+1)
  }
  changes = make([]bool, len(members))
  count := 0
  for i, file := range members {
    if file == nil {
      continue
    }
    if seen != nil {
      if _, repeated := seen[file]; repeated {
        continue
      }
      seen[file] = struct{}{}
    }
    if !s.parsedCurrentText(file, edits[i]) {
      changes[i] = true
      count++
      if count > MaxBatchReplacements {
        return changes, true
      }
    }
  }
  return changes, false
}

// parsedCurrentText reports whether file was parsed from the text the session's
// filesystem returns now. A save that left the text as parsed changes nothing;
// a new generation would only re-parse the file and withdraw diagnostic reuse
// (#2011). The disk read that parsed it dropped a UTF-8 byte order mark the
// buffer may keep.
func (s *Session) parsedCurrentText(file *ast.SourceFile, edit SessionEdit) bool {
  // AdvanceContent supplies one unmapped text per admitted member. Its
  // observers already refreshed their proofs from that text (#3155).
  // ApplyAll can overwrite an earlier edit, so it needs the final view.
  text := edit.Content
  if s.advancing {
    if s.prog.SourcePreamble != "" {
      return s.matchesContent(file, text)
    }
  } else {
    var ok bool
    if text, ok = s.prog.compilerFS().ReadFile(file.FileName()); !ok {
      return false
    }
  }
  parsed := ast.SourceFileInputText(file)
  if len(parsed) != len(text) {
    // A BOM can make equal compiler inputs distinct override bytes.
    return parsedFrom(file, text)
  }
  if parsed != text {
    return false
  }
  // Only replace a buffer that supplied these exact bytes. A preamble,
  // mapping or snapshot can make the compiler see another value (#3249).
  key := s.overlay.key(string(file.FileName()))
  if raw, ok := s.overlay.overrides[key]; ok && raw == text {
    s.overlay.overrides[key] = parsed
  }
  if snapshot := s.prog.compilationSnapshot; s.advancing && snapshot != nil {
    snapshot.shareText(key, text, parsed)
  }
  return true
}

// parsedFrom reports whether file was parsed from text, whose byte order mark
// does not count.
func parsedFrom(file *ast.SourceFile, text string) bool {
  return strings.TrimPrefix(ast.SourceFileInputText(file), sourcePreambleBOM) == strings.TrimPrefix(text, sourcePreambleBOM)
}

// Holds reports whether absPath names a file of the resident Program, and
// whether that file was parsed from content, the file's text without the source
// preamble, while no lookup that missed it finds it by now. A host asks it with
// what the disk holds now, which neither an applied edit nor a file read long
// ago has to equal (samchon/ttsc#2881, samchon/ttsc#2884). A redirected
// package path is indexed but cannot prove its text from another installation.
//
// @evidence contracts/common.md#principled-implementation The parsed text itself is compared, after the preamble that every read of the Program adds is added to content, and MissedMembers asks the failed lookups again.
// @evidence contracts/common.md#clear-and-simple-design One lookup, one comparison and one question to the missed lookups; the caller reads the file.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No time or size stands for the text.
// @evidence contracts/common.md#meaningful-documentation Native prose states both results, the preamble and who asks.
// @evidence contracts/portability.md#os-neutral-implementation The compiler's rooted path conversion and case policy produce the lookup key.
// @evidence contracts/performance.md#efficient-algorithms One indexed lookup and one comparison of the text. Where the letter case does not count, the folders of the file are listed once. An equal text adds the disk questions of MissedMembers.Has.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The question coordinates no shared computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The question acquires and retains nothing.
func (s *Session) Holds(absPath, content string) (member, same bool) {
  file, redirected := s.indexedSource(absPath, s.respelledSources())
  if file == nil {
    return false, false
  }
  if redirected {
    return true, false
  }
  return true, s.matchesContent(file, content) && !s.missed.Has(s.overlay.disk(), file.PathKey())
}

// update replaces the resident generation after the file called name changed.
// With rebuild it skips the in-place attempt. It reports whether a generation
// was installed and whether it reused the old one's data, and leaves the
// session without a checker lease.
func (s *Session) update(name string, rebuild bool) (built, reused bool) {
  // The new host keeps the Program's content mappers, so a mapped file is
  // still transformed by the processes the first generation started.
  newHost := projectHost(s.prog.hosts, s.cwd, s.prog.compilerFS())
  // The old generation retires here, so only past writes matter. After an
  // in-place hook even an unedited file can hold a rewritten import (#3553).
  updateHost := countSourceLoads(newHost, s.prog.parses)
  endLending := func() {}
  var newProg *shimcompiler.Program
  if !s.prog.transformed {
    updateHost, endLending = shimcompiler.LendParsedFiles(s.prog.TSProgram, updateHost)
    if !rebuild {
      changed := shimcompiler.ProgramPathKey(s.prog.TSProgram, shimtspath.ToRootedFilePath(name, s.prog.TSProgram.GetCurrentDirectory()))
      newProg, reused = shimcompiler.ReuseProgram(s.prog.TSProgram, changed, updateHost)
    }
  }
  if !reused {
    s.renew()
    ctx := s.updateCtx
    if ctx == nil {
      ctx = context.Background()
    }
    newProg, _ = shimcompiler.NewProgram(ctx, shimcompiler.NewProgramOptions(s.prog.ParsedConfig, updateHost, true))
  }
  endLending()
  if newProg == nil {
    if !reused && s.prog != nil {
      // s.renew() already cleared source observations for this generation;
      // drop the observer rather than claiming an incomplete snapshot is valid.
      s.prog.inputObserver = nil
      s.prog.sourceInputs = nil
    }
    return false, reused
  }
  e2etrace.Program("program-construction", "driver-update", "constructor-returned", reused, newProg)
  if s.prog.checkerRelease != nil {
    s.prog.checkerRelease()
  }
  s.prog.Checker, s.prog.checkerRelease = nil, nil
  s.prog.TSProgram = newProg
  if !reused {
    s.rememberMissed()
  }
  // The previous generation's answer and transforms would keep its Program
  // reachable.
  s.prog.wholeDiagnostics, s.prog.wholeDiagnosticsOf = nil, nil
  s.prog.selectedDiagnostics = nil
  s.prog.imports, s.prog.parsed, s.prog.queried = nil, nil, nil
  if s.prog.transformed {
    // A report taken before the hook may still own the edited trees.
    s.prog.incremental = shimcompiler.ResidentDiagnostics{}
    s.prog.transformed = false
  }
  s.prog.resetLinkedApply()
  for _, projection := range s.prog.sourceProjections {
    projection.project, projection.bound = nil, nil
  }
  s.prog.InvalidateLinkedDiagnostics()
  s.prog.Host = newHost
  e2etrace.Program("program-load-outcome", "driver-update", "facade-installed", reused, newProg)
  return true, reused
}

// renew has the next Program construction ask the disk again. An update in
// place keeps every resolution, so only a construction can meet a file that was
// created, deleted or relinked since the last one, and nobody reports such a
// change while no member depends on it (samchon/ttsc#2219).
//
// The recorded answers of the config parse stay, since the construction keeps
// that config.
func (s *Session) renew() {
  s.overlay.Renew()
  p := s.prog
  if p.inputObserver == nil {
    return
  }
  if snapshot, ok := p.inputObserver.FS.(*compilationSnapshotFS); ok {
    files := make([]shimtspath.RootedFilePath, 0, len(p.TSProgram.SourceFiles()))
    for _, file := range p.TSProgram.SourceFiles() {
      files = append(files, file.FileName())
    }
    snapshot.renew(files)
  }
  replaced := p.inputObserver.Renew(p.configInputs)
  if p.sourceInputs != nil {
    // Checking the generation joined these answers to the observer's.
    p.sourceInputs.Renew(nil)
  }
  // A batch constructs at most one Program, so these are the answers the last
  // graph was built with.
  if s.advancing {
    p.replacedInputs = replaced
  }
}

// dropDepartedOverrides ends the override of every file that left the Program.
// Its later changes are reported to nobody, so a return reads the disk.
func (s *Session) dropDepartedOverrides() {
  for key := range s.overridden {
    if !s.Contains(key) {
      delete(s.overlay.overrides, key)
      delete(s.overridden, key)
    }
  }
}

// Contains reports whether absPath names a file of the resident Program. Unlike
// Program.SourceFile it dispatches no pending linked hook, so asking leaves the
// generation unmodified for a later Apply or check.
//
// @evidence contracts/common.md#principled-implementation Membership comes from the compiler's own source-file index for the current generation.
// @evidence contracts/common.md#clear-and-simple-design One boolean accessor over the shared raw lookup.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No hook runs and no disk read substitutes for the resident index.
// @evidence contracts/common.md#meaningful-documentation Native prose states the difference from Program.SourceFile.
// @evidence contracts/portability.md#os-neutral-implementation The compiler's rooted path conversion and case policy produce the lookup key.
// @evidence contracts/performance.md#efficient-algorithms One indexed lookup after path conversion.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A membership query coordinates no shared computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The query acquires and retains nothing.
func (s *Session) Contains(absPath string) bool {
  return s.sourceFile(absPath) != nil
}

// Accepts reports whether ApplyAll can follow an edit of all absPaths: each file
// is a member of the resident Program, and only its own text depends on it. A
// project that imports its package.json or a tsconfig makes that file a member
// too. A manifest also decides where modules resolve, and a config decides the
// options and the root files. An update in place keeps all of those, so a host
// loads a Program for such an edit (samchon/ttsc#2220). It keeps the imports as
// well, so a member that was gone when they were resolved is refused once it is
// back, also with the text the Program holds (samchon/ttsc#2884). A host asks
// once for all files of a request. A package redirect requires resolution
// again because the indexed tree belongs to another installation (#3077).
//
// @evidence contracts/common.md#principled-implementation Only a tree indexed by its own compiler path can take an edit. Manifests, project configs, their bases and references, and members a failed lookup now finds require another resolution.
// @evidence contracts/common.md#clear-and-simple-design One predicate serves every host that applies edits.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A config is known by the parsed project and never by its file name.
// @evidence contracts/common.md#meaningful-documentation Native prose states why such a member exists and what the host does instead.
// @evidence contracts/portability.md#os-neutral-implementation Configs and manifests use the physical paths the session's filesystem reports under the Program's case policy.
// @evidence contracts/performance.md#efficient-algorithms One indexed lookup per path and one batch of missed lookup probes. A folded key needs the listings of its folders, each read once per batch. The first candidate indexes the resolution inputs.
// @evidence contracts/performance.md#reuse-equivalent-work Edits that preserve resolutions keep the manifest index. A member supplies its key for lookup probes and its file name for a certified advance.
// @evidence contracts/performance.md#bound-retention-and-release-resources The manifest spellings and renamed targets remain indexed until the next Program construction.
func (s *Session) Accepts(absPaths ...string) bool {
  return s.accepts(absPaths, nil)
}

// collect gathers the Program's members during admission (#3108, #3155).
// Only a successful batch authorizes its caller to use them.
func (s *Session) accepts(absPaths []string, collect func(*ast.SourceFile)) bool {
  members := make([]shimtspath.PathKey, 0, len(absPaths))
  respelled := s.respelledSources()
  for _, path := range absPaths {
    file, redirected := s.indexedSource(path, respelled)
    if file == nil || redirected || s.configures(file) {
      return false
    }
    members = append(members, file.PathKey())
    if collect != nil {
      collect(file)
    }
  }
  return !s.missed.Has(s.overlay.disk(), members...)
}

// A file's suffix says nothing about other names through which the command,
// config parser or module resolver read it (#3450).
func (s *Session) configures(file *ast.SourceFile) bool {
  return s.manifests.IsResolutionInput(s.prog.TSProgram, s.prog.ParsedConfig, s.overlay, file.FileName())
}

// sourceFile looks absPath up in the current generation without hooks.
func (s *Session) sourceFile(absPath string) *ast.SourceFile {
  file, _, _ := s.lookupSource(absPath)
  return file
}

func (s *Session) lookupSource(absPath string) (*ast.SourceFile, shimtspath.RootedFilePath, shimtspath.PathKey) {
  if s.prog == nil || s.prog.TSProgram == nil || absPath == "" {
    return nil, "", ""
  }
  program := s.prog.TSProgram
  name := shimtspath.ToRootedFilePath(absPath, program.GetCurrentDirectory())
  key := shimcompiler.ProgramPathKey(program, name)
  return program.GetSourceFileByPath(key), name, key
}

// respelledSources starts the question of one batch, or returns nil without a
// Program.
func (s *Session) respelledSources() *shimcompiler.RespelledSources {
  if s.prog == nil || s.prog.TSProgram == nil {
    return nil
  }
  return s.missed.Respelled(s.prog.TSProgram, s.overlay.disk())
}

// indexedSource keeps redirected entries visible to Contains so an external
// input cannot bypass resolution. A folded key can also hide a rename of
// the file or a parent (#3486), which respelled finds on the live disk for the
// whole batch.
func (s *Session) indexedSource(absPath string, respelled *shimcompiler.RespelledSources) (file *ast.SourceFile, redirected bool) {
  file, _, key := s.lookupSource(absPath)
  if file == nil || file.PathKey() != key {
    return file, file != nil
  }
  return file, respelled.Has(file)
}

// Program returns the resident driver facade, reflecting every Apply so far.
// Apply can replace its TSProgram, Checker, and Host; callers must not retain
// those generation-specific fields across edits.
//
// @evidence contracts/common.md#principled-implementation The current facade pointer exposes the compiler state installed by the latest Apply.
// @evidence contracts/common.md#clear-and-simple-design This accessor introduces no second Program copy or ownership wrapper.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The accessor returns actual resident state without a stale-result fallback.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes the stable facade from replaceable generation-specific fields under documentation-skill guidance.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Returning an existing Program pointer performs no native filesystem or process boundary operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms This accessor performs no algorithm choice or input-dependent computation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Retrieval does not establish whether resident compiler work remains valid.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This borrowed handle accessor acquires or releases no owned resource.
func (s *Session) Program() *Program {
  return s.prog
}

// SourceText returns the source text the resident program currently holds for
// absPath, or ("", false) when the program has no such file.
// The delegated SourceFile lookup may first run pending linked hooks; their
// latched failure is not returned by this text accessor. Text is the resident
// parsed version, including any source-level preamble, not a new disk receipt.
//
// @evidence contracts/common.md#principled-implementation Lookup returns the resident source's text, distinguishing a missing file from empty content with the boolean.
// @evidence contracts/common.md#clear-and-simple-design Source text retrieval delegates identity lookup to Program.SourceFile rather than duplicating it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No disk reread is substituted for the resident source version.
// @evidence contracts/common.md#meaningful-documentation Native prose states resident-version and missing-file behavior following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Path lookup uses the driver Program's normalized source-file spelling; no native capability is inferred from OS names.
// @evidence contracts/performance.md#efficient-algorithms Program.SourceFile adds path normalization/hash work and indexed lookup, plus any first pending linked-hook execution and its delegated source/native costs. Once hooks are latched this accessor introduces no separate reread or parse; it returns the resident text string without copying its bytes.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This accessor reads state already owned by the session and does not coordinate compilation requests.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returning a string reference does not create a session-owned historical buffer or checker lease.
func (s *Session) SourceText(absPath string) (string, bool) {
  file := s.prog.SourceFile(absPath)
  if file == nil {
    return "", false
  }
  return file.Text(), true
}

// Close releases the current Program's checker lease and content-mapper
// processes. It does not clear the resident Program or overlay, dispose all
// native data, or forbid later calls.
//
// @evidence contracts/common.md#principled-implementation Closing the current Program releases its checker lease; an absent Program has no lease to release.
// @evidence contracts/common.md#clear-and-simple-design Session cleanup delegates lease ownership to Program.Close without a second release ledger.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Cleanup uses the recorded release callback rather than suppressing a compiler failure or guessing an upstream handle.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies cleanup responsibility following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This cleanup delegates an in-process checker lease and crosses no native path or process boundary.
// @evidenceExclude contracts/performance.md#efficient-algorithms Cleanup contains no input-dependent algorithm or data-structure choice.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Lease release does not decide equivalence of compilation requests.
// @evidence contracts/performance.md#bound-retention-and-release-resources Sequential repeated Close is safe through Program.Close's cleared lease-release callback. The Session still retains its Program, FS/cache and overlay; caller ownership and other aliases govern their later reclamation, with no cleared-buffer or full native-disposal promise from this method.
func (s *Session) Close() error {
  if s.prog != nil {
    return s.prog.Close()
  }
  return nil
}
