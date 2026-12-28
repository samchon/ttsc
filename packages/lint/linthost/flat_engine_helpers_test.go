package linthost

// NewEngine binds one flat rule map, which the product reads through a resolver.
func NewEngine(config RuleConfig) *Engine {
  return NewEngineWithResolver(config)
}

// EnabledRules returns the severity of each file rule the engine bound.
func (e *Engine) EnabledRules() map[string]Severity { return e.enabled }
