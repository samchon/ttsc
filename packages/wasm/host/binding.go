package host

import (
  "fmt"
  "runtime"
  "sync/atomic"
)

// Build metadata. Override at link time via
// `-ldflags "-X github.com/samchon/ttsc/packages/wasm/host.version=..."`.
var (
  version = "0.0.0-dev"
  commit  = "dev"
  date    = "unknown"
)

// JavaScript is the runtime that Binding installs an API into.
//
// The wasm build implements it with one syscall/js call per method. Every
// decision stays in Binding, which therefore runs on any target.
//
// @evidence contracts/common.md#principled-implementation Each method is one operation of a JavaScript engine, so an implementation has nothing to decide.
// @evidence contracts/common.md#clear-and-simple-design The interface holds only what Binding uses.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The browser runs the same Binding code as every other implementation.
// @evidence contracts/common.md#meaningful-documentation The comments state what each method does and which values it accepts.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources JavaScript declares operations; its implementation owns the function handles.
// @evidenceExclude contracts/performance.md#efficient-algorithms JavaScript declares operations and chooses no algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work JavaScript declares operations and shares no computation.
// @evidenceExclude contracts/portability.md#os-neutral-implementation JavaScript declares engine operations and no path or process operation.
type JavaScript interface {
  // Global reads a property of globalThis.
  Global(name string) JavaScriptValue

  // SetGlobal assigns a property of globalThis. The value is made of maps,
  // slices, scalars and the results of Function and Promise.
  SetGlobal(name string, value any)

  // InvokeGlobal calls a function of globalThis.
  InvokeGlobal(name string, arguments ...any)

  // Error creates an Error object.
  Error(message string) any

  // Function creates a function that lives as long as the runtime.
  Function(run func(arguments []JavaScriptValue) any) any

  // Promise calls start at once and creates a promise. start calls one of its
  // arguments once, then or later.
  Promise(start func(resolve, reject func(any))) any

  // Report writes one line to the error stream.
  Report(message string)

  // Wait keeps the program alive until its Worker ends.
  Wait()
}

// JavaScriptValue is a value that JavaScript passed to a function.
//
// @evidence contracts/common.md#principled-implementation The methods are the readers of syscall/js.Value under names that need no wasm build.
// @evidence contracts/common.md#clear-and-simple-design Kind decides which reader applies, as typeof does.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No method converts between kinds.
// @evidence contracts/common.md#meaningful-documentation The comments list the kinds and the condition of each reader.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources JavaScriptValue declares readers and retains nothing.
// @evidenceExclude contracts/performance.md#efficient-algorithms JavaScriptValue declares readers and chooses no algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work JavaScriptValue declares readers and shares no computation.
// @evidenceExclude contracts/portability.md#os-neutral-implementation JavaScriptValue declares readers and no path or process operation.
type JavaScriptValue interface {
  // Kind is the typeof name of the value, except "null" for null.
  Kind() string

  // Keys lists the own enumerable property names of an object in their order.
  Keys() []string

  // Get reads a property of an object.
  Get(name string) JavaScriptValue

  // Bool reads a boolean.
  Bool() bool

  // Float reads a number.
  Float() float64

  // String reads a string.
  String() string
}

// Binding installs one API on globalThis. The zero value is ready to use.
//
// @evidence contracts/common.md#principled-implementation An atomic gate admits one installation, because a second would bind another set of functions and overwrite the readiness signal.
// @evidence contracts/common.md#clear-and-simple-design Binding owns the installation only; API owns the endpoints.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The gate belongs to the value, so no global state has to be reset.
// @evidence contracts/common.md#meaningful-documentation The comment states that the zero value works.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Binding holds one flag.
// @evidenceExclude contracts/performance.md#efficient-algorithms Binding is a data type and chooses no algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Binding is a data type and shares no computation.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Binding performs no path or process operation.
type Binding struct {
  exposed atomic.Bool
}

// Expose installs the API and stays until the Worker ends.
//
// It then calls `globalThis[apiName + "Ready"]` when that is a function. A
// refused registration installs nothing: it reports the reason, passes it to
// `globalThis[apiName + "Failed"]` as an Error and returns. A panic would end
// the program without a signal, and the page would wait forever.
//
// @evidence contracts/common.md#principled-implementation The documented Ready and Failed signals follow the installation, so a page never sees an incomplete API.
// @evidence contracts/common.md#clear-and-simple-design One refusal path serves the second call and an invalid configuration.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A refusal reaches both the error stream and the page.
// @evidence contracts/common.md#meaningful-documentation The paragraphs state the order of the signals and why a refusal does not panic.
// @evidence contracts/performance.md#efficient-algorithms It creates one function for each endpoint.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work An installation happens once.
// @evidence contracts/performance.md#bound-retention-and-release-resources The functions and the API live until the Worker ends; a refusal creates neither.
// @evidenceExclude contracts/portability.md#os-neutral-implementation It performs no path or process operation.
func (binding *Binding) Expose(js JavaScript, apiName string, cfg Config) {
  signal := func(event string, arguments ...any) {
    if name := apiName + event; js.Global(name).Kind() == "function" {
      js.InvokeGlobal(name, arguments...)
    }
  }
  refuse := func(reason string) {
    message := "host.Expose: " + reason
    js.Report(message)
    signal("Failed", js.Error(message))
  }
  if !binding.exposed.CompareAndSwap(false, true) {
    refuse("must be called at most once per wasm instance")
    return
  }
  api, err := NewAPI(cfg)
  if err != nil {
    refuse(err.Error())
    return
  }

  members := map[string]any{
    "version": js.Function(func([]JavaScriptValue) any {
      return map[string]any{
        "version": version,
        "commit":  commit,
        "date":    date,
        "go":      runtime.Version(),
        "goos":    runtime.GOOS,
        "goarch":  runtime.GOARCH,
      }
    }),
    "plugins": js.Function(func([]JavaScriptValue) any {
      names := []any{}
      for _, name := range api.Plugins() {
        names = append(names, name)
      }
      return names
    }),
  }
  for endpoint := range endpoints {
    members[endpoint] = js.Function(func(arguments []JavaScriptValue) any {
      // The options object can change after this call returns.
      options := readOptions(arguments)
      return promise(js, func() any {
        response := api.Call(endpoint, options)
        return map[string]any{
          "code":   response.Code,
          "stdout": response.Stdout,
          "stderr": response.Stderr,
          "result": response.Result,
        }
      })
    })
  }
  js.SetGlobal(apiName, members)
  signal("Ready")
  js.Wait()
}

// promise runs the work in a goroutine, because the event loop must stay free
// to finish the file requests of that work. A panic rejects the promise.
func promise(js JavaScript, work func() any) any {
  return js.Promise(func(resolve, reject func(any)) {
    go func() {
      defer func() {
        if cause := recover(); cause != nil {
          reject(js.Error(fmt.Sprint(cause)))
        }
      }()
      resolve(work())
    }()
  })
}

// readOptions copies the scalar properties of the first argument in their
// order. Another argument, or none, gives no options.
func readOptions(arguments []JavaScriptValue) Options {
  if len(arguments) == 0 || arguments[0].Kind() != "object" {
    return nil
  }
  object := arguments[0]
  options := Options{}
  for _, name := range object.Keys() {
    switch value := object.Get(name); value.Kind() {
    case "string":
      options = append(options, Option{Name: name, Value: value.String()})
    case "boolean":
      options = append(options, Option{Name: name, Value: value.Bool()})
    case "number":
      options = append(options, Option{Name: name, Value: value.Float()})
    }
  }
  return options
}
