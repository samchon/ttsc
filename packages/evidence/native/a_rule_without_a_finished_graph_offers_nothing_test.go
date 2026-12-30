package evidence

import (
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies the graph rule offers no hint, node or pending input before a Check
 * has finished.
 *
 * An editor and the graph command ask with whatever state the host kept. A
 * Check that failed leaves none.
 *
 * 1. Ask without a state, and with the state of another rule.
 * 2. Ask with a cycle that never started.
 * 3. Require three empty answers each time.
 *
 * @evidence contracts/testing.md#behavioral-verification The rule answers Hints, GraphNodes and PendingGraphInputs for contexts that hold each state.
 * @evidence contracts/testing.md#independent-expectations Without a finished graph there is no unit that a hint or a node could name.
 * @evidence contracts/testing.md#distinguishing-cases No state, a state of a foreign type and a nil cycle reach the rule in three ways. TestGraphNodesPublishWhatACitationCanName owns a finished graph.
 * @evidence contracts/testing.md#execution-ownership TestARuleWithoutAFinishedGraphOffersNothing is a Go unit entry that reads no file.
 */
func TestARuleWithoutAFinishedGraphOffersNothing(t *testing.T) {
  for name, state := range map[string]any{
    "no state":      nil,
    "a foreign one": "state",
    "a nil cycle":   (*graphCycleState)(nil),
  } {
    if hints := (graphRule{}).Hints(&rule.HintContext{State: state}); len(hints) != 0 {
      t.Errorf("%s: hints %v", name, hints)
    }
    if nodes := (graphRule{}).GraphNodes(&rule.GraphContext{State: state}); len(nodes) != 0 {
      t.Errorf("%s: nodes %v", name, nodes)
    }
    if inputs := (graphRule{}).PendingGraphInputs(&rule.GraphContext{State: state}); len(inputs) != 0 {
      t.Errorf("%s: inputs %v", name, inputs)
    }
  }
}
