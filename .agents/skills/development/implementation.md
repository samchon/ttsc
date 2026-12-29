# Implementation

## One owner

Look for an existing operation before writing one, by what it decides as well as by its name. Choose methods under [optimization](../optimization/SKILL.md).

Decide each rule at one owner and read it there. Never re-implement another package's path identity, process handling, config loading, stored answers or syntax recognition beside its owner.

- When a consumer cannot reach the owner, move the rule to the lowest package that all consumers may import. Never copy it.
- When two copies differ, establish which one is right before joining them. Keep every guard that either copy had.
- Where TypeScript and Go both need a rule, keep one owner per language and hold both to the same cases.
- State a contract that two programs share, such as an envelope, an option or an environment name, in one place that both sides name.

Never hardcode results or special-case consumers, fixtures or projects. Moving or renaming such a constant leaves it hardcoded. Add public options only for existing uses.

Never replace or wrap a global, a prototype or another module's method at run time. Change it at its owner.

## Responsibility

- Give each file, type and function one reason to change. Divide by responsibility, never by length alone.
- Separate decisions from effects such as file access, processes, timers and watches, so that a unit test reaches the decision with plain values.
- Keep state that changes together in one owner. Represent variants explicitly instead of fields valid only in some combinations.
- Enforce a required order of calls by types or one owning operation, never by a comment alone.
- Take a native fact, such as the platform or a folder's case policy, as an argument whose default is the running one.
- Delete code without a caller, layers that only forward and options nobody sets.

## Inputs

Trust declared types; callers match the contract. Never test a typed value for its type, shape or `NaN`. Decode external bytes, text and numbers by their grammar alone. Check only required domain conditions the types cannot express, once at the operation needing them.

Branch at runtime only to:

- narrow a declared union;
- choose an integer-dependent calculation;
- enforce a domain condition the types cannot express.

A node, symbol or type that the compiler may leave out is a declared union. Handle its absence.

## Legacy forms

Replace old forms and migrate readers together. Keep no legacy, deprecated or compatibility forms. Forms whose readers this repository cannot migrate, such as the public API and published config files, are not legacy.

Delete the files left unused in the same change.
