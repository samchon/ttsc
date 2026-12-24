//go:build js && wasm

// The JavaScript runtime of a wasm build.
//
// Each method is one syscall/js operation without a decision of its own. What
// the API installs, converts and refuses is in binding.go, which every target
// builds and the native tests run.
package host

import (
  "fmt"
  "os"
  "syscall/js"
  "time"
)

// instance is the one installation of this wasm program.
var instance Binding

// expose is the js/wasm implementation behind Expose.
func expose(apiName string, cfg Config) {
  instance.Expose(browser{}, apiName, cfg)
}

// browser implements JavaScript with syscall/js.
type browser struct{}

func (browser) Global(name string) JavaScriptValue {
  return browserValue{js.Global().Get(name)}
}

func (browser) SetGlobal(name string, value any) {
  js.Global().Set(name, value)
}

func (browser) InvokeGlobal(name string, arguments ...any) {
  js.Global().Get(name).Invoke(arguments...)
}

func (browser) Error(message string) any {
  return js.Global().Get("Error").New(message)
}

func (browser) Function(run func([]JavaScriptValue) any) any {
  return js.FuncOf(func(_ js.Value, arguments []js.Value) any {
    values := make([]JavaScriptValue, len(arguments))
    for i, argument := range arguments {
      values[i] = browserValue{argument}
    }
    return run(values)
  })
}

// Promise releases the executor once the promise settled.
func (browser) Promise(start func(resolve, reject func(any))) any {
  var executor js.Func
  executor = js.FuncOf(func(_ js.Value, arguments []js.Value) any {
    settle := func(callback js.Value) func(any) {
      return func(value any) {
        callback.Invoke(value)
        executor.Release()
      }
    }
    start(settle(arguments[0]), settle(arguments[1]))
    return nil
  })
  return js.Global().Get("Promise").New(executor)
}

func (browser) Report(message string) {
  fmt.Fprintln(os.Stderr, message)
}

// Wait sleeps in a second goroutine, because Go calls a program whose only
// goroutine is blocked a deadlock while a file request is in flight.
func (browser) Wait() {
  go func() {
    for {
      time.Sleep(time.Hour)
    }
  }()
  select {}
}

// browserValue implements JavaScriptValue; Bool, Float and String are those of
// js.Value.
type browserValue struct{ js.Value }

func (value browserValue) Kind() string { return value.Type().String() }

func (value browserValue) Get(name string) JavaScriptValue {
  return browserValue{value.Value.Get(name)}
}

func (value browserValue) Keys() []string {
  keys := js.Global().Get("Object").Call("keys", value.Value)
  names := make([]string, keys.Length())
  for i := range names {
    names[i] = keys.Index(i).String()
  }
  return names
}
