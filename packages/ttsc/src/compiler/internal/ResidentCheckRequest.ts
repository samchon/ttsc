/**
 * One watch cycle sent to a resident `check-serve` sidecar: the filesystem
 * transitions since the previous cycle, and nothing else.
 *
 * The sidecar keeps its Program warm across cycles. Each field tells it how
 * much of that Program the change can have affected; an empty request re-runs
 * the check on the unchanged Program.
 *
 * @evidence contracts/common.md#principled-implementation Separate source changes, external rule inputs and full invalidation express different Program state transitions; omitted lists denote no changes in that category.
 * @evidence contracts/common.md#clear-and-simple-design One optional change record carries only cycle transitions, while compiler and plugin selection remain fixed startup inputs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The request reports real input categories rather than forcing a test-specific reload or hiding a topology change as unchanged state.
 * @evidence contracts/common.md#meaningful-documentation Native member paragraphs explain the invalidation consequence of each category and optional-state meaning, with member spacing following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Change lists carry native file paths for the sidecar's project resolution; the type does not impose URL spelling, slash normalization or a universal filesystem case policy.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export interface ResidentCheckRequest {
  /**
   * Source files whose contents changed. A file the Program already holds as a
   * source updates incrementally; any other path (a config edit, a new or
   * removed file) makes the sidecar reload the Program instead.
   */
  changed?: readonly string[];

  /**
   * Changed files that are declared inputs of a project rule (for example a
   * document an `@ttsc/evidence` graph reads). They invalidate that rule's
   * state without reloading the TypeScript Program, unless the same path is
   * also a source file.
   */
  external?: readonly string[];

  /**
   * Certifies that {@link changed} names every change since the previous
   * request. The sidecar then keeps what it learned about files outside the
   * Program, such as the manifests that decide workspace ownership. Without it
   * the sidecar reads them again.
   */
  complete?: true;

  /**
   * Drop the warm Program before this cycle. Sent for a change the launcher
   * cannot localize, so the request that carries it rebuilds from scratch.
   */
  invalidate?: boolean;

  /**
   * Ask, instead of checking, whether these absolute paths could move the
   * Program: one outside it by joining, and one of its files by a text on the
   * disk other than the one it was parsed from. The reply carries `membership`.
   * Sent only to a host that declares `residentCheckCandidates`, and about the
   * Program's own files also to one whose reply had `answersCandidates`.
   */
  candidates?: readonly string[];

  /**
   * Ask, instead of checking, where the compiler looks for what the Program
   * could not resolve. The reply carries `lookups`, or nothing when the host
   * holds no Program. Sent only to a host whose reply had `answersLookups`.
   */
  lookups?: true;

  /**
   * Ask, instead of checking, for what the next process of the same command
   * needs to go on from here, so that this one can end (samchon/ttsc#2893). The
   * reply carries `left`, or nothing when the host has to stay. Sent only to a
   * host whose reply had `answersLeave`.
   */
  leave?: true;

  /**
   * What an earlier process of the same command left. Only the first check of a
   * process takes it, and then does what moved since.
   */
  state?: string;

  /**
   * The `check` argv, without its subcommand, of the project this request
   * checks, sent only to a host that declares `residentCheckProjects`. Each
   * distinct argv names one project with its own resident state; absent names
   * the project of the process argv.
   */
  project?: readonly string[];

  /**
   * Drop the resident state of {@link project} instead of checking it, when its
   * last watch session releases it and other projects keep the process.
   */
  release?: true;

  /**
   * Says that the client still holds the last file list this host sent for
   * {@link project}, so the host may answer that its Program has the same files
   * instead of naming them again. The transport sets it; a host that does not
   * know it names them.
   */
  programFilesHeld?: true;
}
