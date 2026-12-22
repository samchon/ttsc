package linthost

import (
  "bytes"
  "path/filepath"
  "slices"
  "strings"
  "sync"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// recordedTypeRule is a type-scoped contributor rule that reports nothing and
// tells the recorder of the project which files it runs on. TestMain registers
// it once: a test that registered a rule of its own could not run beside others.
type recordedTypeRule struct{}

const recordedTypeRuleName = "test/recorded-type-rule"

func (recordedTypeRule) Name() string { return recordedTypeRuleName }

func (recordedTypeRule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

func (recordedTypeRule) NeedsTypeChecker() bool { return true }

func (recordedTypeRule) FileCacheScope() publicrule.FileCacheScope {
  return publicrule.FileCacheTypes
}

func (recordedTypeRule) Check(ctx *publicrule.Context, _ *shimast.Node) {
  name := string(ctx.File.FileName())
  typeRuleRecorders.Range(func(root, recorder any) bool {
    if !strings.HasPrefix(typeRuleRecorderKey(name), root.(string)+"/") {
      return true
    }
    recorder.(*typeRuleRecorder).add(filepath.Base(name))
    return false
  })
}

// siblingProjectWitnessRule is a project rule that names each project it runs
// for, or tells that it got no checker. It holds nothing, so TestMain registers
// it for every test.
type siblingProjectWitnessRule struct{}

const siblingProjectWitnessRuleName = "test/single-program-sibling-project-witness"

func (siblingProjectWitnessRule) Name() string { return siblingProjectWitnessRuleName }

func (siblingProjectWitnessRule) UsesProjectInputReader() bool { return true }

func (siblingProjectWitnessRule) Check(ctx *publicrule.ProjectContext) {
  if ctx.Checker == nil {
    ctx.Report("missing standalone checker")
    return
  }
  ctx.Report("sibling-project:" + filepath.Base(ctx.Identity.LogicalProjectRoot))
}

// registerSharedTestRules adds the rules above to the registries.
func registerSharedTestRules() error {
  meta, err := inspectContributor(recordedTypeRule{})
  if err != nil {
    return err
  }
  witness, err := inspectProjectContributor(siblingProjectWitnessRule{})
  if err != nil {
    return err
  }
  registered.rules[recordedTypeRuleName] = newContributorAdapter(meta)
  registeredProjectRules[siblingProjectWitnessRuleName] = witness
  invalidateRuntimeRuleCodes()
  return nil
}

// typeRuleRecorders holds the running recorders by the root of their project.
var typeRuleRecorders sync.Map

func typeRuleRecorderKey(path string) string {
  return strings.ToLower(filepath.ToSlash(path))
}

// typeRuleRecorder collects the files of one project that recordedTypeRule ran
// on, which is the work a resident cycle did not reuse.
type typeRuleRecorder struct {
  mu    sync.Mutex
  files []string
}

func (r *typeRuleRecorder) add(file string) {
  r.mu.Lock()
  defer r.mu.Unlock()
  r.files = append(r.files, file)
}

// take returns the files recorded since the last call, sorted.
func (r *typeRuleRecorder) take() []string {
  r.mu.Lock()
  defer r.mu.Unlock()
  files := r.files
  r.files = nil
  slices.Sort(files)
  return files
}

// recordTypeRule records the files below root that recordedTypeRule runs on
// until the test ends, whether the compiler names them as given or physically.
func recordTypeRule(t *testing.T, root string) *typeRuleRecorder {
  t.Helper()
  recorder := &typeRuleRecorder{}
  for _, spelling := range []string{root, realProjectPath(root)} {
    key := typeRuleRecorderKey(spelling)
    typeRuleRecorders.Store(key, recorder)
    t.Cleanup(func() { typeRuleRecorders.Delete(key) })
  }
  return recorder
}

// residentLint drives one resident check-serve project beside cold checks.
type residentLint struct {
  t        *testing.T
  args     []string
  base     *subcommandOpts
  state    *residentCheckState
  recorder *typeRuleRecorder
}

// newResidentLint starts a resident check of root with the recorder and the
// await-thenable rule, whose finding depends on a type.
func newResidentLint(t *testing.T, root string) *residentLint {
  t.Helper()
  recorder := recordTypeRule(t, root)
  writeFile(t, filepath.Join(root, "lint.config.json"), `{"rules":{"typescript/await-thenable":"error","`+recordedTypeRuleName+`":"error"}}`)
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  base, err := parseSubcommandFlagsWithIO("check-serve", args, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  r := &residentLint{t: t, args: args, base: base, state: &residentCheckState{}, recorder: recorder}
  t.Cleanup(r.state.close)
  return r
}

// cycle answers request and returns the files type-scoped rules ran on. The
// reply must equal a cold check's.
func (r *residentLint) cycle(label string, request serveCheckRequest) []string {
  r.t.Helper()
  reply := r.state.run(r.base, r.state.apply(request))
  files := r.recorder.take()
  var out, errOut bytes.Buffer
  code := runCheck(r.args, &out, &errOut, suppliedPackages())
  r.recorder.take()
  if reply.Status != code || reply.Stdout != out.String() || reply.Stderr != errOut.String() {
    r.t.Fatalf("%s: resident/cold mismatch\nresident=(%d,%q,%q)\ncold=(%d,%q,%q)", label, reply.Status, reply.Stdout, reply.Stderr, code, out.String(), errOut.String())
  }
  return files
}
