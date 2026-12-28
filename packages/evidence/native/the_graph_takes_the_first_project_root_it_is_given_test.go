package evidence

import (
  "encoding/json"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies the graph takes the first root of a project identity, and says so
 * when it is given none.
 *
 * Every glob resolves against this folder. A wrong one selects no file, which
 * reads as a project without evidence.
 *
 * 1. Give identities with fewer and fewer of the four folders.
 * 2. Require the refusal to name the first folder that is left.
 * 3. Give an identity without a folder and require its own message.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over an empty tree in memory, so it refuses the root it chose and names it.
 * @evidence contracts/testing.md#independent-expectations The physical root is the resolved one and comes first. The folder of the invocation is the last resort.
 * @evidence contracts/testing.md#distinguishing-cases The five identities differ by one folder each, and each names another folder or none.
 * @evidence contracts/testing.md#execution-ownership TestTheGraphTakesTheFirstProjectRootItIsGiven is a Go unit entry that reads no disk.
 */
func TestTheGraphTakesTheFirstProjectRootItIsGiven(t *testing.T) {
  folder := func(name string) string { return filepath.Dir(string(testSourcePath(name + "/file"))) }
  identity := rule.ProjectIdentity{
    PhysicalProjectRoot: folder("physical"),
    LogicalProjectRoot:  folder("logical"),
    ExplicitProjectRoot: folder("explicit"),
    InvocationCwd:       folder("invocation"),
  }
  for _, step := range []struct {
    want string
    drop func()
  }{
    {"project root '" + filepath.Clean(folder("physical")) + "' is not a readable directory", func() { identity.PhysicalProjectRoot = "" }},
    {"project root '" + filepath.Clean(folder("logical")) + "' is not a readable directory", func() { identity.LogicalProjectRoot = "" }},
    {"project root '" + filepath.Clean(folder("explicit")) + "' is not a readable directory", func() { identity.ExplicitProjectRoot = "" }},
    {"project root '" + filepath.Clean(folder("invocation")) + "' is not a readable directory", func() { identity.InvocationCwd = "" }},
    {"could not resolve the project root", func() {}},
  } {
    reporter := &capturedProjectReporter{}
    context := rule.NewProjectContext(identity, nil, nil, rule.SeverityError, json.RawMessage(
      `{"claims":[{"type":"markdown","files":["docs/*.md"],"symbol":"h2","reference":{"type":"markdown","files":["spec/*.md"],"symbol":"h2"}}]}`,
    ), reporter)
    context.Inputs = memoryInputs{}
    graphRule{}.Check(context)
    assertReported(t, reporter.messages, step.want)
    step.drop()
  }
}
