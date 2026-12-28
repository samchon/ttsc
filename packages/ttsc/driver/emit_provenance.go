package driver

import (
  "encoding/json"
  "errors"
  "fmt"
  "path/filepath"
  "runtime"
  "slices"
  "strings"
  "sync"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/atomicfile"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// NewEmitProvenanceRecorder wraps a writer and returns a build-owned snapshot
// function for successfully materialized JavaScript outputs and JSON project
// markers. The compiler's eligible source list and output resolver determine
// candidates; sibling filenames and source maps do not establish ownership.
//
// Snapshot keys are absolute native output paths. Values are sorted, distinct
// physical source paths recorded by this compiler generation's input observer.
// An empty value means an output was emitted but its eligible owners or some
// owner's physical proof were unavailable or inconsistent. Multiple values
// preserve ambiguity. An empty object means no tracked output succeeded.
// A writer may leave an existing byte-identical output in place and return
// success; that output remains part of this generation's emitted result.
//
// Call the snapshot after emission finishes. It remains attached to its captured
// generation's ledger and never resolves an alias against post-build disk state.
// The ledger does not claim an atomic filesystem or file
// descriptor snapshot; conflicting observed predicates invalidate ownership.
// A nil writer uses DefaultWriteFile. Writer and snapshot hold the same mutex;
// the supplied writer must not reenter either returned closure. Writer errors
// prevent recording that callback even if the writer already had partial effects.
//
// @evidence contracts/common.md#principled-implementation Native eligible sources and resolved script or project marker destinations intersect only successful unskipped emit callbacks, including byte-identical existing outputs; all candidate generation-time physical proofs are required, with unknown and multiple owners represented explicitly.
// @evidence contracts/common.md#clear-and-simple-design One compiler-owned candidate index, one serialized writer and one snapshot separate eligibility, successful publication and physical provenance without a same-stem fallback.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The recorder delegates supported emit-path helpers and actual writers; later realpath, fixture filenames or extension precedence cannot fabricate a unique source owner.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain snapshot timing, native keys, physical proof, ambiguity, unknown values and the non-atomic ledger limitation following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Compiler path normalization and its coordinate case policy index candidate collisions; recorded native physical paths prove source identity separately from that policy, preserving lexical output names without an OS-derived identity guess.
// @evidence contracts/performance.md#efficient-algorithms Latched linked hooks and native eligibility/output-path helpers precede the source index. Candidate/path normalization and text keys contribute work; each callback delegates arbitrary writer work, then records a successful tracked output even when the writer reuses matching bytes. Snapshot visits each row's candidates, compares captured proofs, deduplicates physical paths and sorts each owner list with path-text comparison costs; shared candidate lists can be revisited across output spellings.
// @evidence contracts/performance.md#reuse-equivalent-work One generation's native eligibility and output paths serve every writer callback; the snapshot reuses captured input observations without re-reading source bytes or recomputing an independent compiler Program.
// @evidence contracts/performance.md#bound-retention-and-release-resources Returned closures retain the captured input ledger and uncapped candidate/write path lists until their owner releases them. Snapshots allocate independent maps/slices; delegated writer resource release belongs to that writer. Shared locking serializes writer and snapshot with no deadline or reentrant acquisition; no independent descriptor or lease is acquired here.
func (p *Program) NewEmitProvenanceRecorder(writeFile shimcompiler.WriteFile) (shimcompiler.WriteFile, func() map[string][]string, error) {
  if p == nil || p.TSProgram == nil {
    return nil, nil, errors.New("driver: nil program")
  }
  if err := p.ApplyLinkedPlugins(); err != nil {
    return nil, nil, err
  }
  program := p.TSProgram
  observer := p.inputObserver
  cwd := program.GetCurrentDirectory()
  caseSensitivity := shimcompiler.ProgramCaseSensitivity(program)
  nativePath := func(name string) string {
    return filepath.FromSlash(shimtspath.GetNormalizedAbsolutePath(name, cwd))
  }
  coordinateKey := func(name string) string {
    return pathidentity.CompilerKey(nativePath(name), caseSensitivity)
  }
  trackedOutput := func(name string) bool {
    switch strings.ToLower(filepath.Ext(name)) {
    case ".js", ".jsx", ".mjs", ".cjs":
      return true
    case ".json":
      marker := filepath.Base(name)
      if runtime.GOOS == "windows" {
        marker = strings.ToLower(marker)
      }
      return marker == "package.json" || marker == "tsconfig.json" || marker == "jsconfig.json"
    default:
      return false
    }
  }
  candidates := map[string][]string{}
  host := &pluginEmitHost{program: program}
  for _, source := range shimcompiler.SourceFilesToEmit(host) {
    output := shimcompiler.OutputPathsFor(source, program.Options(), host).JsFilePath()
    if trackedOutput(string(output)) {
      key := coordinateKey(string(output))
      candidates[key] = append(candidates[key], nativePath(string(source.FileName())))
    }
  }
  if writeFile == nil {
    writeFile = func(name shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
      return DefaultWriteFile(string(name), text)
    }
  }
  written := map[string]string{}
  var mu sync.Mutex
  record := func(name shimtspath.RootedFilePath, text string, data *shimcompiler.WriteFileData) error {
    mu.Lock()
    defer mu.Unlock()
    if err := writeFile(name, text, data); err != nil {
      return err
    }
    if (data == nil || !data.SkippedDtsWrite) && trackedOutput(string(name)) {
      written[nativePath(string(name))] = coordinateKey(string(name))
    }
    return nil
  }
  snapshot := func() map[string][]string {
    mu.Lock()
    defer mu.Unlock()
    result := map[string][]string{}
    for output, key := range written {
      physical := map[string]struct{}{}
      known := observer != nil && len(candidates[key]) != 0
      if known {
        for _, source := range candidates[key] {
          proof, failure := observer.predicateProof(source)
          if failure != "" || proof.ReadFile == nil || !proof.ReadFile.OK ||
            proof.Realpath == nil || !proof.Realpath.OK || !filepath.IsAbs(proof.Realpath.Path) {
            known = false
            break
          }
          physical[filepath.Clean(proof.Realpath.Path)] = struct{}{}
        }
      }
      owners := []string{}
      if known {
        for source := range physical {
          owners = append(owners, source)
        }
        slices.Sort(owners)
      }
      result[output] = owners
    }
    return result
  }
  return record, snapshot, nil
}

// WriteEmitProvenanceJSON writes one private build-result object to an absolute
// native path as an output-to-source map, preserving the command's existing
// stdout stream. The caller owns a fresh result path and its parent directory.
// Publication follows a successful temporary write and close. The file preserves
// the supplied snapshot independently of command status or diagnostics; this
// encoder does not authenticate the snapshot's recorded-write origin. Consumers
// must validate it before admission. A nil map is rejected rather than written
// as null.
//
// @evidence contracts/common.md#principled-implementation A caller-owned absolute result path receives every supplied emittedSources row, preserving empty and unknown-row values without authenticating their origin; encoding or publication failure returns an error.
// @evidence contracts/common.md#clear-and-simple-design One encoder and one native write keep machine metadata independent of compiler diagnostic streams.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The writer never substitutes stdout scraping or a successful empty result for a failed metadata publication.
// @evidence contracts/common.md#meaningful-documentation Native prose states absolute-path admission, private parent ownership, stream separation and ownership proof's distinction from command success following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation filepath validates native absolute grammar and the shared same-directory publisher performs native write, close and rename without shell commands or separator substitution.
// @evidence contracts/performance.md#efficient-algorithms JSON serialization sorts map keys by text and encodes every supplied row and owner string before one native publication; costs include key comparisons, payload bytes and temporary key/encoding buffers, without per-row files or source-tree enumeration.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Artifact publication borrows a completed snapshot and coordinates no reusable compiler or identity work.
// @evidence contracts/performance.md#bound-retention-and-release-resources Encoding bytes are call-local without a payload cap. The shared publisher closes its temporary descriptor before rename and attempts removal on failure, returning cleanup errors; the caller owns the borrowed snapshot, fresh destination, parent directory and final artifact removal.
func WriteEmitProvenanceJSON(fileName string, emittedSources map[string][]string) error {
  if !filepath.IsAbs(fileName) {
    return fmt.Errorf("driver: emit provenance path must be absolute: %q", fileName)
  }
  if emittedSources == nil {
    return errors.New("driver: missing emit provenance snapshot")
  }
  data, err := json.Marshal(emittedSources)
  if err != nil {
    return err
  }
  return atomicfile.Write(fileName, data)
}
