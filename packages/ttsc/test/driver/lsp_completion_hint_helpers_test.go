package driver_test

import (
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// completionHintPluginSource is an embedder-defined PluginSource that publishes
// one JSDoc completion hint through the optional public CompletionHintSource
// capability. It embeds NullPluginSource, so everything else stays silent.
type completionHintPluginSource struct {
  driver.PluginSource
}

func (*completionHintPluginSource) CompletionHints() []driver.LSPCompletionHint {
  return []driver.LSPCompletionHint{{
    Scope: "jsdoc",
    After: "@evidence ",
    Items: []driver.LSPCompletionItem{{
      Insert: "docs/spec.md",
      Label:  "spec",
      Detail: "Evidence specification",
    }},
  }}
}
