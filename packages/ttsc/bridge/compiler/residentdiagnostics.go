// gen_shims:hand-maintained
//
// Resident whole-Program diagnostics over tsgo's incremental engine: the state
// a host carries from one Program generation to the next so an edit checks only
// the files it affects.
package compiler

import (
  "bytes"
  "cmp"
  "context"
  "crypto/sha256"
  "encoding/base64"
  "encoding/binary"
  "fmt"
  "iter"
  "maps"
  "reflect"
  "runtime"
  "slices"
  "strings"
  "sync"
  "sync/atomic"
  "time"
  "unsafe"
  "weak"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/checker"
  "github.com/microsoft/TypeScript/tsc/internal/collections"
  innercompiler "github.com/microsoft/TypeScript/tsc/internal/compiler"
  innercore "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/diagnostics"
  "github.com/microsoft/TypeScript/tsc/internal/execute/incremental"
  innerjson "github.com/microsoft/TypeScript/tsc/internal/json"
  "github.com/microsoft/TypeScript/tsc/internal/module"
  innertsoptions "github.com/microsoft/TypeScript/tsc/internal/tsoptions"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// ResidentDiagnostics answers the whole-Program diagnostics of each Program
// generation a resident host loads, carrying upstream's per-file results from
// one generation to the next as `tsc --watch` does. The zero value has no
// previous generation, so its first answer checks every file. A host keeps one
// value per project, copies it into a Program that replaces the previous one,
// and clears it by assigning the zero value.
//
// Upstream decides which files an edit affects, from file versions, references
// and declaration signatures, and it alone finds diagnostics and computes
// signatures. In the following cases a cold load can give a different answer.
// The state then withdraws something upstream stored, or asks upstream's own
// function for it earlier. It never supplies a result of its own:
//
//   - A loaded file's recorded signature is its text hash, which never equals
//     a declaration signature, so the first edit of a file would check every
//     transitive importer. Before a file's old text is dropped, its declaration
//     signature is computed on the generation that still holds it. A large
//     fixed check can omit declarations without readers or global effects.
//   - An unaffected file's diagnostics are copied with the SourceFiles they were
//     computed against. A diagnostic that names a file this generation replaced
//     is dropped before the host can collect the previous generation (#3510).
//     Only the file that owns the diagnostic needs another check.
//   - A signature is a hash of declaration text, so a file that names the same
//     modules keeps its signature although they resolve to other files now. Such
//     a file loses its recorded signature, and its importers are checked again.
//     The private record distinguishes names that exchange targets while
//     keeping the same reference set. It also records whether a TypeScript
//     extension came from the import. A plain snapshot cannot prove either.
//   - Advice on a missing extension or an untyped package can change with
//     nearby files and package metadata. When modules resolve again, drop
//     only results that carry those diagnostics. A relative import cannot
//     gain package advice. A side-effect import cannot report implicit any.
//     CommonJS conversion advice can also name a different package manifest.
//     Verify that message with the current Program before reusing it.
//   - A file renamed only in letter case keeps its path key and its text, but
//     messages write its name. Such a rename starts over. Build information
//     records the key alone, so WriteBuildInfo adds how each name was spelled.
//   - Build information stores locations as offsets and no module resolution.
//     A result it restores is dropped when a file it points into changed, or when
//     its file imports a module without a declaration.
//   - Any file can use a declaration of the global scope without a reference to
//     the file that declares it. A change of such a declaration starts over.
//   - A generation whose query stopped at a syntax error never compared its
//     changes. They stay pending here until a later generation compares them.
//   - A checker raises a report without a location, such as a missing global
//     type, once, and upstream stores it with the file that was checked first.
//     When no stored result holds it any more, a file that was not checked again
//     may still raise it, so all are checked.
//   - Comparing declarations asks the same checkers and may raise such a report
//     first, which hides it from the check. Checkers of their own check the files
//     then.
//   - The JavaScript of a file can follow a declaration elsewhere: an enum member
//     computed from its constant, decorator metadata, an import that stays only
//     for a value. Upstream marks it for the file's direct imports, and none
//     under isolatedModules. Mark every file that reaches a moved declaration
//     when the command can emit or pass on pending writes (#2912, #3289).
//   - Disabling an output can leave its writes pending. Keep only the kinds
//     the new options allow. Turning off declarations also leaves no pass
//     to replace cached declaration errors.
//   - An emit under stripInternal records the signature of the declaration it
//     wrote, which leaves out the internal members that files of the Program see.
//     The signature that counts them is put back, and an edited file of build
//     information that such an emit wrote has none.
//
// Reuse requires that each SourceFile's text is what the compiler parsed: a
// host whose plugins mutate ASTs before checking must use a zero value for
// every generation. A value is not safe for concurrent use.
//
// @evidence contracts/common.md#principled-implementation Upstream's own watch construction decides affected files; the state only completes the signatures it compares, withdraws those of files whose references moved, removes results computed against replaced SourceFiles, marks the JavaScript that follows a moved declaration and withdraws reuse after a global declaration change.
// @evidence contracts/common.md#clear-and-simple-design One value owns the wrapper, its pending changes and its counters, so every resident host follows the same rules through one method.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No file is skipped by path, project or expected result, and the upstream engine is not modified or re-implemented.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state ownership, the zero value, the cases that need more than upstream's reuse, what the state may do in them and the parsed-text premise.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The state performs no filesystem or process operation; path keys come from the compiler.
// @evidenceExclude contracts/performance.md#efficient-algorithms Diagnostics owns the processing strategy.
// @evidence contracts/performance.md#reuse-equivalent-work Per-file diagnostics follow upstream's version, reference and signature proof. Disabling declarations preserves semantic results and pending scripts, and rechecks only the remaining outputs with cached errors.
// @evidence contracts/performance.md#bound-retention-and-release-resources The state holds one Program until replacement and its checkers until replacement or rest. The next wrapper drops reports naming replaced trees before retirement. Pending advice keeps one key per affected result until a check or replacement. Pending global changes hold path keys and hashes. Only a command writing source outputs keeps extra comparison keys during emit.
type ResidentDiagnostics struct {
  // BeforeQuery, when set, runs after the new generation's wrapper replaced the
  // previous one and before any file is checked. Nothing the state owns reaches
  // the previous Program from then on.
  BeforeQuery func()
  // Report, when set, returns the semantic findings the host reports out of
  // those the compiler found, before upstream decides from their number whether
  // to ask for declaration diagnostics. What is stored stays complete.
  Report func([]*innerast.Diagnostic) []*innerast.Diagnostic

  wrapper *incremental.Program
  // globals maps each file that affects the global scope, before or after a
  // change nothing has compared yet, to the signature the stored diagnostics
  // were computed against.
  globals map[tspath.PathKey]string
  // unlocated holds the messages of the reports without a location that were
  // stored before the changes no query has answered yet.
  unlocated map[string]struct{}
  // restart withdraws every stored result at the next comparison.
  restart bool
  // initial means upstream already supplied the complete first snapshot.
  // It expires on replacement even if a syntax error postponed the restart.
  initial bool
  // A syntax error can stop a query before it refreshes package advice.
  // Keep those reports for build information until a semantic check.
  suggestions []pendingAdvice
  checked     int
  whole       bool
  // A Diagnostics query exposes checked paths but never compares output
  // writes. Compile needs the count and can compare writes during emit.
  diagnosticsQuery bool
  // fixedCheckOnly belongs to a private command with no consumer of
  // script history. Public diagnostic clients can ask for MovedDeclarations.
  fixedCheckOnly bool
  // settled is the generation whose changes the latest comparison settled and
  // base the one it compared against. moved holds the files whose declarations
  // differ between the two.
  settled, base weak.Pointer[Program]
  moved         map[tspath.PathKey]struct{}
  // reached holds extra outputs only while the command can compare their
  // contents with the files on disk. The snapshot owns pending output work.
  reached map[tspath.PathKey]struct{}
  // checkedPaths lists the files without a stored semantic result when
  // Diagnostics needs their names or recovery may need a second pass.
  // A full check records only the count until a caller asks for the paths.
  checkedPaths []tspath.PathKey
  // fromBuildInfo is true while wrapper was loaded from disk build info and
  // holds no *compiler.Program yet (calling wrapper.GetProgram would panic).
  fromBuildInfo bool
  // proofs name the file spellings and ambiguous resolutions recorded by
  // WriteBuildInfo or a runtime emit. Upstream alone records neither.
  proofs fileProofs
  // plain marks an emit whose declarations may have been stripped. Follow
  // tsc for file spelling when that emit has no private evidence.
  plain bool
}

// Checked returns how many files the latest Diagnostics call type-checked. A
// call that stopped before the semantic stage checked none.
//
// @evidence contracts/common.md#principled-implementation Each pass counts files without a stored result. A second pass checks only those the first pass left out.
// @evidence contracts/common.md#clear-and-simple-design One accessor over the value Diagnostics recorded.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Full coverage follows either a restart or withdrawal of all remaining results. Partial checks count misses in the upstream result map.
// @evidence contracts/common.md#meaningful-documentation Native prose defines the count and the stopped query.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Reading a field performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant field read.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The accessor makes no reuse decision.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The accessor retains nothing.
func (s *ResidentDiagnostics) Checked() int { return s.checked }

// CheckedWholeProgram reports whether the latest Diagnostics call had no stored
// result to reuse, including a second pass after a locationless report vanished.
//
// @evidence contracts/common.md#principled-implementation The flag is recorded where reuse is withdrawn, so it names the cause rather than inferring it from a count.
// @evidence contracts/common.md#clear-and-simple-design One accessor over the value Diagnostics recorded.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No threshold or project size stands in for the recorded decision.
// @evidence contracts/common.md#meaningful-documentation The flag includes escalation during a semantic query.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Reading a field performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant field read.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The accessor makes no reuse decision.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The accessor retains nothing.
func (s *ResidentDiagnostics) CheckedWholeProgram() bool { return s.whole }

// CheckedPaths returns the canonical path keys of the files the latest
// Diagnostics call type-checked. A call that stopped before the semantic stage
// returns nil. The first request after a full check collects the paths in
// source order. The caller must not modify the returned slice.
//
// @evidence contracts/common.md#principled-implementation A full check covers every source. A partial check records each missing result before checking begins.
// @evidence contracts/common.md#clear-and-simple-design The accessor expands a full check on demand and returns a partial list directly.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The slice is never inferred from external file-change lists or heuristics.
// @evidence contracts/common.md#meaningful-documentation Native prose states the exact meaning, stopped-query nil result and read-only contract.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Path keys are compiler-owned values; no native operation runs here.
// @evidence contracts/performance.md#efficient-algorithms One source traversal fills a single allocation when a consumer asks for all paths.
// @evidence contracts/performance.md#reuse-equivalent-work Later requests return the same read-only slice.
// @evidence contracts/performance.md#bound-retention-and-release-resources The next query releases the slice. Only path keys escape to the caller.
func (s *ResidentDiagnostics) CheckedPaths() []tspath.PathKey {
  if s.whole && s.checked != 0 && s.checkedPaths == nil {
    files := s.wrapper.GetProgram().GetSourceFiles()
    s.checkedPaths = make([]tspath.PathKey, len(files))
    for index, file := range files {
      s.checkedPaths[index] = file.PathKey()
    }
  }
  return s.checkedPaths
}

// ReferencedFilePaths returns GetReferencedFilePaths's answer from the
// reference sets upstream computed for the latest queried generation, and
// whether it could. It cannot when program is not that generation or when
// upstream kept no state for file; the caller then asks a checker.
//
// @evidence contracts/common.md#principled-implementation Upstream builds its set with the same function GetReferencedFilePaths calls, over the same Program, and both sets pass one adaptation.
// @evidence contracts/common.md#clear-and-simple-design One query beside the state that owns the sets keeps their layout out of the hosts.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Another generation's set is never returned, and a file without a record is unknown rather than without references.
// @evidence contracts/common.md#meaningful-documentation Native prose states the source of the answer, both unknown cases and what the caller does then.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Path keys come from the compiler; no native operation runs here.
// @evidence contracts/performance.md#efficient-algorithms Two map lookups replace one symbol lookup per import and one visit of every ambient module per file.
// @evidence contracts/performance.md#reuse-equivalent-work The diagnostic query already paid for the sets of its generation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The state owned the sets before; the returned slice belongs to the caller.
func (s *ResidentDiagnostics) ReferencedFilePaths(program *Program, file *innerast.SourceFile) ([]tspath.PathKey, bool) {
  if s.wrapper == nil || s.fromBuildInfo || s.wrapper.GetProgram() != program {
    return nil, false
  }
  snapshot := snapshotOf(s.wrapper)
  // Upstream records every file it computed a set for, and stores no set for a
  // file without references.
  if _, computed := snapshot.fileInfos.Load(file.PathKey()); !computed {
    return nil, false
  }
  set, _ := incrementalGetReferences(snapshot.references(), file.PathKey())
  return referencedPaths(program, file, set), true
}

// Settled reports whether the latest Diagnostics call compared its generation
// with the one before. A call that stopped at a syntax error, or that ran under
// noCheck, did not: Checked and CheckedPaths then say nothing about which files
// the changes reach.
//
// @evidence contracts/common.md#principled-implementation The answer is the generation settleChanges recorded, compared with the one the state holds.
// @evidence contracts/common.md#clear-and-simple-design One accessor serves the writer of build information and every host that keeps results of its own beside it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Neither an empty result nor a report's content stands in for the recorded comparison.
// @evidence contracts/common.md#meaningful-documentation Native prose names both causes and what the other accessors do not say then.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Comparing generation identities performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant comparison over recorded state.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The accessor makes no reuse decision.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The accessor retains nothing.
func (s *ResidentDiagnostics) Settled() bool {
  return s.wrapper != nil && !s.fromBuildInfo && s.settled == weak.Make(s.wrapper.GetProgram())
}

// LoadBuildInfo initializes this state from a serialized upstream build-info
// payload anchored at logicalBuildInfoPath so the next Diagnostics call reuses
// unaffected files across processes. Unreadable records, incompatible versions
// and mapper mismatches leave the state unchanged and return false. The next
// query checks restored locations against each file and replaces invalid results.
// Where the filesystem ignores letter case, a payload that does not say how its
// file names were spelled, or a file spelled otherwise now, makes the next call
// check every file.
//
// Reading from data avoids touching host.FS, keeping transient state files out
// of compiler input observations. logicalBuildInfoPath must be an absolute
// rooted path matching the anchor used by WriteBuildInfo.
//
// @evidence contracts/common.md#principled-implementation The reader checks diagnostic ranges before upstream narrows them. The next query checks the byte limits of the files each message names.
// @evidence contracts/common.md#clear-and-simple-design One scoped option override supplies the logical build-info anchor while an in-memory BuildInfoReader feeds the supplied bytes without touching the host filesystem.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An invalid record cannot replace a settled state. A location outside its source invalidates the report that uses it.
// @evidence contracts/common.md#meaningful-documentation Native prose states cross-process purpose, rejection cases, observation isolation and anchor matching.
// @evidence contracts/portability.md#os-neutral-implementation logicalBuildInfoPath converts through tspath.TryRootedFilePathFromAbsolute; invalid non-absolute paths return false without OS-specific string rewriting.
// @evidence contracts/performance.md#efficient-algorithms Decodes the build-info JSON once and constructs one upstream incremental snapshot in linear time over the recorded files and diagnostics.
// @evidence contracts/performance.md#reuse-equivalent-work Restores upstream's per-file versions, references, signatures and diagnostics so the next process skips checking unaffected files.
// @evidence contracts/performance.md#bound-retention-and-release-resources The parsed snapshot replaces any previous wrapper; options on parsed are restored via defer before returning.
func (s *ResidentDiagnostics) LoadBuildInfo(parsed *innertsoptions.ParsedCommandLine, host innercompiler.CompilerHost, logicalBuildInfoPath string, data []byte) bool {
  if parsed == nil || host == nil || len(data) == 0 {
    return false
  }
  rooted, ok := tspath.TryRootedFilePathFromAbsolute(logicalBuildInfoPath)
  if !ok {
    return false
  }
  data, proofs, ok := splitFileProofs(data)
  if !ok {
    return false
  }
  reader := &bytesBuildInfoReader{data: data}
  old := readBuildInfoProgramFromBytes(parsed, host, rooted, reader)
  if old == nil || proofs != nil && reader.proofs != nil {
    return false
  }
  s.restore(old)
  s.proofs = proofs
  if reader.proofs != nil {
    s.proofs = reader.proofs
    s.plain = true
  }
  return true
}

// restore replaces the state with old, a wrapper read from build information.
// A nil old leaves the state without a previous generation.
func (s *ResidentDiagnostics) restore(old *incremental.Program) {
  *s = ResidentDiagnostics{
    BeforeQuery: s.BeforeQuery, Report: s.Report, fixedCheckOnly: s.fixedCheckOnly,
    wrapper: old, fromBuildInfo: old != nil,
  }
}

// WriteBuildInfo serializes the current incremental wrapper's state using
// upstream's own build-info emitter anchored at logicalBuildInfoPath, without
// writing to the host filesystem. Returns nil bytes when the state is not
// Settled or upstream reports no pending build-info update. An unsettled state
// holds changes, such as a file's new spelling, that the document cannot
// express, so what was written before it stands. A private line after upstream's
// document records spellings on folding disks and bindings where a set of
// targets cannot identify them (#2686, #3225). Only LoadBuildInfo reads it.
//
// @evidence contracts/common.md#principled-implementation Delegates build-info construction and JSON encoding to upstream incremental.Program.Emit under noEmit so the document matches tsc --incremental byte for byte.
// @evidence contracts/common.md#clear-and-simple-design One scoped option override supplies the logical anchor and captures output through EmitOptions.WriteFile, restoring compiler options via defer.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No custom build-info serializer or field subset is constructed; upstream owns every field and version stamp, and the added line stands outside its document.
// @evidence contracts/common.md#meaningful-documentation Native prose states the logical anchor, filesystem isolation and both causes of a nil return.
// @evidence contracts/portability.md#os-neutral-implementation logicalBuildInfoPath converts through tspath.TryRootedFilePathFromAbsolute; no native filesystem path is written here.
// @evidence contracts/performance.md#efficient-algorithms After upstream emits its JSON, the private writer orders each ambiguous source's names and the resulting digests. Scratch space follows the widest source and the number of records.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Serializes already-computed incremental state for a later process rather than caching within this call.
// @evidence contracts/performance.md#bound-retention-and-release-resources The serialized byte slice transfers to the caller; temporary option overrides are restored via defer before returning.
func (s *ResidentDiagnostics) WriteBuildInfo(ctx context.Context, logicalBuildInfoPath string) ([]byte, error) {
  if !s.Settled() {
    return nil, nil
  }
  rooted, ok := tspath.TryRootedFilePathFromAbsolute(logicalBuildInfoPath)
  if !ok {
    return nil, fmt.Errorf("ttsc: build-info anchor path must be absolute: %q", logicalBuildInfoPath)
  }
  completeSerializedDeclarationSignatures(ctx, s.wrapper.GetProgram(), s.wrapper)
  opts := s.wrapper.Options()
  prevIncremental := opts.Incremental
  prevNoEmit := opts.NoEmit
  prevBuildInfoFile := opts.TsBuildInfoFile
  opts.Incremental = innercore.TSTrue
  opts.NoEmit = innercore.TSTrue
  opts.TsBuildInfoFile = rooted
  defer func() {
    opts.Incremental = prevIncremental
    opts.NoEmit = prevNoEmit
    opts.TsBuildInfoFile = prevBuildInfoFile
  }()
  var captured []byte
  s.wrapper.Emit(ctx, innercompiler.EmitOptions{
    WriteFile: func(_ tspath.RootedFilePath, text string, _ *innercompiler.WriteFileData) error {
      captured = []byte(text)
      return nil
    },
  })
  if len(captured) != 0 {
    if packed := packedFileProofs(s.wrapper.GetProgram()); len(packed) != 0 {
      captured = base64.StdEncoding.AppendEncode(append(captured, '\n'), packed)
    }
  }
  return captured, nil
}

// fileProofs holds the private snapshot's spelling and binding digests.
// Binding records start with a zero byte, which cannot start a file name.
type fileProofs map[uint64]struct{}

// spellingBytes is the length of one digest.
const spellingBytes = 8

func spellingOf(name tspath.RootedFilePath) uint64 {
  sum := sha256.Sum256([]byte(name))
  return binary.BigEndian.Uint64(sum[:spellingBytes])
}

// A set of references cannot prove which of two names reached which target.
// A path directive can also contribute the target of a module (#3225).
// Even one import can supply an extension that a package export also names.
func (r ProgramResolutions) ambiguous(file *innerast.SourceFile) bool {
  path := file.PathKey()
  names := len(r.modules[path]) + len(r.typeReferences[path])
  if names > 1 || names == 1 && len(file.ReferencedFiles) != 0 {
    return true
  }
  for name, resolved := range r.modules[path] {
    return resolved != nil && resolved.ResolvedUsingTsExtension || maySupplyTsExtension(name.Name)
  }
  return false
}

// A wildcard can capture the extension before a suffix in the import.
// Check both directions, including a new export that supplies it itself.
func maySupplyTsExtension(name string) bool {
  for _, extension := range tspath.SupportedTSExtensionsFlat {
    if strings.Contains(name, extension) {
      return true
    }
  }
  return false
}

// One encoder reuses the widest name list and byte buffer for a snapshot.
type bindingEncoder struct {
  keys []module.ModeAwareCacheKey
  data []byte
}

// digest records a source and both sets of name, mode and outcome triples
// in a stable order. Counts and lengths separate the kinds and their fields.
func (e *bindingEncoder) digest(r ProgramResolutions, path tspath.PathKey) uint64 {
  data := append(e.data[:0], 0)
  field := func(value string) {
    data = binary.AppendUvarint(data, uint64(len(value)))
    data = append(data, value...)
  }
  field(string(path))
  order := func(a, b module.ModeAwareCacheKey) int {
    return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.Mode, b.Mode))
  }
  record := func(name module.ModeAwareCacheKey, outcome string) {
    field(name.Name)
    data = binary.AppendUvarint(data, uint64(name.Mode))
    field(outcome)
  }
  modules, directives := r.modules[path], r.typeReferences[path]
  keys := slices.AppendSeq(e.keys[:0], maps.Keys(modules))
  slices.SortFunc(keys, order)
  data = binary.AppendUvarint(data, uint64(len(keys)))
  for _, name := range keys {
    outcome := resolvedModuleOutcome(modules[name])
    record(name, outcome.target)
    // An older record stored just the path even when the import supplied
    // the extension. Reject it also when the new export supplies it.
    if outcome.tsExtensionFromImport {
      data = append(data, 1)
    } else if maySupplyTsExtension(name.Name) {
      data = append(data, 0)
    }
  }
  keys = slices.AppendSeq(keys[:0], maps.Keys(directives))
  slices.SortFunc(keys, order)
  data = binary.AppendUvarint(data, uint64(len(keys)))
  for _, name := range keys {
    record(name, resolvedTypeReferenceName(directives[name]))
  }
  e.data, e.keys = data, keys
  sum := sha256.Sum256(data)
  return binary.BigEndian.Uint64(sum[:spellingBytes])
}

// packedFileProofs supplies both the private snapshot's optional line and
// the runtime's optional JSON field with the same ordered digests.
func packedFileProofs(program *Program) []byte {
  resolutions := ResolutionsOf(program)
  folds := program.CaseSensitivity().IsCaseInsensitive()
  files := program.GetSourceFiles()
  var encoder bindingEncoder
  var digests []uint64
  if folds {
    digests = make([]uint64, 0, len(files))
  }
  for _, file := range files {
    if folds {
      digests = append(digests, spellingOf(file.FileName()))
    }
    if resolutions.ambiguous(file) {
      digests = append(digests, encoder.digest(resolutions, file.PathKey()))
    }
  }
  if len(digests) == 0 {
    return nil
  }
  // One set of names is one payload, whatever order the files came in.
  slices.Sort(digests)
  packed := make([]byte, 0, len(digests)*spellingBytes)
  for _, digest := range digests {
    packed = binary.BigEndian.AppendUint64(packed, digest)
  }
  return packed
}

// splitFileProofs accepts older documents without binding records. Missing
// evidence withdraws reuse when the next generation needs it.
func splitFileProofs(data []byte) (document []byte, proofs fileProofs, ok bool) {
  document, line, found := bytes.Cut(data, []byte{'\n'})
  if !found {
    return data, nil, true
  }
  packed, err := base64.StdEncoding.DecodeString(string(line))
  if err != nil {
    return nil, nil, false
  }
  proofs, ok = unpackFileProofs(packed)
  return document, proofs, ok
}

func unpackFileProofs(packed []byte) (fileProofs, bool) {
  if len(packed)%spellingBytes != 0 {
    return nil, false
  }
  proofs := make(fileProofs, len(packed)/spellingBytes)
  for ; len(packed) != 0; packed = packed[spellingBytes:] {
    proofs[binary.BigEndian.Uint64(packed)] = struct{}{}
  }
  return proofs, true
}

// spell reports whether every file of program that old knew has the name it had
// then. A case-sensitive filesystem gives another spelling another path key, so
// its files need no record.
func (s fileProofs) spell(program *Program, old incrementalSnapshot) bool {
  if program.CaseSensitivity().IsCaseSensitive() {
    return true
  }
  for _, file := range program.GetSourceFiles() {
    if _, known := old.fileInfos.Load(file.PathKey()); !known {
      continue
    }
    if _, same := s[spellingOf(file.FileName())]; !same {
      return false
    }
  }
  return true
}

// MovedDeclarations returns the files of the latest queried generation whose
// declaration output differs from base's or names files that moved since, and
// whether that is known. It is known only when that query compared exactly
// these two generations and kept stored results: a query that stopped at a
// syntax error compared none. A file that is absent from the result, and from
// base, is new. A file whose text and declarations are the same can still have
// references that resolve elsewhere, which the caller compares itself.
//
// The caller must not modify the result.
//
// @evidence contracts/common.md#principled-implementation The set is what upstream's own signature comparison decided for exactly the two generations the caller names; any other pair is reported as unknown.
// @evidence contracts/common.md#clear-and-simple-design A consumer that invalidates by declarations reads one decision instead of emitting every declaration again.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An unmatched base never falls back to a partial set.
// @evidence contracts/common.md#meaningful-documentation Native prose defines the two generations, the unknown answer, new files and the part the caller compares.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Comparing generation identities performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant comparison over recorded state.
// @evidence contracts/performance.md#reuse-equivalent-work The diagnostic query already computed these signatures; the caller adds no emit.
// @evidence contracts/performance.md#bound-retention-and-release-resources The generations are weak and the set holds one key per changed file until the next comparison.
func (s *ResidentDiagnostics) MovedDeclarations(base weak.Pointer[Program]) (map[tspath.PathKey]struct{}, bool) {
  if s.base != base || s.base == (weak.Pointer[Program]{}) {
    return nil, false
  }
  // A query that stopped at a syntax error settled nothing, so the record still
  // describes the generation before this one.
  if !s.Settled() {
    return nil, false
  }
  return s.moved, true
}

// Diagnostics returns program's whole-Program report, equal to a cold load's,
// and makes program the generation the next call reuses. The report is raw
// unless Report is set. Every SourceFile it names is program's own. The previous
// generation is released before the query, so its checkers are collectable while
// program is checked.
//
// A query that stops before the semantic stage keeps program's wrapper, whose
// pending changes the next generation compares.
//
// @evidence contracts/common.md#principled-implementation Missing signatures are completed on the generation that still holds the old text, the wrapper replaces its predecessor before checking, and results naming replaced files are removed inside the semantic stage, so upstream checks exactly the remaining files once.
// @evidence contracts/common.md#clear-and-simple-design Construction, comparison and query are three steps over the state's present wrapper, with upstream's own stage order around them.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Upstream identifies its mode advice by message key and supplies its current arguments. A mismatch withdraws the stored result so the checker decides the new one.
// @evidence contracts/common.md#meaningful-documentation Native prose states the cold-load equality, the release order and the stopped query.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Path keys come from the compiler's own SourceFiles; no native operation runs here.
// @evidence contracts/performance.md#efficient-algorithms Resident updates compare resolutions by name and mode. One walk of copied results checks locations and records keys needing fresh advice. Only these keys need another visit for advice. Restoration sorts ambiguous bindings per source and checks each diagnostic range during the location walk. Only files with unresolved targets need symbol lookups for ambient modules. Each first-edited implementation needs one declaration emit.
// @evidence contracts/performance.md#reuse-equivalent-work A graph reload refreshes extension advice and implicit-any diagnostics for non-relative imports. Relative JavaScript imports and side effects alone keep their results. Unchanged mode advice survives a copy or restoration. A lost report without a location can require checking the remaining files too.
// @evidence contracts/performance.md#bound-retention-and-release-resources The previous wrapper becomes unreachable before checking starts. Diagnostic queries exclude source write comparisons even during restoration. The returned slice belongs to the caller.
func (s *ResidentDiagnostics) Diagnostics(ctx context.Context, program *Program) []*innerast.Diagnostic {
  // Advancing a restored snapshot can already schedule outputs (#3436).
  s.diagnosticsQuery = true
  s.begin(ctx, program)
  view := &residentProgram{incrementalProgram: s.wrapper, state: s}
  return GetDiagnosticsOfAnyProgram(ctx, view, nil, false, view.GetBindDiagnostics, func(ctx context.Context, file *innerast.SourceFile) []*innerast.Diagnostic {
    found := view.GetSemanticDiagnostics(ctx, file)
    if s.Report != nil {
      found = s.Report(found)
    }
    return found
  })
}

// Rest returns a Program over program's files that has made no checker yet, and
// has the state answer from it. An owner of several projects calls it for one
// that no request reads, since a checker holds every type it resolved. The
// parsed files, the resolutions and the stored results stay, so a later
// generation is checked as it would have been. The owner must continue from the
// returned Program and drop its own references to program, because either one
// keeps the checkers.
//
// It returns program itself when upstream does not reuse it.
//
// @evidence contracts/common.md#principled-implementation A checker belongs to one Program generation, so upstream's own reuse of a Program over the same files yields the same generation without them.
// @evidence contracts/common.md#clear-and-simple-design One call replaces the Program and moves the state to it. When to rest is the owner's decision.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No checker is emptied in place, and a refused reuse is not replaced by a new load.
// @evidence contracts/common.md#meaningful-documentation The prose states what is released, what stays and what the owner must drop.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing is read from the disk.
// @evidence contracts/performance.md#efficient-algorithms A successful replacement copies the file list and path index once. No file is parsed, bound or checked.
// @evidence contracts/performance.md#reuse-equivalent-work Every stored diagnostic and signature stands, because the files and resolutions are the same objects.
// @evidence contracts/performance.md#bound-retention-and-release-resources The state keeps no reference to program or its checkers after a successful reuse. A refusal keeps that one Program.
func (s *ResidentDiagnostics) Rest(program *Program) *Program {
  fresh := withoutCheckers(program)
  if fresh == nil {
    return program
  }
  s.replaceProgram(program, fresh)
  return fresh
}

// replaceProgram has the current generation answer from next in place of program.
// Both hold the same files and resolutions, so every stored result stands. It
// does nothing when program is not the current generation.
func (s *ResidentDiagnostics) replaceProgram(program, next *Program) {
  if s.wrapper == nil || s.fromBuildInfo || s.wrapper.GetProgram() != program {
    return
  }
  if s.settled == weak.Make(program) {
    s.settled = weak.Make(next)
  }
  setWrappedProgram(s.wrapper, next)
}

// setWrappedProgram has wrapper read next, whose files have the same paths and
// texts as those of the Program it read before.
func setWrappedProgram(wrapper *incremental.Program, next *Program) {
  *(**Program)(unsafe.Add(unsafe.Pointer(wrapper), incrementalLayout().program)) = next
}

// begin makes program the current generation and releases the previous one, so
// that semantic and settleChanges answer for program. A nonempty replaced
// list names every old source replaced without changing graph membership.
func (s *ResidentDiagnostics) begin(ctx context.Context, program *Program, replaced ...*innerast.SourceFile) {
  s.advance(ctx, program, replaced)
  s.checked, s.whole, s.checkedPaths = 0, false, nil
  if s.BeforeQuery != nil {
    s.BeforeQuery()
  }
}

// semantic is the semantic stage of the current generation's report. It checks
// the files without a result that still holds, and answers for file, or for
// every file when file is nil.
func (s *ResidentDiagnostics) semantic(ctx context.Context, file *innerast.SourceFile) []*innerast.Diagnostic {
  s.compare(ctx)
  // An unchanged report needs no checker, even when the previous check
  // raised a global. Recovery below can still withdraw cached files (#3523).
  if s.checked == 0 && len(s.unlocated) == 0 {
    return s.wrapper.GetSemanticDiagnostics(ctx, file)
  }
  program := s.wrapper.GetProgram()
  checking := checkingProgram(ctx, program)
  s.checkThrough(ctx, checking)
  answer := s.wrapper.GetSemanticDiagnostics(ctx, file)
  if ctx.Err() == nil && s.settleUnlocated(program) {
    s.checkThrough(ctx, checking)
    answer = s.wrapper.GetSemanticDiagnostics(ctx, file)
  }
  return answer
}

// checkingProgram shares the files with fresh checkers if comparing
// declarations or an earlier check already raised a global diagnostic.
// Checkers raise it once. Reusing them would lose the diagnostic from
// the file that needs it when rebuilding a discarded result.
func checkingProgram(ctx context.Context, program *Program) *Program {
  if len(program.GetGlobalDiagnostics(ctx)) == 0 {
    return program
  }
  for _, file := range program.GetSourceFiles() {
    if file.ContentMapper() != "" {
      continue
    }
    host := loadedFilesHost{CompilerHost: program.Host(), program: program}
    if fresh, _, _, err := program.UpdateProgram(ctx, file.PathKey(), host, nil, nil); err == nil && fresh != nil {
      return fresh
    }
    break
  }
  return program
}

// loadedFilesHost answers a Program built again with the files program holds.
type loadedFilesHost struct {
  innercompiler.CompilerHost
  program *Program
}

func (h loadedFilesHost) GetSourceFile(options innerast.SourceFileParseOptions) *innerast.SourceFile {
  if file := h.program.GetSourceFileByPath(options.PathKey); file != nil {
    return file
  }
  return h.CompilerHost.GetSourceFile(options)
}

// checkThrough has upstream check the files without a stored result with the
// checkers of checking, a Program over the same files. Upstream carries every
// stored result to a generation over checking, checks the others there and
// carries all of them back, so the state holds a new wrapper of its own Program
// afterwards. Nothing happens when checking is that Program or every file has a
// stored result.
func (s *ResidentDiagnostics) checkThrough(ctx context.Context, checking *Program) {
  program := s.wrapper.GetProgram()
  if checking == program || ctx.Err() != nil || snapshotOf(s.wrapper).semanticDiagnostics.Size() == len(program.GetSourceFiles()) {
    return
  }
  host := incremental.CreateHost(program.Host())
  through := incremental.NewProgram(checking, s.wrapper, host, time.Now, false)
  through.GetSemanticDiagnostics(ctx, nil)
  if ctx.Err() != nil {
    return
  }
  s.wrapper = incremental.NewProgram(program, through, host, time.Now, false)
}

// recordUnlocated keeps the reports without a location that previous stored,
// before program's changes drop some of its results.
func (s *ResidentDiagnostics) recordUnlocated(program *Program, previous incrementalSnapshot, fromBuildInfo bool) {
  files := program.GetSourceFiles()
  previous.semanticDiagnostics.Range(func(path tspath.PathKey, stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
    diagnostics := heldDiagnostics(stored)
    if fromBuildInfo && len(files) != 0 {
      // The file only anchors locations, which are not asked for here.
      file := program.GetSourceFileByPath(path)
      if file == nil {
        file = files[0]
      }
      diagnostics = incrementalGetDiagnostics(stored, program, file)
    }
    for _, diagnostic := range diagnostics {
      if diagnostic.File() == nil {
        if s.unlocated == nil {
          s.unlocated = make(map[string]struct{})
        }
        s.unlocated[diagnostic.String()] = struct{}{}
      }
    }
    return true
  })
}

// settleUnlocated reports whether a report without a location is no longer
// stored with any file while some files were not checked in this query. Their
// results are removed then, since one of them may raise the report too.
func (s *ResidentDiagnostics) settleUnlocated(program *Program) bool {
  unlocated := s.unlocated
  s.unlocated = nil
  if len(unlocated) == 0 || s.whole || s.wrapper.Options().NoCheck.IsTrue() {
    return false
  }
  snapshot := snapshotOf(s.wrapper)
  // A result still in its build-information form holds no such report:
  // dropUnprovenResults removed those.
  snapshot.semanticDiagnostics.Range(func(_ tspath.PathKey, stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
    for _, diagnostic := range heldDiagnostics(stored) {
      if diagnostic.File() == nil {
        delete(unlocated, diagnostic.String())
      }
    }
    return true
  })
  if len(unlocated) == 0 {
    return false
  }
  files := program.GetSourceFiles()
  if len(s.checkedPaths) == len(files) {
    return false
  }
  checked := make(map[tspath.PathKey]struct{}, len(s.checkedPaths))
  for _, path := range s.checkedPaths {
    checked[path] = struct{}{}
  }
  for _, file := range files {
    path := file.PathKey()
    if _, done := checked[path]; !done {
      snapshot.semanticDiagnostics.Delete(path)
    }
  }
  // A sparse prefix can start anywhere. Only CheckedPaths should expand
  // the final full check, in source order (#3172).
  s.checked, s.whole, s.checkedPaths = len(files), true, nil
  return true
}

// advance wraps program over the current generation and replaces it.
func (s *ResidentDiagnostics) advance(ctx context.Context, program *Program, replaced []*innerast.SourceFile) {
  // A resident load starts from a copy of its lender's state and can still be
  // discarded. The lender then answers from its own pending records (#3613).
  s.globals, s.unlocated = maps.Clone(s.globals), maps.Clone(s.unlocated)
  previous := s.wrapper
  fromBuildInfo := s.fromBuildInfo
  if previous != nil && !fromBuildInfo && previous.GetProgram() == program {
    return
  }
  // A restart cannot use comparisons with the old declarations. Decide
  // the cases visible from the loaded graph before waking old checkers
  // (#3431). A successful replacement cannot remove a global file.
  s.restart = s.restart || previous == nil || innertsoptions.CompilerOptionsAffectSemanticDiagnostics(previous.Options(), program.Options())
  refreshAdvice := len(s.suggestions) != 0
  var prior *Program
  if previous != nil && !fromBuildInfo {
    prior = previous.GetProgram()
    if !ResolutionsOf(prior).Shared(ResolutionsOf(program)) {
      refreshAdvice = true
      s.restart = s.restart || spellsFilesAnew(prior, program)
    }
    if !s.restart && len(replaced) == 0 {
      s.restart = snapshotOf(previous).lostGlobal(program)
    }
    if !s.restart {
      s.recordDeclarationSignatures(ctx, program, previous, replaced)
    } else if s.fixedCheckOnly && !program.Options().NoCheck.IsTrue() {
      // Only a private check can discard the output history as well.
      s.restore(nil)
      s.restart = true
      previous, prior = nil, nil
    }
  }
  s.wrapper = incremental.NewProgram(program, previous, incremental.CreateHost(program.Host()), time.Now, false)
  s.initial = previous == nil && !program.Options().Build.IsTrue()
  s.fromBuildInfo = false
  if previous == nil {
    return
  }
  old, next := snapshotOf(previous), snapshotOf(s.wrapper)
  if previous.Options() != program.Options() {
    before, enabled := incremental.GetFileEmitKind(previous.Options()), incremental.GetFileEmitKind(program.Options())
    if removed := before &^ enabled; removed != 0 {
      s.retireOutputs(next, enabled, removed)
    }
  }
  s.recordUnlocated(program, old, fromBuildInfo)
  if fromBuildInfo {
    s.restart = s.restart || (!s.plain || s.proofs != nil) && !s.proofs.spell(program, old) || old.lostGlobal(program)
    // WriteBuildInfo records signatures that count internal members.
    if s.plain && previous.Options().StripInternal.IsTrue() {
      next.withdrawStrippedSignatures(program, old)
    }
    s.plain = false
    next.dropUnprovenResults(ctx, program, old)
  }
  s.suggestions = next.dropStale(program, refreshAdvice)
  next.withdrawMovedSignatures(program, old, prior, s.proofs)
  s.proofs = nil
  s.trackGlobals(old, next)
}

// The builder adds new work to the previous queue. Intersect that union
// with the new options so disabled maps cannot survive noEmit (#3433).
func (s *ResidentDiagnostics) retireOutputs(next incrementalSnapshot, enabled, removed incremental.FileEmitKind) {
  next.pendingEmit.Range(func(path tspath.PathKey, pending incremental.FileEmitKind) bool {
    if remaining := pending & enabled; remaining != pending {
      if remaining == 0 {
        next.pendingEmit.Delete(path)
      } else {
        next.pendingEmit.Store(path, remaining)
      }
      next.buildInfoEmitPending.Store(true)
    }
    return true
  })
  // Only disabling declarations removes the pass that would replace
  // cached declaration errors (#3432). Map changes keep those errors.
  if removed&incremental.FileEmitKindDtsErrors == 0 || next.emitDiagnostics.Size() == 0 {
    return
  }
  // The cache does not distinguish script errors from declaration errors.
  // Ask for the remaining outputs only on files with a cached error.
  if scripts := enabled & incremental.FileEmitKindAllJs; scripts != 0 && !s.fixedCheckOnly {
    marked := s.writeComparisons()
    next.emitDiagnostics.Range(func(path tspath.PathKey, _ *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
      next.markOutputs(path, scripts, marked)
      return true
    })
  }
  next.emitDiagnostics.Clear()
  next.buildInfoEmitPending.Store(true)
}

// usesDeclarationSignature follows upstream's updateShapeSignature. JSON and
// declaration files always use the source version, even when forcing a
// declaration emit would produce text (samchon/ttsc#3082).
func usesDeclarationSignature(file *innerast.SourceFile) bool {
  return file != nil && !file.IsDeclarationFile && file.ScriptKind != innercore.ScriptKindJSON
}

// recordDeclarationSignatures computes, on previous, the declaration signature
// of each replaced implementation whose recorded signature is its text hash.
//
// The recorded signature must describe the text the importers' stored results
// were checked against. While changes are pending, a file that depends on one
// may already read differently, so it keeps its text hash and upstream checks
// its importers.
func (s *ResidentDiagnostics) recordDeclarationSignatures(ctx context.Context, program *Program, previous *incremental.Program, edits []*innerast.SourceFile) {
  old := snapshotOf(previous)
  prior := previous.GetProgram()
  var unsettled map[tspath.PathKey]struct{}
  settled := s.globals == nil && !s.restart
  var pending []pendingSignature
  // Only a reload can exceed the in-place limit. Keep its changed modules
  // separate from the subset that needs an old declaration (#3524).
  trace := s.fixedCheckOnly && len(edits) == 0 && len(program.GetSourceFiles()) > maxFileReplacements
  var otherModules []tspath.PathKey
  replacements := 0
  for replaced := range replacedSources(program, prior, edits) {
    replacements++
    implementation := usesDeclarationSignature(replaced)
    if !implementation && !trace {
      continue
    }
    info, ok := old.fileInfos.Load(replaced.PathKey())
    if !ok {
      continue
    }
    if implementation && info.Signature() == info.Version() {
      if !settled {
        return
      }
      if unsettled == nil {
        // No query has compared these changes yet.
        unsettled = old.dependentsOf(old.changedFiles.Range)
      }
      if _, skip := unsettled[replaced.PathKey()]; !skip {
        pending = append(pending, pendingSignature{replaced, info})
        continue
      }
    }
    if trace && !info.AffectsGlobalScope() {
      otherModules = append(otherModules, replaced.PathKey())
    }
  }
  // The reload boundary counts changed texts. Declaration files and
  // already computed signatures can leave just one old emit that would
  // wake the previous checkers for the entire batch (#3434).
  if trace && replacements > maxFileReplacements && len(pending) != 0 {
    pending = old.withReaders(program, pending, otherModules)
  }
  storeDeclarationSignatures(ctx, prior, old, pending)
}

// After rest, even one old declaration can bring back the previous checkers.
// A fixed check needs comparisons only where they can save a reader's work
// (#3428). A cycle of changed modules alone has no such reader (#3430).
//
// Start at current files outside the batch and at global declarations.
// Follow the old forward edges through all replaced modules, including
// declaration files and implementations with stored signatures. A false
// entry stays in unread so the root scan cannot visit it again (#3524).
func (s incrementalSnapshot) withReaders(program *Program, pending []pendingSignature, otherModules []tspath.PathKey) []pendingSignature {
  unread := make(map[tspath.PathKey]bool, len(pending)+len(otherModules))
  for _, entry := range pending {
    if !entry.info.AffectsGlobalScope() {
      unread[entry.file.PathKey()] = true
    }
  }
  if len(unread) == 0 {
    return pending
  }
  for _, path := range otherModules {
    unread[path] = true
  }
  references := s.references()
  var queue []tspath.PathKey
  follow := func(path tspath.PathKey) {
    if targets, ok := incrementalGetReferences(references, path); ok {
      for target := range targets.Keys() {
        if unread[target] {
          unread[target] = false
          queue = append(queue, target)
        }
      }
    }
  }
  for _, file := range program.GetSourceFiles() {
    if len(queue) == len(unread) {
      return pending
    }
    if _, candidate := unread[file.PathKey()]; !candidate {
      follow(file.PathKey())
    }
  }
  for i := 0; i < len(queue); i++ {
    if len(queue) == len(unread) {
      return pending
    }
    follow(queue[i])
  }
  return slices.DeleteFunc(pending, func(entry pendingSignature) bool {
    return unread[entry.file.PathKey()]
  })
}

// pendingSignature is a file whose recorded signature is still its text hash,
// with the record that receives its declaration signature.
type pendingSignature struct {
  file *innerast.SourceFile
  info *incremental.FileInfo
}

// storeDeclarationSignatures computes the declaration signature of every
// pending file of program and stores it in the file's record of snapshot. It
// reports whether any was stored.
//
// All workers start and finish inside WithInternalDeclarations so every emit
// includes the @internal members that the rest of the Program sees.
func storeDeclarationSignatures(ctx context.Context, program *Program, snapshot incrementalSnapshot, pending []pendingSignature) bool {
  if len(pending) == 0 {
    return false
  }
  var stored atomic.Bool
  WithInternalDeclarations(program, func() {
    forEachSignature(len(pending), program.SingleThreaded(), func(index int) {
      entry := pending[index]
      if signature := declarationSignature(ctx, program, snapshot, entry.file); signature != "" {
        *snapshot.signature(entry.info) = signature
        stored.Store(true)
      }
    })
  })
  return stored.Load()
}

// forEachSignature visits each pending file once and waits for every emit.
// Follow upstream's collectAllAffectedFiles limit, but start only that many
// workers. A worker takes another file as soon as it finishes a declaration,
// so a large file cannot hold up a whole partition (samchon/ttsc#3075).
func forEachSignature(count int, singleThreaded bool, emit func(int)) {
  workers := min(count, runtime.GOMAXPROCS(0))
  if singleThreaded || workers <= 1 {
    // Keep the order of upstream's single-threaded work group.
    for index := count - 1; index >= 0; index-- {
      emit(index)
    }
    return
  }
  var remaining atomic.Int64
  remaining.Store(int64(count))
  var first sync.Once
  var failure any
  visit := func() {
    // A worker's panic cannot reach the request handler on its own.
    // Stop assigning files and let every active emit leave the shared
    // declaration options before propagating the failure (#3215).
    defer func() {
      if fault := recover(); fault != nil {
        first.Do(func() {
          remaining.Store(0)
          failure = fault
        })
      }
    }()
    for {
      index := remaining.Add(-1)
      if index < 0 {
        return
      }
      emit(int(index))
    }
  }
  var group sync.WaitGroup
  for worker := 1; worker < workers; worker++ {
    group.Go(visit)
  }
  defer func() {
    group.Wait()
    if failure != nil {
      panic(failure)
    }
  }()
  visit()
}

// declarationSignature is the signature upstream's affected-file walk computes
// for file, or "" when file emits no declaration.
func declarationSignature(ctx context.Context, program *Program, snapshot incrementalSnapshot, file *innerast.SourceFile) string {
  signature := ""
  program.Emit(ctx, innercompiler.EmitOptions{
    TargetSourceFiles: []*innerast.SourceFile{file},
    EmitOnly:          innercompiler.EmitOnlyBuilderSignature,
    WriteFile: func(_ tspath.RootedFilePath, text string, data *innercompiler.WriteFileData) error {
      signature = incrementalComputeSignature(snapshot.pointer, file, text, data)
      return nil
    },
  })
  return signature
}

// completeSerializedDeclarationSignatures replaces text-hash placeholders in
// the current generation with their declaration signatures before that state
// crosses a process boundary. Unlike a resident host, the next process no
// longer owns this generation's old text, so it cannot complete the comparison
// lazily when a later edit arrives. JSON and declaration files keep the text
// hash that upstream uses for them.
func completeSerializedDeclarationSignatures(ctx context.Context, program *Program, wrapper *incremental.Program) {
  if program == nil || wrapper == nil {
    return
  }
  snapshot := snapshotOf(wrapper)
  var pending []pendingSignature
  for _, file := range program.GetSourceFiles() {
    if !usesDeclarationSignature(file) {
      continue
    }
    info, ok := snapshot.fileInfos.Load(file.PathKey())
    if !ok || info.Signature() != info.Version() {
      continue
    }
    pending = append(pending, pendingSignature{file, info})
  }
  if storeDeclarationSignatures(ctx, program, snapshot, pending) {
    snapshot.buildInfoEmitPending.Store(true)
  }
}

// A removed global has no new signature to compare. A redirect to another
// file does not retain the old key in the next snapshot's file records.
func (s incrementalSnapshot) lostGlobal(program *Program) bool {
  lost := false
  s.fileInfos.Range(func(path tspath.PathKey, info *incremental.FileInfo) bool {
    if info.AffectsGlobalScope() {
      file := program.GetSourceFileByPath(path)
      lost = file == nil || file.PathKey() != path
    }
    return !lost
  })
  return lost
}

// trackGlobals records changes that can move global scope. A new global
// has no old signature, which nothing equals.
func (s *ResidentDiagnostics) trackGlobals(previous, next incrementalSnapshot) {
  next.changedFiles.Range(func(path tspath.PathKey) bool {
    old, existed := previous.fileInfos.Load(path)
    current, exists := next.fileInfos.Load(path)
    if !(existed && old.AffectsGlobalScope()) && !(exists && current.AffectsGlobalScope()) {
      return true
    }
    // The new generation starts from the old signature, or from none for a new
    // file and for one whose references moved.
    signature := ""
    if exists {
      signature = current.Signature()
    }
    if _, tracked := s.globals[path]; tracked && signature != "" {
      return true
    }
    if s.globals == nil {
      s.globals = make(map[tspath.PathKey]string)
    }
    s.globals[path] = signature
    return true
  })
}

// withdrawMovedSignatures clears the recorded signature of every file whose
// references moved, and has the next comparison visit it. Upstream compares
// declarations as text, so a barrel that names the same modules counts as
// unchanged although they are other files now, and its importers would keep
// their results. No declaration equals an absent signature.
//
// prior is the Program old describes, or nil when old was read from disk.
func (s incrementalSnapshot) withdrawMovedSignatures(program *Program, old incrementalSnapshot, prior *Program, proofs fileProofs) {
  next := ResolutionsOf(program)
  var encoder bindingEncoder
  var resolutions ProgramResolutions
  if prior != nil {
    if resolutions = ResolutionsOf(prior); resolutions.Shared(next) {
      return
    }
  }
  for _, file := range program.GetSourceFiles() {
    path := file.PathKey()
    before, existed := old.fileInfos.Load(path)
    info, ok := s.fileInfos.Load(path)
    if !existed || !ok {
      continue
    }
    agree := before.ImpliedNodeFormat() == info.ImpliedNodeFormat()
    if agree && prior != nil {
      agree = resolutions.Agree(next, path)
    } else if agree && next.ambiguous(file) {
      agree = false
      if len(proofs) != 0 {
        _, agree = proofs[encoder.digest(next, path)]
      }
    }
    if agree {
      references, _ := incrementalGetReferences(old.references(), path)
      current, _ := incrementalGetReferences(s.references(), path)
      if references.Equals(current) {
        continue
      }
      // An edit explains what the file no longer asks for. Only the earlier
      // resolutions tell that from a reference that moved.
      if prior != nil && before.Version() != info.Version() {
        dropped := resolutions.droppedTargets(next, prior, path)
        moved := false
        for reference := range references.Keys() {
          if _, explained := dropped[reference]; !explained && !current.Has(reference) {
            moved = true
            break
          }
        }
        if !moved {
          continue
        }
      }
    }
    *s.signature(info) = ""
    s.changedFiles.Add(path)
  }
}

// withdrawStrippedSignatures clears the signature of every file edited since old,
// the build information of an emit under stripInternal. That signature leaves out
// the internal members of a text that is gone. An edit that deletes one would
// compare as equal, and its importers would keep their results.
func (s incrementalSnapshot) withdrawStrippedSignatures(program *Program, old incrementalSnapshot) {
  for _, file := range program.GetSourceFiles() {
    before, existed := old.fileInfos.Load(file.PathKey())
    info, ok := s.fileInfos.Load(file.PathKey())
    if existed && ok && !file.IsDeclarationFile && before.Version() != info.Version() {
      *s.signature(info) = ""
    }
  }
}

// internalSignatures returns the signature of each file that the next emit
// writes and that can hold an internal member. The emit records that of the
// declaration it writes, so the caller puts these back. It returns nil where
// that declaration has every member. A file without the mark has the same
// declaration either way.
func (s *ResidentDiagnostics) internalSignatures() map[*incremental.FileInfo]string {
  options := s.wrapper.Options()
  if !options.StripInternal.IsTrue() || !options.GetEmitDeclarations() {
    return nil
  }
  program, snapshot := s.wrapper.GetProgram(), snapshotOf(s.wrapper)
  var signatures map[*incremental.FileInfo]string
  snapshot.pendingEmit.Range(func(path tspath.PathKey, kinds incremental.FileEmitKind) bool {
    if kinds&incremental.FileEmitKindAllDts == 0 {
      return true
    }
    if file := program.GetSourceFileByPath(path); usesDeclarationSignature(file) && marksInternal(file) {
      if info, ok := snapshot.fileInfos.Load(path); ok {
        if signatures == nil {
          signatures = make(map[*incremental.FileInfo]string)
        }
        signatures[info] = info.Signature()
      }
    }
    return true
  })
  return signatures
}

// forgetStrippedSignatures has the text hash stand for the signature of each file
// that can hold an internal member, as in a loaded Program. A host calls it after
// it took build information over from an emit, which recorded none that counts
// such a member. The first edit of the file then computes one from the old text.
func (s *ResidentDiagnostics) forgetStrippedSignatures() {
  if !s.wrapper.Options().StripInternal.IsTrue() {
    return
  }
  snapshot := snapshotOf(s.wrapper)
  for _, file := range s.wrapper.GetProgram().GetSourceFiles() {
    if file.IsDeclarationFile || !marksInternal(file) {
      continue
    }
    if info, ok := snapshot.fileInfos.Load(file.PathKey()); ok && info.Signature() != "" {
      *snapshot.signature(info) = info.Version()
    }
  }
}

// marksInternal reports whether file's text has the mark that stripInternal
// looks for in the comments of a declaration.
func marksInternal(file *innerast.SourceFile) bool {
  return strings.Contains(file.Text(), "@internal")
}

// compare settles the wrapper's pending changes and records the files the query
// that follows has to check.
func (s *ResidentDiagnostics) compare(ctx context.Context) {
  if s.wrapper.Options().NoCheck.IsTrue() || !s.settleChanges(ctx) {
    return
  }
  snapshot := snapshotOf(s.wrapper)
  for _, advice := range s.suggestions {
    if !advice.emit {
      snapshot.semanticDiagnostics.Delete(advice.path)
    } else if _, held := snapshot.emitDiagnostics.Load(advice.path); held {
      snapshot.retryEmit(s.wrapper.GetProgram(), advice.path)
    }
  }
  s.suggestions = nil
  files := s.wrapper.GetProgram().GetSourceFiles()
  // A first snapshot has no stored results and restart clears them all.
  // The compiler needs only the count. Lint also handles this case as a
  // whole program without enumerating its paths (#3166, #3172).
  if s.whole {
    s.checked = len(files)
    return
  }
  // The current snapshot copies diagnostics only for current sources.
  // Count those entries without building a second path list. Recovery
  // from a lost global report still needs the exact set of checked files.
  if !s.diagnosticsQuery && len(s.unlocated) == 0 {
    s.checked = len(files) - snapshot.semanticDiagnostics.Size()
    return
  }
  for _, file := range files {
    path := file.PathKey()
    if _, stored := snapshot.semanticDiagnostics.Load(path); !stored {
      s.checked++
      s.checkedPaths = append(s.checkedPaths, path)
    }
  }
}

// Settle declarations once per generation unless cancelled. An emit can
// follow a syntax error, so only compare refreshes resolution advice.
func (s *ResidentDiagnostics) settleChanges(ctx context.Context) bool {
  snapshot := snapshotOf(s.wrapper)
  program := s.wrapper.GetProgram()
  if s.settled == weak.Make(program) {
    return true
  }
  var before map[tspath.PathKey]string
  // Upstream compares signatures for diagnostics in every mode. This
  // extra copy serves only script scheduling and MovedDeclarations.
  if !s.restart && !s.fixedCheckOnly {
    snapshot.changedFiles.Range(func(path tspath.PathKey) bool {
      if info, ok := snapshot.fileInfos.Load(path); ok {
        if before == nil {
          before = make(map[tspath.PathKey]string)
        }
        before[path] = info.Signature()
      }
      return true
    })
  }
  WithInternalDeclarations(program, func() { incrementalCollectAllAffectedFiles(ctx, s.wrapper) })
  if ctx.Err() != nil {
    return false
  }
  for path, before := range s.globals {
    if info, ok := snapshot.fileInfos.Load(path); !ok || info.Signature() != before {
      s.restart = true
      break
    }
  }
  // A restart compared nothing, so recordMoved keeps no file for it.
  s.recordMoved(program, snapshot, before)
  if s.restart {
    // With no predecessor, upstream already used each source version and
    // queued every output. Repeating that work writes every entry twice
    // (samchon/ttsc#3089). A non-incremental build may have no such state.
    if !s.initial {
      snapshot.restart(program, s.writeComparisons())
    }
    s.whole = true
  } else {
    s.markReachedScripts(program, snapshot)
  }
  s.globals, s.restart = nil, false
  return true
}

// recordMoved keeps which of the files this comparison settled changed their
// declarations, for MovedDeclarations. A restart compared nothing.
func (s *ResidentDiagnostics) recordMoved(program *Program, snapshot incrementalSnapshot, before map[tspath.PathKey]string) {
  s.base, s.settled, s.moved = s.settled, weak.Make(program), nil
  if s.restart || s.fixedCheckOnly {
    s.base = weak.Pointer[Program]{}
    return
  }
  for path, signature := range before {
    if info, ok := snapshot.fileInfos.Load(path); ok && info.Signature() != signature {
      if s.moved == nil {
        s.moved = make(map[tspath.PathKey]struct{})
      }
      s.moved[path] = struct{}{}
    }
  }
}

// WithInternalDeclarations runs compute while program's declaration output
// includes what stripInternal leaves out. Files of one Program use each other's
// internal declarations, so a signature without them would call a change to one
// no change. The option is restored when compute returns. No other consumer may
// emit program's declarations meanwhile.
//
// @evidence contracts/common.md#principled-implementation A signature decides what importers inside the Program observe, and those importers see internal declarations.
// @evidence contracts/common.md#clear-and-simple-design One scoped option change surrounds the compiler's own emit.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Source comments are not searched and no declaration is compared by text outside the emitter.
// @evidence contracts/common.md#meaningful-documentation Native prose states why the option is lifted, when it returns and the exclusive use it requires.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Changing a compiler option performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The caller's emit owns the work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The scope makes no reuse decision.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The previous value is restored on return and nothing is retained.
func WithInternalDeclarations(program *Program, compute func()) {
  options := program.Options()
  strip := options.StripInternal
  if !strip.IsTrue() {
    compute()
    return
  }
  options.StripInternal = innercore.TSFalse
  defer func() { options.StripInternal = strip }()
  compute()
}

// incrementalSnapshot reads the state upstream keeps unexported behind one
// wrapper. Each field is a pointer into that wrapper's own snapshot.
type incrementalSnapshot struct {
  pointer              unsafe.Pointer
  fileInfos            *collections.SyncMap[tspath.PathKey, *incremental.FileInfo]
  semanticDiagnostics  *collections.SyncMap[tspath.PathKey, *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName]
  emitDiagnostics      *collections.SyncMap[tspath.PathKey, *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName]
  changedFiles         *collections.SyncSet[tspath.PathKey]
  pendingEmit          *collections.SyncMap[tspath.PathKey, incremental.FileEmitKind]
  buildInfoEmitPending *atomic.Bool
}

// incrementalLayout holds the offsets of the unexported fields read through
// incrementalSnapshot and of the Program replaceProgram exchanges. A field that
// is absent or has another type is a compiler this file was not updated for,
// which stops the first use instead of reading unrelated memory.
var incrementalLayout = sync.OnceValue(func() (layout struct {
  program, snapshot, fileInfos, semanticDiagnostics, emitDiagnostics, changedFiles, pendingEmit, references, signature, diagnostics, buildInfoEmitPending uintptr
}) {
  wrapper := reflect.TypeFor[incremental.Program]()
  field := func(owner reflect.Type, name string, want reflect.Type) reflect.StructField {
    found, ok := owner.FieldByName(name)
    if !ok || (want != nil && found.Type != want) {
      panic(fmt.Sprintf("ttsc: incremental.%s.%s does not have the layout residentdiagnostics.go reads", owner.Name(), name))
    }
    return found
  }
  diagnosticsMap := reflect.TypeFor[collections.SyncMap[tspath.PathKey, *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName]]()
  layout.program = field(wrapper, "program", reflect.TypeFor[*Program]()).Offset
  pointer := field(wrapper, "snapshot", nil)
  layout.snapshot = pointer.Offset
  snapshot := pointer.Type.Elem()
  layout.fileInfos = field(snapshot, "fileInfos", reflect.TypeFor[collections.SyncMap[tspath.PathKey, *incremental.FileInfo]]()).Offset
  layout.semanticDiagnostics = field(snapshot, "semanticDiagnosticsPerFile", diagnosticsMap).Offset
  layout.emitDiagnostics = field(snapshot, "emitDiagnosticsPerFile", diagnosticsMap).Offset
  layout.changedFiles = field(snapshot, "changedFilesSet", reflect.TypeFor[collections.SyncSet[tspath.PathKey]]()).Offset
  layout.pendingEmit = field(snapshot, "affectedFilesPendingEmit", reflect.TypeFor[collections.SyncMap[tspath.PathKey, incremental.FileEmitKind]]()).Offset
  layout.references = field(snapshot, "referencedMap", nil).Offset
  layout.buildInfoEmitPending = field(snapshot, "buildInfoEmitPending", reflect.TypeFor[atomic.Bool]()).Offset
  layout.signature = field(reflect.TypeFor[incremental.FileInfo](), "signature", reflect.TypeFor[string]()).Offset
  layout.diagnostics = field(reflect.TypeFor[incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName](), "diagnostics", reflect.TypeFor[[]*innerast.Diagnostic]()).Offset
  return layout
})

func snapshotOf(wrapper *incremental.Program) incrementalSnapshot {
  layout := incrementalLayout()
  pointer := *(*unsafe.Pointer)(unsafe.Add(unsafe.Pointer(wrapper), layout.snapshot))
  return incrementalSnapshot{
    pointer:              pointer,
    fileInfos:            (*collections.SyncMap[tspath.PathKey, *incremental.FileInfo])(unsafe.Add(pointer, layout.fileInfos)),
    semanticDiagnostics:  (*collections.SyncMap[tspath.PathKey, *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName])(unsafe.Add(pointer, layout.semanticDiagnostics)),
    emitDiagnostics:      (*collections.SyncMap[tspath.PathKey, *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName])(unsafe.Add(pointer, layout.emitDiagnostics)),
    changedFiles:         (*collections.SyncSet[tspath.PathKey])(unsafe.Add(pointer, layout.changedFiles)),
    pendingEmit:          (*collections.SyncMap[tspath.PathKey, incremental.FileEmitKind])(unsafe.Add(pointer, layout.pendingEmit)),
    buildInfoEmitPending: (*atomic.Bool)(unsafe.Add(pointer, layout.buildInfoEmitPending)),
  }
}

// signature addresses info's recorded signature.
func (incrementalSnapshot) signature(info *incremental.FileInfo) *string {
  return (*string)(unsafe.Add(unsafe.Pointer(info), incrementalLayout().signature))
}

// references addresses the snapshot's reference map.
func (s incrementalSnapshot) references() unsafe.Pointer {
  return unsafe.Add(s.pointer, incrementalLayout().references)
}

// writeComparisons keeps extra marks for writeMoved (#3268). A build-info writer
// only needs the pending emit kinds recorded by upstream.
func (s *ResidentDiagnostics) writeComparisons() map[tspath.PathKey]struct{} {
  if s.diagnosticsQuery || s.wrapper.Options().NoEmit.IsTrue() {
    return nil
  }
  if s.reached == nil {
    s.reached = make(map[tspath.PathKey]struct{})
  }
  return s.reached
}

// restart returns the snapshot to the state of a first generation: no stored
// result, every signature its file's text hash, and every output to be written.
func (s incrementalSnapshot) restart(program *Program, marked map[tspath.PathKey]struct{}) {
  // No result survives a full restart. Avoid visiting each key to remove it (#3422).
  s.semanticDiagnostics.Clear()
  s.fileInfos.Range(func(_ tspath.PathKey, info *incremental.FileInfo) bool {
    *s.signature(info) = info.Version()
    return true
  })
  kinds := incremental.GetFileEmitKind(program.Options())
  for _, file := range program.GetSourceFiles() {
    s.markOutputs(file.PathKey(), kinds, marked)
  }
}

// markReachedScripts schedules JavaScript for files that reference a moved
// declaration, directly or through others. A global declaration reaches
// every file. A project that sets assumeChangesOnlyAffectDirectDependencies
// asked for less.
func (s *ResidentDiagnostics) markReachedScripts(program *Program, snapshot incrementalSnapshot) {
  options := program.Options()
  scripts := incremental.GetFileEmitKind(options) & incremental.FileEmitKindAllJs
  if len(s.moved) == 0 || scripts == 0 || options.AssumeChangesOnlyAffectDirectDependencies.IsTrue() {
    return
  }
  reached, everywhere := snapshot.dependentsOf(maps.Keys(s.moved)), false
  for path := range reached {
    if info, ok := snapshot.fileInfos.Load(path); ok && info.AffectsGlobalScope() {
      everywhere = true
      break
    }
  }
  marked := s.writeComparisons()
  forEachReachedScript(program, reached, everywhere, func(path tspath.PathKey) {
    snapshot.markOutputs(path, scripts, marked)
  })
}

// markOutputs has the outputs of kinds written for the file filed under path,
// and records extra writes when the caller compares their contents.
func (s incrementalSnapshot) markOutputs(path tspath.PathKey, kinds incremental.FileEmitKind, marked map[tspath.PathKey]struct{}) {
  if pending, queued := s.pendingEmit.Load(path); pending&kinds != kinds {
    if marked != nil {
      marked[path] = struct{}{}
    }
  } else if queued && s.buildInfoEmitPending.Load() {
    // Even a repeated mark can withdraw declaration diagnostics (#3169).
    if kinds&incremental.FileEmitKindDtsErrors == 0 {
      return
    }
    if _, stored := s.emitDiagnostics.Load(path); !stored {
      return
    }
  }
  incrementalAddPendingEmit(s.pointer, path, kinds)
}

// heldDiagnostics returns the diagnostics of a result computed in this process,
// and none for one still in its build-information form.
func heldDiagnostics(stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) []*innerast.Diagnostic {
  return *(*[]*innerast.Diagnostic)(unsafe.Add(unsafe.Pointer(stored), incrementalLayout().diagnostics))
}

// pendingAdvice identifies a result whose message depends on resolution.
type pendingAdvice struct {
  path tspath.PathKey
  emit bool
}

// dropStale checks the copied locations before retirement. Even an edit
// preserving the signature can leave a related location in the old tree.
// Record advice during this walk so a semantic query need not scan the
// snapshot again (#3510).
func (s incrementalSnapshot) dropStale(program *Program, refreshAdvice bool) []pendingAdvice {
  var pending []pendingAdvice
  var advice bool
  current := func(diagnostic *innerast.Diagnostic, message bool) bool {
    if refreshAdvice && dependsOnResolutionAdvice(diagnostic) {
      advice = true
    }
    file := diagnostic.File()
    if file != nil && program.GetSourceFileByPath(file.PathKey()) != file {
      config := program.CommandLine().ConfigFile
      return config != nil && config.SourceFile == file
    }
    return !message || modeAdviceMatches(program, diagnostic)
  }
  stale := func(stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
    advice = false
    return !diagnosticsMatch(heldDiagnostics(stored), false, current)
  }
  s.semanticDiagnostics.Range(func(path tspath.PathKey, stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
    if stale(stored) {
      s.semanticDiagnostics.Delete(path)
    } else if advice {
      pending = append(pending, pendingAdvice{path: path})
    }
    return true
  })
  s.emitDiagnostics.Range(func(path tspath.PathKey, stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
    if stale(stored) {
      s.retryEmit(program, path)
    } else if advice {
      pending = append(pending, pendingAdvice{path: path, emit: true})
    }
    return true
  })
  return pending
}

// Upstream removes the old result only when declarations are due.
// A script-only emit must also release the invalid diagnostic.
func (s incrementalSnapshot) retryEmit(program *Program, path tspath.PathKey) {
  kinds := incremental.GetFileEmitKind(program.Options())
  if kinds&incremental.FileEmitKindDtsErrors == 0 {
    s.emitDiagnostics.Delete(path)
  }
  incrementalAddPendingEmit(s.pointer, path, kinds)
}

// The incremental builder recomputes these messages on the first copy.
// The copy has no RepopulateInfo for a later copy or restore (#3368).
// Check the same details the builder asks for, including the manifest path.
func modeAdviceMatches(program *Program, message *innerast.Diagnostic) bool {
  switch message.MessageKey() {
  case diagnostics.To_convert_this_file_to_an_ECMAScript_module_change_its_file_extension_to_0_or_add_the_field_type_Colon_module_to_1.Key(),
    diagnostics.To_convert_this_file_to_an_ECMAScript_module_add_the_field_type_Colon_module_to_0.Key(),
    diagnostics.To_convert_this_file_to_an_ECMAScript_module_change_its_file_extension_to_0_or_create_a_local_package_json_file_with_type_Colon_module.Key(),
    diagnostics.To_convert_this_file_to_an_ECMAScript_module_create_a_local_package_json_file_with_type_Colon_module.Key():
    if message.File() == nil {
      return false
    }
    details := checker.CreateModeMismatchDetails(program, message.File())
    return details.Message.Key() == message.MessageKey() && slices.Equal(diagnostics.StringifyArgs(details.Args), message.MessageArgs())
  }
  return true
}

// dropUnprovenResults removes the results read from old, a snapshot from disk,
// that the build information cannot prove for program.
//
// It stores each location as a path and an offset, and upstream reads both
// against the current file, so a location in a file whose text changed points
// elsewhere. It also stores no resolution: a file whose import reaches no
// declaration reports one thing for a missing module and another for an untyped
// one, and nothing recorded says which of them the result saw.
func (s incrementalSnapshot) dropUnprovenResults(ctx context.Context, program *Program, old incrementalSnapshot) {
  // A message can explain a diagnostic without a location. After decoding,
  // a missing target also has a nil file. Check for lost paths only if a
  // message needs that distinction, once for the entire snapshot.
  allPresent := sync.OnceValue(func() bool {
    present := true
    old.fileInfos.Range(func(path tspath.PathKey, _ *incremental.FileInfo) bool {
      present = program.GetSourceFileByPath(path) != nil
      return present
    })
    return present
  })
  unchanged := func(diagnostic *innerast.Diagnostic, message bool) bool {
    file := diagnostic.File()
    if file == nil {
      return message && allPresent()
    }
    // The diagnostic writer uses the original text for external reports.
    // Compiler ranges address virtual text before any span mapping (#3451).
    text := file.Text()
    if diagnostic.Source() != "" {
      text = file.OriginalText()
    }
    if diagnostic.Pos() < 0 || diagnostic.End() > len(text) {
      return false
    }
    before, existed := old.fileInfos.Load(file.PathKey())
    current, exists := s.fileInfos.Load(file.PathKey())
    return existed && exists && before.Version() == current.Version()
  }
  proven := func(file *innerast.SourceFile, stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
    // Decoding also stores the messages for dropStale to verify.
    return file != nil && diagnosticsMatch(incrementalGetDiagnostics(stored, program, file), false, unchanged)
  }
  s.semanticDiagnostics.Range(func(path tspath.PathKey, stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
    file := program.GetSourceFileByPath(path)
    if !proven(file, stored) || reachesNoDeclaration(ctx, program, file) {
      s.semanticDiagnostics.Delete(path)
    }
    return true
  })
  s.emitDiagnostics.Range(func(path tspath.PathKey, stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
    file := program.GetSourceFileByPath(path)
    if !proven(file, stored) {
      s.retryEmit(program, path)
    }
    return true
  })
}

// The checker can change an extension suggestion without resolving the
// import. Its errorOnImplicitAnyModule skips side effects and consults
// package metadata only for non-relative names. Even an anonymous package
// can gain an identity on the next load (#3320, #3408).
func dependsOnResolutionAdvice(diagnostic *innerast.Diagnostic) bool {
  switch diagnostic.MessageKey() {
  case diagnostics.Relative_import_paths_need_explicit_file_extensions_in_ECMAScript_imports_when_moduleResolution_is_node16_or_nodenext_Consider_adding_an_extension_to_the_import_path.Key(),
    diagnostics.Relative_import_paths_need_explicit_file_extensions_in_ECMAScript_imports_when_moduleResolution_is_node16_or_nodenext_Did_you_mean_0.Key():
    return true
  case diagnostics.Could_not_find_a_declaration_file_for_module_0_1_implicitly_has_an_any_type.Key():
    args := diagnostic.MessageArgs()
    return len(args) == 0 || !tspath.IsExternalModuleNameRelative(args[0])
  }
  return false
}

// spellsFilesAnew reports whether program names a file of prior in another
// letter case. Messages write the name, from whichever file reaches a type of
// that module, while the path key and the text stay the same.
func spellsFilesAnew(prior, program *Program) bool {
  for _, file := range program.GetSourceFiles() {
    before := prior.GetSourceFileByPath(file.PathKey())
    if before != nil && before != file && before.FileName() != file.FileName() {
      return true
    }
  }
  return false
}

// diagnosticsMatch checks both branches of every diagnostic. A message can
// carry a file of its own or related locations below it (samchon/ttsc#3088).
func diagnosticsMatch(diagnostics []*innerast.Diagnostic, message bool, valid func(*innerast.Diagnostic, bool) bool) bool {
  for _, diagnostic := range diagnostics {
    if !valid(diagnostic, message) ||
      !diagnosticsMatch(diagnostic.MessageChain(), true, valid) ||
      !diagnosticsMatch(diagnostic.RelatedInformation(), false, valid) {
      return false
    }
  }
  return true
}

// reachesNoDeclaration reports whether a lookup reached neither a file of
// program nor an ambient module. An import and a require of one package can
// reach different exports, only one of them typed (#3484).
func reachesNoDeclaration(ctx context.Context, program *Program, file *innerast.SourceFile) bool {
  missing := map[module.ModeAwareCacheKey]struct{}{}
  for name, resolved := range program.GetResolvedModules()[file.PathKey()] {
    if resolvedModuleName(resolved) == "" || program.GetSourceFileForResolvedModule(resolved) == nil {
      missing[name] = struct{}{}
    }
  }
  if len(missing) == 0 {
    return false
  }
  checker, done := program.GetTypeCheckerForFileExclusive(ctx, file)
  defer done()
  for _, name := range file.Imports() {
    key := module.ModeAwareCacheKey{Name: name.Text(), Mode: program.GetModeForUsageLocation(file, name)}
    if _, unresolved := missing[key]; unresolved && checker.GetSymbolAtLocation(name) != nil {
      delete(missing, key)
      if len(missing) == 0 {
        return false
      }
    }
  }
  return true
}

// dependentsOf returns files with every file that references one directly or
// transitively.
func (s incrementalSnapshot) dependentsOf(files iter.Seq[tspath.PathKey]) map[tspath.PathKey]struct{} {
  reached := make(map[tspath.PathKey]struct{})
  var queue []tspath.PathKey
  visit := func(path tspath.PathKey) {
    if _, seen := reached[path]; !seen {
      reached[path] = struct{}{}
      queue = append(queue, path)
    }
  }
  for path := range files {
    visit(path)
  }
  references := s.references()
  for len(queue) > 0 {
    path := queue[len(queue)-1]
    queue = queue[:len(queue)-1]
    for importer := range incrementalGetReferencedBy(references, path) {
      visit(importer)
    }
  }
  return reached
}

type bytesBuildInfoReader struct {
  data   []byte
  proofs fileProofs
}

func (r *bytesBuildInfoReader) ReadBuildInfo(_ *innertsoptions.ParsedCommandLine) *incremental.BuildInfo {
  if len(r.data) == 0 {
    return nil
  }
  var document struct {
    incremental.BuildInfo
    Proofs []byte `json:"ttscFileProofs,omitzero"`
  }
  if err := innerjson.Unmarshal(r.data, &document); err != nil {
    return nil
  }
  if len(document.Proofs) != 0 {
    proofs, ok := unpackFileProofs(document.Proofs)
    if !ok {
      return nil
    }
    r.proofs = proofs
  }
  return &document.BuildInfo
}

func readBuildInfoProgramFromBytes(parsed *innertsoptions.ParsedCommandLine, host innercompiler.CompilerHost, logicalBuildInfoPath tspath.RootedFilePath, reader *bytesBuildInfoReader) *incremental.Program {
  if parsed == nil || host == nil || len(reader.data) == 0 || logicalBuildInfoPath == "" {
    return nil
  }
  opts := parsed.CompilerOptions()
  if opts == nil {
    return nil
  }
  prevIncremental := opts.Incremental
  prevBuildInfoFile := opts.TsBuildInfoFile
  opts.Incremental = innercore.TSTrue
  opts.TsBuildInfoFile = logicalBuildInfoPath
  defer func() {
    opts.Incremental = prevIncremental
    opts.TsBuildInfoFile = prevBuildInfoFile
  }()
  return readBuildInfoProgram(parsed, buildInfoPastRefusals{reader}, host)
}

//go:linkname incrementalCollectAllAffectedFiles github.com/microsoft/TypeScript/tsc/internal/execute/incremental.collectAllAffectedFiles
func incrementalCollectAllAffectedFiles(ctx context.Context, program *incremental.Program)

//go:linkname incrementalGetDiagnostics github.com/microsoft/TypeScript/tsc/internal/execute/incremental.(*DiagnosticsOrBuildInfoDiagnosticsWithFileName).getDiagnostics
func incrementalGetDiagnostics(stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName, program *Program, file *innerast.SourceFile) []*innerast.Diagnostic

// ttsc:receiver Program.snapshot
//
//go:linkname incrementalComputeSignature github.com/microsoft/TypeScript/tsc/internal/execute/incremental.(*snapshot).computeSignatureWithDiagnostics
func incrementalComputeSignature(snapshot unsafe.Pointer, file *innerast.SourceFile, text string, data *innercompiler.WriteFileData) string

// ttsc:receiver Program.snapshot
//
//go:linkname incrementalAddPendingEmit github.com/microsoft/TypeScript/tsc/internal/execute/incremental.(*snapshot).addFileToAffectedFilesPendingEmit
func incrementalAddPendingEmit(snapshot unsafe.Pointer, path tspath.PathKey, kind incremental.FileEmitKind)

// ttsc:receiver &Program.snapshot.referencedMap
//
//go:linkname incrementalGetReferencedBy github.com/microsoft/TypeScript/tsc/internal/execute/incremental.(*referenceMap).getReferencedBy
func incrementalGetReferencedBy(references unsafe.Pointer, path tspath.PathKey) iter.Seq[tspath.PathKey]

// ttsc:receiver &Program.snapshot.referencedMap
//
//go:linkname incrementalGetReferences github.com/microsoft/TypeScript/tsc/internal/execute/incremental.(*referenceMap).getReferences
func incrementalGetReferences(references unsafe.Pointer, path tspath.PathKey) (*collections.Set[tspath.PathKey], bool)
