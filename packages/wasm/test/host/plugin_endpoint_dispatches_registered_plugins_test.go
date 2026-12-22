package host_test

import (
  "fmt"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestPluginEndpointDispatchesRegisteredPlugins verifies registration and the
// CLI-shaped argument vector that a plugin receives.
//
// Numbers are the branch that can silently corrupt a value: formatting a float
// with the default verb spells 1234567 as "1.234567e+06", which no plugin flag
// parser reads back as the integer the caller passed.
//
//  1. Register two plugins beside a nil one and one without a name.
//  2. Dispatch strings, integers on both sides of the exponent threshold, a
//     fraction, a negative, true, false and an unsupported value.
//  3. Dispatch to an unregistered name and to an unknown endpoint, and register
//     one name twice.
//
// @evidence contracts/testing.md#behavioral-verification Calls NewAPI, Plugins and Call and compares names, exit code, streams and the exact ordered arguments, so a wrong number format, a forwarded name or command, a lost flag or a replaced plugin fails.
// @evidence contracts/testing.md#independent-expectations The expected flags are the documented translation (string and number as --key=value, true as --key, everything else omitted); 1234567 and 100000000 are written out because a flag parser reads integers, not exponent notation.
// @evidence contracts/testing.md#distinguishing-cases Every scalar kind, an unsupported value, skipped registrations, an unregistered plugin, an unknown endpoint and a duplicate name have separate outcomes.
// @evidence contracts/testing.md#execution-ownership Runs the endpoint code in the native test process with a plugin double that echoes its invocation; TestBindingInstallsOneAPIAndSignalsItsPage owns what JavaScript passes and receives.
func TestPluginEndpointDispatchesRegisteredPlugins(t *testing.T) {
  echo := invocationPlugin{name: "echo", run: func(invocation *host.PluginInvocation) int {
    fmt.Fprintf(invocation.Stdout, "%q %q", invocation.Command, invocation.Args)
    fmt.Fprint(invocation.Stderr, "echoed")
    return 7
  }}
  api, err := host.NewAPI(host.Config{Plugins: []host.Plugin{
    echo,
    nil,
    invocationPlugin{},
    invocationPlugin{name: "other"},
  }})
  if err != nil {
    t.Fatal(err)
  }
  if names := api.Plugins(); !slices.Equal(names, []string{"echo", "other"}) {
    t.Fatalf("registered names = %q", names)
  }

  got := api.Call("plugin", host.Options{
    {Name: "name", Value: "echo"},
    {Name: "tsconfig", Value: "a.json"},
    {Name: "command", Value: "run"},
    {Name: "cwd", Value: "/work"},
    {Name: "label", Value: "x y"},
    {Name: "count", Value: 1234567.0},
    {Name: "big", Value: 100000000.0},
    {Name: "ratio", Value: 0.5},
    {Name: "negative", Value: -3.0},
    {Name: "on", Value: true},
    {Name: "off", Value: false},
    {Name: "unset", Value: nil},
  })
  want := host.Response{APIResult: host.APIResult{
    Code: 7,
    Stdout: fmt.Sprintf("%q %q", "run", []string{
      "--tsconfig=a.json",
      "--cwd=/work",
      "--label=x y",
      "--count=1234567",
      "--big=100000000",
      "--ratio=0.5",
      "--negative=-3",
      "--on",
    }),
    Stderr: "echoed",
  }}
  if got != want {
    t.Fatalf("plugin response = %#v, want %#v", got, want)
  }

  unknown := api.Call("plugin", host.Options{{Name: "name", Value: "missing"}})
  if unknown.Code != 2 || unknown.Stdout != "" || unknown.Stderr != "host: unknown plugin \"missing\"\n" {
    t.Fatalf("unknown plugin response = %#v", unknown)
  }
  endpoint := api.Call("missing", nil)
  if endpoint.Code != 2 || endpoint.Stderr != "host: unknown endpoint \"missing\"\n" {
    t.Fatalf("unknown endpoint response = %#v", endpoint)
  }
  if _, err := host.NewAPI(host.Config{Plugins: []host.Plugin{echo, echo}}); err == nil ||
    err.Error() != "duplicate plugin name \"echo\"" {
    t.Fatalf("duplicate registration error = %v", err)
  }
}
