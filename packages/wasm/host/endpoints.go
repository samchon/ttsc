package host

import (
  "context"
  "fmt"
  "slices"
  "strconv"
  "sync"
)

// Option is one property of an endpoint request.
//
// Value is a string, a bool or a float64, the scalars a JavaScript options
// object can carry. A value of another type is treated as absent.
//
// @evidence contracts/common.md#principled-implementation The three Go types are the exact images of JavaScript's string, boolean and number.
// @evidence contracts/common.md#clear-and-simple-design A name and a value describe every request, so no endpoint needs a request type of its own.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An unsupported value stays absent instead of being printed into a guessed string.
// @evidence contracts/common.md#meaningful-documentation The comment lists the accepted types and what happens to others.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Option is a data type and acquires no handle, task or retained state.
// @evidenceExclude contracts/performance.md#efficient-algorithms Option is a data type and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Option is a data type and coordinates no shared or repeated computation.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Option is a data type and performs no native filesystem, path or process operation.
type Option struct {
  // Name is the property name.
  Name string

  // Value is a string, a bool or a float64.
  Value any
}

// Options are the properties of one endpoint request in the caller's order,
// which a plugin receives as the order of its arguments.
//
// @evidence contracts/common.md#principled-implementation A slice keeps the property order that a Go map would lose.
// @evidence contracts/common.md#clear-and-simple-design Private readers give every endpoint the same rule for absent and mistyped properties.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A mistyped property reads as absent and reaches the endpoint's own error message.
// @evidence contracts/common.md#meaningful-documentation The comment states why the order matters.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Options belong to one request and are not retained.
// @evidenceExclude contracts/performance.md#efficient-algorithms A request has a handful of properties, which one scan reads.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Options are a data type and coordinate no shared or repeated computation.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Options carry values; the endpoint that reads a path resolves it.
type Options []Option

// text reads a string property. It is "" when absent or not a string.
func (options Options) text(name string) string {
  value, _ := options.value(name).(string)
  return value
}

// number reads a number property and reports whether there is one.
func (options Options) number(name string) (float64, bool) {
  value, ok := options.value(name).(float64)
  return value, ok
}

func (options Options) value(name string) any {
  for _, option := range options {
    if option.Name == name {
      return option.Value
    }
  }
  return nil
}

// argv translates the options into CLI-shaped arguments: `--key=value` for a
// string or number and `--key` for true. False is omitted, as are `name` and
// `command`, which the host consumes itself.
func (options Options) argv() []string {
  out := []string{}
  for _, option := range options {
    if option.Name == "name" || option.Name == "command" {
      continue
    }
    switch value := option.Value.(type) {
    case string:
      out = append(out, "--"+option.Name+"="+value)
    case bool:
      if value {
        out = append(out, "--"+option.Name)
      }
    case float64:
      // 'f' with the shortest precision that round-trips keeps an integer such
      // as 1234567 as "1234567"; `%v` would spell it "1.234567e+06".
      out = append(out, "--"+option.Name+"="+strconv.FormatFloat(value, 'f', -1, 64))
    }
  }
  return out
}

// Response is the envelope every endpoint returns: the exit code and streams
// of a command, and a JSON payload when the endpoint has one.
//
// @evidence contracts/common.md#principled-implementation One envelope mirrors ITtscResult, so a caller handles every endpoint in one way.
// @evidence contracts/common.md#clear-and-simple-design APIResult is embedded instead of repeating its exit code and streams.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A failed request keeps an empty payload and explains itself on Stderr.
// @evidence contracts/common.md#meaningful-documentation The comments state when the payload is present and how it is encoded.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Response is a data type and acquires no handle, task or retained state.
// @evidenceExclude contracts/performance.md#efficient-algorithms Response is a data type and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Response is a data type and coordinates no shared or repeated computation.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Response is a data type and performs no native filesystem, path or process operation.
type Response struct {
  APIResult

  // Result is the JSON payload, or "" for a failure and for a plugin.
  Result string `json:"result"`
}

// API answers the endpoints of one host inside the process.
//
// Expose binds one API to JavaScript. A native program can call the same
// endpoints directly, without a JavaScript runtime.
//
// @evidence contracts/common.md#principled-implementation Requests and responses are plain Go values, so the endpoint decisions do not depend on syscall/js.
// @evidence contracts/common.md#clear-and-simple-design One value owns the plugins and the snapshots; the JavaScript binding only converts values and settles promises.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The browser and a native caller run the same endpoint code, with no test-only path.
// @evidence contracts/common.md#meaningful-documentation The comment names both users of the type.
// @evidence contracts/performance.md#bound-retention-and-release-resources An API retains the Program of each snapshot until releaseSnapshot, whose number has no fixed bound, and the parsed files of its last loaded Program.
// @evidenceExclude contracts/performance.md#efficient-algorithms API groups state; its endpoints choose the processing strategy.
// @evidence contracts/performance.md#reuse-equivalent-work A snapshot keeps one loaded Program for every later query of its handle, and all requests share the files that did not change.
// @evidenceExclude contracts/portability.md#os-neutral-implementation API holds in-memory state; the driver owns filesystem access.
type API struct {
  plugins map[string]Plugin
  names   []string
  files   *ParsedFiles

  snapshotsMu sync.RWMutex
  snapshots   map[string]*snapshotEntry
  handles     uint64
}

// endpoints maps each endpoint name to its implementation.
var endpoints = map[string]func(*API, Options) Response{
  "build":               projectEndpoint(build),
  "check":               projectEndpoint(check),
  "transform":           projectEndpoint(transform),
  "plugin":              (*API).plugin,
  "snapshot":            (*API).snapshot,
  "releaseSnapshot":     (*API).releaseSnapshot,
  "snapshots":           (*API).listSnapshots,
  "getSourceFiles":      (*API).getSourceFiles,
  "getSourceFileText":   (*API).getSourceFileText,
  "getDiagnostics":      (*API).getDiagnostics,
  "getNodeAtPosition":   (*API).getNodeAtPosition,
  "getTypeAtPosition":   (*API).getTypeAtPosition,
  "getSymbolAtPosition": (*API).getSymbolAtPosition,
}

// NewAPI registers the plugins of a configuration. Nil plugins and plugins
// without a name are skipped; two plugins with one name are an error.
//
// @evidence contracts/common.md#principled-implementation The name is the only dispatch key, so a second plugin with the same name is a configuration error.
// @evidence contracts/common.md#clear-and-simple-design Registration happens once and leaves a lookup map and the names in their given order.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A duplicate is returned as an error instead of silently replacing the first plugin.
// @evidence contracts/common.md#meaningful-documentation The comment states what is skipped and what fails.
// @evidence contracts/performance.md#efficient-algorithms Each plugin is visited once with one map lookup.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Registration runs once for each host.
// @evidence contracts/performance.md#bound-retention-and-release-resources The API retains the given plugins for its own lifetime.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Registration touches no native path or process.
func NewAPI(cfg Config) (*API, error) {
  api := &API{
    plugins:   map[string]Plugin{},
    names:     []string{},
    files:     newParsedFiles(),
    snapshots: map[string]*snapshotEntry{},
  }
  for _, plugin := range cfg.Plugins {
    if plugin == nil {
      continue
    }
    name := plugin.Name()
    if name == "" {
      continue
    }
    if _, duplicate := api.plugins[name]; duplicate {
      return nil, fmt.Errorf("duplicate plugin name %q", name)
    }
    api.plugins[name] = plugin
    api.names = append(api.names, name)
  }
  return api, nil
}

// Plugins returns the registered plugin names in registration order.
//
// @evidence contracts/common.md#principled-implementation A copy keeps the caller from changing the registration.
// @evidence contracts/common.md#clear-and-simple-design The names were collected during registration, in its order.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Only registered plugins are listed.
// @evidence contracts/common.md#meaningful-documentation The comment states the order.
// @evidenceExclude contracts/performance.md#efficient-algorithms It copies one short slice.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work It returns a stored value.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the returned slice.
// @evidenceExclude contracts/portability.md#os-neutral-implementation It touches no native path or process.
func (api *API) Plugins() []string {
  return slices.Clone(api.names)
}

// Call runs one endpoint and returns its envelope. An unknown endpoint is a
// usage error with code 2. A panic of a plugin reaches the caller.
//
// Calls may run concurrently. Queries of one snapshot take turns, because they
// share its checker.
//
// @evidence contracts/common.md#principled-implementation One table selects the endpoint, and the JavaScript binding installs the same table.
// @evidence contracts/common.md#clear-and-simple-design Every endpoint has the same signature, so dispatch is one lookup.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown name is reported instead of answering an empty success.
// @evidence contracts/common.md#meaningful-documentation The paragraphs state the error code, panics and concurrency.
// @evidenceExclude contracts/performance.md#efficient-algorithms Dispatch is one map lookup; the endpoint owns its work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call is its own request; snapshots own reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Call retains nothing; the snapshot endpoints own their entries.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Dispatch touches no native path; the driver resolves the project.
func (api *API) Call(endpoint string, options Options) Response {
  run, ok := endpoints[endpoint]
  if !ok {
    return failure(2, fmt.Sprintf("host: unknown endpoint %q", endpoint))
  }
  return run(api, options)
}

// projectEndpoint wraps build, check or transform into the envelope.
func projectEndpoint(run func(files *ParsedFiles, cwd, tsconfig string) ([]byte, int, error)) func(*API, Options) Response {
  return func(api *API, options Options) Response {
    cwd := options.text("cwd")
    if cwd == "" {
      return failure(2, "host: \"cwd\" is required")
    }
    data, code, err := run(api.files, cwd, tsconfigOption(options))
    if err != nil {
      return failure(code, err.Error())
    }
    return Response{APIResult: APIResult{Code: code}, Result: string(data)}
  }
}

// plugin routes `{ name, command, ...options }` to the registered plugin.
func (api *API) plugin(options Options) Response {
  name := options.text("name")
  plugin, ok := api.plugins[name]
  if !ok {
    return failure(2, fmt.Sprintf("host: unknown plugin %q", name))
  }
  return Response{APIResult: invoke(
    context.Background(),
    plugin,
    options.text("command"),
    options.argv(),
    api.files,
  )}
}

func tsconfigOption(options Options) string {
  if tsconfig := options.text("tsconfig"); tsconfig != "" {
    return tsconfig
  }
  return "tsconfig.json"
}

// failure is the envelope of a request that has no payload.
func failure(code int, message string) Response {
  return Response{APIResult: APIResult{Code: code, Stderr: message + "\n"}}
}
