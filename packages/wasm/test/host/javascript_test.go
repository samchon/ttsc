package host_test

import (
  "fmt"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// engine implements host.JavaScript in this process and logs each effect.
type engine struct {
  globals map[string]any
  events  []string
}

// function is a value that Function created.
type function func(arguments ...any) any

// object is an options object with its properties in order.
type object []host.Option

// failure is a value that Error created.
type failure string

func (cause failure) String() string { return "Error: " + string(cause) }

// settlement is the end of one promise.
type settlement struct {
  resolved any
  rejected any
}

func newEngine() *engine {
  return &engine{globals: map[string]any{}}
}

func (js *engine) log(format string, arguments ...any) {
  js.events = append(js.events, fmt.Sprintf(format, arguments...))
}

func (js *engine) Global(name string) host.JavaScriptValue {
  return value{js.globals[name]}
}

func (js *engine) SetGlobal(name string, member any) {
  js.log("set %s", name)
  js.globals[name] = member
}

func (js *engine) InvokeGlobal(name string, arguments ...any) {
  js.log("call %s%v", name, arguments)
}

func (js *engine) Error(message string) any { return failure(message) }

func (js *engine) Function(run func([]host.JavaScriptValue) any) any {
  return function(func(arguments ...any) any {
    values := []host.JavaScriptValue{}
    for _, argument := range arguments {
      values = append(values, value{argument})
    }
    return run(values)
  })
}

func (js *engine) Promise(start func(resolve, reject func(any))) any {
  settled := make(chan settlement, 2)
  start(
    func(result any) { settled <- settlement{resolved: result} },
    func(reason any) { settled <- settlement{rejected: reason} },
  )
  return (<-chan settlement)(settled)
}

func (js *engine) Report(message string) { js.log("report %s", message) }

// Wait returns, unlike the one of a wasm program.
func (js *engine) Wait() { js.log("wait") }

// call runs a function of the installed API.
func (js *engine) call(t *testing.T, api, member string, arguments ...any) any {
  t.Helper()
  run, ok := js.globals[api].(map[string]any)[member].(function)
  if !ok {
    t.Fatalf("%s.%s is not a function", api, member)
  }
  return run(arguments...)
}

// await takes the settlement of a promise that call returned.
func await(t *testing.T, promise any) settlement {
  t.Helper()
  settled, ok := promise.(<-chan settlement)
  if !ok {
    t.Fatalf("%#v is not a promise", promise)
  }
  select {
  case end := <-settled:
    return end
  case <-time.After(time.Minute):
    t.Fatal("the promise did not settle")
    return settlement{}
  }
}

// value implements host.JavaScriptValue over a Go value. nil is undefined and
// null is the null of JavaScript.
type value struct{ content any }

type null struct{}

func (v value) Kind() string {
  switch v.content.(type) {
  case nil:
    return "undefined"
  case null:
    return "null"
  case string:
    return "string"
  case bool:
    return "boolean"
  case float64:
    return "number"
  case function:
    return "function"
  default:
    return "object"
  }
}

func (v value) Keys() []string {
  names := []string{}
  for _, property := range v.content.(object) {
    names = append(names, property.Name)
  }
  return names
}

func (v value) Get(name string) host.JavaScriptValue {
  for _, property := range v.content.(object) {
    if property.Name == name {
      return value{property.Value}
    }
  }
  return value{}
}

func (v value) Bool() bool     { return v.content.(bool) }
func (v value) Float() float64 { return v.content.(float64) }
func (v value) String() string { return v.content.(string) }
