package ast

import "testing"

// TestFlowReduceLabelPreservesInputs verifies the reduction uses its own
// antecedents while keeping the target label intact (samchon/ttsc#3378).
//
//  1. Give a label an original list and supply a distinct temporary list.
//  2. Read the reduction data and the original target after construction.
//
// @evidence contracts/testing.md#behavioral-verification Reads the compiler node built by the public bridge.
// @evidence contracts/testing.md#independent-expectations The input pointers establish the identities of the target and each list.
// @evidence contracts/testing.md#distinguishing-cases Distinct lists expose accidental target mutation and reuse of the wrong antecedents.
// @evidence contracts/testing.md#execution-ownership This Go unit creates and inspects an in-memory flow graph.
func TestFlowReduceLabelPreservesInputs(t *testing.T) {
  original := &FlowList{Flow: &FlowNode{}}
  target := &FlowLabel{Antecedents: original}
  temporary := &FlowList{Flow: &FlowNode{}}
  data := NewFlowReduceLabelData(target, temporary).AsFlowReduceLabelData()
  if data.Target != target || data.Antecedents != temporary || target.Antecedents != original {
    t.Fatal("flow reduction lost the target or confused its two lists")
  }
}
