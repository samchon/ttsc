package graph

import (
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// sourceFixture is the graph of a few sources the unit wrote.
type sourceFixture struct {
  prog  *driver.Program
  graph *Graph
}

// buildSources builds the graph of the sources, named by their path below src.
// The unit's own claims decide about diagnostics, so none is refused here.
func buildSources(t *testing.T, sources map[string]string) *sourceFixture {
  t.Helper()
  t.Setenv(driver.LinkedPluginsEnv, "")
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "lib": ["es2015"],
    "skipLibCheck": true,
    "target": "ES2022",
    "module": "esnext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "strict": true
  },
  "include": ["src"]
}
`)
  for name, text := range sources {
    writeFile(t, filepath.Join(root, "src", filepath.FromSlash(name)), text)
  }
  prog, _, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil {
    t.Fatal(err)
  }
  t.Cleanup(func() { _ = prog.Close() })
  return &sourceFixture{prog: prog, graph: Build(prog)}
}

// id is the id of a declaration in one of the sources.
func (f *sourceFixture) id(t *testing.T, file, name string, kind NodeKind) string {
  t.Helper()
  return nodeID(string(sourceFile(t, f.prog, file).FileName()), name, kind)
}

// name is the qualified name of a node, or the file name of a module.
func (f *sourceFixture) name(id string) string {
  node := f.graph.Nodes[id]
  if node == nil {
    return "?" + id
  }
  if node.Kind == NodeModule {
    return filepath.Base(node.Name)
  }
  return node.Name
}

// declarations lists the qualified names of the nodes that are no module, in
// order.
func (f *sourceFixture) declarations() []string {
  names := []string{}
  for id, node := range f.graph.Nodes {
    if node.Kind != NodeModule && !node.External {
      names = append(names, f.name(id))
    }
  }
  slices.Sort(names)
  return names
}

// edges lists the edges of the wire kinds as "from kind to", in order.
func (f *sourceFixture) edges(kinds ...string) []string {
  found := []string{}
  for _, edge := range f.graph.Edges {
    if kind := wireEdgeKind(edge.Kind, edge.Origin); slices.Contains(kinds, kind) {
      found = append(found, strings.Join([]string{f.name(edge.From), kind, f.name(edge.To)}, " "))
    }
  }
  slices.Sort(found)
  return found
}

// requireList fails when two lists differ.
func requireList(t *testing.T, what string, got, want []string) {
  t.Helper()
  if !slices.Equal(got, want) {
    t.Errorf("%s:\n got %q\nwant %q", what, got, want)
  }
}
