package linthost

import (
  "encoding/json"
  "fmt"
  "maps"
  "slices"
  "strconv"
)

// ConfigStore holds the parsed representation of a lint config file. It
// implements RuleResolver with per-file glob scoping: ResolveRules walks the
// entries in declaration order and folds each matching rule's severity and
// options together. A later option tuple replaces the inherited payload; a
// later severity-only declaration preserves options from an earlier matching
// entry and cannot borrow them from an entry that did not match the file.
// https://eslint.org/docs/latest/use/configure/rules#using-configuration-files
//
// A config file is a single `ITtscLintConfig` object. Its `extends` field
// names another config file to fold in first. A file may contribute a
// global-ignore entry and a scoped rule entry, or no entry when it has neither.
// Extends-target entries precede the extending file's entries so local rules
// win on collision; format settings join the same scoped rule entry.
// Duplicate aliases within one rules object are rejected before entries are stored.
// Parsed stores share an option-regex cache through a pointer, so read-only
// value copies preserve reuse without copying synchronization state.
//
// @evidence contracts/common.md#principled-implementation Ordered entries preserve extends precedence and matching-file ownership of severities and options; global-ignore entries distinguish whole-file exclusion from local selection.
// @evidence contracts/common.md#clear-and-simple-design Parsed entries are the policy source of truth, while paths and fingerprints separately carry watch and resident-cache provenance.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Compatibility option lookup derives from entries rather than a second flattened state; the parser rejects duplicate canonical identities instead of choosing map-order precedence.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain matching, inheritance, ignores and alias limits; public methods document copy ownership and metadata-only semantics.
// @evidenceExclude contracts/portability.md#os-neutral-implementation ConfigStore is a declaration of data shape and performs no filesystem, path or process operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms ConfigStore is a declaration of data shape and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ConfigStore is a declaration of data shape and coordinates no computation that could be shared.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources ConfigStore is a declaration of data shape; the code that holds its values owns their lifetime.
type ConfigStore struct {
  patterns         *userPatternCache
  folded           *boundedMap[configFoldKey, foldedRuleConfig]
  cache            residentRuleConfigState
  directories      []string
  directoryEntries map[string][]string
  entries          []ConfigEntry
  paths            []string
  resolutionRoot   string
  pluginNamespaces map[string]struct{}
  pluginRules      map[string]struct{}
}

type configFoldKey struct {
  mask  uint64
  extra string
}

type foldedRuleConfig struct {
  resolved   ResolvedRuleConfig
  hasEnabled bool
}

const configFoldCacheLimit = 1024

type sharedRuleResolver interface {
  resolveRulesShared(fileName string, memo *cycleMemo) (ResolvedRuleConfig, bool)
}

func resolveRulesSharedOf(resolver RuleResolver, fileName string, memo *cycleMemo) (ResolvedRuleConfig, bool) {
  if shared, ok := resolver.(sharedRuleResolver); ok {
    return shared.resolveRulesShared(fileName, memo)
  }
  resolved := resolver.ResolveRules(fileName)
  return resolved, !resolved.Ignored && hasEnabledFileRules(resolved.Rules)
}

// ConfigPaths returns the config, extends and evaluated public dependency files
// that produced this store. Private resident-cache fingerprints remain separate.
// The paths are retained as exact dependencies even when no rule declares
// additional project inputs.
// The returned slice is a copy, so callers can change its membership.
//
// @evidence contracts/common.md#principled-implementation Copying the stored path slice preserves config provenance while preventing callers from changing store membership.
// @evidence contracts/common.md#clear-and-simple-design Watch-input exposure is separate from entry resolution and private executable-cache fingerprints.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Paths come from actual config evaluation and inheritance, not a fixture-specific watch list.
// @evidence contracts/common.md#meaningful-documentation Native prose explains retained provenance and defensive slice ownership with separated tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation ConfigPaths returns config path strings the store already holds; it opens no file and compares no path.
// @evidence contracts/performance.md#efficient-algorithms One slice copy, O(paths).
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ConfigPaths keeps no cache and shares no computation.
// @evidence contracts/performance.md#bound-retention-and-release-resources The store retains its path list for its own lifetime and ConfigPaths returns a copy, so a caller cannot mutate or extend the retained slice.
func (s *ConfigStore) ConfigPaths() []string {
  if s == nil {
    return nil
  }
  return append([]string(nil), s.paths...)
}

// ConfigDirectories returns resolution-topology directories whose immediate
// entries can change which executable-config module Node selects. Consumers
// watch these as cold configuration inputs rather than ordinary rule data.
// The returned slice is a copy; a nil store has no directory inputs.
//
// @evidence contracts/common.md#principled-implementation Exposing copied topology directories permits consumers to observe resolution changes without mutating store state.
// @evidence contracts/common.md#clear-and-simple-design Module-selection inputs have a distinct accessor because they are not source files or rule data.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Directories are tracked resolver inputs rather than assumed fixed Node search locations.
// @evidence contracts/common.md#meaningful-documentation Native prose explains topology relevance, nil behavior and copy ownership before tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation ConfigDirectories returns directory strings the store already holds; it opens no file and compares no path.
// @evidence contracts/performance.md#efficient-algorithms One slice copy, O(directories).
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ConfigDirectories keeps no cache and shares no computation.
// @evidence contracts/performance.md#bound-retention-and-release-resources The store retains its directory list for its own lifetime and ConfigDirectories returns a copy, so a caller cannot mutate or extend the retained slice.
func (s *ConfigStore) ConfigDirectories() []string {
  if s == nil {
    return nil
  }
  return append([]string(nil), s.directories...)
}

// ConfigDirectoryEntries returns, for each directory of ConfigDirectories that
// counts only through some names, those names. Creating any other entry there
// selects no other module or config file. A directory it omits counts whole.
// The returned map and its slices are copies.
//
// @evidence contracts/common.md#principled-implementation The names are the ones the resolver or the config discovery probes, united over every evaluation that read the directory.
// @evidence contracts/common.md#clear-and-simple-design The map narrows ConfigDirectories instead of replacing it, so a consumer that ignores it observes the whole directory.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A directory one evaluation needed whole is never narrowed by another.
// @evidence contracts/common.md#meaningful-documentation The prose states what an omitted directory means and who owns the result.
// @evidenceExclude contracts/portability.md#os-neutral-implementation ConfigDirectoryEntries returns names the store already holds; it opens no file and compares no path.
// @evidence contracts/performance.md#efficient-algorithms One copy, O(names).
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ConfigDirectoryEntries keeps no cache and shares no computation.
// @evidence contracts/performance.md#bound-retention-and-release-resources The store retains its names for its own lifetime and the copy belongs to the caller.
func (s *ConfigStore) ConfigDirectoryEntries() map[string][]string {
  if s == nil {
    return nil
  }
  copied := make(map[string][]string, len(s.directoryEntries))
  for directory, names := range s.directoryEntries {
    copied[directory] = append([]string(nil), names...)
  }
  return copied
}

// residentRuleConfigState returns the private cache proof for the configuration
// that produced this store. Executable configs retain their complete dependency
// fingerprints, including package implementation files that must invalidate a
// resident answer without becoming public project-watch inputs. JSON configs
// retain the actual raw-byte fingerprint captured by their decoding read; no
// later hash substitutes for the consumed input.
func (s *ConfigStore) residentRuleConfigState() residentRuleConfigState {
  return s.cache
}

func (s *ConfigStore) declaredPluginMetadata() (map[string]struct{}, map[string]struct{}) {
  return s.pluginNamespaces, s.pluginRules
}

func declaredPluginMetadataOf(resolver RuleResolver) (map[string]struct{}, map[string]struct{}) {
  if source, ok := resolver.(interface {
    declaredPluginMetadata() (map[string]struct{}, map[string]struct{})
  }); ok {
    return source.declaredPluginMetadata()
  }
  return nil, nil
}

// RuleOptions implements the file-agnostic RuleResolver compatibility method.
// Engine execution does not use this representative value: ResolveRules
// carries the matching file's options. Callers that only understand the older
// interface observe the final declared tuple, preserving the former flat
// resolver behavior without storing a second source of truth.
// The returned bytes are copied and remain independent of the stored payload.
//
// @evidence contracts/common.md#principled-implementation Declaration-order traversal selects the final explicit tuple for metadata compatibility without claiming that it applies to a particular file.
// @evidence contracts/common.md#clear-and-simple-design The representative payload is derived from entries instead of maintained in a duplicate flattened option map.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The fallback exists for supported file-agnostic consumers and cannot override ResolveRules execution scope.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes metadata compatibility from file execution and documents copied ownership with separated tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation RuleOptions selects option bytes by rule name and touches no filesystem path or process.
// @evidence contracts/performance.md#efficient-algorithms Normalize the input name, then scan entries for its last nonempty payload and copy the winner; work includes name normalization and hashing plus O(entries + winning payload bytes), with output storage proportional to the copied payload.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work RuleOptions keeps no cache; every call reads the store's entries.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The winning message is copied so the caller cannot mutate store memory; no handle or task is acquired.
func (s *ConfigStore) RuleOptions(name string) json.RawMessage {
  if s == nil {
    return nil
  }
  canonical := normalizeBuiltinRuleName(name)
  var selected json.RawMessage
  for _, entry := range s.entries {
    if raw := entry.Options[canonical]; len(raw) > 0 {
      selected = raw
    }
  }
  return append(json.RawMessage(nil), selected...)
}

// flattenOptions returns the final declared payload for each rule without
// claiming that it applies to any particular file. Metadata-only consumers
// use this to enumerate option-bearing rules; execution always uses
// ResolveRules instead.
func (s *ConfigStore) flattenOptions() RuleOptionsMap {
  options := RuleOptionsMap{}
  for _, entry := range s.entries {
    for name, raw := range entry.Options {
      options[normalizeBuiltinRuleName(name)] = append(json.RawMessage(nil), raw...)
    }
  }
  return options
}

// RuleOptionsVariants exposes each non-ignore entry's declared payload,
// including nil for a severity-only declaration. Engine construction can check
// all files/extends variants through the rule's supported validation capability
// rather than selecting only the last parsed tuple.
// Returned payloads are independent byte copies; nil marks a severity-only declaration.
//
// @evidence contracts/common.md#principled-implementation Every non-ignore entry declaring the canonical name contributes its own payload, including nil, so eager validation does not skip scoped variants.
// @evidence contracts/common.md#clear-and-simple-design The optional capability projects existing entries and reuses the rule decoder rather than introducing another configuration model.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Variant enumeration uses declared settings, not which examples happened to execute a rule.
// @evidence contracts/common.md#meaningful-documentation Native prose states full declaration population, severity-only nil and independent byte ownership before tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation RuleOptionsVariants selects option bytes by rule name and touches no filesystem path or process.
// @evidence contracts/performance.md#efficient-algorithms One pass over e entries probes the canonical name and copies b bytes across v declared variants, O(e) map probes plus name hashing and b copy work, with O(v+b) result storage. The declaration list is the source of truth, so eager discovery must inspect entries even when their file selectors differ.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This projection owns no shared producer or invalidation identity. Engine construction separately deduplicates identical payload bytes before invoking supported validation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned slice and nonempty payload copies belong to the caller; nil payloads carry no bytes. This call retains no historical result, handle or task in the store.
func (s *ConfigStore) RuleOptionsVariants(name string) []json.RawMessage {
  if s == nil {
    return nil
  }
  canonical := normalizeBuiltinRuleName(name)
  variants := make([]json.RawMessage, 0)
  for _, entry := range s.entries {
    if entry.IgnoreOnly {
      continue
    }
    if _, declared := entry.Rules[canonical]; !declared {
      continue
    }
    variants = append(variants, append(json.RawMessage(nil), entry.Options[canonical]...))
  }
  return variants
}

// ConfigEntry is one parsed selection or global-ignore entry from a config file.
// BaseDir anchors glob resolution; Files and Ignores are the pattern lists.
// IgnoreOnly represents a global-ignore entry derived from an ignores list
// without a nonempty files restriction. These entries are evaluated first in
// ResolveRules and short-circuit the walk when matched.
//
// @evidence contracts/common.md#principled-implementation One entry binds relative patterns and paired rule maps to the config file that owns them, while selector presence remains distinct from an empty pattern list.
// @evidence contracts/common.md#clear-and-simple-design Entry-local scope and global-ignore state are explicit fields, avoiding parallel flattened policy.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Presence bits model actual config syntax instead of guessing scope from a nonempty collection.
// @evidence contracts/common.md#meaningful-documentation Native prose and spaced field comments explain pattern anchoring, presence and ignore meaning without property tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation ConfigEntry is a declaration of data shape and performs no filesystem, path or process operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms ConfigEntry is a declaration of data shape and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ConfigEntry is a declaration of data shape and coordinates no computation that could be shared.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources ConfigEntry is a declaration of data shape; the code that holds its values owns their lifetime.
type ConfigEntry struct {
  // BaseDir anchors this config file's relative selectors.
  BaseDir string

  // Files lists positive patterns; an empty list imposes no file restriction.
  Files []string

  // HasFilesSelector preserves explicit selector syntax for project-rule validation.
  HasFilesSelector bool

  // Ignores subtracts files from this entry, or globally when IgnoreOnly is true.
  Ignores []string

  // Rules contains this entry's declarations, including explicit off states.
  Rules RuleConfig

  // Options contains this entry's option tuples, folded with its matching severities.
  Options RuleOptionsMap

  // IgnoreOnly makes a matching ignore skip the file before ordinary entries fold.
  IgnoreOnly bool
}

// ResolveRules implements RuleResolver. Ignore-only entries are checked first;
// if one matches, the file is marked Ignored and linting is skipped entirely.
// Otherwise the entries are walked in declaration order and the last matching
// entry wins (later entries shadow earlier ones for the same rule name).
// A later severity-only declaration retains the most recent options from a matching entry.
//
// @evidence contracts/common.md#principled-implementation Global ignores precede ordered entry matching; paired maps are folded only from matching entries, retaining inherited tuples when a later matching declaration has no options.
// @evidence contracts/common.md#clear-and-simple-design A global-ignore phase precedes the ordered file-scope fold; ConfigEntry owns pattern predicates and the result distinguishes ignored from out-of-scope.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No options are borrowed from nonmatching entries and no consumer name bypasses selection.
// @evidence contracts/common.md#meaningful-documentation Native prose documents global-ignore ordering, precedence and severity-only inheritance before a separate tag paragraph.
// @evidence contracts/portability.md#os-neutral-implementation Selector helpers use native filepath identities and symlink/junction ancestor resolution, then slash-normalized glob spelling. Stored-case fallback requires the actual path to exist and a unique on-disk case-fold match; it does not infer case policy from the OS name. Relative paths escaping the resolved base are rejected; resolution failures preserve lexical spelling, and a file no relative path reaches, such as one on another Windows drive, is outside the base.
// @evidence contracts/performance.md#efficient-algorithms Up to two passes inspect e entries with per-call deduplication of native ancestor resolution for the target file and entry base directories, then fold or look up the pure result for the matched entry set and return a fresh caller-owned copy (O(u) rules plus final payload bytes). Global ignores return early.
// @evidence contracts/performance.md#reuse-equivalent-work File/glob matching and native path resolution remain uncached across calls because native topology can change between invocations. Only the pure fold of immutable store entries for a matched entry index set is shared via a store-owned bounded fold cache before copying for external callers, while internal Engine execution reads the immutable folded maps directly.
// @evidence contracts/performance.md#bound-retention-and-release-resources The returned maps are new and owned by the caller and option bytes are copied. The store's pure fold cache is bounded to 1024 matched-entry combinations and released when the store is collected; no handle or task is acquired.
func (s *ConfigStore) ResolveRules(fileName string) ResolvedRuleConfig {
  shared, _ := s.resolveRulesShared(fileName, nil)
  if shared.Ignored {
    return ResolvedRuleConfig{Rules: RuleConfig{}, OptionsResolved: true, Ignored: true, canonicalKeys: true}
  }
  return cloneResolvedRuleConfig(shared)
}

// resolveRulesShared resolves rules for fileName and returns an immutable
// shared ResolvedRuleConfig (along with whether any non-off rule applies) so
// Engine avoids allocating duplicate severity/option maps and copying identical
// JSON slices across files matching the same entry subset. File/glob matching
// is always evaluated freshly; memo optionally deduplicates native baseDir
// realpath resolution within one read-only lint cycle only.
func (s *ConfigStore) resolveRulesShared(fileName string, memo *cycleMemo) (ResolvedRuleConfig, bool) {
  if s == nil {
    return ResolvedRuleConfig{Rules: RuleConfig{}, OptionsResolved: true, canonicalKeys: true}, false
  }
  matchCtx := configMatchContext{
    fileName: fileName,
    memo:     memo,
  }
  for _, entry := range s.entries {
    if entry.IgnoreOnly && entry.matchesIgnoresWith(fileName, &matchCtx) {
      return ResolvedRuleConfig{Rules: RuleConfig{}, OptionsResolved: true, Ignored: true, canonicalKeys: true}, false
    }
  }
  var matchedBuf [16]int
  matched := matchedBuf[:0]
  hasEntries := false
  for index, entry := range s.entries {
    if entry.IgnoreOnly {
      continue
    }
    hasEntries = true
    if !entry.matchesFileWith(fileName, &matchCtx) {
      continue
    }
    matched = append(matched, index)
  }
  folded := s.foldMatchedEntries(matched, hasEntries)
  return folded.resolved, folded.hasEnabled
}

// globallyIgnored reports whether an ignore-only entry of the config matches
// fileName. A resolver without entries answers with its complete resolution.
func globallyIgnored(resolver RuleResolver, fileName string, memo *cycleMemo) bool {
  if bound, ok := resolver.(boundProjectRuleResolver); ok {
    resolver = bound.RuleResolver
  }
  store, ok := resolver.(*ConfigStore)
  if !ok {
    return resolver.ResolveRules(fileName).Ignored
  }
  matchCtx := configMatchContext{fileName: fileName, memo: memo}
  for _, entry := range store.entries {
    if entry.IgnoreOnly && entry.matchesIgnoresWith(fileName, &matchCtx) {
      return true
    }
  }
  return false
}

func (s *ConfigStore) foldMatchedEntries(matched []int, hasEntries bool) foldedRuleConfig {
  if len(matched) == 0 {
    return foldedRuleConfig{
      resolved: ResolvedRuleConfig{
        Rules:           RuleConfig{},
        Options:         RuleOptionsMap{},
        OptionsResolved: true,
        OutOfScope:      hasEntries,
        canonicalKeys:   true,
      },
      hasEnabled: false,
    }
  }
  compute := func() foldedRuleConfig {
    out := make(RuleConfig)
    options := make(RuleOptionsMap)
    for _, index := range matched {
      entry := s.entries[index]
      for name, sev := range entry.Rules {
        canonical := normalizeBuiltinRuleName(name)
        out[canonical] = sev
        if raw := entry.Options[canonical]; len(raw) > 0 {
          options[canonical] = append(json.RawMessage(nil), raw...)
        }
      }
    }
    return foldedRuleConfig{
      resolved: ResolvedRuleConfig{
        Rules:           out,
        Options:         options,
        OptionsResolved: true,
        OutOfScope:      false,
        canonicalKeys:   true,
      },
      hasEnabled: hasEnabledFileRules(out),
    }
  }
  if s.folded == nil {
    return compute()
  }
  key := makeConfigFoldKey(matched)
  return s.folded.getOrCompute(key, compute)
}

func makeConfigFoldKey(matched []int) configFoldKey {
  var key configFoldKey
  var extra []byte
  for _, index := range matched {
    if index >= 0 && index < 64 {
      key.mask |= uint64(1) << uint(index)
      continue
    }
    extra = strconv.AppendInt(extra, int64(index), 10)
    extra = append(extra, ',')
  }
  if len(extra) > 0 {
    key.extra = string(extra)
  }
  return key
}

func cloneResolvedRuleConfig(src ResolvedRuleConfig) ResolvedRuleConfig {
  out := make(RuleConfig, len(src.Rules))
  for name, sev := range src.Rules {
    out[name] = sev
  }
  options := make(RuleOptionsMap, len(src.Options))
  for name, raw := range src.Options {
    options[name] = append(json.RawMessage(nil), raw...)
  }
  return ResolvedRuleConfig{
    Rules:           out,
    Options:         options,
    OptionsResolved: src.OptionsResolved,
    Ignored:         src.Ignored,
    OutOfScope:      src.OutOfScope,
    canonicalKeys:   src.canonicalKeys,
  }
}

// ActiveRuleNames implements RuleResolver. Returns the sorted union of all rule
// names that are not SeverityOff across every non-ignore-only config entry,
// regardless of which files they apply to. The engine uses this to build the
// per-rule dispatch table before file iteration begins.
//
// @evidence contracts/common.md#principled-implementation Unioning non-off declarations from every ordinary entry retains potentially active rules regardless of current file scope, then sorts their canonical identities.
// @evidence contracts/common.md#clear-and-simple-design Dispatch metadata is derived from entries without executing file matching or caching a duplicate activity list.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Activity follows supported config declarations instead of sampled source diagnostics.
// @evidence contracts/common.md#meaningful-documentation Native prose explains ignore-only exclusion, potential activity and the pre-file dispatch consumer before tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation ActiveRuleNames collects rule names and touches no filesystem path or process.
// @evidence contracts/performance.md#efficient-algorithms Scanning e entries and q ordinary rule declarations builds u distinct active names, then sorts them: O(e+q+u log u) entry/name operations plus normalization, hashing and comparison bytes. The temporary union and returned slice hold O(u) entries; no file selectors or option payloads are evaluated.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This metadata projection owns no shared producer or cross-call invalidation identity; engine construction separately uses its result to build dispatch once.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The temporary union is local and the caller owns the returned name slice. No historical metadata, handle or task is retained by this call.
func (s *ConfigStore) ActiveRuleNames() []string {
  if s == nil {
    return nil
  }
  active := RuleConfig{}
  for _, entry := range s.entries {
    if entry.IgnoreOnly {
      continue
    }
    for name, sev := range entry.Rules {
      if sev != SeverityOff {
        active[normalizeBuiltinRuleName(name)] = sev
      }
    }
  }
  return sortedRuleNames(active, func(Severity) bool { return true })
}

// EnabledRuleConfig implements RuleResolver. Returns the project-wide severity
// map for non-off rules. Where multiple entries configure the same rule,
// SeverityError is sticky — it cannot be downgraded by a later warning entry.
//
// @evidence contracts/common.md#principled-implementation Aggregating non-off entries with sticky error severity conservatively represents potential project reporting without replacing file-specific resolution.
// @evidence contracts/common.md#clear-and-simple-design The metadata projection is computed from the same entries rather than stored as independent execution policy.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Error precedence is the documented aggregate policy, not a special case for a diagnostic fixture.
// @evidence contracts/common.md#meaningful-documentation Native prose states global aggregation and sticky error semantics with a separate acknowledgment paragraph.
// @evidenceExclude contracts/portability.md#os-neutral-implementation EnabledRuleConfig merges rule severities and touches no filesystem path or process.
// @evidence contracts/performance.md#efficient-algorithms Scanning e entries and q ordinary rule declarations writes u distinct non-off canonical names, O(e+q) entry/name operations plus normalization/hashing bytes and O(u) returned entries. No file selectors or payload bytes are evaluated.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This metadata projection owns no shared producer or cross-call invalidation identity; engine construction separately retains the aggregate reporting state it needs.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the new severity map, including the empty nil-store result. This call retains no historical metadata, handle or task.
func (s *ConfigStore) EnabledRuleConfig() RuleConfig {
  out := RuleConfig{}
  if s == nil {
    return out
  }
  for _, entry := range s.entries {
    if entry.IgnoreOnly {
      continue
    }
    for name, sev := range entry.Rules {
      if sev == SeverityOff {
        continue
      }
      canonical := normalizeBuiltinRuleName(name)
      if out[canonical] != SeverityError {
        out[canonical] = sev
      }
    }
  }
  return out
}

// ResolveProjectRules folds the extends-expanded entries base-first. Only
// global entries participate. A project-only rule mentioned under files is an
// invalid configuration, including off declarations and option tuples. A
// built-in companion sharing a file-rule name ignores that scoped declaration
// so the file rule can retain its existing per-file configuration.
//
// @evidence contracts/common.md#principled-implementation Base-first global folding preserves declaration presence and inherited options; file-only project declarations are rejected unless a registered file companion owns that scoped mention.
// @evidence contracts/common.md#clear-and-simple-design Requested identities form a lookup set and project validation stays with the store that knows entry scope.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The companion exception checks actual LookupRule registration rather than a hand-maintained consumer whitelist.
// @evidence contracts/common.md#meaningful-documentation Native prose states project-scope rejection and the registered-companion distinction before separated tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation ResolveProjectRules resolves rule names and option bytes and touches no filesystem path or process.
// @evidence contracts/performance.md#efficient-algorithms A wanted-name index is built for p requests, e entries are visited and q configured rules in participating entries are scanned once. This costs O(p+e+q) entry/name operations plus normalization/hashing bytes and the total option bytes copied by matching inherited updates; lookup/result maps reserve O(p) entries and results retain the final resolved payloads.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This method owns one fold of the current store. The native loadRules boundary binds its project resolution into boundProjectRuleResolver so engine construction can reuse the settings instead of folding the store again.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned map is new and owned by the caller and option bytes are copied; no handle or task is acquired.
func (s *ConfigStore) ResolveProjectRules(names []string) (map[string]ProjectRuleSetting, error) {
  out := make(map[string]ProjectRuleSetting, len(names))
  wanted := make(map[string]string, len(names))
  for _, name := range names {
    canonical := normalizeBuiltinRuleName(name)
    wanted[canonical] = name
    out[name] = ProjectRuleSetting{}
  }
  if s == nil {
    return out, nil
  }
  for _, entry := range s.entries {
    if entry.IgnoreOnly {
      continue
    }
    for _, configuredName := range slices.Sorted(maps.Keys(entry.Rules)) {
      severity := entry.Rules[configuredName]
      name, projectRule := wanted[normalizeBuiltinRuleName(configuredName)]
      if !projectRule {
        continue
      }
      if entry.HasFilesSelector {
        // A built-in project companion shares its public name with a file
        // rule. Keep the file-scoped declaration for that file rule, but do
        // not turn it into project-wide state: only a global declaration can
        // activate the companion and its consumers.
        if LookupRule(name) != nil {
          continue
        }
        return nil, fmt.Errorf(
          "@ttsc/lint: project rule %q cannot be configured in an entry with files",
          name,
        )
      }
      setting := out[name]
      setting.Declared = true
      setting.Severity = severity
      if raw := entry.Options[normalizeBuiltinRuleName(configuredName)]; len(raw) > 0 {
        setting.Options = append(json.RawMessage(nil), raw...)
      }
      out[name] = setting
    }
  }
  return out, nil
}

// Flatten returns a new severity map for all non-ignore-only entries,
// including SeverityOff rules. Used by LoadRuleConfig (callers that expect a
// plain RuleConfig). Later entries shadow earlier ones for the same rule name.
//
// @evidence contracts/common.md#principled-implementation Declaration-order folding retains explicit off states and intentionally discards file scope to represent the documented unconstrained union.
// @evidence contracts/common.md#clear-and-simple-design A derived map adapts legacy severity consumers without becoming another source of execution truth.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Flattening is an explicit metadata API and is not substituted for scoped engine execution.
// @evidence contracts/common.md#meaningful-documentation Native prose explains the loss of scope, inclusion of off and precedence before a separate tag paragraph.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Flatten merges rule severities and touches no filesystem path or process.
// @evidence contracts/performance.md#efficient-algorithms One fold visits e entries and q rules in participating entries, with O(e+q) entry/map operations plus rule-name trimming, normalization and hashing bytes. A full fold is needed for the unconstrained union and later-entry precedence. The returned map holds u distinct canonical names and severities in O(u) map entries; normalized names can share their source string backing storage.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Flatten owns one severity projection of the store, not a cross-request computation coordinator. Its fresh writable result gives each caller independent map membership; callers establish equivalence and ownership before reusing a projection.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned map is new and owned by the caller; no handle or task is acquired.
func (s *ConfigStore) Flatten() RuleConfig {
  out := RuleConfig{}
  if s == nil {
    return out
  }
  for _, entry := range s.entries {
    if entry.IgnoreOnly {
      continue
    }
    for name, sev := range entry.Rules {
      out[normalizeBuiltinRuleName(name)] = sev
    }
  }
  return out
}

func (e ConfigEntry) matchesFileWith(fileName string, matchCtx *configMatchContext) bool {
  if len(e.Files) > 0 && !matchAnyPatternWith(e.BaseDir, e.Files, fileName, matchCtx) {
    return false
  }
  if e.matchesIgnoresWith(fileName, matchCtx) {
    return false
  }
  return true
}

func (e ConfigEntry) matchesIgnoresWith(fileName string, matchCtx *configMatchContext) bool {
  return len(e.Ignores) > 0 && matchAnyPatternWith(e.BaseDir, e.Ignores, fileName, matchCtx)
}
