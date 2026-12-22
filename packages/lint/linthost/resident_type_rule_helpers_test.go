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

// typeRuleRecorder is a type-scoped contributor rule that records each file it
// runs on, which is the work a resident cycle did not reuse.
type typeRuleRecorder struct {
  name  string
  mu    sync.Mutex
  files []string
}

func (r *typeRuleRecorder) Name() string { return r.name }

func (r *typeRuleRecorder) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

func (r *typeRuleRecorder) NeedsTypeChecker() bool { return true }

func (r *typeRuleRecorder) FileCacheScope() publicrule.FileCacheScope {
  return publicrule.FileCacheTypes
}

func (r *typeRuleRecorder) Check(ctx *publicrule.Context, _ *shimast.Node) {
  r.mu.Lock()
  defer r.mu.Unlock()
  r.files = append(r.files, filepath.Base(string(ctx.File.FileName())))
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

// registerTypeRuleRecorder registers a recorder under a name of the calling
// test for that test's duration.
func registerTypeRuleRecorder(t *testing.T) *typeRuleRecorder {
  t.Helper()
  name := "test/" + strings.ToLower(strings.ReplaceAll(t.Name(), "/", "-"))
  if LookupRule(name) != nil {
    t.Fatalf("test rule %q already registered", name)
  }
  recorder := &typeRuleRecorder{name: name}
  meta, err := inspectContributor(recorder)
  if err != nil {
    t.Fatal(err)
  }
  registered.rules[name] = newContributorAdapter(meta)
  invalidateRuntimeRuleCodes()
  t.Cleanup(func() {
    delete(registered.rules, name)
    invalidateRuntimeRuleCodes()
  })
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
  recorder := registerTypeRuleRecorder(t)
  writeFile(t, filepath.Join(root, "lint.config.json"), `{"rules":{"typescript/await-thenable":"error","`+recorder.name+`":"error"}}`)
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
