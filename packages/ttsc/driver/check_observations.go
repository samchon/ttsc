package driver

import (
  "encoding/json"
  "fmt"
  "maps"
  "path/filepath"

  "github.com/samchon/ttsc/packages/ttsc/driver/atomicfile"
)

type linkedWorkspaceChecks struct {
  Owner   string            `json:"workspaceOwner,omitempty"`
  Configs []string          `json:"workspaceConfigs,omitempty"`
  Inputs  map[string]string `json:"workspaceInputs,omitempty"`
  seen    map[string]struct{}
}

func (p *Program) addLinkedWorkspaceChecks(owner string, configs []string, inputs map[string]string) {
  report := &p.linkedWorkspaceChecks
  if len(configs) != 0 {
    if report.Owner == "" {
      report.Owner = owner
    }
    if report.seen == nil {
      report.seen = make(map[string]struct{}, len(configs))
    }
    for _, config := range configs {
      if _, exists := report.seen[config]; !exists {
        report.seen[config] = struct{}{}
        report.Configs = append(report.Configs, config)
      }
    }
  }
  if report.Inputs == nil {
    report.Inputs = maps.Clone(inputs)
  } else {
    maps.Copy(report.Inputs, inputs)
  }
}

// LinkedWorkspaceChecks returns the delegation reported by the current
// generation's linked diagnostic checks. The returned collections are
// read-only and valid until the generation's diagnostics are invalidated.
//
// @evidence contracts/common.md#principled-implementation The current Program owns the check reports, which invalidation clears with its findings.
// @evidence contracts/common.md#clear-and-simple-design The resident host and one-shot writer read one Program-owned report.
// @evidence contracts/common.md#prohibited-implementation-shortcuts This accessor neither loads a second Program nor guesses which sibling owns a file.
// @evidence contracts/common.md#meaningful-documentation The comment states the shared collections' mutability and lifetime.
// @evidenceExclude contracts/portability.md#os-neutral-implementation It returns observations without interpreting paths or accessing the filesystem.
// @evidence contracts/performance.md#efficient-algorithms The result borrows the existing collections in constant time and allocates nothing.
// @evidence contracts/performance.md#reuse-equivalent-work Reuse follows the Program's diagnostic generation and expires with its invalidation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The Program owns the collections. The accessor does not retain resources.
func (p *Program) LinkedWorkspaceChecks() (owner string, configs []string, inputs map[string]string) {
  if p == nil {
    return "", nil, nil
  }
  return p.linkedWorkspaceChecks.Owner, p.linkedWorkspaceChecks.Configs, p.linkedWorkspaceChecks.Inputs
}

// WriteCheckObservationsJSON publishes the linked-hook input observations of a
// completed check invocation to its caller-owned absolute private path. The
// caller must keep the Program open until this snapshot is written. Command
// status and diagnostics remain independent of these observation facts.
//
// A nil Program publishes empty hook observation collections and an explicit
// incomplete marker. WriteCheckRecoveryObservationsJSON additionally accepts
// actual failed-load CLI/config predicates without completed Program authority.
// For a loaded Program,
// only an explicit hook limitation adds that marker. Its absence does not prove
// the population complete or repair missing or conflicting individual proofs.
// The caller owns a fresh result path, its parent directory and eventual artifact
// removal. Publication occurs only after a temporary write and close succeed.
// Environment variables the hooks read through PluginContext.Env travel in
// environmentInputs with their recorded values, omitted when none was read.
// A loaded Program also publishes every filesystem predicate its compiler asked
// (compilerObservations) and whether that population is complete, so a host can
// prove this generation again without loading it (Program.CompilerObservations).
//
// @evidence contracts/common.md#principled-implementation The same loaded Program supplies recorded input names and consistent supplied content and physical-path reports; missing generation authority is explicitly incomplete, while diagnostics and individual conflicts retain their independent meanings.
// @evidence contracts/common.md#clear-and-simple-design One typed wire object keeps hook observations separate from human diagnostic streams and never reloads a second compiler generation to reconstruct them.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No later filesystem read or fabricated proof repairs a missing generation, unknown input or explicit observation limitation.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state absolute private-path ownership, Program lifetime, independent command status and the nil/absent-marker distinctions following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Native filepath admission and the shared same-directory publisher preserve host paths without shell parsing or separator substitution; observed physical names pass through unchanged.
// @evidence contracts/performance.md#efficient-algorithms Each accessor snapshots and combines scope reports; input names and JSON map keys sort by text. Encoding and native publication include report population, path and value byte costs and temporary collection copies rather than only the final payload.
// @evidence contracts/performance.md#reuse-equivalent-work The same check generation's recorded observations supply the result without reparsing sources or reexecuting configuration hooks.
// @evidence contracts/performance.md#bound-retention-and-release-resources Scope snapshots and encoding buffers are call-local without a payload cap. The shared publisher closes its temporary descriptor before rename and attempts removal on failure, returning cleanup errors; the caller owns the Program, fresh destination, parent directory and final artifact removal.
func WriteCheckObservationsJSON(fileName string, program *Program) error {
  return WriteCheckRecoveryObservationsJSON(fileName, program, nil)
}

// WriteCheckRecoveryObservationsJSON publishes check observations with an
// optional failed-load recovery graph. A loaded Program always supplies its own
// graph instead; nil Program remains explicitly incomplete. The recovery graph
// comes from that invocation's OnFailureInputs sink, not a later filesystem read.
//
// @evidence contracts/common.md#principled-implementation Loaded Program observations retain their generation; only a nil Program admits supplied failed-load predicates, with explicit incomplete hook authority.
// @evidence contracts/common.md#clear-and-simple-design One publisher serves the original two-argument API and native callers retaining failed-load recovery inputs.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No fake Program, reconstructed resolver or later read supplies recovery metadata; status remains separate.
// @evidence contracts/common.md#meaningful-documentation Native prose states recovery provenance, Program precedence and incomplete authority.
// @evidence contracts/portability.md#os-neutral-implementation Native absolute path validation and the existing same-directory private publisher retain observation spellings unchanged.
// @evidence contracts/performance.md#efficient-algorithms Program accessors snapshot current ledgers and graph; JSON encoding and publication visit retained predicate/path bytes and allocate the serialized payload without a population cap.
// @evidence contracts/performance.md#reuse-equivalent-work The invocation's existing observations supply metadata without another compiler load or filesystem proof read.
// @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns Program/recovery lifetimes and the final artifact; call-local snapshots and encoding buffers add no historical registry, and the shared publisher closes temporary handles.
func WriteCheckRecoveryObservationsJSON(fileName string, program *Program, recovery *TransformGraph) error {
  return writeCheckObservations(fileName, program, recovery, PluginInputReports{})
}

// WriteFailedCheckObservationsJSON publishes what a check load that ended
// without a Program had read: the compiler's recovery graph, from the load's
// OnFailureInputs, and the linked plugins' reports, from its
// OnFailurePluginInputs. The document stays marked incomplete.
//
// @evidence contracts/common.md#principled-implementation Both arguments come from the load that failed, so a watch can follow the file whose repair ends the failure.
// @evidence contracts/common.md#clear-and-simple-design The successful and the failed check share one document writer.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The reports never make the document complete, and nothing is read again.
// @evidence contracts/common.md#meaningful-documentation The comment names the source of each argument and the marker that stays.
// @evidence contracts/portability.md#os-neutral-implementation The shared writer admits only an absolute path and keeps reported spellings.
// @evidence contracts/performance.md#efficient-algorithms One encoding pass over the reported files and predicates.
// @evidence contracts/performance.md#reuse-equivalent-work The failed load's own observations are published without another load.
// @evidence contracts/performance.md#bound-retention-and-release-resources Encoding buffers are call-local, and the caller owns the document.
func WriteFailedCheckObservationsJSON(fileName string, recovery *TransformGraph, reports PluginInputReports) error {
  return writeCheckObservations(fileName, nil, recovery, reports)
}

// writeCheckObservations writes program's observations, or recovery and reports
// when the load left no Program.
func writeCheckObservations(fileName string, program *Program, recovery *TransformGraph, reports PluginInputReports) error {
  if !filepath.IsAbs(fileName) {
    return fmt.Errorf("driver: check observations path must be absolute: %q", fileName)
  }
  var workspace linkedWorkspaceChecks
  var complete *bool
  var graph *TransformGraph
  var compiler map[string]TransformInputObservation
  compilerComplete := false
  if program == nil {
    graph = recovery
  }
  if program == nil || program.PluginObservationsIncomplete() {
    unavailable := false
    complete = &unavailable
  }
  if program != nil {
    if program.TSProgram != nil {
      graph = NewTransformGraph(program, string(program.TSProgram.GetCurrentDirectory()))
    }
    reports = program.plugins.inputReports()
    workspace = program.linkedWorkspaceChecks
    // Taken after the graph, whose resolution replay joins this population, so
    // a predicate that moved while the Program was in use withdraws it.
    compiler, compilerComplete = program.CompilerObservations()
  }
  // The launcher requires the three host input fields, empty ones included.
  if reports.HostInputs == nil {
    reports.HostInputs = []string{}
  }
  if reports.HostInputHashes == nil {
    reports.HostInputHashes = map[string]*string{}
  }
  if reports.HostInputRealpaths == nil {
    reports.HostInputRealpaths = map[string]*string{}
  }
  data, err := json.Marshal(checkObservationRecord{workspace, graph, reports.HostInputs, reports.HostInputHashes, reports.HostInputRealpaths, reports.EnvironmentInputs, complete, compiler, compilerComplete})
  if err != nil {
    return err
  }
  return atomicfile.Write(fileName, data)
}

// checkObservationRecord is the document the launcher reads after a check.
type checkObservationRecord struct {
  linkedWorkspaceChecks
  Graph                *TransformGraph    `json:"graph,omitempty"`
  HostInputs           []string           `json:"hostInputs"`
  HostInputHashes      map[string]*string `json:"hostInputHashes"`
  HostInputRealpaths   map[string]*string `json:"hostInputRealpaths"`
  EnvironmentInputs    map[string]*string `json:"environmentInputs,omitempty"`
  ObservationsComplete *bool              `json:"observationsComplete,omitempty"`
  // CompilerObservations is every filesystem predicate the compiler asked for
  // this Program, by native absolute path (Program.CompilerObservations). It
  // is proof only while CompilerObservationsComplete is true.
  CompilerObservations         map[string]TransformInputObservation `json:"compilerObservations,omitempty"`
  CompilerObservationsComplete bool                                 `json:"compilerObservationsComplete,omitempty"`
}
