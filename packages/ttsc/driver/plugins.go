package driver

import (
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "runtime"
  "sort"
  "strings"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/internal/hexutil"
)

// LinkedPluginsEnv is the environment variable ttsc sets to pass the JSON
// manifest of linked plugins to a natively-linked host binary. The value is
// a JSON array of PluginEntry objects; an empty or absent value means no
// linked plugins are active.
const LinkedPluginsEnv = "TTSC_LINKED_PLUGINS_JSON"

const linkedCheckDiagnosticsEnv = "TTSC_LINKED_CHECK_DIAGNOSTICS"

// PluginConfigDirEnv is the environment variable through which the ttsc
// launcher passes the project root that plugin config-file discovery and
// relative "configFile" resolution anchor at. The launcher sets it on every
// native plugin spawn; it matters when the compiled tsconfig is a generated
// wrapper outside the project — e.g. @ttsc/unplugin writes a compiler-options
// overlay into the system temp directory that `extends` the real project
// config — where the tsconfig directory no longer identifies the project and
// an unanchored discovery walk would climb the temp tree instead. It rides
// the environment rather than a CLI flag so third-party native hosts with
// strict flag sets are unaffected and linked plugins running inside them
// still receive it.
const PluginConfigDirEnv = "TTSC_PLUGIN_CONFIG_DIR"

// TsgoArgsEnv is the environment variable through which the ttsc launcher
// passes the tsgo CLI flags it did not consume itself (`--strict`,
// `--declaration`, the single-file lane's output containment, …) to a native
// sidecar. The value is a JSON array of argv tokens; an empty or absent value
// means nothing was forwarded.
//
// It rides the environment for the same reason PluginConfigDirEnv does, only
// with sharper consequences. A flag would have to be appended to the plugin
// protocol third-party hosts have already frozen, and a Go `flag.FlagSet`
// created with `flag.ContinueOnError` treats an undeclared flag as fatal: the
// sidecar would answer `flag provided but not defined: -tsgo-args` and exit 2,
// even on `ttsc <file.ts>`, where the launcher forwards its own
// output-containment flags and the user passed nothing at all. An unknown
// environment variable is inert to every host; an unknown flag is fatal to all
// of them. ttsc's own hosts still accept `--tsgo-args` so an older launcher
// paired with a newer host keeps working.
const TsgoArgsEnv = "TTSC_TSGO_ARGS"

// TsgoArgsCwdEnv carries the argument base paired with TsgoArgsEnv. It changes
// upstream response/CLI option parsing, not the Program or plugin root. Hosts
// declare compilerArgsCwd support before the launcher sends a distinct base.
const TsgoArgsCwdEnv = "TTSC_TSGO_ARGS_CWD"

// TsgoArgsFromEnv decodes the forwarded tsgo argv the launcher published in
// TsgoArgsEnv. An absent or whitespace-only value yields a nil slice and no
// error, so a host can call this unconditionally.
// Decoding follows Go JSON []string semantics: JSON null yields nil and null
// elements keep their zero-value empty string. This does not independently
// validate token meaning or authenticate the environment's producer.
//
// Hosts that also declare a `--tsgo-args` flag should prefer the explicit flag
// value and fall back to this; LoadProgram already does that for every
// driver-based host.
//
// @evidence contracts/common.md#principled-implementation JSON argv decoding implements the declared environment protocol; LoadProgram owns explicit-flag precedence.
// @evidence contracts/common.md#clear-and-simple-design Empty input and JSON decoding preserve a named malformed-channel error.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The declared environment channel avoids adding unsupported flags to third-party hosts.
// @evidence contracts/common.md#meaningful-documentation Native prose explains empty input and explicit precedence following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation os.Getenv and JSON argv do not depend on shell quoting or native separators.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The parsed slice is returned to the caller and nothing is retained.
// @evidence contracts/performance.md#efficient-algorithms Environment trimming, byte conversion and JSON decoding process payload bytes, with returned slice/string allocation driven by token count and decoded text. One decode preserves native JSON errors without an intermediate shell-tokenization pass.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The function coordinates no equivalent or in-flight requests and owns no parsed-argv cache; each call observes its current environment value.
func TsgoArgsFromEnv() ([]string, error) {
  raw := strings.TrimSpace(os.Getenv(TsgoArgsEnv))
  if raw == "" {
    return nil, nil
  }
  var args []string
  if err := json.Unmarshal([]byte(raw), &args); err != nil {
    return nil, fmt.Errorf("ttsc driver: invalid %s: %w", TsgoArgsEnv, err)
  }
  return args, nil
}

// PluginConfigBaseDir returns the directory where a plugin anchors its
// config-file discovery walk and resolves relative "configFile" paths.
// The explicit PluginConfigDirEnv channel wins when set; otherwise the
// tsconfig's directory is used, falling back to cwd when no tsconfig is set.
// Selection is lexical: it does not stat, resolve symlinks or enforce an
// absolute result. Callers supply the intended cwd/environment anchor.
//
// @evidence contracts/common.md#principled-implementation The project anchor keeps generated wrappers from moving discovery into the temporary-directory tree.
// @evidence contracts/common.md#clear-and-simple-design Environment, config-directory, and cwd branches state precedence directly.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Declared anchors replace guessed layouts or platform-specific temporary paths.
// @evidence contracts/common.md#meaningful-documentation Native prose specifies precedence and relative resolution following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Native filepath operations handle absolute, relative, and volume syntax without separator literals.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returned path strings are caller-owned; this selector keeps no historical cache or native handle and controls no later discovery lifetime.
// @evidence contracts/performance.md#efficient-algorithms Environment trimming and native IsAbs/Join/Clean/Dir processing depend on selected environment/cwd/config path bytes. One precedence branch is selected without filesystem traversal or existence queries; string processing is not a universal fixed-cost operation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This selector coordinates no shared computation or cached anchor validation; each call uses its supplied cwd/config and current environment channel.
func PluginConfigBaseDir(cwd, tsconfigPath string) string {
  if dir := strings.TrimSpace(os.Getenv(PluginConfigDirEnv)); dir != "" {
    if !filepath.IsAbs(dir) && cwd != "" {
      dir = filepath.Join(cwd, dir)
    }
    return filepath.Clean(dir)
  }
  if tsconfigPath != "" {
    resolved := tsconfigPath
    if !filepath.IsAbs(resolved) {
      resolved = filepath.Join(cwd, resolved)
    }
    return filepath.Dir(resolved)
  }
  return cwd
}

// PluginEntry is the manifest shape ttsc passes to driver-level plugins.
// The linked-host loader decodes JSON into this shape; Config is the decoded
// object (or nil for JSON null), not the original JavaScript object's identity
// or arbitrary non-JSON values. Standard Go JSON number decoding applies.
//
// @evidence contracts/common.md#principled-implementation Manifest labels/stage and decoded object configuration remain separate; registration pairing uses order rather than treating Name as executable or filesystem identity. The loader's JSON projection/decoding is distinct from preserving an original JavaScript object or its non-JSON values.
// @evidence contracts/common.md#clear-and-simple-design The serialized registration excludes runtime hook state; Plugin stays outside JSON.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The schema has no fixture or plugin-package specialization.
// @evidence contracts/common.md#meaningful-documentation Native field comments and JSON tags explain the boundary following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Name/Stage labels and opaque decoded JSON configuration define no native executable, argument quoting or filesystem-identity policy. Hooks own any path interpretation of their configuration; this schema does not choose platform behavior.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
// @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
type PluginEntry struct {
  // Config is the JSON-decoded configuration object, or nil for JSON null.
  Config map[string]any `json:"config"`

  // Name identifies the configured plugin entry; registration pairing uses order.
  Name string `json:"name"`

  // Stage carries the manifest's requested plugin execution stage.
  Stage string `json:"stage"`

  // Plugin is the entry's implementation when the caller hands it over with
  // the entry. nil selects the one RegisterPlugin recorded at its position.
  Plugin any `json:"-"`
}

// PluginContext is the per-entry context passed to registered linked plugins.
//
// @evidence contracts/common.md#principled-implementation Per-hook observations and per-plugin completeness have separate callback owners; one hook cannot prove another's inputs.
// @evidence contracts/common.md#clear-and-simple-design Public project context is separate from private report callbacks.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Explicit reports avoid foreign globals or intercepted arbitrary filesystem calls.
// @evidence contracts/common.md#meaningful-documentation Field prose and reporting-method contracts explain context and proof following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Cwd/Tsconfig retain the host-supplied native anchors; context construction does not physically canonicalize them or establish case policy. Reporting methods resolve relative inputs with native filepath operations and serialize dependency coordinates through TransformOutputKey, while physical observations remain separately reported. No shell string or OS-name guess supplies identity proof.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
// @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
type PluginContext struct {
  // Cwd anchors relative paths reported by this plugin.
  Cwd string

  // Entry is this registration's JSON-decoded manifest value.
  Entry PluginEntry

  // Tsconfig names the compiler configuration selected for this project.
  Tsconfig string

  reportHostInput                func(string)
  reportHostInputHash            func(string, *string)
  reportHostInputHashUnknown     func(string)
  reportHostInputRealpath        func(string, *string)
  reportHostInputRealpathUnknown func(string)
  reportObservationIncomplete    func()
  reportFileDependency           func(string, string)
  reportFileDependencyRejected   func(string)
  reportFileComplete             func(string)
  reportEveryFileComplete        func()
  readEnvironment                func(string) (string, bool)
  reportWorkspaceChecks          func(string, []string, map[string]string)
  reportLinkedCheckInputProof    func(LinkedCheckInputProof)
  checkState                     *any
  linkedCheckFS                  vfs.FS
  // program is the clean Program during SourceTransform, so a projection can
  // read the checker without mutating parsed trees (samchon/ttsc#2161).
  program *Program
}

// Program returns the clean Program while a SourceTransform factory is being
// built, and nil for every other hook.
//
// @evidence contracts/common.md#principled-implementation The projection reads the Program that still holds the compiler's trees. The factory must return new trees and must not retain nodes.
// @evidence contracts/common.md#clear-and-simple-design One pointer set for the duration of SourceTransform.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Other hooks do not receive the Program through this accessor.
// @evidence contracts/common.md#meaningful-documentation The comment states when the pointer is present.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The accessor performs no native operation.
// @evidence contracts/performance.md#efficient-algorithms One field read.
// @evidence contracts/performance.md#reuse-equivalent-work The caller uses the checker of the Program it must not mutate.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The accessor retains nothing.
func (ctx PluginContext) Program() *Program {
  return ctx.program
}

// CheckState returns storage for this linked diagnostic registration on the
// current Program, or nil outside a linked diagnostic invocation. A check may
// keep its latest prepared state here and must validate the observed inputs
// before reuse. Only access the slot synchronously during CheckDiagnostics.
//
// @evidence contracts/common.md#principled-implementation A separate slot for each configured position keeps identical registrations independent.
// @evidence contracts/common.md#clear-and-simple-design The driver owns the lifetime and the plugin owns the stored type and its validation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No process registry or plugin name determines ownership.
// @evidence contracts/common.md#meaningful-documentation The comment states the allowed caller, lifetime and validation requirement.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The slot stores a Go value without filesystem or process operations.
// @evidence contracts/performance.md#efficient-algorithms Each call returns the pointer selected for this invocation.
// @evidence contracts/performance.md#reuse-equivalent-work Repeated diagnostics on this Program may reuse a validated result of the same registration.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each registration holds one replaceable value until the owning Program is released.
func (ctx PluginContext) CheckState() *any {
  return ctx.checkState
}

// LinkedCheckFileSystem returns the filesystem used to make rule input reads.
// It retains the invocation's filesystem overlays while leaving the compiler's
// observation ledger to the compiler. Other hooks receive nil.
//
// @evidence contracts/common.md#principled-implementation Linked check reads use the invocation's actual underlying filesystem without modifying the compiler's immutable input witnesses.
// @evidence contracts/common.md#clear-and-simple-design The check receives the filesystem it should observe and publishes those observations through a separate callback.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The driver supplies the current Program's backing filesystem, never an unconditional disk substitute.
// @evidence contracts/common.md#meaningful-documentation The prose states the scope and identifies which observers own the reads.
// @evidence contracts/portability.md#os-neutral-implementation The supplied VFS retains its native path and case policy.
// @evidence contracts/performance.md#efficient-algorithms The accessor returns the already-selected filesystem without performing reads or allocating another wrapper.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The accessor provides a filesystem and retains no prior observations.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The accessor borrows the current Program's filesystem and acquires no handles.
func (ctx PluginContext) LinkedCheckFileSystem() vfs.FS {
  return ctx.linkedCheckFS
}

// ReportWorkspaceChecks publishes delegation and the inputs used to choose it.
// It is available during a linked diagnostic check on the owning Program.
//
// @evidence contracts/common.md#principled-implementation Delegation metadata belongs to the same generation and check that produced the findings.
// @evidence contracts/common.md#clear-and-simple-design One report carries the owner, peer configs and consulted inputs together.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An ordinary transform context cannot claim to have checked workspace ownership.
// @evidence contracts/common.md#meaningful-documentation The prose names the active phase and the destination of the report.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The callback transfers observed native paths without accessing the filesystem.
// @evidence contracts/performance.md#efficient-algorithms This operation forwards the report once to the generation's collector.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The Program owns when its current check result may be reused.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The Program stores the report. The callback retains no independent state.
func (ctx PluginContext) ReportWorkspaceChecks(owner string, configs []string, inputs map[string]string) {
  if ctx.reportWorkspaceChecks != nil {
    ctx.reportWorkspaceChecks(owner, configs, inputs)
  }
}

// ReportLinkedCheckInputProof reports the inputs a linked check observed
// outside the native compiler's own input reader.
//
// @evidence contracts/common.md#principled-implementation The check's native observations join the same generation that consumed them.
// @evidence contracts/common.md#clear-and-simple-design The Program combines the check and compiler input evidence after the callback receives it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A foreign hook cannot attach this proof through an ordinary transform context, and missing inputs are not reconstructed.
// @evidence contracts/common.md#meaningful-documentation The comment names the reporting phase and what its separate input set represents.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The callback transfers existing native witnesses without filesystem access.
// @evidence contracts/performance.md#efficient-algorithms The callback invokes the current generation's collector once and makes no intermediate copy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The Program owns when the current generation's check evidence can be reused.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The context owns no separate native resource. The Program retains its report until invalidation.
func (ctx PluginContext) ReportLinkedCheckInputProof(proof LinkedCheckInputProof) {
  if ctx.reportLinkedCheckInputProof != nil {
    ctx.reportLinkedCheckInputProof(proof)
  }
}

// ReportObservationIncomplete declares that this hook's input population could
// not be observed through its supported public observation API. The declaration
// is sticky for this hook and compiler generation. Fresh output may still be
// usable, but callers must decline reuse based on this incomplete population.
//
// Report actual input mutation and inconsistent hash or physical-path observations
// through their existing input callbacks. This declaration neither clears those
// failures nor authorizes their admission. A context without a driver callback
// ignores the report; its absence is not proof of complete observations.
//
// @evidence contracts/common.md#principled-implementation A declared unavailable observation boundary becomes a sticky per-hook state while existing individual input conflict evidence remains untouched.
// @evidence contracts/common.md#clear-and-simple-design One callback transfers the hook's known observation limitation to its owning generation without pretending to enumerate missing inputs.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Public API unavailability is distinguished from observed mutation; no blanket hash omission or fabricated input filename bypasses a real conflict.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs define hook scope, sticky lifetime, fresh output versus reuse and the prohibition on masking actual mutation following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This callback reports an observation limitation and performs no native filesystem operation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The callback marks an existing caller-owned hook scope sticky; this notifier neither acquires that scope nor controls its lifetime, and allocates no independent handle, buffer or historical cache. The marked state persists after return under its ledger owner.
// @evidenceExclude contracts/performance.md#efficient-algorithms This notifier selects no collection or input-processing strategy; it forwards a signal to the owning scope's mutex-protected boolean update, without enumerating missing inputs or constructing a proof population.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Declaring a known observation limitation is an effectful signal, not coordination of completed/in-flight computation or authority to reuse an artifact. Reuse admission belongs to consumers of the scope state.
func (ctx PluginContext) ReportObservationIncomplete() {
  if ctx.reportObservationIncomplete != nil {
    ctx.reportObservationIncomplete()
  }
}

// Env returns the value of the environment variable name, like os.LookupEnv,
// and records the read as an input of this compiler generation. A plugin whose
// output depends on a variable reads it here instead of calling os.Getenv, so
// the envelope's environmentInputs names it and persistent hosts withdraw
// output compiled under another value. The first read of a name fixes its
// value for the whole generation: a later read returns the recorded value even
// if the process environment changed in between, so the output never depends
// on a value the record does not carry. ok is false for an unset variable, and
// that absence is recorded too.
//
// A name that cannot name a variable (empty, or containing '=' or NUL) reads
// as unset and is not recorded. A context without a driver callback reads the
// process environment without recording it.
//
// The precedents are Rust's proc_macro::tracked_env::var, Cargo's
// rerun-if-env-changed, and Racket's register-external-file: the read site
// itself declares the dependency, so no tool keeps a list of variables.
//
// @evidence contracts/common.md#principled-implementation The read site records the exact name and value or absence it returned, and the generation ledger returns the first recorded value for every later read, so output and record cannot disagree.
// @evidence contracts/common.md#clear-and-simple-design One callback delegates to the generation ledger; name validation precedes it and the uncallbacked context falls back to os.LookupEnv.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No static variable list, prefix rule or intercepted os.Getenv replaces the explicit read; values are not hashed or redacted, so equality checks compare what the plugin saw.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state the lookup semantics, first-read fixing, absence recording, invalid names and the precedents following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation os.LookupEnv supplies native lookup; the ledger shares Windows case aliases while retaining the first spelling and keeps POSIX names distinct.
// @evidence contracts/performance.md#bound-retention-and-release-resources The ledger retains one name and value copy per distinct name read for the generation's lifetime; repeated reads add nothing. No handle is acquired and no cap is imposed.
// @evidence contracts/performance.md#efficient-algorithms Name validation scans the name once; the ledger takes one lock, scans recorded names for Windows aliases, and performs one map lookup, plus one os.LookupEnv on a first read. Windows lookup work scales with recorded name bytes.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Recording an input coordinates no completed or in-flight computation; consumers decide reuse from the record.
func (ctx PluginContext) Env(name string) (string, bool) {
  if name == "" || strings.ContainsAny(name, "=\x00") {
    return "", false
  }
  if ctx.readEnvironment == nil {
    return os.LookupEnv(name)
  }
  return ctx.readEnvironment(name)
}

// ReportHostInputHash declares the exact file state consumed by a native
// plugin. hash is a lowercase SHA-256 digest for an observed file and nil for
// a missing candidate. Reserve configevaluations.DirectoryDigest for a
// directory. For file bytes with that digest call ReportHostInput alone.
// Conflicting observations are retained as host inputs
// but omitted from PluginHostInputHashes, forcing persistent adapters to
// decline narrow reuse without failing the transform.
// This reporter validates digest syntax and forwards the supplied observation;
// it does not read the file or independently authenticate consumption-time data.
//
// @evidence contracts/common.md#principled-implementation Invalid digest reports retain the input but withdraw proof instead of authorizing reuse.
// @evidence contracts/common.md#clear-and-simple-design Path normalization and digest validation precede one valid or unknown observation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No later reread or invented digest replaces evaluation-time evidence.
// @evidence contracts/common.md#meaningful-documentation Native prose defines digests, absence, and conflict consequences following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Relative paths use native Join and Clean against cwd without shell interpretation.
// @evidence contracts/performance.md#bound-retention-and-release-resources Normalized file text and the supplied hash value transfer to the caller-owned hook ledger; its callback copies the pointer value and retains per-path known/unknown state. Repeated paths fold into that scope, while distinct paths grow retained keys and metadata without a cap supplied here. No native handle is acquired, and this reporter controls neither scope lifetime nor disposal.
// @evidence contracts/performance.md#efficient-algorithms Blank/path guards and native Join/Clean process file/cwd text. Digest validation rejects non-64-byte strings by length and scans at most 64 bytes for lowercase hex; the callback adds map key hashing/comparison, locking and value copying. No file content read or hashing is performed by this syntax-validation reporter.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Publishing a supplied input observation is not coordination of a completed/in-flight artifact computation. The ledger merges evidence and consumers separately decide continued artifact validity; this reporter owns no cached computation or reuse permission.
func (ctx PluginContext) ReportHostInputHash(file string, hash *string) {
  if ctx.reportHostInputHash == nil || strings.TrimSpace(file) == "" {
    return
  }
  if !filepath.IsAbs(file) {
    file = filepath.Join(ctx.Cwd, file)
  }
  file = filepath.Clean(file)
  if hash != nil && !isLowerSHA256(*hash) {
    if ctx.reportHostInputHashUnknown != nil {
      ctx.reportHostInputHashUnknown(file)
    } else if ctx.reportHostInput != nil {
      ctx.reportHostInput(file)
    }
    return
  }
  ctx.reportHostInputHash(file, hash)
}

// ReportHostInputRealpath declares the physical path resolved while a native
// plugin consumed file. realpath is absolute for an observed path and nil for
// a missing candidate. Conflicting observations remain host inputs but are
// omitted from PluginHostInputRealpaths so adapters cannot attach an earlier
// result to a retargeted symlink or junction.
// POSIX targets outside UTF-8 use the recorder's byte witness in JSON.
// The caller supplies the resolution. This method checks absolute syntax only.
//
// @evidence contracts/common.md#principled-implementation Consumption-time identity becomes unknown when invalid rather than defaulting to lexical identity.
// @evidence contracts/common.md#clear-and-simple-design Normalize and validate before delivering one ledger observation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Neither a later realpath read nor the lexical filename substitutes for missing proof.
// @evidence contracts/common.md#meaningful-documentation Native prose explains absolute identity and retarget safety following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Native Join and Clean resolve file names against Cwd. An absolute target retains its native spelling or the lossless POSIX byte witness. Nil is the caller's absence report.
// @evidence contracts/performance.md#bound-retention-and-release-resources Normalized file/identity strings transfer to the caller-owned hook ledger, whose callback copies pointer values and folds repeated-path conflicts into unknown state. Distinct paths retain keys and identity metadata without a cap imposed here. No native handle is acquired; scope lifetime and any separately retained context callbacks remain outside this reporter's disposal control.
// @evidence contracts/performance.md#efficient-algorithms Trimming, native absolute/path checks and Join/Clean process file/cwd/identity text; ledger delivery adds locking, key hashing and string comparison/value copying. There is no filesystem traversal or native identity query, but path-length work is not a fixed number of byte operations.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Reporting supplied identity metadata is not sharing an artifact computation; the ledger merges evidence and reuse consumers own validation/admission. This reporter caches no native query or output from a previous filesystem generation.
func (ctx PluginContext) ReportHostInputRealpath(file string, realpath *string) {
  if ctx.reportHostInputRealpath == nil || strings.TrimSpace(file) == "" {
    return
  }
  if !filepath.IsAbs(file) {
    file = filepath.Join(ctx.Cwd, file)
  }
  file = filepath.Clean(file)
  if realpath != nil {
    if strings.TrimSpace(*realpath) == "" || !filepath.IsAbs(*realpath) {
      if ctx.reportHostInputRealpathUnknown != nil {
        ctx.reportHostInputRealpathUnknown(file)
      } else if ctx.reportHostInput != nil {
        ctx.reportHostInput(file)
      }
      return
    }
    resolved := configevaluations.PhysicalPathWitness(filepath.Clean(*realpath))
    realpath = &resolved
  }
  ctx.reportHostInputRealpath(file, realpath)
}

func isLowerSHA256(value string) bool {
  return hexutil.IsLowerSHA256(value)
}

// ReportHostInput declares an absolute file whose content or presence was
// consumed by the native plugin hook. Native transform
// envelopes expose the generation-wide union so persistent hosts can invalidate
// without re-evaluating plugin config on the JavaScript side.
//
// @evidence contracts/common.md#principled-implementation Input declarations persist for the generation even without content proof.
// @evidence contracts/common.md#clear-and-simple-design Guarded native-path normalization delegates to one observation owner.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Actual consumption reports replace guessed config names and fabricated hashes.
// @evidence contracts/common.md#meaningful-documentation Native prose separates input declaration from reevaluation following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Native Join and Clean resolve against cwd without separator literals.
// @evidence contracts/performance.md#bound-retention-and-release-resources The cleaned path transfers into an existing caller-owned hook scope; distinct paths grow its retained declaration set, while repeated equal paths deduplicate there. This reporter opens no handle and supplies no path-count/byte cap or scope disposal policy; separately retained callbacks can preserve that state.
// @evidence contracts/performance.md#efficient-algorithms Trimming and native absolute/Join/Clean operations process file/cwd text, followed by the scope callback's lock and string-key insertion. No file is read or traversed, but path normalization and map hashing are not constant byte work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This effectful declaration adds an input candidate without proving content or coordinating a completed/in-flight artifact computation. The scope retains reports and artifact consumers separately establish reuse eligibility.
func (ctx PluginContext) ReportHostInput(file string) {
  if ctx.reportHostInput == nil || strings.TrimSpace(file) == "" {
    return
  }
  if !filepath.IsAbs(file) {
    file = filepath.Join(ctx.Cwd, file)
  }
  ctx.reportHostInput(filepath.Clean(file))
}

// ReportFileDependency declares one file whose content influenced this
// plugin's contribution to the transformed file file. Both are resolved
// against the plugin's cwd and keyed like every other envelope section, so a
// plugin reports the program's own file names and the host joins the sections
// by key.
//
// Reporting alone only widens what a consumer invalidates on; it is
// ReportFileDependenciesComplete that declares this plugin's per-file set
// complete. The host still combines applicable contributors and independent
// compiler, resolver, host-input and plugin-source inputs; reporting does not
// authenticate arbitrary reads by a plugin.
//
// A dependency this cannot resolve to a key is not silently forgotten: it
// withdraws this plugin's completeness claim for that file, because a complete
// list missing a member is exactly what serves stale output. The plugin's other
// files keep theirs.
//
// @evidence contracts/common.md#principled-implementation Unrepresentable dependencies revoke file completeness rather than silently dropping an input.
// @evidence contracts/common.md#clear-and-simple-design One key helper normalizes both paths before recording an edge or rejection.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A partial set never implicitly becomes complete.
// @evidence contracts/common.md#meaningful-documentation Native prose explains widening, completeness, and failure following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Shared native cwd resolution and slash conversion preserve filename case.
// @evidence contracts/performance.md#bound-retention-and-release-resources Accepted file/dependency keys or rejection keys transfer to the caller-owned plugin declaration ledger; distinct files and edges grow retained text and maps without a cap here, for that ledger's lifetime.
// @evidence contracts/performance.md#efficient-algorithms Two native key conversions scan and allocate path text, followed by mutex-protected map insertion or rejection; the reporter does not enumerate the filesystem or traverse the dependency graph.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This effectful edge or rejection report does not coordinate artifact computation or grant reuse permission; the declaration owner deduplicates recorded membership.
func (ctx PluginContext) ReportFileDependency(file string, dependency string) {
  if ctx.reportFileDependency == nil {
    return
  }
  target, ok := ctx.transformKey(file)
  if !ok {
    return
  }
  input, ok := ctx.transformKey(dependency)
  if !ok {
    if ctx.reportFileDependencyRejected != nil {
      ctx.reportFileDependencyRejected(target)
    }
    return
  }
  ctx.reportFileDependency(target, input)
}

// ReportFileDependenciesComplete declares that everything this plugin's
// contribution to file consumed, beyond file's own text and the universal
// compiler-option chain, was reported through ReportFileDependency — possibly
// nothing at all.
//
// The declaration is per (plugin, file), the way the protocol's completeness
// contract defines it: the host lists a file in dependenciesComplete only when
// every entry classified as a source-preamble or program contributor declared
// it. This is a reported claim, not proof of arbitrary plugin reads; independent
// resolver, host-input and plugin-source lanes remain part of invalidation.
//
// @evidence contracts/common.md#principled-implementation Completeness belongs to each plugin and file, never one contributor on another's behalf.
// @evidence contracts/common.md#clear-and-simple-design One normalized target receives one explicit completeness declaration.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Empty lists or successful transforms do not imply completeness.
// @evidence contracts/common.md#meaningful-documentation Native prose defines complete inputs and all contributors following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Shared native-path conversion replaces platform-specific prefix slicing.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each accepted target transfers to the caller-owned plugin declaration set, whose distinct-file text and membership have no cap here and remain for that ledger's lifetime.
// @evidence contracts/performance.md#efficient-algorithms Native target conversion scans and allocates path text before a mutex-protected map insertion; this report does not enumerate program files or contributors.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This explicit declaration does not coordinate artifact computation or validate equivalent requests; consumer aggregation owns reuse admission.
func (ctx PluginContext) ReportFileDependenciesComplete(file string) {
  if ctx.reportFileComplete == nil {
    return
  }
  target, ok := ctx.transformKey(file)
  if !ok {
    return
  }
  ctx.reportFileComplete(target)
}

// ReportDependenciesComplete makes the same declaration for every file in the
// program at once: this plugin's contribution to any transformed file is a
// function of that file's own text, whatever it reported for that file, its
// reported host inputs, and the compiler options.
//
// A syntactic transform may make this claim when those inputs cover its work.
// The host records it without authenticating the plugin's reads. Preamble hooks
// can also use it without enumerating program files; it does not remove their
// ability to report individual files or the host's independent input lanes.
//
// @evidence contracts/common.md#principled-implementation Universal completeness includes host inputs and compiler options alongside file text and dependencies.
// @evidence contracts/common.md#clear-and-simple-design One callback records the plugin-wide declaration without boundary enumeration.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Contributor declarations replace completeness inferred from syntax or test success.
// @evidence contracts/common.md#meaningful-documentation Native prose explains the declaration and preamble-hook applicability following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Reporting this boolean policy performs no native operation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The callback marks a sticky boolean in an existing caller-owned plugin declaration ledger; this notifier does not acquire or release that ledger or own its lifecycle.
// @evidenceExclude contracts/performance.md#efficient-algorithms The notifier chooses no collection or traversal strategy: its callback sets an existing flag under the declaration owner's mutex, while aggregation enumerates files and contributors separately.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This explicit policy report does not coordinate artifact computation or authenticate equivalent requests; consumer aggregation owns reuse admission.
func (ctx PluginContext) ReportDependenciesComplete() {
  if ctx.reportEveryFileComplete == nil {
    return
  }
  ctx.reportEveryFileComplete()
}

// transformKey resolves one plugin-reported path to the key convention every
// envelope section uses. A plugin reports the spellings its host handed it
// (absolute program file names, or paths relative to the plugin's cwd), and
// the compiler's own file names are slash-normalized on every platform, so
// both sides must pass through TransformOutputKey to meet.
//
// Separators and the project prefix reconcile, but the suffix keeps the case
// the caller wrote: report the program's own spelling of a file rather than a
// re-cased one, or the key will not match on a case-insensitive filesystem and
// the declaration is dropped.
func (ctx PluginContext) transformKey(file string) (string, bool) {
  if strings.TrimSpace(file) == "" {
    return "", false
  }
  if !filepath.IsAbs(file) {
    file = filepath.Join(ctx.Cwd, file)
  }
  return TransformOutputKey(ctx.Cwd, filepath.Clean(file)), true
}

// SourcePreamblePlugin can inject source text before TypeScript-Go parses the
// project. This is intentionally generic: the driver knows only the registered
// plugin name and the project plugin manifest.
//
// @evidence contracts/common.md#principled-implementation Source production precedes parsing rather than mutating a bound program.
// @evidence contracts/common.md#clear-and-simple-design One context-to-text capability excludes unrelated lifecycle methods.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Explicit interfaces replace package-name dispatch or parser monkeypatching.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies the parse boundary following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Concrete implementations own native configuration access; the interface only defines source production.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
// @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
type SourcePreamblePlugin interface {
  // SourcePreamble produces source text for this plugin's preparse contribution.
  //
  // @evidence contracts/common.md#principled-implementation A context-owned source contribution enters before the compiler parses and binds the project.
  // @evidence contracts/common.md#clear-and-simple-design One text/error result expresses preparse production without a bound-program mutation.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The supported hook avoids parser monkeypatches and package-name special cases.
  // @evidence contracts/common.md#meaningful-documentation Native prose identifies plugin-owned preparse text following the documentation skill.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation The capability declaration owns no native operation; concrete configuration readers own their platform boundary.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources SourcePreamble declares a signature only; the implementation owns acquisition and release of resources.
  // @evidenceExclude contracts/performance.md#efficient-algorithms SourcePreamble declares a signature only; the implementation owns the processing strategy.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work SourcePreamble declares a signature only; the implementation owns any shared work.
  SourcePreamble(PluginContext) (string, error)
}

// ProgramPlugin can mutate a loaded Program before source output or emit.
//
// @evidence contracts/common.md#principled-implementation Declared AST mutation lets the host distinguish it from reusable incremental checking.
// @evidence contracts/common.md#clear-and-simple-design One operation separates loaded-program mutation from preparse and emit phases.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The supported hook replaces globally altered compiler packages.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies the mutation boundary following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The capability declaration performs no native operation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
// @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
type ProgramPlugin interface {
  // ApplyProgram mutates this generation before source output or native emit.
  //
  // @evidence contracts/common.md#principled-implementation Explicit generation mutation lets the host distinguish fresh transform work from reusable clean checking.
  // @evidence contracts/common.md#clear-and-simple-design One program/context operation represents this phase separately from preambles and emit transforms.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts Mutation uses the declared plugin seam rather than global compiler package replacement.
  // @evidence contracts/common.md#meaningful-documentation Native prose specifies generation and phase following the documentation skill.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation This method declaration owns no native filesystem or process operation.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources ApplyProgram declares a signature only; the implementation owns acquisition and release of resources.
  // @evidenceExclude contracts/performance.md#efficient-algorithms ApplyProgram declares a signature only; the implementation owns the processing strategy.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work ApplyProgram declares a signature only; the implementation owns any shared work.
  ApplyProgram(*Program, PluginContext) error
}

// CheckingProgramPlugin is a ProgramPlugin whose effect on an analysis-only
// check does not depend on mutating the Program. CheckProgram must return
// exactly the error ApplyProgram would return for the same Program and context,
// and must leave the Program's ASTs untouched. A resident check host may then
// keep its Program across watch cycles and call CheckProgram on each, instead
// of loading a fresh Program for an AST-mutating hook (samchon/ttsc#1864).
//
// @evidence contracts/common.md#principled-implementation The method states the analysis outcome of ApplyProgram without the mutation, so a reused Program never sees rewritten source.
// @evidence contracts/common.md#clear-and-simple-design One optional method beside ApplyProgram; plugins without it keep the fresh-Program rule.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The host learns the property from the plugin's own declaration, never from its name.
// @evidence contracts/common.md#meaningful-documentation Native prose states the equivalence the method must keep and what a host may do with it.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The capability declaration performs no native operation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
// @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
type CheckingProgramPlugin interface {
  ProgramPlugin

  // CheckProgram reports ApplyProgram's analysis outcome without mutation.
  //
  // @evidence contracts/common.md#principled-implementation The returned error equals ApplyProgram's for the same Program and context.
  // @evidence contracts/common.md#clear-and-simple-design One error result mirrors ApplyProgram's signature.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The Program stays unmodified, so the host may reuse it.
  // @evidence contracts/common.md#meaningful-documentation Native prose states the equivalence requirement.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation This method declaration owns no native operation.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources CheckProgram declares a signature only.
  // @evidenceExclude contracts/performance.md#efficient-algorithms CheckProgram declares a signature only.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work CheckProgram declares a signature only.
  CheckProgram(*Program, PluginContext) error
}

// linkedDiagnosticPlugin reads the same Program as the compiler's full check.
// The launcher can link a check implementation into an executable transform
// host without changing the host's command or invoking a mutation hook.
type linkedDiagnosticPlugin interface {
  CheckDiagnostics(*Program, PluginContext) []Diagnostic
}

// EmitTransformPlugin contributes an emit-phase AST transformer. The returned
// PluginTransform runs first in tsgo's per-file emit chain, sharing the emit
// EmitContext with the builtin transformers, so a plugin returns AST instead of
// spliced text. For an injected import, allocate its binding once with
// ec.Factory.NewUniqueNameEx and the Optimistic | FileLevel flags, then reuse
// that identifier for every reference. NewGeneratedNameForNode on a string
// literal uses tsgo's temp-name channel and can be shadowed by downlevel temps.
// Tsgo's module-transform emits the require and aliases the references itself.
// This is the AST-integration replacement for the ProgramPlugin + RewriteSet
// text-splice model. A plugin whose returned transform is nil contributes
// nothing.
//
// @evidence contracts/common.md#principled-implementation EmitContext owns binding identity and builtin integration rather than a second textual module-resolution model.
// @evidence contracts/common.md#clear-and-simple-design One optional transformer leaves scheduling and printing with the host.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Supported factory names and original links replace hardcoded temporary identifiers.
// @evidence contracts/common.md#meaningful-documentation Native prose explains factory identity, nil behavior, and binding reuse following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This AST capability owns no native process or path operation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
// @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
type EmitTransformPlugin interface {
  // EmitTransform produces an optional callback for the native per-file emit chain.
  //
  // @evidence contracts/common.md#principled-implementation The returned callback shares EmitContext identity with builtin transformations.
  // @evidence contracts/common.md#clear-and-simple-design Callback production is separate from per-source execution and printing.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The interface returns supported AST transformations instead of guessed downlevel import text.
  // @evidence contracts/common.md#meaningful-documentation Native prose identifies optional callback production following the documentation skill.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation The callback declaration defines AST work without a native path or process operation.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources EmitTransform declares a signature only; the implementation owns acquisition and release of resources.
  // @evidenceExclude contracts/performance.md#efficient-algorithms EmitTransform declares a signature only; the implementation owns the processing strategy.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work EmitTransform declares a signature only; the implementation owns any shared work.
  EmitTransform(PluginContext) (PluginTransform, error)
}

// linkedPluginState pairs the manifest entries of one Program with their
// plugins. The registry holds the linked plugins in the order they registered,
// and serves the entries that carry no plugin of their own.
type linkedPluginState struct {
  cwd              string
  declarations     *pluginFileDeclarations
  entries          []PluginEntry
  inputs           *pluginHostInputScopes
  registry         []any
  transformScopes  *linkedTransformProjects
  tsconfig         string
  checkDiagnostics string
  checkState       []any
}

// pluginHostInputScopes keeps one observation set per plugin hook. A hash from
// one hook cannot prove another hook's same-file dependency when that hook only
// reported the path, while ReportHostInput followed by ReportHostInputHash in
// one hook remains one complete observation.
//
// Environment reads are kept once per generation instead: a value is a
// complete observation by itself, and every hook must see the value the
// generation records, so the first read of a name fixes it for all of them.
type pluginHostInputScopes struct {
  mu               sync.Mutex
  scopes           []*pluginHostInputs
  checkScopes      []*pluginHostInputs
  diagnosticScopes []*pluginHostInputs
  environment      map[string]*string
}

// readEnvironment returns the generation's recorded value of name, reading and
// recording the process environment on the first read. A nil ledger records
// nothing.
func (inputs *pluginHostInputScopes) readEnvironment(name string) (string, bool) {
  if inputs == nil {
    return os.LookupEnv(name)
  }
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  if runtime.GOOS == "windows" {
    identity := strings.ToUpper(name)
    for recordedName := range inputs.environment {
      if strings.ToUpper(recordedName) == identity {
        name = recordedName
        break
      }
    }
  }
  recorded, exists := inputs.environment[name]
  if !exists {
    if value, ok := os.LookupEnv(name); ok {
      recorded = &value
    }
    if inputs.environment == nil {
      inputs.environment = map[string]*string{}
    }
    inputs.environment[name] = recorded
  }
  if recorded == nil {
    return "", false
  }
  return *recorded, true
}

// environmentList copies the recorded environment reads, or returns nil when
// no hook read one.
func (inputs *pluginHostInputScopes) environmentList() map[string]*string {
  if inputs == nil {
    return nil
  }
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  if len(inputs.environment) == 0 {
    return nil
  }
  environment := make(map[string]*string, len(inputs.environment))
  for name, value := range inputs.environment {
    environment[name] = cloneStringPointer(value)
  }
  return environment
}

type pluginHostInputs struct {
  files                 map[string]struct{}
  hashes                map[string]pluginHostInputHash
  realpaths             map[string]pluginHostInputHash
  preambleLinks         []string
  observationIncomplete bool
  mu                    sync.Mutex
}

func (inputs *pluginHostInputs) markObservationIncomplete() {
  inputs.mu.Lock()
  inputs.observationIncomplete = true
  inputs.mu.Unlock()
}

func (inputs *pluginHostInputScopes) hasIncompleteObservations() bool {
  for _, scope := range inputs.snapshot() {
    scope.mu.Lock()
    incomplete := scope.observationIncomplete
    scope.mu.Unlock()
    if incomplete {
      return true
    }
  }
  return false
}

type pluginHostInputHash struct {
  hash  *string
  known bool
}

func newPluginHostInputScopes() *pluginHostInputScopes {
  return &pluginHostInputScopes{}
}

func newPluginHostInputs() *pluginHostInputs {
  return &pluginHostInputs{
    files:     map[string]struct{}{},
    hashes:    map[string]pluginHostInputHash{},
    realpaths: map[string]pluginHostInputHash{},
  }
}

type hookLifetime uint8

const (
  programHook hookLifetime = iota
  checkingHook
  diagnosticHook
)

func (inputs *pluginHostInputScopes) newScope(lifetime hookLifetime) *pluginHostInputs {
  scope := newPluginHostInputs()
  if inputs == nil {
    return scope
  }
  inputs.mu.Lock()
  switch lifetime {
  case diagnosticHook:
    inputs.diagnosticScopes = append(inputs.diagnosticScopes, scope)
  case checkingHook:
    inputs.checkScopes = append(inputs.checkScopes, scope)
  default:
    inputs.scopes = append(inputs.scopes, scope)
  }
  inputs.mu.Unlock()
  return scope
}

func (inputs *pluginHostInputScopes) clearDiagnosticScopes() {
  if inputs == nil {
    return
  }
  inputs.mu.Lock()
  inputs.diagnosticScopes = nil
  inputs.mu.Unlock()
}

func (inputs *pluginHostInputScopes) snapshot() []*pluginHostInputs {
  if inputs == nil {
    return nil
  }
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  current := make([]*pluginHostInputs, 0, len(inputs.scopes)+len(inputs.checkScopes)+len(inputs.diagnosticScopes))
  current = append(current, inputs.scopes...)
  current = append(current, inputs.checkScopes...)
  return append(current, inputs.diagnosticScopes...)
}

func (inputs *pluginHostInputs) addObservation(target map[string]pluginHostInputHash, file string, value *string) {
  inputs.preambleLinks = nil
  inputs.files[file] = struct{}{}
  previous, exists := target[file]
  if !exists {
    target[file] = pluginHostInputHash{hash: cloneStringPointer(value), known: true}
    return
  }
  if !previous.known || !sameStringPointer(previous.hash, value) {
    target[file] = pluginHostInputHash{known: false}
  }
}

func (inputs *pluginHostInputs) addHash(file string, hash *string) {
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  inputs.addObservation(inputs.hashes, file, hash)
}

func (inputs *pluginHostInputs) invalidateHash(file string) {
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  inputs.files[file] = struct{}{}
  inputs.hashes[file] = pluginHostInputHash{known: false}
}

func (inputs *pluginHostInputs) addRealpath(file string, realpath *string) {
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  inputs.addObservation(inputs.realpaths, file, realpath)
}

func (inputs *pluginHostInputs) invalidateRealpath(file string) {
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  inputs.files[file] = struct{}{}
  inputs.realpaths[file] = pluginHostInputHash{known: false}
}

func cloneStringPointer(value *string) *string {
  if value == nil {
    return nil
  }
  cloned := *value
  return &cloned
}

func sameStringPointer(left, right *string) bool {
  if left == nil || right == nil {
    return left == nil && right == nil
  }
  return *left == *right
}

func (inputs *pluginHostInputs) add(file string) {
  inputs.mu.Lock()
  inputs.files[file] = struct{}{}
  inputs.mu.Unlock()
}

func (inputs *pluginHostInputs) copyFilesInto(union map[string]struct{}) {
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  for file := range inputs.files {
    union[file] = struct{}{}
  }
}

func (inputs *pluginHostInputs) mergeObservationsInto(
  combined map[string]pluginHostInputHash,
  selectMap func(*pluginHostInputs) map[string]pluginHostInputHash,
) {
  inputs.mu.Lock()
  defer inputs.mu.Unlock()
  observed := selectMap(inputs)
  for file := range inputs.files {
    observation, exists := observed[file]
    if !exists || !observation.known {
      combined[file] = pluginHostInputHash{known: false}
      continue
    }
    previous, exists := combined[file]
    if !exists {
      combined[file] = pluginHostInputHash{hash: cloneStringPointer(observation.hash), known: true}
    } else if !previous.known || !sameStringPointer(previous.hash, observation.hash) {
      combined[file] = pluginHostInputHash{known: false}
    }
  }
}

func (inputs *pluginHostInputScopes) list() []string {
  union := map[string]struct{}{}
  for _, scope := range inputs.snapshot() {
    scope.copyFilesInto(union)
  }
  files := make([]string, 0, len(union))
  for file := range union {
    files = append(files, file)
  }
  sort.Strings(files)
  return files
}

func (inputs *pluginHostInputScopes) mergeObservationList(
  selectMap func(*pluginHostInputs) map[string]pluginHostInputHash,
) map[string]*string {
  combined := map[string]pluginHostInputHash{}
  for _, scope := range inputs.snapshot() {
    scope.mergeObservationsInto(combined, selectMap)
  }
  result := map[string]*string{}
  for file, observation := range combined {
    if observation.known {
      result[file] = cloneStringPointer(observation.hash)
    }
  }
  if len(result) == 0 {
    return nil
  }
  return result
}

func (inputs *pluginHostInputScopes) hashList() map[string]*string {
  return inputs.mergeObservationList(func(scope *pluginHostInputs) map[string]pluginHostInputHash {
    return scope.hashes
  })
}

func (inputs *pluginHostInputScopes) realpathList() map[string]*string {
  return inputs.mergeObservationList(func(scope *pluginHostInputs) map[string]pluginHostInputHash {
    return scope.realpaths
  })
}

// hostReport collects the distinct reported host files together with their
// agreed content-hash and realpath observations in a single pass over scopes.
func (inputs *pluginHostInputScopes) hostReport() ([]string, map[string]*string, map[string]*string) {
  if inputs == nil {
    return nil, nil, nil
  }
  scopes := inputs.snapshot()
  if len(scopes) == 0 {
    return nil, nil, nil
  }
  union := map[string]struct{}{}
  combinedHashes := map[string]pluginHostInputHash{}
  combinedRealpaths := map[string]pluginHostInputHash{}
  for _, scope := range scopes {
    scope.mu.Lock()
    for file := range scope.files {
      union[file] = struct{}{}
      mergeOneObservation(combinedHashes, file, scope.hashes)
      mergeOneObservation(combinedRealpaths, file, scope.realpaths)
    }
    scope.mu.Unlock()
  }
  files := make([]string, 0, len(union))
  for file := range union {
    files = append(files, file)
  }
  sort.Strings(files)
  return files, finalizeObservations(combinedHashes), finalizeObservations(combinedRealpaths)
}

func mergeOneObservation(combined map[string]pluginHostInputHash, file string, observed map[string]pluginHostInputHash) {
  observation, exists := observed[file]
  if !exists || !observation.known {
    combined[file] = pluginHostInputHash{known: false}
    return
  }
  previous, exists := combined[file]
  if !exists {
    combined[file] = pluginHostInputHash{hash: cloneStringPointer(observation.hash), known: true}
  } else if !previous.known || !sameStringPointer(previous.hash, observation.hash) {
    combined[file] = pluginHostInputHash{known: false}
  }
}

func finalizeObservations(combined map[string]pluginHostInputHash) map[string]*string {
  var result map[string]*string
  for file, observation := range combined {
    if observation.known {
      if result == nil {
        result = make(map[string]*string, len(combined))
      }
      result[file] = cloneStringPointer(observation.hash)
    }
  }
  return result
}

var (
  pluginRegistryMu sync.RWMutex
  pluginRegistry   []any
)

// RegisterPlugin registers a driver-level plugin implementation. Linked Go
// packages call this from init(); ttsc pairs registrations with linked manifest
// entries by build order, not by package name.
// The guard rejects a nil interface, not every typed-nil implementation.
// Registry access is mutex-synchronized; there is no reset or cap policy.
//
// @evidence contracts/common.md#principled-implementation Init registration preserves ordered manifest pairing and rejects a nil interface. A nonnil interface wrapping a typed-nil implementation is not structurally validated by this append boundary.
// @evidence contracts/common.md#clear-and-simple-design One guarded append owns registration; dispatch owns capability classification.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Registry entries come from linked init calls rather than guessed names or test fixtures.
// @evidence contracts/common.md#meaningful-documentation Native prose states init use and order-based pairing following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation In-process insertion performs no native path or process operation.
// @evidence contracts/performance.md#bound-retention-and-release-resources The process-global registry retains every appended interface and reachable implementation state for the process lifetime. Linked init calls normally determine the population, but this exported function enforces no registration-count/transitive-byte cap, deduplication or reset/release operation.
// @evidence contracts/performance.md#efficient-algorithms The nil-interface check precedes one lock-guarded ordered append. Appending is amortized constant entry work; capacity growth can allocate/copy the existing registration references, without cloning implementation payloads or scanning them for duplicate identity.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Registration performs no per-call computation that a later call could reuse.
func RegisterPlugin(plugin any) {
  if plugin == nil {
    panic("driver: RegisterPlugin called with nil plugin")
  }
  pluginRegistryMu.Lock()
  pluginRegistry = append(pluginRegistry, plugin)
  pluginRegistryMu.Unlock()
}

// ParsePluginEntries decodes a linked manifest in registration order. Blank
// input means no manifest. An explicit empty list still participates in
// validation of the caller's linked transform plan.
//
// @evidence contracts/common.md#principled-implementation JSON decoding targets PluginEntry directly, preserving positions and native JSON value types.
// @evidence contracts/common.md#clear-and-simple-design The command line and environment use one decoder and add their own error context.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Malformed input never becomes a partial registration list.
// @evidence contracts/common.md#meaningful-documentation The comment distinguishes absent input from a supplied empty manifest.
// @evidenceExclude contracts/portability.md#os-neutral-implementation No paths or environment names are interpreted here.
// @evidence contracts/performance.md#efficient-algorithms One JSON decode reads the supplied bytes and allocates the resulting entries and their configurations.
// @evidence contracts/performance.md#reuse-equivalent-work A utility command passes its decoded entries to LoadProgram and uses their count for verbose reporting.
// @evidence contracts/performance.md#bound-retention-and-release-resources The invocation owns the returned list. The decoder holds no process-wide cache.
func ParsePluginEntries(input string) ([]PluginEntry, error) {
  input = strings.TrimSpace(input)
  if input == "" {
    return nil, nil
  }
  var entries []PluginEntry
  if err := json.Unmarshal([]byte(input), &entries); err != nil {
    return nil, err
  }
  if entries == nil {
    entries = []PluginEntry{}
  }
  return entries, nil
}

func loadLinkedPluginState(cwd, tsconfigPath string, prepared *[]PluginEntry, registry []any) (linkedPluginState, error) {
  state := linkedPluginState{
    cwd:          cwd,
    declarations: newPluginFileDeclarations(),
    inputs:       newPluginHostInputScopes(),
    registry:     registry,
    tsconfig:     tsconfigPath,
  }
  var err error
  if prepared != nil {
    state.entries = *prepared
  } else {
    state.entries, err = ParsePluginEntries(os.Getenv(LinkedPluginsEnv))
    if err != nil {
      return linkedPluginState{}, fmt.Errorf("ttsc driver: invalid %s: %w", LinkedPluginsEnv, err)
    }
  }
  if state.entries != nil {
    state.transformScopes, err = loadLinkedTransformProjects(state.entries, registry)
    state.checkDiagnostics = os.Getenv(linkedCheckDiagnosticsEnv)
  }
  return state, err
}

// sourcePreamble calls SourcePreamble on every SourcePreamblePlugin in
// registration order and concatenates the results. An entry that does not
// implement SourcePreamblePlugin is silently skipped.
func (state linkedPluginState) sourcePreamble() (string, error) {
  var out strings.Builder
  for index, entry := range state.entries {
    if !state.projectWide(index) {
      continue
    }
    plugin, ok := state.pluginAt(index)
    if !ok {
      return "", fmt.Errorf("ttsc driver: linked plugin entry %d was requested but no linked plugin registered at that position", index)
    }
    preamble, ok := plugin.(SourcePreamblePlugin)
    if !ok {
      continue
    }
    text, err := preamble.SourcePreamble(state.contextAt(index, entry))
    if err != nil {
      return "", err
    }
    out.WriteString(text)
  }
  return out.String(), nil
}

// apply calls ApplyProgram on every ProgramPlugin in registration order.
// An entry that does not implement ProgramPlugin is silently skipped.
func (state linkedPluginState) apply(prog *Program) error {
  for index, entry := range state.entries {
    if !state.projectWide(index) {
      continue
    }
    plugin, ok := state.pluginAt(index)
    if !ok {
      return fmt.Errorf("ttsc driver: linked plugin entry %d was requested but no linked plugin registered at that position", index)
    }
    transform, ok := plugin.(ProgramPlugin)
    if !ok {
      continue
    }
    if err := transform.ApplyProgram(prog, state.contextAt(index, entry)); err != nil {
      return err
    }
  }
  return nil
}

// check runs every ProgramPlugin's analysis outcome in registration order:
// CheckProgram where implemented, which leaves the Program untouched, and
// ApplyProgram otherwise.
func (state linkedPluginState) check(prog *Program) error {
  // Each pass reruns all read-only hooks. Preamble and mutation observations
  // describe the resident trees and survive until the Program changes.
  if state.inputs != nil {
    state.inputs.mu.Lock()
    state.inputs.checkScopes = nil
    state.inputs.mu.Unlock()
  }
  for index, entry := range state.entries {
    if !state.projectWide(index) {
      continue
    }
    plugin, ok := state.pluginAt(index)
    if !ok {
      return fmt.Errorf("ttsc driver: linked plugin entry %d was requested but no linked plugin registered at that position", index)
    }
    if checking, ok := plugin.(CheckingProgramPlugin); ok {
      if err := checking.CheckProgram(prog, state.contextWithInputs(index, entry, state.inputs.newScope(checkingHook))); err != nil {
        return err
      }
      continue
    }
    transform, ok := plugin.(ProgramPlugin)
    if !ok {
      continue
    }
    if err := transform.ApplyProgram(prog, state.contextAt(index, entry)); err != nil {
      return err
    }
  }
  return nil
}

// diagnostics runs registered check contributors on the resident generation.
// Other linked entries belong to their existing transform hooks.
func (state linkedPluginState) checksDiagnostics(noEmit bool) bool {
  return state.checkDiagnostics == "transform" || state.checkDiagnostics == "1" && noEmit
}

func (state *linkedPluginState) diagnostics(prog *Program) []Diagnostic {
  if !state.checksDiagnostics(prog.TSProgram.Options().NoEmit.IsTrue()) {
    return nil
  }
  if prog.SourcePreamble != "" {
    return []Diagnostic{{Severity: SeverityError, Message: "driver: a linked check requires unmodified compiler input text"}}
  }
  defer prog.beginLinkedAnalysis()()
  var diagnostics []Diagnostic
  for index, entry := range state.entries {
    if entry.Stage != "check" {
      continue
    }
    plugin, ok := state.pluginAt(index)
    if checker, compatible := plugin.(linkedDiagnosticPlugin); ok && compatible {
      context := state.contextWithInputs(index, entry, state.inputs.newScope(diagnosticHook))
      if state.checkState == nil {
        state.checkState = make([]any, len(state.entries))
      }
      context.checkState = &state.checkState[index]
      context.reportWorkspaceChecks = prog.addLinkedWorkspaceChecks
      context.reportLinkedCheckInputProof = prog.addLinkedCheckInputProof
      context.linkedCheckFS = prog.FS
      if prog.inputObserver != nil {
        context.linkedCheckFS = prog.inputObserver.FS
      }
      diagnostics = append(diagnostics, checker.CheckDiagnostics(prog, context)...)
      continue
    }
    diagnostics = append(diagnostics, Diagnostic{
      Severity: SeverityError,
      Message:  fmt.Sprintf("driver: linked check %q at position %d has no diagnostic implementation", entry.Name, index),
    })
  }
  return diagnostics
}

// hasMutatingCheckPlugins reports a ProgramPlugin without CheckProgram, whose
// analysis outcome can only be had by mutating the Program.
func (state linkedPluginState) hasMutatingCheckPlugins() bool {
  for index := range state.entries {
    if !state.projectWide(index) {
      continue
    }
    plugin, ok := state.pluginAt(index)
    if !ok {
      continue
    }
    if _, ok := plugin.(CheckingProgramPlugin); ok {
      continue
    }
    if _, ok := plugin.(ProgramPlugin); ok {
      return true
    }
  }
  return false
}

// keepsASTs reports that neither a linked check nor an apply mutates.
// Emit callbacks get a private generation if the sources are shared.
func (state linkedPluginState) keepsASTs() bool {
  return !state.hasProgramPlugins()
}

func (state linkedPluginState) hasProgramPlugins() bool {
  for index := range state.entries {
    if !state.projectWide(index) {
      continue
    }
    plugin, ok := state.pluginAt(index)
    if !ok {
      continue
    }
    if _, ok := plugin.(ProgramPlugin); ok {
      return true
    }
  }
  return false
}

// projectWide reports a hook that runs over the whole Program. A hook scoped
// to a non-default file transform project joins only that project's emit
// chain, and a project that cannot run per file keeps its hooks off.
func (state linkedPluginState) projectWide(index int) bool {
  runs, owned := state.transformScopes.hooks(index)
  return runs && !owned
}

// Source identities belong to one generation. Rebind an existing selection
// after isolating shared files without running a factory twice (#3544).
func (state linkedPluginState) selectEmitSources(program *Program, out *linkedEmitTransforms) error {
  owners, fallback, err := state.transformScopes.sourceProjects(program)
  if err != nil {
    return err
  }
  // An incomplete plan must not run a factory twice or publish its inputs.
  var files []*shimast.SourceFile
  if plan := state.transformScopes; plan != nil && plan.Default != nil && !plan.inactive && !program.TSProgram.Options().NoEmit.IsTrue() {
    files = shimcompiler.SourceFilesToEmit(&pluginEmitHost{program: program.TSProgram, checker: program.Checker})
    if err := plan.validateCoverage(program, owners, files); err != nil {
      return err
    }
  }
  out.sources, out.fallback, out.files = owners, fallback, files
  return nil
}

// emitTransforms prepares one chain per project. Host hooks form a common prefix.
// Unrestricted linked hooks participate in every chain at their registered position.
func (state linkedPluginState) emitTransforms(program *Program, host []PluginTransform) (linkedEmitTransforms, error) {
  var out linkedEmitTransforms
  if err := state.selectEmitSources(program, &out); err != nil {
    return linkedEmitTransforms{}, err
  }
  chainCount := 1
  if state.transformScopes != nil {
    chainCount += len(state.transformScopes.Projects)
  }
  var prefix []PluginTransform
  for _, transform := range host {
    if transform != nil {
      prefix = append(prefix, transform)
    }
  }
  out.chains = make([][]PluginTransform, chainCount)
  out.active = len(prefix) != 0
  for index := range out.chains {
    // Appending linked hooks must allocate a chain independent of the shared prefix.
    out.chains[index] = prefix[:len(prefix):len(prefix)]
  }
  for index, entry := range state.entries {
    if runs, _ := state.transformScopes.hooks(index); !runs {
      continue
    }
    plugin, ok := state.pluginAt(index)
    if !ok {
      return linkedEmitTransforms{}, fmt.Errorf("ttsc driver: linked plugin entry %d was requested but no linked plugin registered at that position", index)
    }
    emitter, ok := plugin.(EmitTransformPlugin)
    if !ok {
      continue
    }
    context := state.contextAt(index, entry)
    project := -1
    if state.transformScopes != nil {
      project = state.transformScopes.Entries[index]
    }
    if project >= 0 && !state.transformScopes.isDefault(project) {
      scope := state.transformScopes.Projects[project]
      context.Cwd, context.Tsconfig = scope.Cwd, scope.Tsconfig
    }
    transform, err := emitter.EmitTransform(context)
    if err != nil {
      return linkedEmitTransforms{}, err
    }
    if transform == nil {
      continue
    }
    out.active = true
    if project >= 0 {
      chain := project + 1
      out.chains[chain] = append(out.chains[chain], transform)
    } else {
      for chain := range out.chains {
        out.chains[chain] = append(out.chains[chain], transform)
      }
    }
  }
  return out, nil
}

// registeredPlugins returns a snapshot of the plugins that this process
// registered, in the order of the linked Go init() calls.
func registeredPlugins() []any {
  pluginRegistryMu.RLock()
  snapshot := append([]any(nil), pluginRegistry...)
  pluginRegistryMu.RUnlock()
  return snapshot
}

// contextAt builds the PluginContext the driver passes to one plugin hook.
//
// Host-input observations are scoped per hook, because a hash one hook reported
// cannot prove another hook's dependency on the same path. Dependency
// declarations are scoped per plugin instead: completeness is a claim about
// everything one plugin contributes to a file, so the claims of its preamble
// and program hooks are the same plugin's claim and must not be attributed
// separately. Environment reads go to the generation ledger, which fixes one
// value per name for every hook.
func (state linkedPluginState) contextAt(index int, entry PluginEntry) PluginContext {
  return state.contextWithInputs(index, entry, state.inputs.newScope(programHook))
}

func (state linkedPluginState) contextWithInputs(index int, entry PluginEntry, inputs *pluginHostInputs) PluginContext {
  declaration := state.declarations.forPlugin(index)
  return PluginContext{
    Cwd:                            state.cwd,
    Entry:                          entry,
    Tsconfig:                       state.tsconfig,
    reportHostInput:                inputs.add,
    reportHostInputHash:            inputs.addHash,
    reportHostInputHashUnknown:     inputs.invalidateHash,
    reportHostInputRealpath:        inputs.addRealpath,
    reportHostInputRealpathUnknown: inputs.invalidateRealpath,
    reportObservationIncomplete:    inputs.markObservationIncomplete,
    reportFileDependency:           declaration.addDependency,
    reportFileDependencyRejected:   declaration.rejectDependency,
    reportFileComplete:             declaration.addComplete,
    reportEveryFileComplete:        declaration.completeEveryFile,
    readEnvironment:                state.inputs.readEnvironment,
  }
}

// PluginInputReports is what the linked plugins of one load reported to have
// read. A loaded Program answers the same through PluginHostInputs,
// PluginHostInputHashes, PluginHostInputRealpaths and PluginEnvironmentInputs.
//
// @evidence contracts/common.md#principled-implementation The fields come from the ledger of the load that ended, so they name what its hooks met.
// @evidence contracts/common.md#clear-and-simple-design One value carries the four reports a load without a Program leaves behind.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No Program is made up to carry the reports.
// @evidence contracts/common.md#meaningful-documentation The comment names the owner of the same reports after a load that succeeded.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type performs no operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type performs no operation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The type performs no operation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value belongs to the caller that receives it.
type PluginInputReports struct {
  // HostInputs names every reported file.
  HostInputs []string
  // HostInputHashes holds each file's content hash, nil for an absent file. A
  // file without an agreed report has no entry.
  HostInputHashes map[string]*string
  // HostInputRealpaths holds each file's physical path under the same rule.
  HostInputRealpaths map[string]*string
  // EnvironmentInputs holds each variable a hook read, nil for an unset one.
  EnvironmentInputs map[string]*string
}

// inputReports collects the reports of this generation.
func (state linkedPluginState) inputReports() PluginInputReports {
  return PluginInputReports{
    HostInputs:         state.hostInputs(),
    HostInputHashes:    state.hostInputHashes(),
    HostInputRealpaths: state.hostInputRealpaths(),
    EnvironmentInputs:  state.environmentInputs(),
  }
}

// hostInputs returns the exact native configuration inputs reported in this
// generation.
func (state linkedPluginState) hostInputs() []string {
  return state.inputs.list()
}

func (state linkedPluginState) hostInputHashes() map[string]*string {
  return state.inputs.hashList()
}

func (state linkedPluginState) hostInputRealpaths() map[string]*string {
  return state.inputs.realpathList()
}

func (state linkedPluginState) environmentInputs() map[string]*string {
  return state.inputs.environmentList()
}
