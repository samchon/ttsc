package evidence

import (
  "sort"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

func collectTypeScriptDeclarations(
  file *shimast.SourceFile,
  address string,
  location string,
  inventory *artifactInventory,
  supportedHosts map[*shimast.Node]symbolSet,
) {
  type docHost struct {
    node            *shimast.Node
    hosts           symbolSet
    hostIDs         map[string]bool
    semanticHostIDs map[string]bool
  }
  content := file.Text()
  var docs map[sourceSpan]docHost
  var attached attachedCommentEnds
  var keys []sourceSpan
  // TypeScript's parser produces JSDoc nodes only for comments opening with
  // `/**`. A file without `/**` cannot carry any attached JSDoc block, so
  // skipping the full-AST walk preserves exact parity for unreadable `//` / `/*`
  // comments and unit digests without per-node traversal or map allocations.
  if strings.Contains(content, "/**") {
    semanticHostsByNode := map[*shimast.Node]map[string]bool{}
    for unitID, nodes := range inventory.UnitNodes {
      for _, node := range nodes {
        if semanticHostsByNode[node] == nil {
          semanticHostsByNode[node] = map[string]bool{}
        }
        semanticHostsByNode[node][unitID] = true
      }
    }
    docs = map[sourceSpan]docHost{}
    walkTypeScriptNode(file.AsNode(), func(node *shimast.Node) {
      for _, doc := range node.JSDoc(file) {
        key := sourceSpan{pos: doc.Pos(), end: doc.End()}
        candidate := docHost{
          node:            doc,
          hosts:           supportedHosts[node],
          semanticHostIDs: semanticHostsByNode[node],
        }
        if len(candidate.hosts) != 0 {
          candidate.hostIDs = map[string]bool{
            address + ":" + decimal(node.Pos()) + ":" + decimal(node.End()): true,
          }
        }
        // A statement and the arrow function that opens it report the same block.
        // Neither hosts a citation, so the first of them can stand for both.
        if _, exists := docs[key]; !exists {
          docs[key] = candidate
        }
      }
    })
    attached = make(attachedCommentEnds, len(docs))
    keys = make([]sourceSpan, 0, len(docs))
    for key, entry := range docs {
      keys = append(keys, key)
      if start, taken := attached[entry.node.End()]; !taken || entry.node.Pos() < start {
        attached[entry.node.End()] = entry.node.Pos()
      }
    }
    sort.Slice(keys, func(left int, right int) bool {
      if keys[left].pos != keys[right].pos {
        return keys[left].pos < keys[right].pos
      }
      return keys[left].end < keys[right].end
    })
  }
  reportUnreadableTypeScriptTags(file, location, attached, inventory)
  var lines lineIndex
  if len(keys) != 0 || len(inventory.Units) != 0 {
    lines = newLineIndex(content)
  }
  sequence := 0
  for _, key := range keys {
    entry := docs[key]
    comment, start := documentationBlock(content, entry.node)
    if !mayContainEvidenceTag(comment) {
      continue
    }
    baseLine := lines.lineAt(start)
    hostIDs := make([]string, 0, len(entry.hostIDs))
    for hostID := range entry.hostIDs {
      hostIDs = append(hostIDs, hostID)
    }
    sort.Strings(hostIDs)
    hostID := strings.Join(hostIDs, "|")
    semanticHostIDs := make([]string, 0, len(entry.semanticHostIDs))
    for semanticHostID := range entry.semanticHostIDs {
      semanticHostIDs = append(semanticHostIDs, semanticHostID)
    }
    sort.Strings(semanticHostIDs)
    carrier := tagCarrier{
      Type:             artifactTypeScript,
      Address:          address,
      Path:             location,
      Line:             baseLine,
      HostID:           hostID,
      SemanticHostIDs:  semanticHostIDs,
      Hosts:            entry.hosts,
      ExclusionCarrier: len(entry.hosts) != 0,
    }
    for _, parsed := range parseDeclarations(comment) {
      sequence++
      inventory.Declarations = append(inventory.Declarations, carrier.declaration(parsed, sequence))
    }
    // Reviews are read from the same block by a separate pass into a separate
    // slice. Sharing the declaration loop would put a review one field away
    // from every acknowledgement map in evaluation.
    for _, parsed := range parseReviews(comment) {
      inventory.Reviews = append(inventory.Reviews, carrier.review(parsed))
    }
  }
  for _, unit := range inventory.Units {
    // TypeScript AST positions are byte offsets; translate them only after
    // the complete source text is available.
    unit.Line = lines.lineAt(unit.Line)
    // The digest is deferred to the same pass for the same reason: the nodes
    // are recorded while walking, and their text needs the source file that
    // only the caller holds.
    unit.Digest = typeScriptUnitDigest(file, inventory.UnitContent[unit.ID], keys)
  }
}

func walkTypeScriptNode(node *shimast.Node, visit func(*shimast.Node)) {
  var walk func(*shimast.Node) bool
  walk = func(current *shimast.Node) bool {
    if current != nil {
      visit(current)
      current.ForEachChild(walk)
    }
    return false
  }
  walk(node)
}
