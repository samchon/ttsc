// Package inputledger records what a compiler was told by its file system, so a
// host can prove later which state of the disk its Program was built from.
//
// A Ledger stands between the compiler and the disk and keeps every answer. An
// Observation is what the answers about one path say together. Two answers that
// no single state of the disk can give are a Failure, which stays.
package inputledger

import (
  "path/filepath"
  "reflect"
  "slices"

  "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// Failure says why a path has no proof. The empty text stands for a proof. A
// graph publishes the others by these names.
//
// @evidence contracts/common.md#principled-implementation Each name states one way in which the answers about a path contradict each other or are missing.
// @evidence contracts/common.md#clear-and-simple-design One text is both the reason inside the driver and the reason on the wire.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A path without a proof keeps its reason and is not published as a path that is missing.
// @evidence contracts/common.md#meaningful-documentation The comment states what the empty text means and who reads the others.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The names describe answers and no system.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type is a name and computes nothing.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The type is a name and coordinates no reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type is a name and holds no resource.
type Failure string

const (
  // FailureAccessibleEntriesChanged is a folder that was listed twice with
  // different members.
  FailureAccessibleEntriesChanged Failure = "accessible-entries-changed"
  // FailureContentChanged is a file that was read twice with different texts.
  FailureContentChanged Failure = "content-changed"
  // FailureContentUnavailable is a file that was found and never read.
  FailureContentUnavailable Failure = "content-unavailable"
  // FailureDirectoryExistsChanged is a folder that appeared or left.
  FailureDirectoryExistsChanged Failure = "directory-exists-changed"
  // FailureFileExistsChanged is a file that appeared or left.
  FailureFileExistsChanged Failure = "file-exists-changed"
  // FailureInvalidPath is a question about a path that is not absolute.
  FailureInvalidPath Failure = "invalid-path"
  // FailurePredicateConflict is a pair of different questions whose answers no
  // single state of the disk gives.
  FailurePredicateConflict Failure = "predicate-conflict"
  // FailureResolutionChanged is a name that resolves elsewhere in a replay.
  FailureResolutionChanged Failure = "resolution-changed"
  // FailureRealpathChanged is a path that led to two places.
  FailureRealpathChanged Failure = "realpath-changed"
  // FailureRealpathUnavailable is an existing path without a physical one.
  FailureRealpathUnavailable Failure = "realpath-unavailable"
  // FailureStatChanged is a path that was of two kinds.
  FailureStatChanged Failure = "stat-changed"
  // FailureUnobserved is a path that nobody asked about.
  FailureUnobserved Failure = "unobserved"
  // FailureUnsupportedInputKind is a path whose answers name no kind.
  FailureUnsupportedInputKind Failure = "unsupported-input-kind"
)

// Read reports one compiler ReadFile predicate's success and the digest of its
// returned text. This is not necessarily a raw disk-byte digest: the native VFS
// decodes UTF-16 and removes a UTF-8 BOM before returning text. A failed read
// carries OK=false and no guessed filesystem kind.
//
// @evidence contracts/common.md#principled-implementation Failed reads and returned compiler text remain distinct rather than turning an unreadable path into a guessed file kind or claiming a decoded-text hash proves raw disk-byte equality.
// @evidence contracts/common.md#clear-and-simple-design Read success and content digest form one predicate value.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No later file read manufactures missing evaluation-time content proof.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes failure from file-kind inference following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation The boundary value records the actual filesystem read result without assuming OS-specific absence semantics.
// @evidenceExclude contracts/performance.md#efficient-algorithms ObserveRead owns hashing; this type describes a read result.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This predicate value does not coordinate reusable work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value owns no resource or independently retained collection.
type Read struct {
  // OK reports whether the compiler's ReadFile call successfully returned text.
  OK bool `json:"ok"`

  // Hash is lowercase SHA-256 of the returned string's bytes, absent on failure.
  Hash string `json:"hash,omitempty"`
}

// Realpath reports the filesystem adapter's Realpath result, either queried
// directly or beside a successful existence predicate. A nonempty result is
// cleaned and marked OK; the native VFS can return the requested spelling when
// physical resolution fails, so OK alone is not an independent certificate that
// every alias resolved physically.
//
// @evidence contracts/common.md#principled-implementation Reported Realpath identity remains separate from the lexical input; successful physical resolution can expose symlink/junction identity, while adapter fallback remains a reported spelling rather than proven physical identity.
// @evidence contracts/common.md#clear-and-simple-design Success and resolved path form one identity predicate.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An empty adapter result remains failed; a nonempty lexical fallback follows the adapter's actual result and is not independently relabeled as proven physical resolution.
// @evidence contracts/common.md#meaningful-documentation Native prose specifies Realpath and adjacent existence observation following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Path carries the cleaned native adapter result, distinct from slash-normalized envelope keys. OK distinguishes empty from nonempty results, not every native resolution error: the pinned OS VFS returns its requested spelling on resolution/absolute-path error. No OS-name guess upgrades that fallback into a physical capability proof.
// @evidenceExclude contracts/performance.md#efficient-algorithms The ledger owns native identity lookup; the type is its result.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work An identity value does not coordinate artifact reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value owns no resource or resident cache.
type Realpath struct {
  // OK reports a nonempty adapter path, including any adapter lexical fallback.
  OK bool `json:"ok"`

  // Path is the cleaned native adapter result, not independent physical proof.
  Path string `json:"path,omitempty"`
}

// Entries carries the names from one compiler GetAccessibleEntries predicate.
// Both lists retain returned lexical child names. The native VFS returns sorted
// entries and follows recognizable links when target stat succeeds; errors or
// unclassifiable entries can be omitted. An empty list pair is not an
// independent successful-enumeration certificate.
//
// @evidence contracts/common.md#principled-implementation Files and directories preserve the compiler enumeration result, including followed native links, as separate membership constraints.
// @evidence contracts/common.md#clear-and-simple-design Two returned name lists represent one enumeration without collapsing file and directory membership or inventing an enumeration-success flag.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Directory members come from the observed native predicate rather than a later guessed glob.
// @evidence contracts/common.md#meaningful-documentation Native prose states ordering, lexical names, and followed-link behavior following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Lists preserve native child names. The VFS classifies link targets and can omit inaccessible entries. The enclosing observation retains directory link membership separately.
// @evidenceExclude contracts/performance.md#efficient-algorithms ObserveListing owns the copying; this type carries the result.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Membership data does not itself coordinate computation reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller-owned predicate value owns no separate resource lifecycle.
type Entries struct {
  // Directories contains the observed accessible child-directory names.
  Directories []string `json:"directories"`

  // Files contains the observed accessible child-file names.
  Files []string `json:"files"`
}

// Observation preserves independent compiler filesystem predicates for one
// lexical path. False FileExists and true DirectoryExists are compatible
// constraints, not a path-kind race.
//
// @evidence contracts/common.md#principled-implementation Independent FileExists, DirectoryExists, ReadFile, enumeration, stat, and identity predicates preserve compatible native answers without false kind conflicts.
// @evidence contracts/common.md#clear-and-simple-design Optional fields distinguish unasked predicates from observed false values.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Missing predicates remain absent rather than being reconstructed from a collapsed hash projection.
// @evidence contracts/common.md#meaningful-documentation Native prose explains independent constraints and the nonconflicting example following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Actual native predicate results are represented explicitly without guessed filesystem capabilities or OS case policy.
// @evidenceExclude contracts/performance.md#efficient-algorithms Merge and Equal own the algorithms; this type defines their proof representation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The representation provides evidence to reuse owners without coordinating artifacts itself.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The proof value acquires no lease or independent resident cache.
type Observation struct {
  // AccessibleEntries records a requested directory-membership predicate.
  AccessibleEntries *Entries `json:"accessibleEntries,omitempty"`

  // DirectoryLinks names the links in AccessibleEntries.Directories in listing
  // order. A nil slice means the adapter supplied no link information. A known
  // empty set lets the compiler skip child realpath queries (#3551).
  DirectoryLinks []string `json:"directoryLinks,omitzero"`

  // DirectoryExists records the requested directory predicate, including false.
  DirectoryExists *bool `json:"directoryExists,omitempty"`

  // FileExists records the requested file predicate, including false.
  FileExists *bool `json:"fileExists,omitempty"`

  // NativePredicates records configuration and rule filesystem witnesses.
  NativePredicates []NativePredicate `json:"nativePredicates,omitempty"`

  // ReadFile records read success and the digest of returned compiler text.
  ReadFile *Read `json:"readFile,omitempty"`

  // Realpath records the adapter result, including any nonempty lexical fallback.
  Realpath *Realpath `json:"realpath,omitempty"`

  // Stat records "missing" for a null adapter result, otherwise directory/file.
  Stat *string `json:"stat,omitempty"`
}

// NativePredicate is a versioned input witness captured by a rule or its
// configuration loader. It uses the observer's encoding for the named kind.
//
// @evidence contracts/common.md#principled-implementation Version, kind, digest, resolved identity and consumer scope describe the same observed native input.
// @evidence contracts/common.md#clear-and-simple-design The witness keeps raw observations separate from compiler text and lookup predicates.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Consumers must validate the producer's kind-specific encoding. These fields do not infer missing bytes or identity.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes loader-owned input encoding from the compiler's own predicate scheme.
// @evidence contracts/portability.md#os-neutral-implementation Realpath carries the native observer's recorded absolute path or nil.
// @evidenceExclude contracts/performance.md#efficient-algorithms The record has no processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The record supports a consumer's later proof but owns no reuse decision.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The fields retain no native handle or task.
type NativePredicate struct {
  Version        int     `json:"version"`
  Kind           string  `json:"kind"`
  Digest         string  `json:"digest"`
  IdentityStable bool    `json:"identityStable"`
  Realpath       *string `json:"realpath"`
  Scope          string  `json:"scope"`
}

// ObserveListing returns entries, the answer to one GetAccessibleEntries, as an
// observation records it: the names of the files and of the directories, and
// which of the directories are links. An adapter that says nothing about links
// leaves DirectoryLinks nil.
//
// @evidence contracts/common.md#principled-implementation The compiler visits a physical directory once, so a directory that becomes a link moves its answer while every name stays.
// @evidence contracts/common.md#clear-and-simple-design Whoever compares a listing of now with a recorded one takes both from here.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown links stay unknown and are not recorded as none.
// @evidence contracts/common.md#meaningful-documentation The comment names the three parts of the answer and the unknown one.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The adapter decides what a link is on each system.
// @evidence contracts/performance.md#efficient-algorithms It copies both lists and looks each directory up once, and only where the listing has a link.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The ledger keeps the answer for its Program.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the copies, and nothing is opened.
func ObserveListing(entries vfs.Entries) Observation {
  var links []string
  if entries.Symlinks != nil {
    links = []string{}
    if len(entries.Symlinks) != 0 {
      for _, name := range entries.Directories {
        if _, linked := entries.Symlinks[name]; linked {
          links = append(links, name)
        }
      }
    }
  }
  return Observation{
    DirectoryLinks: links,
    AccessibleEntries: &Entries{
      Directories: append([]string{}, entries.Directories...),
      Files:       append([]string{}, entries.Files...),
    },
  }
}

// Equal reports whether both values record the same predicates with the same
// answers.
//
// @evidence contracts/common.md#principled-implementation The comparison covers every predicate the observation records.
// @evidence contracts/common.md#clear-and-simple-design One comparison per predicate through a shared helper.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A predicate one side lacks is a difference, never assumed equal.
// @evidence contracts/common.md#meaningful-documentation The comment states what equality means.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Values are compared as recorded.
// @evidence contracts/performance.md#efficient-algorithms Compare each recorded name and predicate at most once.
// @evidence contracts/performance.md#reuse-equivalent-work An equal entry is left out of a difference.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func (observation Observation) Equal(other Observation) bool {
  return same(observation.FileExists, other.FileExists) &&
    same(observation.DirectoryExists, other.DirectoryExists) &&
    same(observation.Stat, other.Stat) &&
    same(observation.ReadFile, other.ReadFile) &&
    same(observation.Realpath, other.Realpath) &&
    observation.sameListing(other) &&
    reflect.DeepEqual(observation.NativePredicates, other.NativePredicates)
}

// Merge returns the answers of both observations of one path, or why no single
// state of the disk gives all of them. The observation beside a failure is
// incomplete and proves nothing.
//
// @evidence contracts/common.md#principled-implementation A question that was asked twice must have one answer, and answers to different questions must describe one state.
// @evidence contracts/common.md#clear-and-simple-design The repeated questions are compared first, each under its own reason. One rule judges the whole afterwards.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A contradiction is reported and is not settled in favor of the later answer.
// @evidence contracts/common.md#meaningful-documentation The comment states when the answers join and what the value beside a failure is worth.
// @evidence contracts/portability.md#os-neutral-implementation Physical paths are compared in their cleaned native form.
// @evidence contracts/performance.md#efficient-algorithms Each name of a repeated listing is compared once. Witnesses are few and are compared in pairs.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The ledger keeps the merged answers.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The result shares the values of its operands and acquires nothing.
func (observation Observation) Merge(next Observation) (Observation, Failure) {
  if moved(observation.FileExists, next.FileExists) {
    return observation, FailureFileExistsChanged
  }
  if moved(observation.DirectoryExists, next.DirectoryExists) {
    return observation, FailureDirectoryExistsChanged
  }
  if moved(observation.Stat, next.Stat) {
    return observation, FailureStatChanged
  }
  if moved(observation.ReadFile, next.ReadFile) {
    return observation, FailureContentChanged
  }
  if moved(observation.Realpath, next.Realpath) {
    return observation, FailureRealpathChanged
  }
  if observation.AccessibleEntries != nil && next.AccessibleEntries != nil && !observation.sameListing(next) {
    return observation, FailureAccessibleEntriesChanged
  }
  if observation.AccessibleEntries == nil {
    observation.AccessibleEntries = next.AccessibleEntries
    observation.DirectoryLinks = next.DirectoryLinks
  }
  if observation.FileExists == nil {
    observation.FileExists = next.FileExists
  }
  if observation.DirectoryExists == nil {
    observation.DirectoryExists = next.DirectoryExists
  }
  if observation.Stat == nil {
    observation.Stat = next.Stat
  }
  if observation.ReadFile == nil {
    observation.ReadFile = next.ReadFile
  }
  if observation.Realpath == nil {
    observation.Realpath = next.Realpath
  }
  if !observation.compatible() {
    return observation, FailurePredicateConflict
  }
  if len(next.NativePredicates) != 0 {
    native, ok := mergeNativePredicates(observation.NativePredicates, next.NativePredicates)
    if !ok {
      return observation, FailurePredicateConflict
    }
    observation.NativePredicates = native
  }
  if observation.Realpath != nil && observation.Realpath.OK {
    for _, predicate := range observation.NativePredicates {
      if predicate.IdentityStable && predicate.Realpath != nil && filepath.Clean(*predicate.Realpath) != filepath.Clean(observation.Realpath.Path) {
        return observation, FailureRealpathChanged
      }
    }
  }
  return observation, ""
}

// Legacy projects the observation to the hash and the physical path that older
// readers of a graph compare. Both are nil without a failure for a path that was
// missing. A failure says why the pair cannot describe the path, although the
// observation itself can still be a whole proof.
//
// @evidence contracts/common.md#principled-implementation A text, a folder and an absence each have one projection, and every other combination has a reason.
// @evidence contracts/common.md#clear-and-simple-design The strongest answer decides first: a text, then a folder, then a file, then an absence.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A file that was found and never read is reported so and is not read now.
// @evidence contracts/common.md#meaningful-documentation The comment states the two nil values and that a failure here refuses only the projection.
// @evidence contracts/portability.md#os-neutral-implementation The physical path is the adapter's own answer.
// @evidenceExclude contracts/performance.md#efficient-algorithms A fixed number of fields is read.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The projection copies two texts of the observation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func (observation Observation) Legacy() (hash, realpath *string, failure Failure) {
  physical := func(digest string) (*string, *string, Failure) {
    if observation.Realpath == nil || !observation.Realpath.OK {
      return nil, nil, FailureRealpathUnavailable
    }
    path := observation.Realpath.Path
    return &digest, &path, ""
  }
  is := func(answer *bool, kind string) bool {
    return observation.Stat != nil && *observation.Stat == kind || answer != nil && *answer
  }
  switch {
  case observation.ReadFile != nil && observation.ReadFile.OK:
    return physical(observation.ReadFile.Hash)
  case is(observation.DirectoryExists, "directory"):
    return physical(configevaluations.DirectoryDigest)
  case is(observation.FileExists, "file"):
    return nil, nil, FailureContentUnavailable
  case observation.Stat != nil && *observation.Stat == "missing",
    observation.FileExists != nil,
    observation.DirectoryExists != nil,
    observation.ReadFile != nil:
    // Each of these answers is no, because a yes was taken above.
    return nil, nil, ""
  }
  return nil, nil, FailureUnsupportedInputKind
}

// same reports whether both questions were left out or got one answer.
func same[T comparable](left, right *T) bool {
  return left == right || left != nil && right != nil && *left == *right
}

// moved reports whether one question was asked twice with different answers.
func moved[T comparable](previous, next *T) bool {
  return previous != nil && next != nil && *previous != *next
}

func (observation Observation) sameListing(other Observation) bool {
  left, right := observation.AccessibleEntries, other.AccessibleEntries
  return (observation.DirectoryLinks == nil) == (other.DirectoryLinks == nil) &&
    slices.Equal(observation.DirectoryLinks, other.DirectoryLinks) &&
    (left == right || left != nil && right != nil && slices.Equal(left.Directories, right.Directories) && slices.Equal(left.Files, right.Files))
}

func mergeNativePredicates(previous, next []NativePredicate) ([]NativePredicate, bool) {
  if len(previous) == 0 {
    return next, true
  }
  merged := slices.Clone(previous)
  for _, predicate := range next {
    duplicate := false
    for _, prior := range merged {
      if prior.Kind != predicate.Kind {
        continue
      }
      if prior.Version != predicate.Version || prior.Digest != predicate.Digest || prior.IdentityStable != predicate.IdentityStable || !same(prior.Realpath, predicate.Realpath) {
        return nil, false
      }
      duplicate = duplicate || prior.Scope == predicate.Scope
    }
    if !duplicate {
      merged = append(merged, predicate)
    }
  }
  return merged, true
}

// compatible reports whether one state of the disk gives all answers. A failed
// read and an empty listing say nothing about the kind of a path.
func (observation Observation) compatible() bool {
  hasAccessibleEntries := observation.AccessibleEntries != nil &&
    (len(observation.AccessibleEntries.Directories) != 0 || len(observation.AccessibleEntries.Files) != 0)
  if hasAccessibleEntries &&
    ((observation.FileExists != nil && *observation.FileExists) ||
      (observation.DirectoryExists != nil && !*observation.DirectoryExists) ||
      (observation.Stat != nil && *observation.Stat != "directory") ||
      (observation.ReadFile != nil && observation.ReadFile.OK)) {
    return false
  }
  if observation.FileExists != nil && *observation.FileExists && observation.DirectoryExists != nil && *observation.DirectoryExists {
    return false
  }
  if observation.Stat != nil {
    switch *observation.Stat {
    case "directory":
      if (observation.FileExists != nil && *observation.FileExists) ||
        (observation.DirectoryExists != nil && !*observation.DirectoryExists) {
        return false
      }
    case "file":
      if (observation.FileExists != nil && !*observation.FileExists) ||
        (observation.DirectoryExists != nil && *observation.DirectoryExists) {
        return false
      }
    case "missing":
      if (observation.FileExists != nil && *observation.FileExists) ||
        (observation.DirectoryExists != nil && *observation.DirectoryExists) {
        return false
      }
    default:
      return false
    }
  }
  if observation.ReadFile != nil && observation.ReadFile.OK {
    if (observation.FileExists != nil && !*observation.FileExists) ||
      (observation.DirectoryExists != nil && *observation.DirectoryExists) ||
      (observation.Stat != nil && *observation.Stat != "file") {
      return false
    }
  }
  return true
}
