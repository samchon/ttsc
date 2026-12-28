package linthost

// NewEngine binds one flat rule map, which the product reads through a resolver.
//
// @evidence contracts/testing.md#behavioral-verification The units run the engine that the commands build. The helper adds no behavior of its own.
// @evidenceExclude contracts/testing.md#independent-expectations NewEngine expects nothing. Each unit that calls it authors its findings.
// @evidenceExclude contracts/testing.md#distinguishing-cases NewEngine has no cases. The units that call it choose the rules and sources.
// @evidence contracts/testing.md#execution-ownership An in-process constructor. It reads no file and starts no process.
func NewEngine(config RuleConfig) *Engine {
  return NewEngineWithResolver(config)
}
