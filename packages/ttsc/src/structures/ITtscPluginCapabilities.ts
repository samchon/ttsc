/**
 * Optional host behaviors declared by a native ttsc plugin descriptor.
 *
 * Ttsc owns a small set of cross-cutting command-line flags
 * (`--singleThreaded`, `--checkers`, …) that the lint sidecar accepts but a
 * typical third-party transform host (built with bare `flag.FlagSet`) would
 * reject with exit 2. Capabilities also cover opt-in host protocols such as LSP
 * sidecar probing. They let the plugin author tell ttsc up front which behavior
 * the sidecar understands, instead of ttsc hard-checking the plugin name and
 * silently dropping or probing behavior for anything else.
 *
 * Every field is optional and defaults to `false`. Plugin authors opt in by
 * setting only the capabilities their sidecar actually implements; ttsc keeps
 * the conservative default for everything else.
 *
 * @evidence contracts/common.md#principled-implementation Optional booleans represent independent descriptor opt-ins; an omitted capability means the host must not send a protocol the sidecar has not declared.
 * @evidence contracts/common.md#clear-and-simple-design Each supported protocol has its own named field so callers can negotiate one behavior without inferring unrelated support.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Capability declarations replace plugin-name special cases; false defaults are the conservative protocol contract rather than test accommodations.
 * @evidence contracts/common.md#meaningful-documentation Native JSDoc explains each protocol, its false default and relevant independence from other capabilities; documented members and descriptive prose are separated according to the documentation skill.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 * @evidence contracts/portability.md#os-neutral-implementation These opt-ins describe a native sidecar's accepted argv and process protocols, including private absolute artifact paths and separate lexical/physical project identities; omission leaves the optional protocol unsupported on every platform rather than inferring it from an OS or plugin name.
 */
export interface ITtscPluginCapabilities {
  /**
   * A transform uses the same authored source text as a standalone check. It
   * adds no source preamble before the compiler loads its Program, so a check
   * plugin with `linkedCheckSource` may share this transform host's Program.
   */
  preservesCheckSources?: true;

  /**
   * Whether a check-stage host accepts `--check-incremental-dir=<absolute
   * private directory>` to read and update persisted check build information
   * and per-rule lint state across invocations.
   *
   * Hosts without this capability keep their full-project check behavior.
   *
   * @default false
   */
  checkIncrementalState?: true;

  /**
   * Whether a check-stage host accepts `--check-observations-json=<absolute
   * private path>` and writes the host input observations from that same check
   * Program to the private channel. This opt-in applies to the actual check
   * verb, not effectful fix/format verbs exposed by a check-stage descriptor.
   *
   * The channel preserves input paths, content and physical-identity witnesses,
   * and explicit observation incompleteness independently of text diagnostics
   * and process status. Hosts report it for unsuccessful checks as well. A
   * missing capability keeps the option out of strict hosts' argv; it does not
   * imply that their input population was completely observed.
   *
   * @default false
   */
  checkObservations?: true;

  /**
   * Whether the host consumes `TTSC_TSGO_ARGS_CWD` with its forwarded compiler
   * payload. Upstream response and CLI option parsing use that directory;
   * Program, plugin and rule-input roots retain the selected `--cwd`.
   *
   * Only invocations requiring a distinct compiler argument base need this
   * protocol. An omitted capability retains same-directory legacy behavior.
   *
   * @default false
   */
  compilerArgsCwd?: true;

  /**
   * Whether the sidecar accepts `--diagnostics` and `--extendedDiagnostics` on
   * its command line and may print plugin-owned timing detail to stdout.
   *
   * When `false` (the default), ttsc keeps diagnostics flags out of native
   * sidecar argv so older strict hosts do not reject them. The ttsc launcher
   * still records the coarse sidecar wall-clock timing itself.
   *
   * @default false
   */
  diagnosticsTiming?: boolean;

  /**
   * Whether the sidecar implements ttsc's LSP plugin protocol.
   *
   * LSP-capable sidecars may contribute diagnostics, code actions, and
   * workspace/executeCommand handlers to `ttscserver`. The protocol is opt-in
   * so older sidecars are never probed with unknown `lsp-*` subcommands.
   *
   * @default false
   */
  lsp?: boolean;

  /**
   * Whether the sidecar supports the compiler-owned emit provenance protocol.
   *
   * An opted-in host accepts `--emit-provenance-json=<absolute private path>`
   * and reports the physical source identities of outputs it actually wrote.
   * Runtime consumers use that ledger instead of inferring source ownership
   * from an output filename or configuration prediction.
   *
   * When omitted, ttsc does not pass the option to a strict third-party host. A
   * runtime operation then uses the existing externally observed provenance
   * adapter, whose incomplete proof remains visible to the runtime consumer.
   *
   * @default false
   */
  emitProvenance?: true;

  /**
   * Whether build accepts `--emit-observations-json=<absolute private path>`
   * and publishes its generation's compiler and native input observations.
   * Missing support keeps runtime emits fresh rather than assuming reusable
   * input completeness. This protocol is independent of output ownership. Hosts
   * publish the same observation envelope as checkObservations, including
   * failures, before releasing their Program.
   *
   * @default false
   */
  emitObservations?: true;

  /**
   * Whether every environment variable that can change this host's result is
   * read through `PluginContext.Env`, or through `Program.Env` in a host that
   * loads its own Program, which records the read with its value in the
   * generation's `environmentInputs`.
   *
   * A persistent runtime emit is then keyed only by the variables its processes
   * read, and a recorded value that changed withdraws it. Without the
   * capability ttsc cannot know which variables a host reads with `os.Getenv`,
   * so a project that uses it stays keyed by the complete environment: any
   * changed variable, including the program arguments a package manager
   * exports, builds it again.
   *
   * @default false
   */
  environmentInputs?: true;

  /**
   * Whether the sidecar accepts ttsc's `--project-context-json` identity
   * protocol. The payload keeps lexical selection paths, physical Program
   * paths, and explicit overrides as separate fields.
   *
   * @default false
   */
  projectContextArgs?: boolean;

  /**
   * Whether the LSP sidecar implements the standalone `lsp-project-diagnostics`
   * command.
   *
   * The command evaluates project rules without an open document. It is
   * independent of `projectInputs`, which publishes only filesystem topology.
   *
   * @default false
   */
  projectDiagnostics?: boolean;

  /**
   * Whether the sidecar implements the `project-inputs` command. The command
   * publishes normalized exact paths and glob populations declared by enabled
   * project rules without loading a TypeScript Program.
   *
   * @default false
   */
  projectInputs?: boolean;

  /**
   * Whether a transform-stage host implements the newline-delimited
   * `build-serve` protocol, the resident form of `build` for an emitting `ttsc
   * --watch`.
   *
   * The process starts with the `build` arguments, and each cycle exchanges the
   * request and reply of `check-serve`. The host writes the outputs before it
   * replies, and status, text and outputs must equal those of one `build` run
   * at that moment. It may keep a Program between requests, but never one whose
   * ASTs an earlier emit changed. The launcher runs `build` when the capability
   * is absent or the host fails.
   *
   * @default false
   */
  residentBuild?: true;

  /**
   * Whether the sidecar implements the newline-delimited `check-serve` protocol
   * used by `ttsc check --watch`.
   *
   * A resident check host keeps one no-emit TypeScript Program across
   * compatible source and declared external-input changes while constructing a
   * fresh rule engine and reporter for every request. A transform-stage host
   * may declare it too: in a no-emit watch the launcher then sends its analysis
   * `check` cycles to `check-serve`, and the host must keep reloading whenever
   * its program hooks mutate the parsed ASTs. The launcher retains the
   * spawn-per-cycle path when this capability is absent and never uses it for
   * emit work.
   *
   * @default false
   */
  residentCheck?: boolean;

  /**
   * Whether a `residentCheck` host serves several projects from one
   * `check-serve` process.
   *
   * Each request then carries `project`, the `check` argv after its subcommand,
   * and the host keeps one resident state per distinct argv; a request with
   * `release: true` drops that project's state. The host answers each project
   * as a process started for it alone would, in the directory its `--cwd`
   * names, and should share parsed files among the projects' Programs. A watch
   * then sends its root and delegated workspace projects to one process per
   * executable and environment instead of one process per project.
   *
   * @default false
   */
  residentCheckProjects?: boolean;

  /**
   * Whether a `residentCheck` host tells if paths outside its Program could
   * move the Program's files.
   *
   * A watch then sends `candidates`, absolute paths that appeared, left or
   * changed, in place of a check, and the host answers `membership`: `moved`
   * when loading the Program again could select other files because of one of
   * them, `same` when it could not, and `unknown` when it cannot tell, as
   * before its first check. It must compare them with the config's file
   * selection and with every lookup its current Program made, including failed
   * ones. Without the capability the watch has the compiler list the Program.
   *
   * A candidate can be a file of the Program. The answer is then `moved` when
   * the disk holds another text than the one the Program was parsed from.
   *
   * @default false
   */
  residentCheckCandidates?: boolean;

  /**
   * Whether a transform-stage host implements the newline-delimited
   * `transform-serve` protocol.
   *
   * Each request carries one generation's `transform` arguments and the
   * variables that invocation sets for itself (its temporary directories and
   * compilation-snapshot document); the host answers with the status, standard
   * output and standard error a `transform` process would have produced, and
   * may keep its Program across requests to answer the next one sooner.
   * `TtscCompiler.transformAsync` then sends repeated generations of an
   * otherwise identical invocation to one resident host and runs the
   * `transform` command when the host is busy or fails. The synchronous
   * `transform` never uses it.
   *
   * @default false
   */
  residentTransform?: boolean;

  /**
   * Whether a `residentTransform` host serves several projects from one
   * `transform-serve` process.
   *
   * Each request then also carries `project`, which names the project whose
   * kept Program the generation borrows and replaces, `cwd`, the directory a
   * `transform` process for it would start in, and optionally `release`, the
   * projects whose kept Programs the host drops first; a request without `args`
   * only releases. This describes the serial protocol. SDK transforms keep
   * their own project hosts so concurrent projects can each use a warm
   * Program.
   *
   * @default false
   */
  residentTransformProjects?: boolean;

  /** Whether a check host can delegate reached pnpm projects to the CLI. */
  workspaceProjectChecks?: true;

  /**
   * Whether a build host reads a file transform plan and runs each emitted
   * source's own project chain, reporting unclassified sources before any
   * write. Only ttsc's shared driver host sets it.
   *
   * @default false
   */
  fileTransformProjects?: true;

  /**
   * Whether the sidecar accepts `--singleThreaded` and `--checkers` on its
   * command line. The lint sidecar parses both flags in its shared subcommand
   * flag parser and threads them into program loading (parse phase) and
   * `engine.SetSerial` (rule walk); other check-stage hosts may not.
   *
   * When `false` (the default), ttsc strips both flags from the sidecar's arg
   * list, because a host that does not declare the capability has an unknown
   * flag set and would reject an undeclared flag.
   *
   * @default false
   */
  threadingArgs?: boolean;
}
