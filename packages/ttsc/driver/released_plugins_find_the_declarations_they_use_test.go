package driver

import (
  "io"
  "strings"
  "testing"
  "time"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/compileraliases"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloaderscratch"
  "github.com/samchon/ttsc/packages/ttsc/driver/configoverlay"
  "github.com/samchon/ttsc/packages/ttsc/driver/diagnosticcompletion"
  "github.com/samchon/ttsc/packages/ttsc/driver/globalinputs"
  "github.com/samchon/ttsc/packages/ttsc/driver/packagemanifest"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentcwd"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
  "github.com/samchon/ttsc/packages/ttsc/driver/resolutioninputs"
  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// The hook sets of the released plugins: @ttsc/banner, @ttsc/lint, and
// @ttsc/paths with @ttsc/strip. RegisterPlugin takes any value, so a hook whose
// signature moved would not stop the plugin's build. Its hook would never run.
type (
  releasedBanner struct{}
  releasedLint   struct{}
  releasedPaths  struct{}
)

func (releasedBanner) SourcePreamble(PluginContext) (string, error)        { return "", nil }
func (releasedLint) CheckDiagnostics(*Program, PluginContext) []Diagnostic { return nil }
func (releasedPaths) ApplyProgram(*Program, PluginContext) error           { return nil }
func (releasedPaths) CheckProgram(*Program, PluginContext) error           { return nil }
func (releasedPaths) SourceTransform(PluginContext) (func(*shimast.SourceFile) *shimast.SourceFile, error) {
  return nil, nil
}

// TestReleasedPluginsFindTheDeclarationsTheyUse verifies the driver still has
// every declaration the released first-party plugins use, as they use it.
//
// A consumer builds the plugins it installed against the ttsc it installed. The
// plugins of this checkout move along with a declaration, so only a statement of
// the released use, taken from v0.41.2, fails when one changes. The command of
// the utility package is held by TestUtilityCommandAnswersWhatItCannotRun.
//
//  1. Accept each released hook set in the interface that selects its hook.
//  2. Assign each function, method and field to the type a plugin uses it with.
//  3. Build each value as a plugin does: by field name, or by conversion from the
//     plugin's own struct, which an added field already breaks.
//  4. Compare the variables lint repeats and the names the config loaders call.
//
// @evidence contracts/testing.md#behavioral-verification The case compiles only while each declaration is assignable to its released use, and asserts the environment names and the recorder's exports at run time.
// @evidence contracts/testing.md#independent-expectations The types, field lists and names are written from the plugin sources of v0.41.2, not derived from the current declarations.
// @evidence contracts/testing.md#distinguishing-cases A parameter that became a named path type, an added field in a converted struct and a changed hook signature each fail here while every plugin of this checkout still builds.
// @evidence contracts/testing.md#execution-ownership In-package Go unit, which can name the unexported hook interfaces; it loads no project and starts no process.
func TestReleasedPluginsFindTheDeclarationsTheyUse(t *testing.T) {
  // 1. The hooks.
  var _ SourcePreamblePlugin = releasedBanner{}
  var _ linkedDiagnosticPlugin = releasedLint{}
  var _ CheckingProgramPlugin = releasedPaths{}
  var _ sourceTransformPlugin = releasedPaths{}

  // 2. The functions, methods and fields.
  var _ func(any) = RegisterPlugin
  var _ func(string, []string) ConfigDiscovery = DiscoverConfigFile
  var _ func([]ConfigCandidate, func(string, *string), func(string, *string)) = ReportRejectedConfigCandidates
  var _ func(string, string) string = PluginConfigBaseDir
  var _ func(*shimast.SourceFile, int, int, int32, Severity, string) Diagnostic = NewLintDiagnostic

  var _ vfs.FS = (*OverlayFS)(nil)
  var _ func(vfs.FS) *OverlayFS = NewOverlayFS
  var _ func(*OverlayFS, string, string) = (*OverlayFS).Set
  var _ func(*OverlayFS, string) (string, bool) = (*OverlayFS).Get
  var _ func(*OverlayFS, string) = (*OverlayFS).Unset

  var program Program
  var _ *shimcompiler.Program = program.TSProgram
  var _ *tsoptions.ParsedCommandLine = program.ParsedConfig
  var _ *shimchecker.Checker = program.Checker
  var _ vfs.FS = program.FS
  var _ func() []*shimast.SourceFile = program.SourceFiles
  var _ func() ([]string, bool) = program.ReportedChanges
  var _ func(weak.Pointer[shimcompiler.Program]) (map[shimtspath.PathKey]struct{}, bool) = program.MovedDeclarations

  var context PluginContext
  var _ string = context.Cwd
  var _ string = context.Tsconfig
  var _ map[string]any = context.Entry.Config
  var _ func() *any = context.CheckState
  var _ func() vfs.FS = context.LinkedCheckFileSystem
  var _ func(string) (string, bool) = context.Env
  var _ func(string) = context.ReportHostInput
  var _ func(string, *string) = context.ReportHostInputHash
  var _ func(string, *string) = context.ReportHostInputRealpath
  var _ func() = context.ReportObservationIncomplete
  var _ func() = context.ReportDependenciesComplete
  var _ func(string, []string, map[string]string) = context.ReportWorkspaceChecks
  var _ func(LinkedCheckInputProof) = context.ReportLinkedCheckInputProof

  var discovery ConfigDiscovery
  var _ string = discovery.Directory
  var _ []string = discovery.Matches
  var _ []ConfigCandidate = discovery.Probed

  var _ func(string) ([]string, error) = compileraliases.Names
  var _ func(string, string, string, string) (string, error) = configloaderscratch.CreateLoaderTempDir
  var _ func() string = configloaderscratch.PlatformTempDir
  var _ func(string, string) string = configloaderscratch.PrivateTempBase
  var _ func(string) bool = configloaderscratch.HoldsProjectMarker
  var _ func(string) string = configloaderscratch.InstallationTemp
  var _ func(vfs.FS, string, string) (vfs.FS, string, error) = configoverlay.Open
  var _ func(string, []string) diagnosticcompletion.Request = diagnosticcompletion.Capture
  var _ func(io.Writer, func(io.Writer)) = diagnosticcompletion.Request{}.Report
  var _ func(*shimast.SourceFile) bool = globalinputs.Provides
  var _ func(*shimast.SourceFile) bool = globalinputs.AffectsProgramWideTypes
  var _ func([]string, map[string][]string) []string = globalinputs.Closure
  var _ func([]byte, any) error = packagemanifest.Unmarshal
  var _ func([]byte) []byte = packagemanifest.Text
  var _ func(string) string = packagemanifest.NearestType
  var _ func(string, string, func() error) (string, error) = residentcwd.Resolve
  var _ func(func(), time.Duration) *residentmemory.Releaser = residentmemory.New
  var _ time.Duration = residentmemory.IdlePeriod
  var _ func(*residentmemory.Releaser) = (*residentmemory.Releaser).BeforeRequest
  var _ func(*residentmemory.Releaser) = (*residentmemory.Releaser).AfterAnswer
  var _ func(string, string) error = windowsjunction.Create

  // 3. The values.
  read := TransformInputReadObservation(struct {
    OK   bool
    Hash string
  }{})
  realpath := TransformInputRealpathObservation(struct {
    OK   bool
    Path string
  }{})
  entries := TransformInputEntriesObservation(struct {
    Directories []string
    Files       []string
  }{})
  predicate := NativeInputPredicate(struct {
    Version        int
    Kind           string
    Digest         string
    IdentityStable bool
    Realpath       *string
    Scope          string
  }{})
  _ = LinkedCheckInputProof{
    Observations: map[string]TransformInputObservation{"": {
      AccessibleEntries: &entries,
      DirectoryExists:   new(bool),
      FileExists:        new(bool),
      NativePredicates:  []NativeInputPredicate{predicate},
      ReadFile:          &read,
      Realpath:          &realpath,
      Stat:              new(string),
    }},
    Failures: map[string]string{},
  }
  _ = []Diagnostic{{Severity: SeverityError, Message: ""}, {Severity: SeverityWarning, Message: ""}}
  dependencies := globalinputs.Dependencies{
    Checker: program.Checker,
    Names:   func(*shimast.SourceFile) bool { return false },
    Closure: func(*shimast.SourceFile) bool { return false },
  }
  var _ func(*shimast.SourceFile) bool = dependencies.Of

  // 4. The names a plugin repeats as text.
  for released, current := range map[string]string{
    "TTSC_PLUGIN_CONFIG_DIR":    PluginConfigDirEnv,
    "TTSC_SEMANTIC_CONFIG_PATH": SemanticConfigPathEnv,
    "TTSC_TSGO_ARGS":            TsgoArgsEnv,
    "TTSC_TSGO_ARGS_CWD":        TsgoArgsCwdEnv,
  } {
    if current != released {
      t.Errorf("released lint reads %s, the driver says %s", released, current)
    }
  }
  _, exports, found := strings.Cut(resolutioninputs.Recorder, "module.exports = {")
  if !found || !strings.Contains(resolutioninputs.CommonJSExpression(), resolutioninputs.Recorder) {
    t.Fatal("the recorder is no CommonJS module, or its expression does not carry it")
  }
  for _, name := range []string{"createResolutionInputRecorder", "observeResolutions"} {
    if !strings.Contains(exports, "\n  "+name+",") {
      t.Errorf("released config loaders call %s, which the recorder does not export", name)
    }
  }
}
