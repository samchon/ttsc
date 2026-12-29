declare const Declared: () => JSX.Element;

// Positive: capitalized tag that nothing declares.
// expect: react/jsx-no-undef error
const a = <Missing />;

// Positive: capitalized tag inside a paired element, still undeclared.
const b = (
  // expect: react/jsx-no-undef error
  <AlsoMissing>
    text
  </AlsoMissing>
);

// Negative: lowercase tags are intrinsic HTML.
const c = <div>hello</div>;

// Negative: capitalized tag with a matching declaration in the file.
const d = <Declared />;

// Negative: a member of a declared object.
declare const Group: { Item: () => JSX.Element };
const e = <Group.Item />;

// Positive: a member of an object that nothing declares.
// expect: react/jsx-no-undef error
const f = <Absent.Item />;

// Positive: a component that only another function declares.
const g = (Inner: () => JSX.Element) => <Inner />;
// expect: react/jsx-no-undef error
const h = <Inner />;

JSON.stringify({ a, b, c, d, e, f, g, h });
