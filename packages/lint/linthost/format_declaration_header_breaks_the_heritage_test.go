package linthost

import "testing"

// TestFormatDeclarationHeaderBreaksTheHeritage verifies the layout of the type
// parameters and clauses in the header of a class or interface.
//
// A header that fits stays on one line. Otherwise its type parameters, its
// clauses or the type arguments of its single base break, and the brace of a
// class with a body goes to its own line under broken clauses.
//
//  1. Write headers that fit, that miss the width by one column, that break
//     once and that break into one name per line.
//  2. Add the headers the rule leaves: commented, or with nothing to break.
//  3. Run the rule alone and require the laid out text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand in Prettier's layout.
// @evidence contracts/testing.md#distinguishing-cases Two headers differ by one column around the width. An interface and a class with the same clauses place the brace differently, as do an empty body and a filled one. The exact CRLF texts reject a line feed alone.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatDeclarationHeaderBreaksTheHeritage(t *testing.T) {
  const (
    narrow     = `{"printWidth":50,"tabWidth":2}`
    wide       = `{"printWidth":80,"tabWidth":2}`
    narrowCRLF = `{"printWidth":50,"tabWidth":2,"endOfLine":"crlf"}`
    wideCRLF   = `{"printWidth":80,"tabWidth":2,"endOfLine":"crlf"}`
  )
  assertFormatRuleCases(t, "format/declaration-header", []formatRuleCase{
    {name: "broken header that fits", options: wide, src: "interface F\n  extends A {\n  a: number;\n}\n", want: "interface F extends A {\n  a: number;\n}\n"},
    {
      name:    "empty body one column too wide",
      options: wide,
      src:     "interface I extends Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, Bbbbbbbbbbbbbbbbbbbb {}\n",
      want:    "interface I\n  extends Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, Bbbbbbbbbbbbbbbbbbbb {}\n",
    },
    {name: "empty body at the width", options: wide, src: "interface I extends Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, Bbbbbbbbbbbbbbbbbbbb {}\n"},

    // One clause with several types.
    {
      name:    "interface clause on one line",
      options: wide,
      src:     "interface Iiiiiiiiiiiiiiiiii extends Firstttttttttttttttt, Secondddddddddddddddd, Third {\n  x: number;\n}\n",
      want:    "interface Iiiiiiiiiiiiiiiiii\n  extends Firstttttttttttttttt, Secondddddddddddddddd, Third {\n  x: number;\n}\n",
    },
    {
      name:    "interface clause with a line per type",
      options: narrow,
      src:     "interface B extends First, Second, Third, Fourth, Fifth, Sixth {\n  a: number;\n}\n",
      want:    "interface B\n  extends\n    First,\n    Second,\n    Third,\n    Fourth,\n    Fifth,\n    Sixth {\n  a: number;\n}\n",
    },
    {
      name:    "interface clause under crlf",
      options: narrowCRLF,
      src:     "interface B extends First, Second, Third, Fourth, Fifth, Sixth {\r\n  a: number;\r\n}\r\n",
      want:    "interface B\r\n  extends\r\n    First,\r\n    Second,\r\n    Third,\r\n    Fourth,\r\n    Fifth,\r\n    Sixth {\r\n  a: number;\r\n}\r\n",
    },
    {
      name:    "class clause on one line",
      options: wide,
      src:     "class Booooooooooooooo implements Firstttttttttttttttt, Secondddddddddddddddd, Third {\n  x = 1;\n}\n",
      want:    "class Booooooooooooooo\n  implements Firstttttttttttttttt, Secondddddddddddddddd, Third\n{\n  x = 1;\n}\n",
    },
    {
      name:    "class clause with a line per type",
      options: wide,
      src:     "class Booooooooooooooo implements Firstttttttttttttttt, Secondddddddddddddddd, Thirddddddddddddddddd, Fourthhhhhhhhhhhhhhh {\n  x = 1;\n}\n",
      want:    "class Booooooooooooooo\n  implements\n    Firstttttttttttttttt,\n    Secondddddddddddddddd,\n    Thirddddddddddddddddd,\n    Fourthhhhhhhhhhhhhhh\n{\n  x = 1;\n}\n",
    },

    // Two clauses.
    {
      name:    "two clauses",
      options: narrow,
      src:     "class C extends Base implements First, Second, Third, Fourth {\n  a = 1;\n}\n",
      want:    "class C\n  extends Base\n  implements First, Second, Third, Fourth\n{\n  a = 1;\n}\n",
    },
    {
      name:    "two clauses under crlf",
      options: narrowCRLF,
      src:     "class C extends Base implements First, Second, Third, Fourth {\r\n  a = 1;\r\n}\r\n",
      want:    "class C\r\n  extends Base\r\n  implements First, Second, Third, Fourth\r\n{\r\n  a = 1;\r\n}\r\n",
    },
    {
      name:    "two clauses above an empty body",
      options: wide,
      src:     "export class Fooooooooooo extends Baaaaaaaaaar implements Iiiiiiiiii, Jjjjjjjjjj {}\n",
      want:    "export class Fooooooooooo\n  extends Baaaaaaaaaar\n  implements Iiiiiiiiii, Jjjjjjjjjj {}\n",
    },

    {
      name:    "last clause at the width with an empty body",
      options: `{"printWidth":29}`,
      src:     "class C extends Base implements First, Second {}\n",
      want:    "class C\n  extends Base\n  implements First, Second {}\n",
    },
    {
      name:    "last clause one column too wide with an empty body",
      options: `{"printWidth":28}`,
      src:     "class C extends Base implements First, Second {}\n",
      want:    "class C\n  extends Base\n  implements\n    First,\n    Second {}\n",
    },

    // Type parameters and arguments.
    {
      name:    "type parameters",
      options: narrow,
      src:     "interface D<TKey extends string, TValue extends object> extends Base<TKey> {\n  a: number;\n}\n",
      want:    "interface D<\n  TKey extends string,\n  TValue extends object,\n> extends Base<TKey> {\n  a: number;\n}\n",
    },
    {
      name:    "default of a type parameter",
      options: narrow,
      src:     "class E<TVeryLongTypeParam extends SomeConstraint = DefaultType> {\n  a = 1;\n}\n",
      want:    "class E<\n  TVeryLongTypeParam extends SomeConstraint =\n    DefaultType,\n> {\n  a = 1;\n}\n",
    },
    {
      name:    "default of a type parameter under crlf",
      options: narrowCRLF,
      src:     "class E<TVeryLongTypeParam extends SomeConstraint = DefaultType> {\r\n  a = 1;\r\n}\r\n",
      want:    "class E<\r\n  TVeryLongTypeParam extends SomeConstraint =\r\n    DefaultType,\r\n> {\r\n  a = 1;\r\n}\r\n",
    },
    {
      name:    "type arguments of the only base",
      options: wide,
      src:     "export class KafkaRequestSerializer implements Serializer<any, KafkaRequest | Promise<KafkaRequest>> {\n  serialize() {}\n}\n",
      want:    "export class KafkaRequestSerializer implements Serializer<\n  any,\n  KafkaRequest | Promise<KafkaRequest>\n> {\n  serialize() {}\n}\n",
    },
    {
      name:    "type arguments of the only base under crlf",
      options: wideCRLF,
      src:     "export class KafkaRequestSerializer implements Serializer<any, KafkaRequest | Promise<KafkaRequest>> {\r\n  serialize() {}\r\n}\r\n",
      want:    "export class KafkaRequestSerializer implements Serializer<\r\n  any,\r\n  KafkaRequest | Promise<KafkaRequest>\r\n> {\r\n  serialize() {}\r\n}\r\n",
    },

    {
      name:    "type parameters without a trailing comma",
      options: `{"printWidth":50,"tabWidth":2,"trailingComma":"none"}`,
      src:     "interface D<TKeyVeryLong extends string, TValue> extends Base<TKeyVeryLong> {\n  a: number;\n}\n",
      want:    "interface D<\n  TKeyVeryLong extends string,\n  TValue\n> extends Base<TKeyVeryLong> {\n  a: number;\n}\n",
    },

    // The comma behind a parameter counts, where the list has one.
    {
      name:    "default at the width and one column past it",
      options: narrow,
      src:     "class E<TVeryLongTypeParam extends SomeConstraint = Dfl, UVeryLongTypeParam extends SomeConstraint = Dflt> {\n  a = 1;\n}\n",
      want:    "class E<\n  TVeryLongTypeParam extends SomeConstraint = Dfl,\n  UVeryLongTypeParam extends SomeConstraint =\n    Dflt,\n> {\n  a = 1;\n}\n",
    },
    {
      name:    "last default at the width without a comma",
      options: `{"printWidth":50,"tabWidth":2,"trailingComma":"none"}`,
      src:     "class E<T, TVeryLongTypeParam extends SomeConstraint = Dflt> {\n  a = 1;\n}\n",
      want:    "class E<\n  T,\n  TVeryLongTypeParam extends SomeConstraint = Dflt\n> {\n  a = 1;\n}\n",
    },

    // Only the qualified base of an interface takes its own line.
    {
      name:    "qualified base behind type parameters",
      options: narrow,
      src: "interface D<TKey extends string, TValue> extends N.Base {\n  a: 1;\n}\n" +
        "interface E<TKey extends string, TValue> extends N.Base<TKey> {\n  a: 1;\n}\n" +
        "class F<TKey extends string, TValue extends 1> extends N.Base {\n  a = 1;\n}\n",
      want: "interface D<\n  TKey extends string,\n  TValue,\n>\n  extends N.Base {\n  a: 1;\n}\n" +
        "interface E<\n  TKey extends string,\n  TValue,\n> extends N.Base<TKey> {\n  a: 1;\n}\n" +
        "class F<\n  TKey extends string,\n  TValue extends 1,\n> extends N.Base {\n  a = 1;\n}\n",
    },

    {
      name:    "type parameter constrained by an object type",
      options: narrow,
      src:     "interface D<TKey extends { a: number }, TValue extends object> {\n  b: number;\n}\n",
      want:    "interface D<\n  TKey extends { a: number },\n  TValue extends object,\n> {\n  b: number;\n}\n",
    },

    {
      name:    "type arguments of an extended base",
      options: narrow,
      src:     "class A extends Base<FirstArgument, SecondArgument> {\n  a = 1;\n}\ninterface B extends Base<FirstArgument, SecondArgument> {\n  a: 1;\n}\n",
      want:    "class A extends Base<\n  FirstArgument,\n  SecondArgument\n> {\n  a = 1;\n}\ninterface B extends Base<\n  FirstArgument,\n  SecondArgument\n> {\n  a: 1;\n}\n",
    },

    // A string that holds the marks of a comment is none.
    {
      name:    "address in a type argument and a type parameter",
      options: narrow,
      src: "class A extends Base<\"https://localhost\", SecondArgument> {\n  a = 1;\n}\n" +
        "interface B<TKey extends `/*${string}`, TValue extends object> {\n  a: 1;\n}\n" +
        "class C extends mixin(\"https://a\") implements First, Second {\n  a = 1;\n}\n",
      want: "class A extends Base<\n  \"https://localhost\",\n  SecondArgument\n> {\n  a = 1;\n}\n" +
        "interface B<\n  TKey extends `/*${string}`,\n  TValue extends object,\n> {\n  a: 1;\n}\n" +
        "class C\n  extends mixin(\"https://a\")\n  implements First, Second\n{\n  a = 1;\n}\n",
    },

    // The breaks keep the indentation of the declaration.
    {
      name:    "headers in a namespace",
      options: narrow,
      src: "namespace N {\n" +
        "  class C extends Base implements First, Second, Third, Fourth {\n    a = 1;\n  }\n" +
        "  class Kafka implements Serializer<any, KafkaRequest | Promise<KafkaRequest>> {\n    a = 1;\n  }\n" +
        "  interface D<TKey extends string, TValue extends object> {\n    a: number;\n  }\n" +
        "}\n",
      want: "namespace N {\n" +
        "  class C\n    extends Base\n    implements First, Second, Third, Fourth\n  {\n    a = 1;\n  }\n" +
        "  class Kafka implements Serializer<\n    any,\n    KafkaRequest | Promise<KafkaRequest>\n  > {\n    a = 1;\n  }\n" +
        "  interface D<\n    TKey extends string,\n    TValue extends object,\n  > {\n    a: number;\n  }\n" +
        "}\n",
    },

    // The indentation options.
    {
      name:    "four spaces",
      options: `{"printWidth":50,"tabWidth":4}`,
      src:     "interface B extends First, Second, Third, Fourth, Fifth, Sixth {}\n",
      want:    "interface B\n    extends\n        First,\n        Second,\n        Third,\n        Fourth,\n        Fifth,\n        Sixth {}\n",
    },
    {
      name:    "tabs",
      options: `{"printWidth":50,"tabWidth":4,"useTabs":true}`,
      src:     "interface B extends First, Second, Third, Fourth, Fifth, Sixth {}\n",
      want:    "interface B\n\textends\n\t\tFirst,\n\t\tSecond,\n\t\tThird,\n\t\tFourth,\n\t\tFifth,\n\t\tSixth {}\n",
    },

    // Left alone although too wide.
    {name: "comment in front", options: wide, src: "/* c */ interface F extends A{}\n", want: "/* c */ interface F extends A {}\n"},
    {name: "comment ending in front", options: wide, src: "/* c\nd */ interface F extends A{}\n", want: "/* c\nd */ interface F extends A {}\n"},
    {name: "other code in front", options: narrow, src: "const a = 1; class C extends Base implements First, Second, Third{}\n"},
    {name: "name on the next line", options: narrow, src: "class\n  Foo extends Base implements First, Second, Third, Fourth {\n  a = 1;\n}\n"},
    {name: "class without a name", options: narrow, src: "export default class extends Base implements First, Second, Third {\n  a = 1;\n}\n"},
    {name: "base across lines", options: narrow, src: "interface A extends First<{\n  a: number;\n}>, SecondParentName, ThirdParentName, Fourth {}\n"},
    {name: "type parameter across lines", options: narrow, src: "interface A<TKeyVeryLong extends {\n  a: number;\n}> extends FirstParentName, SecondParentName {}\n"},
    {name: "comment", options: narrow, src: "interface Bbbbbbbbbbbb /* note */ extends FirstParentName, SecondParentName, Third {\n  a: number;\n}\n"},
    {name: "comment between type arguments", options: narrow, src: "class A extends Base<\"https://a\" /* note */, SecondArgument> {\n  a = 1;\n}\n"},
    {name: "comment between type parameters", options: narrow, src: "interface D<TKey extends string /* note */, TValue extends object> {\n  a: number;\n}\n"},
    {name: "comment before the brace", options: narrow, src: "interface Bbbbbbbbbbbb extends FirstParentName, SecondParentName /* note */ {\n  a: number;\n}\n"},
    {name: "type parameters and two clauses", options: narrow, src: "class C<TKeyVeryLong extends string> extends Base implements First, Second {\n  a = 1;\n}\n"},
    {name: "only base with one argument", options: wide, src: "export interface Foo extends Baseeeeeeeeeeeeeeeee<SomeVeryLongSingleTypeArgumentNameHere> {}\n"},
    {name: "only base", options: narrow, src: "interface A extends SomeReallyLongBaseInterfaceName<WithArgs> {\n  a: number;\n}\n"},
  })
}
