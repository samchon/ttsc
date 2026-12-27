package graph

import (
  "encoding/json"
  "os"
  "sort"
  "strings"
)

// Artifact is one thing a declaration's documentation can cite that is not a
// TypeScript declaration — a document section, a data model field, an API
// operation.
//
// It is the wire shape `@ttsc/lint`'s `graph-nodes` verb prints, restated here
// rather than imported: `packages/lint` is its own Go module and deliberately
// carries no requirement on this one, with its reason written in that manifest.
// What binds the two is the JSON contract, so the keys below are the contract
// and the Go field names are not — the same rule DumpNode already states.
//
// Nothing here is a judgement. The rule that materialized these decides what is
// covered, what is a legitimate exclusion, and what is missing, and it delivers
// those as compile errors. The graph reports; the linter judges.
//
// @evidence contracts/common.md#principled-implementation Opaque canonical addresses and aliases represent plugin-published noncompiler facts without pretending they follow declaration identity syntax.
// @evidence contracts/common.md#clear-and-simple-design The JSON record defines the separate producer boundary while keeping coverage judgments in the publishing linter.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Published kind discriminants are the wire vocabulary, not special cases for particular documents or expected evidence answers.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish artifact facts, JSON ownership and linter judgments; prose and tags follow the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation File carries a producer-supplied native location for later path mapping, while Address and Aliases remain opaque protocol identities on every OS.
// @evidenceExclude contracts/performance.md#efficient-algorithms This wire record selects no algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Snapshot owners decide whether published records remain reusable.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The record owns no independent process, cache or acquisition lifecycle.
type Artifact struct {
  Address  string   `json:"address"`
  Kind     string   `json:"kind"`
  Readable string   `json:"readable,omitempty"`
  Parent   string   `json:"parent,omitempty"`
  File     string   `json:"file,omitempty"`
  Line     int      `json:"line,omitempty"`
  Aliases  []string `json:"aliases,omitempty"`
}

// artifactNodeKinds maps a published artifact kind onto this graph's node kind.
//
// The vocabulary is closed on purpose. A kind the graph does not model is a node
// a consumer would rank, contain, and display as something it is not, so it is
// dropped rather than guessed at — and the capability claim is what tells a
// consumer the producer looked at all.
var artifactNodeKinds = map[string]NodeKind{
  "markdown_document": NodeMarkdownDocument,
  "markdown_section":  NodeMarkdownSection,
  "prisma_model":      NodePrismaModel,
  "prisma_column":     NodePrismaColumn,
  "prisma_relation":   NodePrismaRelation,
  "swagger_operation": NodeSwaggerOperation,
}

// IsArtifactKind reports whether a node kind names a published artifact rather
// than a TypeScript declaration.
//
// It is what keeps an artifact out of the places that assume a declaration: an
// id built from the `path#name:kind` grammar, and a tour seed. A document
// section is neither the shape of a declaration nor an answer to "what is this
// project and how does it run".
//
// The kinds are the values of artifactNodeKinds, written out because the
// question is asked for every node of a dump. The test beside this file fails
// when the two disagree.
//
// @evidence contracts/common.md#principled-implementation The cases are exactly the node kinds artifact ingestion assigns, which distinguishes opaque document addresses from compiler declaration IDs.
// @evidence contracts/common.md#clear-and-simple-design One switch answers every downstream boundary check, and a unit test holds it to the ingestion table.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The closed producer vocabulary excludes unknown kinds rather than fabricating declarations from address spelling.
// @evidence contracts/common.md#meaningful-documentation Native prose explains why artifacts cannot use declaration identity or tour seeding, and why the kinds are written out.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This pure kind predicate does not access paths, files or processes.
// @evidence contracts/performance.md#efficient-algorithms The switch compares constants without walking a map or allocating, for a predicate that runs per node.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The predicate coordinates no request or retained computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No resource or state is acquired.
func IsArtifactKind(kind NodeKind) bool {
  switch kind {
  case NodeMarkdownDocument,
    NodeMarkdownSection,
    NodePrismaModel,
    NodePrismaColumn,
    NodePrismaRelation,
    NodeSwaggerOperation:
    return true
  default:
    return false
  }
}

// LoadArtifacts reads a supplied artifact publication. The set is nil only for
// an omitted or whitespace-only path: nobody named a publisher. A named file
// that is missing or empty of artifacts is a set without artifacts.
//
// A missing file is not an error: the caller names a path a plugin may or may
// not have produced, and a project that publishes nothing is the common case. A
// file that exists and does not parse is an error, because that is a producer
// the caller was told to expect.
// Native reading is not an atomic snapshot or producer authentication. Decoding
// checks JSON/field types; accepted artifact kinds and addresses are separate
// ApplyArtifacts admission decisions.
//
// @evidence contracts/common.md#principled-implementation A nonblank path is read verbatim and decoded; an omitted or blank path means no publication and os.IsNotExist one without artifacts, while other acquisition and JSON decode errors propagate without certifying producer origin or artifact admission.
// @evidence contracts/common.md#clear-and-simple-design Native acquisition delegates decoding to ParseArtifacts so callers needing byte identity can use the same parser.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Only the supported absent-publication case is optional; decoding failures are not hidden to satisfy an expected empty graph.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish omitted path, missing file and malformed publication, following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation os.ReadFile and os.IsNotExist preserve native path and failure semantics without shell interpolation or OS-specific separators.
// @evidence contracts/performance.md#efficient-algorithms Path whitespace inspection precedes native whole-file acquisition and JSON decoding; work includes path bytes, native open/read effects, payload scanning and record/string/slice allocation rather than a single syscall or schema-bounded payload.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This independent acquisition does not own snapshot identity or repeated-consumer reuse; callers that hash bytes use ParseArtifacts directly.
// @evidence contracts/performance.md#bound-retention-and-release-resources Native ReadFile defers descriptor close under its own error semantics. File bytes and decoded records coexist without a payload cap; the bytes are temporary and returned records belong to the caller, with no retained watcher or cache.
func LoadArtifacts(path string) ([]Artifact, error) {
  if strings.TrimSpace(path) == "" {
    return nil, nil
  }
  data, err := os.ReadFile(path)
  if err != nil {
    if os.IsNotExist(err) {
      return []Artifact{}, nil
    }
    return nil, err
  }
  return ParseArtifacts(data)
}

// ParseArtifacts decodes a published set from the bytes it was read as. A set
// without artifacts is empty, not nil, because nil says that none was named.
//
// Split from LoadArtifacts for a caller that has to hash the same bytes it
// parses. Reading the file twice — once to state what it holds and once to
// decode it — lets an overwrite land between the two, leaving a session whose
// recorded identity describes a set it is not holding.
// The caller must keep these bytes stable while parsing and separately bind any
// hash to the same captured input. Standard JSON decoding accepts null and
// unknown fields and does not validate artifact kinds, address identity or origin.
//
// @evidence contracts/common.md#principled-implementation encoding/json decodes the supplied stable bytes; binding a captured hash to those same bytes and admitting artifact identity remain with the caller, not this parser.
// @evidence contracts/common.md#clear-and-simple-design A byte-only parser isolates protocol decoding from native acquisition.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Decode errors propagate without accepting fixture-specific malformed records or reparsing changed disk bytes.
// @evidence contracts/common.md#meaningful-documentation Native prose explains the same-byte identity requirement and why parsing is separate, with documentation-skill tag spacing.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Parsing a JSON byte slice owns no native filesystem or process boundary.
// @evidence contracts/performance.md#efficient-algorithms Decode work and allocated record space scale linearly with the JSON payload.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Reuse of parsed publication is the caller's snapshot decision, not this one-shot parser's responsibility.
// @evidence contracts/performance.md#bound-retention-and-release-resources Decoded strings, records and alias slices scale with supplied bytes without a parser-level payload cap; returned data belongs to the caller and this helper retains no independent buffer cache or native handle.
func ParseArtifacts(data []byte) ([]Artifact, error) {
  var artifacts []Artifact
  if err := json.Unmarshal(data, &artifacts); err != nil {
    return nil, err
  }
  if artifacts == nil {
    return []Artifact{}, nil
  }
  return artifacts, nil
}

// ApplyArtifacts adds the published artifacts to a built graph as nodes, records
// each one's parent, and resolves every documentation tag whose target names one
// into a doc-ref edge.
//
// The address is the node id verbatim. That is deliberate and has a real
// benefit: the token an author wrote in a tag is the handle an agent submits
// back. It also means these ids do not follow the `path#name:kind` grammar —
// `prisma:Sale.price` carries no path because a Prisma model name is unique
// across the schema folder, and `POST:/orders` has no file at all — which is why
// a consumer parsing an id has to gate on the kind first.
//
// An address that collides with an existing node loses: a checker-resolved
// declaration is a fact of this Program, and a published artifact is not.
// Equal published addresses retain caller order; the first accepted record
// wins. Aliases cannot replace canonical nodes, and parents resolve only among
// accepted artifacts, excluding self-parent links. This is not schema or cycle
// validation of the supplied publication.
//
// @evidence contracts/common.md#principled-implementation Only accepted canonical records publish aliases and parent facts; compiler identities and canonical addresses win collisions before documentation references resolve.
// @evidence contracts/common.md#clear-and-simple-design Ordered acceptance, alias registration, containment and citation projection keep each identity decision in a separate pass over the accepted publication.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown producer kinds and colliding records are rejected consistently instead of compensating through aliases or mutating compiler declarations.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state opaque IDs, collision precedence, containment ownership and edge deduplication, separated under the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Addresses remain opaque; supplied File strings pass unchanged to the dump's native path boundary without this function certifying their physical identity.
// @evidence contracts/performance.md#efficient-algorithms Stable sorting includes address-text comparisons and record swaps; subsequent scans include all aliases, existing edges and tags, with string hashing/comparison and leading-token scans. Population-only constant-time lookup or O(A log A) does not describe the full byte and stable-swap costs.
// @evidence contracts/performance.md#reuse-equivalent-work A shared canonical/alias map resolves every citation consistently and an edge-key set reuses existing relationship identity instead of appending equivalent edges.
// @evidence contracts/performance.md#bound-retention-and-release-resources Sorting, acceptance and lookup scratch scale with the supplied population and have no size cap; accepted artifact strings, nodes and new relationships remain in the caller-owned graph generation until the caller releases it and other aliases.
func ApplyArtifacts(g *Graph, artifacts []Artifact) {
  if g == nil || len(artifacts) == 0 {
    return
  }
  // Sort distinct addresses while retaining input order for duplicate addresses,
  // whose first accepted record supplies the node and publication metadata.
  sorted := make([]Artifact, len(artifacts))
  copy(sorted, artifacts)
  sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Address < sorted[j].Address })

  // Every address an artifact answers to, including its aliases, so a citation
  // written against either spelling resolves to the one node.
  byAddress := map[string]string{}
  accepted := make([]Artifact, 0, len(sorted))
  for _, artifact := range sorted {
    kind, known := artifactNodeKinds[artifact.Kind]
    if !known || artifact.Address == "" {
      continue
    }
    if _, exists := g.Nodes[artifact.Address]; exists {
      continue
    }
    node := &Node{
      ID:     artifact.Address,
      Name:   artifact.Address,
      Simple: artifact.Readable,
      Kind:   kind,
      File:   artifact.File,
    }
    if artifact.Line > 0 {
      node.ArtifactLine = artifact.Line
    }
    g.Nodes[artifact.Address] = node
    byAddress[artifact.Address] = artifact.Address
    accepted = append(accepted, artifact)
  }

  // Aliases are registered after every address, and only where nothing claims
  // the spelling. An alias is an additional name for one artifact, never a
  // rename of another: registering it in the same pass would let one artifact's alias
  // overwrite an earlier artifact's own address, and a citation of that address
  // would then resolve to the wrong node — a confident wrong answer, which is
  // worse than the token it replaced.
  for _, artifact := range accepted {
    for _, alias := range artifact.Aliases {
      if alias == "" || alias == artifact.Address {
        continue
      }
      if _, claimed := g.Nodes[alias]; claimed {
        continue
      }
      if _, claimed := byAddress[alias]; claimed {
        continue
      }
      byAddress[alias] = artifact.Address
    }
  }

  // Containment rides the node rather than an edge, because `contains` is
  // synthesized by the TypeScript memory layer for declarations and a second
  // producer of the same relation would put two answers in the graph. A parent
  // naming nothing published is cleared: the child is still a real artifact and
  // sits at the top of its chain, and fabricating the parent is what must not
  // happen.
  for _, artifact := range accepted {
    node, exists := g.Nodes[artifact.Address]
    if !exists || artifact.Parent == "" {
      continue
    }
    if parent, resolved := byAddress[artifact.Parent]; resolved && parent != artifact.Address {
      node.ArtifactParent = parent
    }
  }

  // A tag's target is its leading token, the same rule the reverse index uses.
  // A tag naming nothing published resolves to nothing and stays what it always
  // was: text on the node, for the linter to judge.
  //
  // The edges are appended with a dedup of their own rather than through
  // addEdge. This runs after the build, and the build releases the scratch it no
  // longer reads — `seen` among it — so the shared helper would write to a map
  // that is deliberately nil. Two declarations citing one address are two edges;
  // one declaration citing it twice, under two tag names, is one.
  seen := map[edgeKey]struct{}{}
  for _, edge := range g.Edges {
    seen[edgeKey{from: edge.From, to: edge.To, kind: wireEdgeKind(edge.Kind, edge.Origin)}] = struct{}{}
  }
  for _, tag := range g.DocTags {
    if tag == nil {
      continue
    }
    target := leadingToken(tag.Text)
    if target == "" {
      continue
    }
    address, resolved := byAddress[target]
    if !resolved {
      continue
    }
    key := edgeKey{from: tag.Target, to: address, kind: wireEdgeKind(EdgeDocRef, "")}
    if _, exists := seen[key]; exists {
      continue
    }
    seen[key] = struct{}{}
    g.Edges = append(g.Edges, &Edge{From: tag.Target, To: address, Kind: EdgeDocRef, Pos: -1, End: -1})
  }
}

// leadingToken is the first whitespace-delimited word of a tag's text, which is
// the address a citation names. Everything after it is prose the author wrote
// for a human.
func leadingToken(text string) string {
  trimmed := strings.TrimSpace(text)
  if trimmed == "" {
    return ""
  }
  if space := strings.IndexAny(trimmed, " \t"); space >= 0 {
    return trimmed[:space]
  }
  return trimmed
}
