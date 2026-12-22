//go:build js && wasm

// JS-side bindings for the host package.
//
// `Expose` installs `globalThis[apiName]` with `version`, `plugins` and every
// endpoint of API. This file only converts values and settles promises; the
// endpoints themselves live in endpoints.go and fountain.go, which also build
// natively.
package host

import (
  "fmt"
  "os"
  "runtime"
  "sync/atomic"
  "syscall/js"
  "time"
)

// Build metadata. Override at link time via
// `-ldflags "-X github.com/samchon/ttsc/packages/wasm/host.version=..."`.
var (
  version = "0.0.0-dev"
  commit  = "dev"
  date    = "unknown"
)

// exposed gates Expose so a duplicate call reports failure instead of leaking the
// previous batch of js.Funcs + spawning a second keepalive goroutine.
var exposed atomic.Bool

// expose is the js/wasm implementation behind Expose.
func expose(apiName string, cfg Config) {
  // Refuse double-Expose: the second call would leak every js.FuncOf from
  // the first batch (Go pins js.Funcs and they're not GC'd), spin a second
  // keepalive goroutine forever, and overwrite the ready resolver so JS
  // may await against a different generation than the api globals.
  //
  // Surface the refusal as console.error + a JS-visible reject signal
  // (`globalThis[apiName+"Failed"](err)`) and return without panicking.
  // A panic would terminate the Go runtime before any Ready resolver
  // could fire, and bootTtsc's `await ready` (no timeout) would hang
  // indefinitely with no observable cause.
  if !exposed.CompareAndSwap(false, true) {
    reportFailure(apiName, "host.Expose: must be called at most once per wasm instance")
    return
  }
  api, err := NewAPI(cfg)
  if err != nil {
    // Panicking here would terminate the Go runtime before any Ready/Failed
    // signal is installed, leaving bootTtsc's `await ready` pending forever
    // with no observable cause. Mirror the double-Expose path: surface the
    // cause via console.error + the JS-visible Failed bridge, then return
    // without starting the keepalive runtime so the boot rejects with the real
    // reason instead of a generic "exited before readiness" error.
    reportFailure(apiName, "host.Expose: "+err.Error())
    return
  }

  bindings := map[string]any{
    "version": js.FuncOf(jsVersion),
    "plugins": js.FuncOf(func(js.Value, []js.Value) any {
      names := api.Plugins()
      out := make([]any, len(names))
      for i, name := range names {
        out[i] = name
      }
      return js.ValueOf(out)
    }),
  }
  for endpoint := range endpoints {
    bindings[endpoint] = js.FuncOf(func(_ js.Value, args []js.Value) any {
      options := readOptions(args)
      return makePromise(func() any {
        response := api.Call(endpoint, options)
        return js.ValueOf(map[string]any{
          "code":   response.Code,
          "stdout": response.Stdout,
          "stderr": response.Stderr,
          "result": response.Result,
        })
      })
    })
  }
  js.Global().Set(apiName, js.ValueOf(bindings))

  if ready := js.Global().Get(apiName + "Ready"); ready.Type() == js.TypeFunction {
    ready.Invoke()
  }

  // A perpetual idle goroutine keeps the wasm runtime alive without
  // tripping Go's deadlock detector while syscall.fsCall callbacks are in
  // flight. `select {}` alone is wrongly classified as "all goroutines
  // asleep" the moment the FS path hands a request to JS.
  go func() {
    for {
      time.Sleep(time.Hour)
    }
  }()
  select {}
}

// jsVersion returns the build metadata for this wasm binary.
func jsVersion(this js.Value, args []js.Value) any {
  return js.ValueOf(map[string]any{
    "version": version,
    "commit":  commit,
    "date":    date,
    "go":      runtime.Version(),
    "goos":    runtime.GOOS,
    "goarch":  runtime.GOARCH,
  })
}

// reportFailure prints a refused registration and signals it to the boot that
// waits for readiness.
func reportFailure(apiName, message string) {
  fmt.Fprintln(os.Stderr, message)
  if failed := js.Global().Get(apiName + "Failed"); failed.Type() == js.TypeFunction {
    failed.Invoke(js.Global().Get("Error").New(message))
  }
}

// readOptions copies the scalar properties of the first argument in their
// order. Another argument, or none, gives no options.
func readOptions(args []js.Value) Options {
  if len(args) == 0 || args[0].Type() != js.TypeObject {
    return nil
  }
  keys := js.Global().Get("Object").Call("keys", args[0])
  options := make(Options, 0, keys.Length())
  for i := range keys.Length() {
    name := keys.Index(i).String()
    switch value := args[0].Get(name); value.Type() {
    case js.TypeString:
      options = append(options, Option{Name: name, Value: value.String()})
    case js.TypeBoolean:
      options = append(options, Option{Name: name, Value: value.Bool()})
    case js.TypeNumber:
      options = append(options, Option{Name: name, Value: value.Float()})
    }
  }
  return options
}

// makePromise wraps a Go computation as a JS Promise. The executor
// synchronously captures the resolve/reject callbacks; the work itself runs
// in a goroutine so the JS event loop can drive `fs.stat` and friends to
// completion before we ask Go to receive the callback.
func makePromise(work func() any) js.Value {
  var executor js.Func
  executor = js.FuncOf(func(this js.Value, args []js.Value) any {
    resolve := args[0]
    reject := args[1]
    go func() {
      defer func() {
        if r := recover(); r != nil {
          err := js.Global().Get("Error").New(fmt.Sprintf("%v", r))
          reject.Invoke(err)
        }
        executor.Release()
      }()
      resolve.Invoke(work())
    }()
    return nil
  })
  return js.Global().Get("Promise").New(executor)
}
