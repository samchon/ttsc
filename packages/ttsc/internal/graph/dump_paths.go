package graph

import (
  "fmt"
  "path/filepath"
  "runtime"
  "strings"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// dumpPathMapper owns the dump path vocabulary for one dump. Every
// identity-bearing path passes through this one cache, so the producer can
// reject both an unportable filesystem root and a non-injective projection
// before any JSON is written.
type dumpPathMapper struct {
  rawProject    string
  project       string
  caseSensitive bool
  canonicalize  func(string) string

  rawToWire      map[string]string
  physicalToWire map[string]string
  wireToPhysical map[string]string
  mappingErr     error
}

func newDumpPathMapper(project string, caseSensitive ...bool) *dumpPathMapper {
  sensitive := true
  if len(caseSensitive) != 0 {
    sensitive = caseSensitive[0]
  }
  raw := shimtspath.NormalizePath(shimtspath.NormalizeSlashes(project))
  normalized := canonicalDumpPath(raw)
  mapper := &dumpPathMapper{
    rawProject:     raw,
    project:        normalized,
    caseSensitive:  sensitive,
    canonicalize:   canonicalDumpPath,
    rawToWire:      map[string]string{},
    physicalToWire: map[string]string{},
    wireToPhysical: map[string]string{},
  }
  if normalized == "" || shimtspath.GetRootLength(normalized) == 0 {
    mapper.mappingErr = fmt.Errorf("ttscgraph: project root %q is not absolute", project)
  } else if len(caseSensitive) > 1 {
    mapper.mappingErr = fmt.Errorf("ttscgraph: path projection accepts at most one case policy")
  }
  return mapper
}

// WirePaths maps the compiler paths of one projection into the portable
// vocabulary of dumps and graph shards. A resident producer names one file in
// its provenance, its shards and its node ids, and each resolves the links of
// that file, so one projection shares one value and resolves it once
// (samchon/ttsc#2668). The answers hold for that projection: a later one starts
// anew, since links can move.
//
// @evidence contracts/common.md#principled-implementation All coordinates of a projection pass one mapper, so its alias resolution, cross-root and collision checks span them.
// @evidence contracts/common.md#clear-and-simple-design The value wraps the dump's own mapper and adds no path rule.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No answer outlives the projection it was made for, so a moved link is never masked by an older answer.
// @evidence contracts/common.md#meaningful-documentation Native prose states why the value is shared and how long its answers hold.
// @evidence contracts/portability.md#os-neutral-implementation The mapper resolves native aliases and compares names under the producing Program's case policy.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type holds state; its operations own the mapping work.
// @evidence contracts/performance.md#reuse-equivalent-work Each native spelling is resolved once per projection, whoever asks for it.
// @evidence contracts/performance.md#bound-retention-and-release-resources The maps grow with the distinct paths of one projection and are released with it; no native handle is held.
type WirePaths struct {
  mapper *dumpPathMapper
}

// NewWirePaths starts the path vocabulary of one projection of project.
// The optional policy is the producing Program's UseCaseSensitiveFileNames;
// without a producer, paths retain exact spelling rather than guessing from
// drive, UNC or POSIX syntax. Supply at most one policy value. A project root
// that is not absolute is an error of the value.
//
// @evidence contracts/common.md#principled-implementation The root and the case policy are fixed before any path is mapped.
// @evidence contracts/common.md#clear-and-simple-design The constructor delegates to the dump's mapper.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An invalid root stays an error of the value instead of a guessed base.
// @evidence contracts/common.md#meaningful-documentation Native prose states the policy's source and where an invalid root is reported.
// @evidence contracts/portability.md#os-neutral-implementation The root's native aliases are resolved, and no case policy is guessed from its spelling.
// @evidence contracts/performance.md#efficient-algorithms One resolution of the root, with its ancestors when it does not exist.
// @evidence contracts/performance.md#reuse-equivalent-work The resolved root serves every path of the projection.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the returned value; nothing else is retained.
func NewWirePaths(project string, caseSensitive ...bool) *WirePaths {
  return &WirePaths{mapper: newDumpPathMapper(project, caseSensitive...)}
}

// Project returns the best-effort canonical base used for every relative wire
// path emitted by this package. Err tells whether it is one.
//
// @evidence contracts/common.md#principled-implementation The shared mapper checks absolute root syntax and policy arity before publishing a best-effort base; missing or unresolved native paths can retain lexical spelling, without physical identity authentication.
// @evidence contracts/common.md#clear-and-simple-design A narrow adapter reads the base the constructor resolved.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Invalid roots remain errors rather than receiving a fixture-specific fallback base.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies the canonical base shared by relative wire paths, with documentation-skill tag spacing.
// @evidence contracts/portability.md#os-neutral-implementation Host-compatible paths are resolved through symlinks and Windows junctions, with ancestor fallback. Supplied compiler case policy controls comparison, not authentication of physical spelling or per-directory filesystem behavior.
// @evidenceExclude contracts/performance.md#efficient-algorithms The base is a field; the constructor resolved it.
// @evidence contracts/performance.md#reuse-equivalent-work Every reader receives the one resolution of the constructor.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It acquires nothing and returns a string.
func (p *WirePaths) Project() string {
  return p.mapper.project
}

// Err returns the first error of this projection: a root that is not absolute,
// a path without a portable coordinate, or two files with one. A projection
// with one invalid path has no valid rest, so its owner asks once, before it
// publishes anything.
//
// @evidence contracts/common.md#principled-implementation The mapper keeps its first error, so one question covers every path mapped before it.
// @evidence contracts/common.md#clear-and-simple-design One question after the projection replaces an error result of every operation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No invalid path is replaced by a guess that would pass this check.
// @evidence contracts/common.md#meaningful-documentation Native prose lists the errors and says when to ask.
// @evidenceExclude contracts/portability.md#os-neutral-implementation It reads a field; the mapping operations own the path rules.
// @evidenceExclude contracts/performance.md#efficient-algorithms It reads a field.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work It computes nothing.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It acquires nothing.
func (p *WirePaths) Err() error {
  return p.mapper.err()
}

// File maps one compiler path into the portable dump vocabulary used by dumps
// and resident graph shards. Err reports a path that has no such coordinate.
//
// @evidence contracts/common.md#principled-implementation One source/config coordinate uses the complete dump's alias resolution and cross-root checks.
// @evidence contracts/common.md#clear-and-simple-design The mapper owns all identity policy; this adapter returns one coordinate.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Paths on another native root fail rather than collapsing to a misleading package tail or guessed relative identity.
// @evidence contracts/common.md#meaningful-documentation Native prose names the operation that reports an invalid path.
// @evidence contracts/portability.md#os-neutral-implementation Host-compatible paths attempt native alias resolution, falling back to existing ancestors or lexical spelling. Supplied compiler case policy, or exact spelling without it, is not a per-directory case or snapshot proof.
// @evidence contracts/performance.md#efficient-algorithms Selected-path normalization, native ancestor resolution, relative projection and string-key hashing/comparison contribute. Depth and symlink/native work are not bounded by two string lengths alone.
// @evidence contracts/performance.md#reuse-equivalent-work Within this projection, mapper keys reuse successful normalized/policy-folded raw projections and physical claims. Separate aliases can require new native resolution.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value owns the maps this fills; the returned string transfers to the caller.
func (p *WirePaths) File(file string) string {
  return p.mapper.mapPath(file)
}

// NodeID maps the filesystem-bearing portions of one internal node ID into the
// same portable vocabulary as NewDumpFacts. Resident stores use it when the
// wire identity of an endpoint must be reconciled with the immutable graph.Node
// cache, whose keys retain compiler-physical paths. Err reports an id without
// the grammar of one.
//
// @evidence contracts/common.md#principled-implementation The parser maps the declaration path and module-name path component, preserving other decoded symbol names and kind strings. It checks grammar separators, not vocabulary or producer authenticity.
// @evidence contracts/common.md#clear-and-simple-design One operation composes the node grammar with the shared path boundary.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Missing separators or empty name/kind suffixes are errors of the projection, while arbitrary nonempty kind strings are not validated here. No fixture-specific endpoint is substituted.
// @evidence contracts/common.md#meaningful-documentation Native prose explains native-cache versus wire-store identity reconciliation, with documentation-skill spacing.
// @evidence contracts/portability.md#os-neutral-implementation The shared best-effort mapper retains native ancestor/lexical fallback limits and supplied case policy; protocol parsing does not authenticate filesystem aliases or freeze a snapshot.
// @evidence contracts/performance.md#efficient-algorithms ID decoding/re-encoding and map string keys add byte costs to path normalization and native ancestor-resolution attempts. Work is independent of graph population, not native depth or symlink traversal.
// @evidence contracts/performance.md#reuse-equivalent-work Ids of one file, and every other coordinate of the projection naming it, share one resolution.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value owns the maps this fills; the returned string transfers to the caller.
func (p *WirePaths) NodeID(id string) string {
  parts, ok := parseNodeID(id)
  if !ok {
    p.mapper.fail(fmt.Errorf("ttscgraph: invalid internal graph node id %q", id))
    return ""
  }
  name := parts.name
  if parts.kind == NodeModule {
    name = p.mapper.mapPath(name)
  }
  return nodeID(p.mapper.mapPath(parts.path), name, parts.kind)
}

// mapPath returns one portable, slash-normalized coordinate:
//
//   - project files stay project-relative;
//   - same-root siblings use `../` segments, preserving workspace structure;
//   - package paths keep their full resolution context instead of collapsing
//     to the last node_modules tail;
//   - compiler virtual paths keep their bundled identity;
//   - a byte of a file name that is no UTF-8 becomes the text `\xE9`, because
//     JSON would replace it. No normalized path has a backslash of its own, so
//     two files never share that spelling.
//
// A source on another drive or UNC share has no portable coordinate relative
// to the project. It records a precise error; NewDump returns that error before
// a caller can serialize the partial projection.
func (m *dumpPathMapper) mapPath(file string) string {
  if file == "" {
    return ""
  }
  normalized := shimtspath.NormalizePath(shimtspath.NormalizeSlashes(file))
  if strings.HasPrefix(normalized, "bundled:///") {
    return m.claim(normalized, wireText(normalized))
  }
  if m.project == "" || shimtspath.GetRootLength(m.project) == 0 {
    return normalized
  }

  rawPhysical := normalized
  if shimtspath.GetRootLength(rawPhysical) == 0 {
    // m.rawProject is rooted whenever m.project is: canonicalDumpPath keeps an unrooted spelling unrooted, and mapPath returned above for an unrooted m.project.
    rawPhysical = shimtspath.GetNormalizedAbsolutePath(rawPhysical, shimtspath.RootedDirectoryPathFromAbsolute(m.rawProject))
  }
  rawKey := m.pathKey(rawPhysical)
  if wire, ok := m.rawToWire[rawKey]; ok {
    return wire
  }
  physical := m.canonicalize(rawPhysical)
  if !dumpPathRootsEqual(m.project, physical, m.caseSensitive) {
    m.fail(fmt.Errorf(
      "ttscgraph: source path %q cannot be represented relative to project %q because they are on different filesystem roots",
      rawPhysical,
      m.project,
    ))
    return rawPhysical
  }
  caseSensitivity := shimtspath.CaseInsensitive
  if m.caseSensitive {
    caseSensitivity = shimtspath.CaseSensitive
  }
  wire := shimtspath.RelativePathFromDirectoryWith(caseSensitivity, m.project, physical)
  if shimtspath.GetRootLength(wire) != 0 {
    m.fail(fmt.Errorf(
      "ttscgraph: source path %q cannot be represented relative to project %q because they are on different filesystem roots",
      rawPhysical,
      m.project,
    ))
    return rawPhysical
  }
  wire = m.claim(physical, wireText(wire))
  m.rawToWire[rawKey] = wire
  return wire
}

// wireText returns a path as valid text that no other path becomes.
func wireText(path string) string {
  return rewriteText(path, func(run string) string { return run }, quoteInvalidByte)
}

func (m *dumpPathMapper) pathKey(path string) string {
  if !m.caseSensitive {
    return strings.ToLower(path)
  }
  return path
}

// claim records both directions of the projection. The reverse map is the
// injectivity gate: two distinct compiler sources may never acquire one wire
// identity, even if a future coordinate rule is added incorrectly.
func (m *dumpPathMapper) claim(physical, wire string) string {
  key := physical
  if !m.caseSensitive && !strings.HasPrefix(physical, "bundled:///") {
    key = strings.ToLower(key)
  }
  if previous, ok := m.physicalToWire[key]; ok {
    if previous != wire {
      m.fail(fmt.Errorf(
        "ttscgraph: source path %q mapped inconsistently to %q and %q",
        physical,
        previous,
        wire,
      ))
    }
    return previous
  }
  if previous, ok := m.wireToPhysical[wire]; ok && previous != key {
    m.fail(fmt.Errorf(
      "ttscgraph: source paths %q and %q collide at wire identity %q",
      previous,
      physical,
      wire,
    ))
    return wire
  }
  m.physicalToWire[key] = wire
  m.wireToPhysical[wire] = key
  return wire
}

func (m *dumpPathMapper) fail(err error) {
  if m.mappingErr == nil {
    m.mappingErr = err
  }
}

func (m *dumpPathMapper) err() error { return m.mappingErr }

// canonicalDumpPath collapses filesystem aliases for an existing path before
// it enters the wire-coordinate mapper. TypeScript reports physical source
// names, while a caller may select the same project through a symlink, a Windows
// junction (samchon/ttsc#2719) or a Windows 8.3 spelling; comparing those raw strings would leak a producer-local
// absolute path into an otherwise portable snapshot.
//
// Synthetic paths in mapper unit tests and missing paths retain their lexical
// spelling. Real graph inputs exist by construction, so the best-effort branch
// covers their physical identity without weakening the mapper's explicit
// cross-root and collision checks.
func canonicalDumpPath(location string) string {
  normalized := shimtspath.NormalizePath(shimtspath.NormalizeSlashes(location))
  if normalized == "" || shimtspath.GetRootLength(normalized) == 0 {
    return normalized
  }
  if !dumpPathUsesHostFilesystem(normalized) {
    return normalized
  }
  candidate := filepath.Clean(filepath.FromSlash(normalized))
  suffix := []string{}
  for {
    if existing := configevaluations.PhysicalPath(candidate); existing != nil {
      physical := *existing
      for index := len(suffix) - 1; index >= 0; index-- {
        physical = filepath.Join(physical, suffix[index])
      }
      return shimtspath.NormalizePath(shimtspath.NormalizeSlashes(physical))
    }
    parent := filepath.Dir(candidate)
    if parent == candidate {
      break
    }
    suffix = append(suffix, filepath.Base(candidate))
    candidate = parent
  }
  return normalized
}

func dumpPathUsesHostFilesystem(path string) bool {
  if runtime.GOOS == "windows" {
    return strings.HasPrefix(path, "//") || (len(path) >= 2 && path[1] == ':')
  }
  return strings.HasPrefix(path, "/") && !strings.HasPrefix(path, "//")
}

// dumpPathRootsEqual compares filesystem roots before asking tspath for a
// relative coordinate. tspath models a UNC root as `//server/`, which is useful
// for URL-like path operations but too broad for a filesystem identity: on
// Windows, `//server/share-a` and `//server/share-b` are different volumes and
// no `../share-b` coordinate can cross between them. Include the share component
// for that one grammar and keep tspath's roots for drive and POSIX paths.
func dumpPathRootsEqual(left, right string, caseSensitive bool) bool {
  leftRoot := dumpFilesystemRoot(left)
  rightRoot := dumpFilesystemRoot(right)
  if caseSensitive {
    return leftRoot == rightRoot
  }
  return strings.EqualFold(leftRoot, rightRoot)
}

func dumpFilesystemRoot(path string) string {
  normalized := shimtspath.NormalizeSlashes(path)
  rootLength := shimtspath.GetRootLength(normalized)
  if rootLength == 0 {
    return ""
  }
  root := normalized[:rootLength]
  if !strings.HasPrefix(root, "//") {
    return root
  }
  remainder := normalized[rootLength:]
  if slash := strings.IndexByte(remainder, '/'); slash >= 0 {
    return root + remainder[:slash]
  }
  return root + remainder
}
