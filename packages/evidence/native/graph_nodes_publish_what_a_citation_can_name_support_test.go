package evidence

import (
  "encoding/json"
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/lint/rule"
  "os"
  "path/filepath"
  "sort"
  "testing"
)

// runGraphContext materializes a graph and returns the context it publishes from, mirroring
// runGraphHints exactly — the two are projections of the same corpus and a
// difference in how they are driven would be a difference in what they prove.
func runGraphContext(
  t *testing.T,
  files map[string]string,
  config string,
) (*rule.GraphContext, []string) {
  t.Helper()
  root := t.TempDir()
  paths := make([]string, 0, len(files))
  for path := range files {
    paths = append(paths, path)
  }
  sort.Strings(paths)
  sources := []*shimast.SourceFile{}
  for _, relative := range paths {
    content := files[relative]
    absolute := filepath.Join(root, filepath.FromSlash(relative))
    if err := os.MkdirAll(filepath.Dir(absolute), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(absolute, []byte(content), 0o644); err != nil {
      t.Fatal(err)
    }
    if !isTypeScriptTestPath(relative) {
      continue
    }
    sources = append(sources, shimparser.ParseSourceFile(
      shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute(absolute)},
      content,
      shimcore.ScriptKindTS,
    ))
  }
  reporter := &capturedProjectReporter{}
  context := rule.NewProjectContext(
    rule.ProjectIdentity{PhysicalProjectRoot: root},
    sources,
    nil,
    rule.SeverityError,
    json.RawMessage(config),
    reporter,
  )
  graphRule{}.Check(context)
  if reporter.failed || reporter.state == nil {
    return nil, reporter.messages
  }
  return &rule.GraphContext{
    Identity: rule.ProjectIdentity{PhysicalProjectRoot: root},
    State:    reporter.state,
    Severity: rule.SeverityError,
    Options:  json.RawMessage(config),
  }, reporter.messages
}

// runGraphNodes returns the nodes a materialized graph publishes.
func runGraphNodes(t *testing.T, files map[string]string, config string) ([]rule.GraphNode, []string) {
  t.Helper()
  context, messages := runGraphContext(t, files, config)
  if context == nil {
    return nil, messages
  }
  return graphRule{}.GraphNodes(context), messages
}

func sortedAddresses(nodes []rule.GraphNode) []string {
  addresses := make([]string, 0, len(nodes))
  for _, node := range nodes {
    addresses = append(addresses, node.Address)
  }
  sort.Strings(addresses)
  return addresses
}
