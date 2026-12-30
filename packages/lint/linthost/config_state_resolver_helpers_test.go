//go:build !js || !wasm

package linthost

// configStateResolver supplies authored dependency records of a config.
type configStateResolver struct {
  RuleResolver
  dependencies []configDependencyFingerprint
}

func (r configStateResolver) residentRuleConfigState() residentRuleConfigState {
  return residentRuleConfigState{dependencies: r.dependencies}
}
