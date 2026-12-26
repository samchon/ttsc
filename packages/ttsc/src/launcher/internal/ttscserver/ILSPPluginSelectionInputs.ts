/**
 * What a `ttscserver` session's plugin selection was loaded from, as the native
 * host receives it in the plugin manifest (`selectionInputs`). Native startup
 * and later input checks reject a changed recorded fingerprint or relevant
 * source listing; this shape alone does not guarantee every external change
 * will be observed or delivered to a running session.
 *
 * Both kinds of input travel by directory, each directory with the names of the
 * files in it and the digest each had
 * (`LSPProjectInputDigest.lspProjectInputFileDigest`). The descriptors' inputs
 * can include many missing resolution candidates, and plugin sources can span
 * many files. At construction the host indexes resolved directory identity once
 * per directory rather than separately for every recorded basename; later
 * checks still perform native identity and file observations. A source
 * directory's listing is an input too, counted by the build's own rule: a
 * residue file or a directory the build passes over changes nothing.
 *
 * @evidence contracts/common.md#principled-implementation Separate descriptor candidates and source-directory listings encode different invalidation meaning; digests preserve missing candidates while shared builder omission rules define which source entries can change selection.
 * @evidence contracts/common.md#clear-and-simple-design Directory-to-basename maps match the native observer's unit of identity resolution; omission vocabulary travels as data rather than becoming a second independently maintained source policy.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Recorded file state comes from the selection's actual inputs, and source filters are shared builder rules rather than consumer or fixture exceptions.
 * @evidence contracts/common.md#meaningful-documentation The interface and member comments explain directory grouping, missing candidates and listing exclusions; documented members have blank source lines and tags are separated according to the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Declared native directories and entry names travel separately so the native host resolves actual directory identity without replacing path spellings with an OS-wide case assumption. POSIX paths outside UTF-8 use base64 for native checks.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export interface ILSPPluginSelectionInputs {
  /**
   * Every directory holding a non-deferred input the plugin load reported, with
   * each recorded basename and digest: the project's config chain, the
   * manifests plugin discovery reads, the descriptors, what they resolved, and
   * links along their resolved paths. Entries under a linked directory also
   * depend on the link's parent, where a retarget is observed.
   */
  descriptorFiles: Record<string, Record<string, string>>;

  /**
   * The descriptor files plugin discovery alone read, the project manifest,
   * each standing while its {@link discoveryManifestMembers} keep their text
   * though its digest moves, as a plugin load holds it
   * (`DiscoveryManifestProjection`).
   */
  discoveryManifests?: readonly string[];

  /**
   * The top-level members, lower-cased, that plugin discovery reads from
   * {@link discoveryManifests} (`DiscoveryManifestProjection.MEMBERS`).
   */
  discoveryManifestMembers?: readonly string[];

  /**
   * Fingerprints of POSIX descriptor entries whose paths contain non-UTF-8
   * bytes, keyed by the base64 encoding of each absolute native path.
   */
  rawDescriptorFiles?: Record<string, string>;

  /** External Go workspace observations for native polling. */
  workspaceFiles?: readonly {
    /** Base64 of the exact native absolute path. */
    path: string;

    kind: "directory" | "link" | "stat";

    /**
     * SHA-256 of file bytes or direct entry names and kinds when a stat alone
     * cannot establish freshness.
     */
    digest?: string;

    /** Missing when the witnessed operation could not observe the entry. */
    mode?: number;
    modified?: string;
    size?: string;
    changed?: string;
    device?: string;
    inode?: string;
    owner?: string;
    group?: string;

    /** Base64 of the physical directory path when the directory was observed. */
    physical?: string;

    /** Base64 of the exact native link payload. */
    target?: string;
  }[];

  /**
   * The installed files, and the absent places, that decided which TypeScript
   * compiler the session runs, without change times. The native host ends the
   * session once a finished install replaced them, and waits while one has only
   * removed them.
   */
  compilerFiles?: ILSPPluginSelectionInputs["workspaceFiles"];

  /**
   * Every plugin source directory an observer watches
   * (`collectPluginSourceDirectories`), with the name of every file directly
   * inside it that the build keys on (`collectPluginSourceFiles`) and its
   * digest.
   */
  sourceFiles: Record<string, Record<string, string>>;

  /**
   * The names of files the build never keys on
   * (`GoSourceInputs.OMITTED_SOURCE_FILE_NAMES`), whose appearance in a source
   * directory changes nothing.
   */
  omittedNames: readonly string[];

  /**
   * The suffixes of files the build never keys on
   * (`GoSourceInputs.OMITTED_SOURCE_FILE_SUFFIXES`), such as an editor's `~`
   * backups.
   */
  omittedSuffixes: readonly string[];

  /**
   * The names of directories the build passes over
   * (`GoSourceInputs.PRUNED_SOURCE_DIRECTORY_NAMES`), whose appearance changes
   * nothing.
   */
  prunedDirectoryNames: readonly string[];
}
