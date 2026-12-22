package host_test

import (
  "reflect"
  "runtime"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestBindingInstallsOneAPIAndSignalsItsPage verifies what a page sees of the
// wasm program: the installation, its signals and every call.
//
//  1. Expose an API and require the order of assignment, signal and wait.
//  2. Read the metadata and the plugin names.
//  3. Pass each kind of argument and property to a plugin, change the options
//     after the call, and require the envelope and the arguments.
//  4. Let a plugin panic, and let one block while another call finishes.
//  5. Expose again, expose a duplicate plugin name, and expose without a page
//     that listens.
//
// @evidence contracts/testing.md#behavioral-verification Calls Binding.Expose with an engine that logs its effects, then calls the installed functions as a page does and compares events, envelopes, rejections and plugin arguments.
// @evidence contracts/testing.md#independent-expectations The Ready and Failed names, the refusal texts and the envelope keys are written out from the documented page contract; the metadata defaults are those of a build without linker flags.
// @evidence contracts/testing.md#distinguishing-cases String, true, false, number, null, undefined, object and function properties, a missing, null, string and function argument, an early and a late option value, success, panic and a blocked call, one and two installations, a duplicate name, and a page with and without listeners.
// @evidence contracts/testing.md#execution-ownership A native unit without a JavaScript runtime or a wasm build. The syscall/js implementation has one operation for each method of the engine and no decision.
func TestBindingInstallsOneAPIAndSignalsItsPage(t *testing.T) {
  received := make(chan []string, 1)
  release := make(chan struct{})
  plugins := []host.Plugin{
    invocationPlugin{name: "echo", run: func(invocation *host.PluginInvocation) int {
      _, _ = invocation.Stdout.Write([]byte("out"))
      _, _ = invocation.Stderr.Write([]byte("err"))
      received <- append([]string{invocation.Command}, invocation.Args...)
      return 3
    }},
    invocationPlugin{name: "panic", run: func(*host.PluginInvocation) int { panic("broken") }},
    invocationPlugin{name: "block", run: func(*host.PluginInvocation) int { <-release; return 0 }},
  }

  // 1. The page hears Ready after the API is there, and Ready precedes the wait.
  js := newEngine()
  js.globals["demoReady"] = function(nil)
  js.globals["demoFailed"] = function(nil)
  binding := &host.Binding{}
  binding.Expose(js, "demo", host.Config{Plugins: plugins})
  if want := []string{"set demo", "call demoReady[]", "wait"}; !slices.Equal(js.events, want) {
    t.Fatalf("events = %q, want %q", js.events, want)
  }

  // 2. Synchronous members.
  if got, want := js.call(t, "demo", "version"), (map[string]any{
    "version": "0.0.0-dev", "commit": "dev", "date": "unknown",
    "go": runtime.Version(), "goos": runtime.GOOS, "goarch": runtime.GOARCH,
  }); !reflect.DeepEqual(got, want) {
    t.Fatalf("version = %#v, want %#v", got, want)
  }
  if got := js.call(t, "demo", "plugins"); !reflect.DeepEqual(got, []any{"echo", "panic", "block"}) {
    t.Fatalf("plugins = %#v", got)
  }
  empty := newEngine()
  new(host.Binding).Expose(empty, "demo", host.Config{})
  if got := empty.call(t, "demo", "plugins"); !reflect.DeepEqual(got, []any{}) {
    t.Fatalf("plugins without any = %#v, want an empty array", got)
  }

  // 3. Options are read before the call returns.
  request := object{
    {Name: "name", Value: "echo"},
    {Name: "text", Value: "x"},
    {Name: "command", Value: "run"},
    {Name: "on", Value: true},
    {Name: "off", Value: false},
    {Name: "count", Value: 1234567.0},
    {Name: "nothing", Value: null{}},
    {Name: "missing", Value: nil},
    {Name: "nested", Value: object{}},
    {Name: "callback", Value: function(nil)},
  }
  call := js.call(t, "demo", "plugin", request, "ignored")
  request[1].Value = "changed"
  if got, want := await(t, call), (settlement{resolved: map[string]any{
    "code": 3, "stdout": "out", "stderr": "err", "result": "",
  }}); !reflect.DeepEqual(got, want) {
    t.Fatalf("plugin envelope = %#v, want %#v", got, want)
  }
  if got, want := <-received, []string{"run", "--text=x", "--on", "--count=1234567"}; !slices.Equal(got, want) {
    t.Fatalf("plugin arguments = %q, want %q", got, want)
  }
  for name, arguments := range map[string][]any{
    "no argument": nil,
    "undefined":   {nil},
    "null":        {null{}},
    "a string":    {"cwd"},
    "a function":  {function(nil)},
  } {
    if got, want := await(t, js.call(t, "demo", "check", arguments...)), (settlement{resolved: map[string]any{
      "code": 2, "stdout": "", "stderr": "host: \"cwd\" is required\n", "result": "",
    }}); !reflect.DeepEqual(got, want) {
      t.Fatalf("check with %s = %#v, want %#v", name, got, want)
    }
  }

  // 4. A panic ends one call; a blocked call holds no other.
  if got, want := await(t, js.call(t, "demo", "plugin", object{{Name: "name", Value: "panic"}})), (settlement{
    rejected: failure("broken"),
  }); !reflect.DeepEqual(got, want) {
    t.Fatalf("panicking plugin = %#v, want %#v", got, want)
  }
  blocked := js.call(t, "demo", "plugin", object{{Name: "name", Value: "block"}})
  if got := await(t, js.call(t, "demo", "snapshots")).resolved; !reflect.DeepEqual(got, map[string]any{
    "code": 0, "stdout": "", "stderr": "", "result": `{"handles":[]}`,
  }) {
    t.Fatalf("snapshots beside a blocked call = %#v", got)
  }
  close(release)
  if got := await(t, blocked).resolved.(map[string]any)["code"]; got != 0 {
    t.Fatalf("released plugin code = %v", got)
  }

  // 5. A refusal installs nothing, reports, signals and returns.
  duplicate := host.Config{Plugins: []host.Plugin{plugins[0], plugins[0]}}
  for name, refused := range map[string]struct {
    binding *host.Binding
    config  host.Config
    reason  string
  }{
    "a second installation": {binding, host.Config{}, "host.Expose: must be called at most once per wasm instance"},
    "a duplicate plugin":    {&host.Binding{}, duplicate, `host.Expose: duplicate plugin name "echo"`},
  } {
    for _, listens := range []bool{true, false} {
      page := newEngine()
      want := []string{"report " + refused.reason}
      if listens {
        page.globals["demoReady"] = function(nil)
        page.globals["demoFailed"] = function(nil)
        want = append(want, "call demoFailed[Error: "+refused.reason+"]")
      }
      refused.binding.Expose(page, "demo", refused.config)
      if !slices.Equal(page.events, want) {
        t.Fatalf("%s, listening %v: events = %q, want %q", name, listens, page.events, want)
      }
      // Each refusal by configuration needs its own first installation.
      if refused.binding != binding {
        refused.binding = &host.Binding{}
      }
    }
  }
  silent := newEngine()
  new(host.Binding).Expose(silent, "demo", host.Config{})
  if want := []string{"set demo", "wait"}; !slices.Equal(silent.events, want) {
    t.Fatalf("events without a listener = %q, want %q", silent.events, want)
  }
}
