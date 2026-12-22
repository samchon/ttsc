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
  //
  // @evidence contracts/common.md#principled-implementation The read is one property access of the engine, whose missing property is a value of kind "undefined".
  // @evidence contracts/common.md#clear-and-simple-design It only reads; Binding decides what the kind means.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts An absent signal is reported as such instead of being replaced by a callable default.
  // @evidence contracts/common.md#meaningful-documentation The comment names the object that is read.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Global declares a signature; the implementation owns what it holds.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Global declares a signature and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Global declares a signature and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Global names an engine property and no path or process.
  Global(name string) JavaScriptValue

  // SetGlobal assigns a property of globalThis. The value is made of maps,
  // slices, scalars and the results of Function and Promise.
  //
  // @evidence contracts/common.md#principled-implementation The accepted values are those syscall/js converts, so an implementation has no conversion to choose.
  // @evidence contracts/common.md#clear-and-simple-design One assignment installs a whole API object.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The page sees the assigned object itself, not a partly filled one.
  // @evidence contracts/common.md#meaningful-documentation The comment lists what the value may hold.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources SetGlobal declares a signature; globalThis owns the assigned value.
  // @evidenceExclude contracts/performance.md#efficient-algorithms SetGlobal declares a signature and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work SetGlobal declares a signature and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation SetGlobal names an engine property and no path or process.
  SetGlobal(name string, value any)

  // InvokeGlobal calls a function of globalThis.
  //
  // @evidence contracts/common.md#principled-implementation Binding calls it only after Global reported a function of that name.
  // @evidence contracts/common.md#clear-and-simple-design The result is left out, because a signal has none to read.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The page's own function runs; nothing answers in its place.
  // @evidence contracts/common.md#meaningful-documentation The comment names the object whose function is called.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources InvokeGlobal declares a signature and retains nothing.
  // @evidenceExclude contracts/performance.md#efficient-algorithms InvokeGlobal declares a signature and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work InvokeGlobal declares a signature and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation InvokeGlobal names an engine function and no path or process.
  InvokeGlobal(name string, arguments ...any)

  // Error creates an Error object.
  //
  // @evidence contracts/common.md#principled-implementation A page expects a refusal and a rejection to carry the engine's own Error.
  // @evidence contracts/common.md#clear-and-simple-design The message is its only input.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The object is an Error, not an object of the same shape.
  // @evidence contracts/common.md#meaningful-documentation The comment names the created type.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Error declares a signature; the receiver of the object owns it.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Error declares a signature and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Error declares a signature and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Error is an engine type and involves no path or process.
  Error(message string) any

  // Function creates a function that lives as long as the runtime.
  //
  // @evidence contracts/common.md#principled-implementation The endpoints stay callable until the Worker ends, so the function has no earlier release.
  // @evidence contracts/common.md#clear-and-simple-design The callback receives the arguments alone, because no endpoint reads its receiver.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The page calls the Go callback itself.
  // @evidence contracts/common.md#meaningful-documentation The comment states the lifetime.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Function declares a signature; the implementation owns the handle for the stated lifetime.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Function declares a signature and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Function declares a signature and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Function is an engine value and involves no path or process.
  Function(run func(arguments []JavaScriptValue) any) any

  // Promise calls start at once and creates a promise. start calls one of its
  // arguments once, then or later.
  //
  // @evidence contracts/common.md#principled-implementation The order is that of the engine's own Promise constructor.
  // @evidence contracts/common.md#clear-and-simple-design The caller decides when and how the promise settles.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts A failure has its own argument and is never passed as a result.
  // @evidence contracts/common.md#meaningful-documentation The comment states when start runs and what it owes.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Promise declares a signature; the implementation releases its executor.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Promise declares a signature and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Promise declares a signature and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Promise is an engine value and involves no path or process.
  Promise(start func(resolve, reject func(any))) any

  // Report writes one line to the error stream.
  //
  // @evidence contracts/common.md#principled-implementation A refusal has to be visible even on a page that listens to no signal.
  // @evidence contracts/common.md#clear-and-simple-design It takes the finished text and adds only the line end.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The reason is written, not dropped.
  // @evidence contracts/common.md#meaningful-documentation The comment names the stream.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Report declares a signature and retains nothing.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Report declares a signature and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Report declares a signature and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Report writes text and interprets no path or process.
  Report(message string)

  // Wait keeps the program alive until its Worker ends.
  //
  // @evidence contracts/common.md#principled-implementation The installed functions work only while the Go program runs.
  // @evidence contracts/common.md#clear-and-simple-design It has no condition, because only the Worker ends the wait.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The wait is no timer that could end too early.
  // @evidence contracts/common.md#meaningful-documentation The comment states what ends the wait.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Wait declares a signature; the Worker's end releases the program.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Wait declares a signature and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Wait declares a signature and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Wait involves no path and no process of the system.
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
  //
  // @evidence contracts/common.md#principled-implementation The engine's typeof names decide the reader, with null told apart because typeof calls it an object.
  // @evidence contracts/common.md#clear-and-simple-design One name selects among the other readers.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts Null is not passed off as an object with no properties.
  // @evidence contracts/common.md#meaningful-documentation The comment states the one difference from typeof.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Kind declares a reader and retains nothing.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Kind declares a reader and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Kind declares a reader and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Kind describes an engine value and no path or process.
  Kind() string

  // Keys lists the own enumerable property names of an object in their order.
  //
  // @evidence contracts/common.md#principled-implementation The names and their order are those of Object.keys, so options keep the order the page wrote.
  // @evidence contracts/common.md#clear-and-simple-design Names alone are returned; Get reads each value.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts Inherited names are left out instead of being taken for options.
  // @evidence contracts/common.md#meaningful-documentation The comment states the population and the order.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Keys declares a reader; its caller owns the list.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Keys declares a reader and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Keys declares a reader and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Keys lists engine properties and no path or process.
  Keys() []string

  // Get reads a property of an object.
  //
  // @evidence contracts/common.md#principled-implementation The read is one property access, so a getter of the page runs as it would in JavaScript.
  // @evidence contracts/common.md#clear-and-simple-design The result is a value of the same interface.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts A missing property is a value of kind "undefined", not an empty string.
  // @evidence contracts/common.md#meaningful-documentation The comment states that the value must be an object.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Get declares a reader and retains nothing.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Get declares a reader and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Get declares a reader and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Get names an engine property and no path or process.
  Get(name string) JavaScriptValue

  // Bool reads a boolean.
  //
  // @evidence contracts/common.md#principled-implementation It applies to the kind "boolean" alone, as the reader of syscall/js does.
  // @evidence contracts/common.md#clear-and-simple-design One reader serves one kind.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts Another kind is not read by its truthiness.
  // @evidence contracts/common.md#meaningful-documentation The comment names the kind.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Bool declares a reader and retains nothing.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Bool declares a reader and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Bool declares a reader and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Bool reads an engine value and no path or process.
  Bool() bool

  // Float reads a number.
  //
  // @evidence contracts/common.md#principled-implementation A JavaScript number is a float64, so the value is exact.
  // @evidence contracts/common.md#clear-and-simple-design One reader serves one kind.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts Another kind is not parsed as a number.
  // @evidence contracts/common.md#meaningful-documentation The comment names the kind.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Float declares a reader and retains nothing.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Float declares a reader and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Float declares a reader and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Float reads an engine value and no path or process.
  Float() float64

  // String reads a string.
  //
  // @evidence contracts/common.md#principled-implementation It applies to the kind "string" alone, as Kind tells the caller.
  // @evidence contracts/common.md#clear-and-simple-design One reader serves one kind.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts Another kind is not described as text.
  // @evidence contracts/common.md#meaningful-documentation The comment names the kind.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources String declares a reader and retains nothing.
  // @evidenceExclude contracts/performance.md#efficient-algorithms String declares a reader and chooses no algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work String declares a reader and shares no computation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation String reads an engine value and no path or process.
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
