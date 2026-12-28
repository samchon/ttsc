package linthost

// NewEngine binds one flat rule map, which the product reads through a resolver.
func NewEngine(config RuleConfig) *Engine {
  return NewEngineWithResolver(config)
}
