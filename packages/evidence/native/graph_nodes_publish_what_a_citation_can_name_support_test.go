package evidence

import (
  "encoding/json"
  "sort"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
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
  project := newMemoryProject("", files)
  reporter := project.check(config, rule.SeverityError)
  if reporter.failed || reporter.state == nil {
    return nil, reporter.messages
  }
  return &rule.GraphContext{
    Identity: project.identity(),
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
