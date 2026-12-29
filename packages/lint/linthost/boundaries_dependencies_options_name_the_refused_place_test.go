package linthost

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestBoundariesDependenciesOptionsNameTheRefusedPlace verifies that a refused
// option of `boundaries/dependencies` is named by its path in the options.
//
// Selectors nest in policies, effects and arrays. A message without the place
// leaves the reader to search a long configuration.
//
//  1. Give one malformed value at each place that the options have.
//  2. Require the message with the path of exactly that value.
//  3. Accept the same places with well-formed values, and a text or a boolean
//     that is null.
//
// @evidence contracts/testing.md#behavioral-verification The registered rule's ValidateOptions reads each authored object and its error text is compared.
// @evidence contracts/testing.md#independent-expectations The declared option types decide which values are malformed, and the authored nesting gives each path.
// @evidence contracts/testing.md#distinguishing-cases Wrong kinds, a null list, empty and repeated entries and unknown names appear at every level, beside one valid object that uses every place and one whose texts and booleans are null.
// @evidence contracts/testing.md#execution-ownership The Test decodes JSON in the lint Go process and starts no Program.
func TestBoundariesDependenciesOptionsNameTheRefusedPlace(t *testing.T) {
  validator := LookupRule("boundaries/dependencies").(ruleOptionsValidator)
  policy := func(fields string) string { return `{"policies":[{"allow":"app",` + fields + `}]}` }
  effect := func(value string) string { return `{"policies":[{"from":"app","allow":` + value + `}]}` }
  element := func(fields string) string {
    return `{"elements":[{"type":"app","pattern":"src/**"},{"type":"ui","pattern":"ui/**",` + fields + `}]}`
  }
  const selector = " must be a string, object, or array of selectors"
  const list = " must be a string or array of strings"
  for _, row := range []struct{ options, want string }{
    {`null`, "options must be an object"},
    {`{"default":1}`, "default must be a string"},
    {`{"default":null}`, `option "default" must be "allow" or "disallow"`},
    {`{"message":1}`, "message must be a string"},
    {`{"checkUnknownLocals":1}`, "checkUnknownLocals must be a boolean"},
    {`{"checkInternals":1}`, "checkInternals must be a boolean"},
    {`{"elements":null}`, "elements must be an array"},
    {`{"elements":["app"]}`, "elements[0] must be an object"},
    {`{"elements":[{"type":1,"pattern":"src/**"}]}`, "elements[0].type must be a string"},
    {`{"elements":[{"type":"app","pattern":""}]}`, `elements[0] requires non-empty "type" and "pattern"`},
    {element(`"root":"ui"`), `elements[1]: unknown option "root"`},
    {element(`"entry":""`), "elements[1].entry must not be empty"},
    {element(`"entry":[]`), "elements[1].entry must not be empty"},
    {element(`"private":["a","b","a"]`), `elements[1].private contains duplicate value "a"`},
    {`{"policies":[1]}`, "policies[0] must be an object"},
    {policy(`"allows":"app"`), `policies[0]: unknown option "allows"`},
    {policy(`"message":1`), "policies[0].message must be a string"},
    {policy(`"importKind":1`), "policies[0].importKind must be a string"},
    {policy(`"from":1`), "policies[0].from" + selector},
    {policy(`"from":""`), "policies[0].from must not be empty"},
    {policy(`"from":[]`), "policies[0].from must not be empty"},
    {policy(`"to":null`), "policies[0].to" + selector},
    {policy(`"to":["app",["ui",2]]`), "policies[0].to[1][1]" + selector},
    {policy(`"to":{"type":1}`), "policies[0].to.type" + list},
    {policy(`"to":{"origin":1}`), "policies[0].to.origin" + list},
    {policy(`"to":{"source":1}`), "policies[0].to.source" + list},
    {policy(`"to":{"path":1}`), "policies[0].to.path" + list},
    {policy(`"to":{"path":null}`), "policies[0].to.path" + list},
    {policy(`"to":{"path":["a",null]}`), "policies[0].to.path[1] must not be empty"},
    {policy(`"to":{"path":["a",1]}`), "policies[0].to.path[1] must be a string"},
    {policy(`"to":{"entry":1}`), "policies[0].to.entry must be a boolean"},
    {policy(`"to":{"private":1}`), "policies[0].to.private must be a boolean"},
    {policy(`"to":{"unknown":1}`), "policies[0].to.unknown must be a boolean"},
    {policy(`"dependency":"value"`), "policies[0].dependency must be an object"},
    {policy(`"dependency":[]`), "policies[0].dependency must not be empty"},
    {policy(`"dependency":[{},{"kinds":"value"}]`), `policies[0].dependency[1]: unknown option "kinds"`},
    {policy(`"dependency":{"source":1}`), "policies[0].dependency.source" + list},
    {policy(`"dependency":{"nodeKind":1}`), "policies[0].dependency.nodeKind" + list},
    {policy(`"dependency":{"specifiers":1}`), "policies[0].dependency.specifiers" + list},
    {effect(`1`), "policies[0].allow" + selector},
    {effect(`[]`), "policies[0].allow must not be empty"},
    {effect(`["ui",{"to":"app","kind":"value"}]`), `policies[0].allow[1]: unknown option "kind"`},
    {effect(`{"from":1}`), "policies[0].allow.from" + selector},
    {effect(`{"to":1}`), "policies[0].allow.to" + selector},
    {effect(`{"dependency":1}`), "policies[0].allow.dependency must be an object"},
  } {
    err := validator.ValidateOptions(json.RawMessage(row.options))
    if err == nil || !strings.HasSuffix(err.Error(), row.want) {
      t.Errorf("%s is refused with %v, want %q", row.options, err, row.want)
    }
  }
  const valid = `{
    "elements":[{"type":"app","pattern":"src/**","entry":["index.ts","main.ts"],"private":"own/**"}],
    "message":"no","checkUnknownLocals":true,"checkInternals":false,
    "rules":[{
      "from":["app",{"type":"ui","origin":"local","source":"src/**","path":"a.ts","entry":true,"private":false,"unknown":false}],
      "to":"app","message":"no","importKind":"type",
      "dependency":[{"kind":["value","*"],"source":"a","nodeKind":"ImportCall","specifiers":["a","b"]}],
      "allow":["ui",{"from":"app","to":["ui"],"dependency":{"kind":"typeof"}}]
    }]
  }`
  // A text or a boolean that is null counts as absent.
  absent := `{"message":null,"checkAllOrigins":null,"policies":[{"to":{"entry":null},"allow":"app","message":null}]}`
  for _, options := range []string{``, `{}`, `{"elements":[],"policies":[]}`, absent, valid} {
    if err := validator.ValidateOptions(json.RawMessage(options)); err != nil {
      t.Errorf("%s is refused with %v", options, err)
    }
  }
}
