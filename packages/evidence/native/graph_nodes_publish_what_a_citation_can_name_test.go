package evidence

import (
  "github.com/samchon/ttsc/packages/lint/rule"
  "slices"
  "strings"
  "testing"
)

// Verifies that the artifacts this
// rule already materialized reach a consumer as facts, and that nothing it
// decided goes with them.
//
// The graph reports; the linter judges. What crosses this boundary is what an
// artifact IS — its address, what kind of thing it is, its readable name, where
// it lives, and what contains it. What must never cross is what this rule
// concluded about it: coverage, exclusions, cardinality, a diagnostic. A
// consumer holding any of those would hold a second answer to a question this
// rule already answers as a compile error, and only one of the two would be
// maintained.
//
// A withdrawn unit is absent for the same reason it is never selected: the
// rule's own answer is that it is not part of the surface, so publishing it
// would contradict the rule that published it.
//
//  1. Materialize a graph over a document with a selected file and headings.
//  2. Take the published nodes.
//  3. Assert the document and its headings arrive with their kinds, readable
//     names, and containment.
//  4. Ask for the node kind of every symbol of every artifact.
//
// @evidence contracts/testing.md#behavioral-verification runGraphNodes runs the graph rule over docs/pricing.md (an H1 and an H2 with anchor sale-price) and a cited TypeScript interface, requires a silent graph, and then requires GraphNodes to publish docs/pricing.md as a Markdown document of that file, and docs/pricing.md#sale-price as a Markdown section whose readable name contains `Sale Price`, whose file is docs/pricing.md, whose line is 3 and whose parent is the H1. A new heading text at the same anchor keeps the addresses and changes the name.
// @evidence contracts/testing.md#independent-expectations The graph reports; the linter judges. What crosses this boundary is what an artifact IS — its address, what kind of thing it is, its readable name, where it lives, and what contains it. What must never cross is what this rule concluded about it: coverage, exclusions, cardinality, a diagnostic. A consumer holding any of those would hold a second answer to a question this rule already answers as a compile error, and only one of the two would be maintained. Literal document and heading addresses, heading text, kinds, and allowed parents independently constrain the published nodes. The negative guard checks verdict words in addresses; it does not prove the absence of every possible verdict encoding.
// @evidence contracts/testing.md#distinguishing-cases The document node and the heading node are asserted separately (kind, file or readable name, line, containment), and the final loop checks that no published address spells a verdict word (covered, uncovered, excluded, missing); withdrawn units are owned by TestGraphNodesOmitAWithdrawnUnit.
// @evidence contracts/testing.md#execution-ownership TestGraphNodesPublishWhatACitationCanName is the selectable Go test entry; its local loops and closures remain owned by this entry. It calls runGraphNodes within the native Go test process. Authored fixture files are rule inputs, not a consumer build or product host.
func TestGraphNodesPublishWhatACitationCanName(t *testing.T) {
  files := map[string]string{
    "docs/pricing.md": "# Pricing\n\n## Sale Price {#sale-price}\n",
    "src/sale.ts": `/**
 * @evidence docs/pricing.md Implements the pricing document.
 */
export interface ISale {
  price: number;
}
`,
  }
  const config = `{"claims":[{
  "type":"typescript",
  "files":["src/**"],
  "reference":{"type":"markdown","files":["docs/**"],"symbol":["file","h1","h2"]}
}]}`
  nodes, messages := runGraphNodes(t, files, config)
  assertNoProblems(t, messages)

  byAddress := map[string]rule.GraphNode{}
  for _, node := range nodes {
    byAddress[node.Address] = node
  }

  document, published := byAddress["docs/pricing.md"]
  if !published {
    t.Fatalf("the document was not published; got %v", sortedAddresses(nodes))
  }
  if document.Kind != rule.GraphNodeMarkdownDocument {
    t.Fatalf("the document is published as %q", document.Kind)
  }
  if document.File != "docs/pricing.md" {
    t.Fatalf("the document is published from %q", document.File)
  }

  section, published := byAddress["docs/pricing.md#sale-price"]
  if !published {
    t.Fatalf("the heading was not published; got %v", sortedAddresses(nodes))
  }
  if section.Kind != rule.GraphNodeMarkdownSection {
    t.Fatalf("the heading is published as %q", section.Kind)
  }
  if !strings.Contains(section.Readable, "Sale Price") {
    t.Fatalf(
      "the heading arrived as %q, without the text an index exists to carry",
      section.Readable,
    )
  }
  if section.File != "docs/pricing.md" || section.Line != 3 {
    t.Fatalf("the heading arrived at %s:%d, want docs/pricing.md:3", section.File, section.Line)
  }
  if section.Parent != "docs/pricing.md#pricing" {
    t.Fatalf("the heading is contained by %q, not by its H1", section.Parent)
  }

  // A heading that changes its text keeps the address and gives a new name.
  files["docs/pricing.md"] = "# Pricing\n\n## Offered Price {#sale-price}\n"
  renamed, messages := runGraphNodes(t, files, config)
  assertNoProblems(t, messages)
  if !slices.Equal(sortedAddresses(renamed), sortedAddresses(nodes)) {
    t.Fatalf("a renamed heading changed the addresses: %v", sortedAddresses(renamed))
  }
  for _, node := range renamed {
    if node.Address == section.Address && (!strings.Contains(node.Readable, "Offered Price") || strings.Contains(node.Readable, "Sale Price")) {
      t.Fatalf("the renamed heading arrived as %q", node.Readable)
    }
  }

  // Every symbol of every kind has its own node kind, and no other has one.
  for _, c := range []struct {
    artifact artifactKind
    symbol   string
    want     rule.GraphNodeKind
  }{
    {artifactMarkdown, "file", "markdown_document"},
    {artifactMarkdown, "h4", "markdown_section"},
    {artifactPrisma, "model", "prisma_model"},
    {artifactPrisma, "column", "prisma_column"},
    {artifactPrisma, "relation", "prisma_relation"},
    {artifactPrisma, "enum", ""},
    {artifactSwagger, "operation", "swagger_operation"},
    {artifactSwagger, "schema", ""},
    {artifactTypeScript, "type", ""},
  } {
    kind, published := graphNodeKindOf(&evidenceUnit{Type: c.artifact, Symbol: c.symbol})
    if kind != c.want || published != (c.want != "") {
      t.Errorf("%s %s is published as %q, %t", c.artifact, c.symbol, kind, published)
    }
  }

  // Nothing this rule decided travels. The published shape has no field for a
  // verdict, so the check is that no node carries one in the fields it does
  // have — an address or a readable name spelling out coverage would be the
  // same leak by another route.
  for _, node := range nodes {
    for _, judgement := range []string{"covered", "uncovered", "excluded", "missing"} {
      if strings.Contains(strings.ToLower(node.Address), judgement) {
        t.Fatalf("node %q carries a verdict in its address", node.Address)
      }
    }
  }
}
