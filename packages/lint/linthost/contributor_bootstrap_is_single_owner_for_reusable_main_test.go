package linthost

import (
  "fmt"
  "os"
  "strings"
  "sync"
  "sync/atomic"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

type bootstrapFileRuleCounts struct {
  name                  atomic.Int32
  visits                atomic.Int32
  isFormat              atomic.Int32
  visitsDeclarationFile atomic.Int32
  acceptsOptions        atomic.Int32
}

type bootstrapCountingFileRule struct {
  name   string
  counts bootstrapFileRuleCounts
}

func (r *bootstrapCountingFileRule) Name() string {
  r.counts.name.Add(1)
  return r.name
}
func (r *bootstrapCountingFileRule) Visits() []shimast.Kind {
  r.counts.visits.Add(1)
  return []shimast.Kind{shimast.KindSourceFile}
}
func (*bootstrapCountingFileRule) Check(*publicrule.Context, *shimast.Node) {}
func (r *bootstrapCountingFileRule) AcceptsTtscLintOptions() bool {
  r.counts.acceptsOptions.Add(1)
  return true
}

type bootstrapPanickingFileRule struct {
  method string
  counts bootstrapFileRuleCounts
}

func (r *bootstrapPanickingFileRule) Name() string {
  r.counts.name.Add(1)
  if r.method == "Name" {
    panic("bootstrap Name boom")
  }
  return "test/bootstrap-metadata-panic-" + strings.ToLower(r.method)
}
func (r *bootstrapPanickingFileRule) Visits() []shimast.Kind {
  r.counts.visits.Add(1)
  if r.method == "Visits" {
    panic("bootstrap Visits boom")
  }
  return []shimast.Kind{shimast.KindSourceFile}
}
func (*bootstrapPanickingFileRule) Check(*publicrule.Context, *shimast.Node) {}
func (r *bootstrapPanickingFileRule) IsFormat() bool {
  r.counts.isFormat.Add(1)
  if r.method == "IsFormat" {
    panic("bootstrap IsFormat boom")
  }
  return false
}
func (r *bootstrapPanickingFileRule) VisitsDeclarationFiles() bool {
  r.counts.visitsDeclarationFile.Add(1)
  if r.method == "VisitsDeclarationFiles" {
    panic("bootstrap VisitsDeclarationFiles boom")
  }
  return true
}
func (r *bootstrapPanickingFileRule) AcceptsTtscLintOptions() bool {
  r.counts.acceptsOptions.Add(1)
  if r.method == "AcceptsTtscLintOptions" {
    panic("bootstrap AcceptsTtscLintOptions boom")
  }
  return true
}

type bootstrapProjectRuleCounts struct {
  name           atomic.Int32
  acceptsOptions atomic.Int32
}

type bootstrapCountingProjectRule struct {
  name   string
  counts bootstrapProjectRuleCounts
}

func (r *bootstrapCountingProjectRule) Name() string {
  r.counts.name.Add(1)
  return r.name
}
func (*bootstrapCountingProjectRule) Check(*publicrule.ProjectContext) {}
func (r *bootstrapCountingProjectRule) AcceptsTtscLintOptions() bool {
  r.counts.acceptsOptions.Add(1)
  return true
}

type bootstrapPanickingProjectRule struct {
  method string
  counts bootstrapProjectRuleCounts
}

func (r *bootstrapPanickingProjectRule) Name() string {
  r.counts.name.Add(1)
  if r.method == "Name" {
    panic("bootstrap project Name boom")
  }
  return "test/bootstrap-project-metadata-panic-" + strings.ToLower(r.method)
}
func (*bootstrapPanickingProjectRule) Check(*publicrule.ProjectContext) {}
func (r *bootstrapPanickingProjectRule) AcceptsTtscLintOptions() bool {
  r.counts.acceptsOptions.Add(1)
  if r.method == "AcceptsTtscLintOptions" {
    panic("bootstrap project AcceptsTtscLintOptions boom")
  }
  return true
}

// bootstrapRules holds the contributors of one bootstrap: file/file,
// file/project and project/project collisions, entries without a name and one
// rule for each metadata method that can panic.
type bootstrapRules struct {
  files             []*bootstrapCountingFileRule
  panickingFiles    []*bootstrapPanickingFileRule
  projects          []*bootstrapCountingProjectRule
  panickingProjects []*bootstrapPanickingProjectRule
}

func newBootstrapRules() *bootstrapRules {
  return &bootstrapRules{
    files: []*bootstrapCountingFileRule{
      {name: "test/bootstrap-file-file"},
      {name: "test/bootstrap-file-file"},
      {name: "test/bootstrap-file-project"},
      {name: ""},
    },
    panickingFiles: []*bootstrapPanickingFileRule{
      {method: "Name"},
      {method: "Visits"},
      {method: "IsFormat"},
      {method: "VisitsDeclarationFiles"},
      {method: "AcceptsTtscLintOptions"},
    },
    projects: []*bootstrapCountingProjectRule{
      {name: "test/bootstrap-project-project"},
      {name: "test/bootstrap-project-project"},
      {name: "test/bootstrap-file-project"},
      {name: ""},
    },
    panickingProjects: []*bootstrapPanickingProjectRule{
      {method: "Name"},
      {method: "AcceptsTtscLintOptions"},
    },
  }
}

func (r *bootstrapRules) registeredFiles() []publicrule.Rule {
  rules := []publicrule.Rule{}
  for _, fileRule := range r.files {
    rules = append(rules, fileRule)
  }
  for _, fileRule := range r.panickingFiles {
    rules = append(rules, fileRule)
  }
  return rules
}

func (r *bootstrapRules) registeredProjects() []publicrule.ProjectRule {
  rules := []publicrule.ProjectRule{}
  for _, projectRule := range r.projects {
    rules = append(rules, projectRule)
  }
  for _, projectRule := range r.panickingProjects {
    rules = append(rules, projectRule)
  }
  return rules
}

// bootstrapWitness is a contributor of this process. It counts how often the
// process read what it says about itself.
var bootstrapWitness = &bootstrapCountingFileRule{name: "test/bootstrap-witness"}

func init() { publicrule.Register(bootstrapWitness) }

// TestMain verifies the behavioral witnesses of a whole run after it prepared
// the process that the package's tests share.
//
//  1. Install the contributors that the tests registered, before a test binds an
//     engine to them.
//  2. Close the channels of a launcher, so no test reads them by accident.
//  3. Run the tests. After a successful run without a filter, require every
//     recorded witness.
//
// @evidence contracts/testing.md#behavioral-verification The exit code of the binary is the one of the tests, and a missing witness of a successful whole run turns it into a failure that names the rule.
// @evidence contracts/testing.md#independent-expectations The witnesses that must exist follow from the registered public rules, not from the ones the run recorded.
// @evidence contracts/testing.md#distinguishing-cases A failed or filtered run asks for no witness, because it cannot have recorded all of them. TestContributorBootstrapIsSingleOwnerForReusableMain holds the cases of the bootstrap itself.
// @evidence contracts/testing.md#execution-ownership Go calls this function once before the first test of the binary. It starts no program, and the two environment variables belong to this process.
func TestMain(m *testing.M) {
  registerContributorsOnce()
  // No test inherits a launcher's channels, so only one that sets them runs
  // alone.
  for _, name := range []string{pluginConfigDirEnv, "TTSC_LINT_DISABLE_CONFIG_CACHE"} {
    if err := os.Unsetenv(name); err != nil {
      fmt.Fprintln(os.Stderr, err)
      os.Exit(1)
    }
  }
  code := m.Run()
  if code == 0 && shouldVerifyRecordedBehavioralWitnessCoverage() {
    if err := verifyRecordedBehavioralWitnessCoverage(); err != nil {
      fmt.Fprintln(os.Stderr, err)
      code = 1
    }
  }
  os.Exit(code)
}

func verifyBootstrapWarnings(stderr string) error {
  expectedWarnings := []string{
    "metadata panicked: bootstrap Name boom; dropping contributor entry",
    "metadata panicked: bootstrap Visits boom; dropping contributor entry",
    "metadata panicked: bootstrap IsFormat boom; dropping contributor entry",
    "metadata panicked: bootstrap VisitsDeclarationFiles boom; dropping contributor entry",
    "metadata panicked: bootstrap AcceptsTtscLintOptions boom; dropping contributor entry",
    "contributor rule with empty name ignored",
    "contributor project rule with empty name ignored",
    `contributor rule "test/bootstrap-file-file" collides with an existing rule; dropping contributor entry`,
    "metadata panicked: bootstrap project Name boom; dropping project contributor entry",
    "metadata panicked: bootstrap project AcceptsTtscLintOptions boom; dropping project contributor entry",
    `contributor project rule "test/bootstrap-file-project" collides with a file rule; dropping project contributor entry`,
    `contributor project rule "test/bootstrap-project-project" collides with an existing project rule; dropping contributor entry`,
  }
  lines := strings.Split(strings.TrimSpace(stderr), "\n")
  if len(lines) != len(expectedWarnings) {
    return fmt.Errorf("initial warning count = %d, want %d: %q", len(lines), len(expectedWarnings), stderr)
  }
  for _, warning := range expectedWarnings {
    if count := strings.Count(stderr, warning); count != 1 {
      return fmt.Errorf("warning %q appeared %d times in %q", warning, count, stderr)
    }
  }
  return nil
}

func (r *bootstrapRules) verifyMetadataCounts() error {
  for index, fileRule := range r.files {
    if names, visits, options := fileRule.counts.name.Load(), fileRule.counts.visits.Load(), fileRule.counts.acceptsOptions.Load(); names != 1 || visits != 1 || options != 1 {
      return fmt.Errorf("file contributor %d metadata calls: Name=%d Visits=%d AcceptsTtscLintOptions=%d, want 1 each", index, names, visits, options)
    }
  }
  expectedPanics := []struct {
    name                  int32
    visits                int32
    isFormat              int32
    visitsDeclarationFile int32
    acceptsOptions        int32
  }{
    {name: 1},
    {name: 1, visits: 1},
    {name: 1, visits: 1, isFormat: 1},
    {name: 1, visits: 1, isFormat: 1, visitsDeclarationFile: 1},
    {name: 1, visits: 1, isFormat: 1, visitsDeclarationFile: 1, acceptsOptions: 1},
  }
  for index, fileRule := range r.panickingFiles {
    expected := expectedPanics[index]
    actual := &fileRule.counts
    if actual.name.Load() != expected.name ||
      actual.visits.Load() != expected.visits ||
      actual.isFormat.Load() != expected.isFormat ||
      actual.visitsDeclarationFile.Load() != expected.visitsDeclarationFile ||
      actual.acceptsOptions.Load() != expected.acceptsOptions {
      return fmt.Errorf(
        "panicking file contributor %d metadata calls = (%d,%d,%d,%d,%d), want (%d,%d,%d,%d,%d)",
        index,
        actual.name.Load(),
        actual.visits.Load(),
        actual.isFormat.Load(),
        actual.visitsDeclarationFile.Load(),
        actual.acceptsOptions.Load(),
        expected.name,
        expected.visits,
        expected.isFormat,
        expected.visitsDeclarationFile,
        expected.acceptsOptions,
      )
    }
  }
  for index, projectRule := range r.projects {
    if names, options := projectRule.counts.name.Load(), projectRule.counts.acceptsOptions.Load(); names != 1 || options != 1 {
      return fmt.Errorf("project contributor %d metadata calls: Name=%d AcceptsTtscLintOptions=%d, want 1 each", index, names, options)
    }
  }
  expectedProjectPanics := []struct {
    name           int32
    acceptsOptions int32
  }{
    {name: 1},
    {name: 1, acceptsOptions: 1},
  }
  for index, projectRule := range r.panickingProjects {
    expected := expectedProjectPanics[index]
    if projectRule.counts.name.Load() != expected.name ||
      projectRule.counts.acceptsOptions.Load() != expected.acceptsOptions {
      return fmt.Errorf(
        "panicking project contributor %d metadata calls = (%d,%d), want (%d,%d)",
        index,
        projectRule.counts.name.Load(),
        projectRule.counts.acceptsOptions.Load(),
        expected.name,
        expected.acceptsOptions,
      )
    }
  }
  return nil
}

func (r *bootstrapRules) verifyCollisionSurvivors(registry *ruleRegistry) error {
  if registry.rules[""] != nil {
    return fmt.Errorf("a file contributor without a name was installed")
  }
  if _, exists := registry.projects[""]; exists {
    return fmt.Errorf("a project contributor without a name was installed")
  }

  fileFile, ok := registry.rules["test/bootstrap-file-file"].(contributorAdapter)
  if !ok || fileFile.inner != r.files[0] {
    return fmt.Errorf("file/file collision did not preserve the first contributor: %#v", registry.rules["test/bootstrap-file-file"])
  }

  fileProject, ok := registry.rules["test/bootstrap-file-project"].(contributorAdapter)
  if !ok || fileProject.inner != r.files[2] {
    return fmt.Errorf("file/project collision did not preserve the file contributor: %#v", registry.rules["test/bootstrap-file-project"])
  }
  if _, exists := registry.projects["test/bootstrap-file-project"]; exists {
    return fmt.Errorf("file/project collision also installed the project contributor")
  }

  projectProject, ok := registry.projects["test/bootstrap-project-project"]
  if !ok || projectProject.inner != r.projects[0] {
    return fmt.Errorf("project/project collision did not preserve the first contributor: %#v", projectProject)
  }
  return nil
}

// TestContributorBootstrapIsSingleOwnerForReusableMain verifies concurrent and
// repeated commands of one process read each contributor's declarations once.
//
// Every command asks for the bootstrap, and a host may run several at once. The
// optional TypeAwareRule and TaggedRule panic stages are not covered here.
//
//  1. Ask a fresh registry for the bootstrap from sixteen goroutines at once.
//     Require every collision and panic warning once, every metadata method
//     called by one owner, and the first of two equal names to stay.
//  2. Run two different commands of this process, which TestMain bootstrapped.
//     Require both to succeed without a warning, and no second reading of a
//     contributor of the process.
//
// @evidence contracts/testing.md#behavioral-verification Sixteen goroutines call the function that every command calls before it runs, on a registry without contributors; warnings, metadata counters and surviving identities show one owner. Two real commands then leave the counters of a contributor of the process at one.
// @evidence contracts/testing.md#independent-expectations The authored contributors define first-owner collisions and panic stages; literal warning counts and method counters follow those declarations rather than the resulting registry.
// @evidence contracts/testing.md#distinguishing-cases File/file, file/project and project/project collisions contrast with successful contributors; each metadata panic stops at its intended stage, and the repeated commands must add no warning after the first bootstrap.
// @evidence contracts/testing.md#execution-ownership The registry and its contributors belong to this test. The commands write into its buffers. No child compiler or contributor build is used here.
func TestContributorBootstrapIsSingleOwnerForReusableMain(t *testing.T) {
  runBesideOthers(t)
  rules, registry := newBootstrapRules(), newRuleRegistry()
  var warnings strings.Builder
  start := make(chan struct{})
  var wait sync.WaitGroup
  for range 16 {
    wait.Go(func() {
      <-start
      registry.installContributorsOnce(rules.registeredFiles, rules.registeredProjects, &warnings)
    })
  }
  close(start)
  wait.Wait()
  for _, err := range []error{
    verifyBootstrapWarnings(warnings.String()),
    rules.verifyMetadataCounts(),
    rules.verifyCollisionSurvivors(registry),
  } {
    if err != nil {
      t.Error(err)
    }
  }

  for _, command := range []string{"lsp-command-ids", "lsp-code-action-kinds"} {
    code, _, stderr := runCommand(t, []string{command})
    if code != 0 || stderr != "" {
      t.Errorf("%s: code=%d stderr=%q", command, code, stderr)
    }
  }
  if counts := &bootstrapWitness.counts; counts.name.Load() != 1 || counts.visits.Load() != 1 || counts.acceptsOptions.Load() != 1 {
    t.Errorf("a contributor of the process was read again: Name=%d Visits=%d AcceptsTtscLintOptions=%d, want 1 each", counts.name.Load(), counts.visits.Load(), counts.acceptsOptions.Load())
  }
}
