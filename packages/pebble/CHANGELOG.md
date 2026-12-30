# Changelog

All notable changes to the **pebble compiler** (`@harmoniclabs/pebble`) are documented in this file.

## Unreleased

### Optimizations

- **PV11 `case`-over-constant lowering for pairs/lists, native `dropList`, and void unit pushdown (`lowerPairsAndListsToCaseAndReturnRoot`, `introduceCaseForDualHeadTailAndReturnRoot`, `rewriteNativesAppliedToConstantsAndReturnRoot`, `rewriteToCaseOverConstAndReturnRoot`, `ExpressifyCtx`).**
  Added a post-`handleLetted` pass lowering `fstPair`/`sndPair` projections and dual/tail `headList`/`tailList` list accesses (tracking lexical aliases of hoisted forced builtins) to PV11 single-branch `case` terms, fixed `introduceCaseForDualHeadTailAndReturnRoot` to also destructure a function's own list parameters, kept the native PV11 `dropList` builtin for constant drops `>= 3` (including sparse Data struct field gaps `>= 3` in `ExpressifyCtx`), extended dense `equalsInteger` lowering to single-value `0`/`1` checks and already-lowered `IRCase` tails, and pushed void `case ... [unit]` continuations directly into `Constr 0 []` return leaves.
- **Prologue sinking & branch-local placement (`handleLetted`, `hoistPartialBuiltins`, `hoistFrequentConstants`, `compileIRToUPLC`).**
  Stopped floating closed recursive-scope bindings and entrypoint-spine pure bindings above failing `IRCase` guards, required single-path `maxPathCount >= 3` before globally hoisting partial builtins outside loops/helpers, enabled post-`handleRootRecursiveTerm` `delayHoists` sinking of recursive combinators into the branch that uses them, skipped hoisting 2-use error-only trace strings, and wrapped hoisted constants at their dominating `IRCase` branch.
- **Post-guard placement for partial and expensive bindings (`handleLetted`).**
  Stopped partial or expensive post-guard `IRLetted` bindings from floating above single-non-failing-branch `IRCase` guards in both the main LCA climb and per-branch `branchGroups` descent (with bounded `isSafeToEagerlyEvaluate` scrutinee checks), preventing unused or failing post-guard work from running before earlier `assert`/`if` guards.
- **Shared `tailList` spines for Data structs (`ExpressifyCtx`, `TirCaseExpr`).**
  Replaced quadratic independent `dropList(i, fields)` field extractions with shared `O(maxIdx)` chained `tailList` spines across single- and multi-constructor Data structs and `match` arms.
- **Trace-free `force(delay(x)) -> x` cancellation (`inlineSingleUseLetBindingsAndReturnRoot`).**
  Eliminated redundant `IRForced(IRDelayed(x))` pairs when neither node carries trace metadata.

### Fixes

- **Preserve CBV strictness in `inlineSingleUseLetBindings` and `loopResultIsForced`.**
  Prevented impure single-use let bindings from sinking into multi-branch `IRCase` continuations or conditional `IRDelayed` thunks, fixed `everyWayReads` continuation flow through non-terminating `if`/`match`/blocks (with `getNodeVarNames` memoization) so `void v;` forces fallible bindings before conditional branches, and unwrapped `IRFunc` branch continuations in `isSafeToEagerlyEvaluate` so failing multi-field `IRCase` arms are not misclassified as total.
- **Fix callee type-hint forwarding, optional `??` chaining, and `optionalsAsSop` nesting (`_compileCallExpr`, `_compileOptionalDefaultExpr`, `_compileDataEncodedConcreteType`).**
  Stopped forwarding call return `typeHint`s into callee compilation (preserving thunk/higher-order callee signatures), propagated optional contextual hints into the right-hand side of `??`, and honored `optionalsAsSop` on `T?` / `Optional<T>` while keeping `Optional` elements inside `List`/`LinearMap` data-encoded.
- **Preserve `is`-narrowed types on local `const` field accesses (`expressifyVars`).**
  Retained pre-expressify narrowed single-constructor struct types when lowering `TirPropAccessExpr` on `TirLettedExpr` bindings.
- **Backtrack `_visitedSops` during shared SoP `fromData`/`toData` lowering (`TirFromDataExpr`, `TirToDataExpr`).**
  Used `try`/`finally` when tracking `_visitedSops` so non-recursive runtime structs referenced from multiple fields or variants are not falsely rejected as recursive.
- **Evaluate struct `const`/`let` call initializers once (`PEBBLE_BUGS 97`).**
  Built single-constructor data-struct field extractors on the declared letted variable rather than duplicating `stmt.initExpr`, and shared struct-literal field values (`ExpressifyCtx.shareStructLiteralFields`), preventing double evaluation when both a field and the struct value itself are used.
- **Prevent wrong code in nested loops and shadowing lambdas (`PEBBLE_BUGS 92, 93`).**
  Gave loop-function parameters distinct internal names (`ExpressifyCtx.setFuncParamFor`), renamed nested lambda/loop declarations that shadow variables of enclosing functions (`AstScope.shadowsFunctionLocal`), and avoided re-resolving carried loop arguments in `expressifyForStmt`.
- **Support omitted `for` clauses and contextual-keyword assignments (`PEBBLE_BUGS 91, 94`).**
  Fixed `for( ; c; )` / `for( ;; )` compilation in `_compileForStmt` and allowed assignments starting with contextual keywords (`from`, `as`, `is`, `readonly`, `state`, etc.) in `Parser`.
- **Iterative stack-safe IR/UPLC walks for deep terms (`PEBBLE_BUGS 95, 90 in part`).**
  Added `IR/utils/iterativeTree.ts` (`hashDescendants`, `cloneIR`, `forEachPostOrder`), worklist-based `TirLettedExpr.toIR`, cached `TirLettedExpr.deps`, iterative `ToUplcCtx.convert`, `sanifyTree`, `removeUnusedVarsAndReturnRoot`, `handleRecursiveTerms`, `replaceHoistedWithLetted`, `getSortedLettedSet`, `eliminateDataRoundTripsAndReturnRoot`, `introduceCaseForDualHeadTailAndReturnRoot`, and non-quadratic `iterTree`.
- **Regression tests for sorted `TirWhileStmt.deps()` (`PEBBLE_BUGS 96`).**

## v0.7.1

Bugfix release fixing single-branch `IRCase` coalescing soundness and stale-binder hygiene in `coalesceSingleBranchCasesAndReturnRoot`.

### Fixes

- **Re-collect after `existingOuter` single-branch `IRCase` coalescing (`coalesceSingleBranchCasesAndReturnRoot`).**
  When coalescing an inner `IRCase` into an enclosing `existingOuter` case on the same variable substituted `occ.cont.params -> outerParams` and removed the inner binders, continuing in the same pass could visit stale `byVar` entries referencing eliminated symbols (leaving unbound variables and crashing `RemoveUnusedVarsCtx`). The pass now returns immediately so the outer fixpoint loop (cap raised `8 -> 256`) re-collects fresh scopes/occurrences, and processes inner cases deepest-first with a shadowing guard.
- **Arity tracking for `knownConstr0Fns` and `IRFunc` target normalization (`coalesceSingleBranchCasesAndReturnRoot`).**
  Tracked exact function arities in `knownConstr0Fns` so partial applications are not treated as returning `Constr 0`, and normalized `target` out of `IRFunc` into `fn.body` before checking `existingOuter` and strict evaluation to preserve CBV order.

## v0.7.0

`void <expr>;` statements with observable-effects-only optimization, default-on closed UPLC constant folding (4 KiB budget), generalized Plutus V3 IR/UPLC optimization passes, and IR/TIR scoping and recursion bug fixes.

### Language

- **`void <expr>;` statements (`VoidStmt` / `TirVoidStmt` / `TirVoidSeqExpr`).**
  Added explicit `void <expr>;` statements for evaluating expressions solely for observable side effects (assertions, runtime errors, and traces) while preserving demand-driven dead-code elimination for unused `const` bindings.
- **Interprocedural void-only function optimization (`optimizeVoidOnlyFunctions`).**
  Non-exported functions called exclusively via `void fn(...)` are automatically specialized to `void` return type with dead return-value computations eliminated while preserving all assertions, errors, and traces. Dual-use helpers (called in both `void` and value positions) remain untouched.

### Optimizations

- **Default-on closed UPLC constant folding (`foldClosedConstants: true`, `foldClosedConstantsExtraByteBudget: 4096`).**
  Enabled closed-redex constant folding by default in `productionUplcOptimizations` with a 4 KiB extra flat byte budget (25% of the 16 KiB mainnet tx limit), preserving source-map marks and `removeTraces` trace anchors while keeping folding disabled on 0-parameter unit tests (`pebble test`, `pebble debug`, `pebble profile`) and in `debugUplcOptimizations`.
- **Generalized UPLC IR & backend optimization passes.**
  Added `coalesceSingleBranchCasesAndReturnRoot`, `hoistFrequentConstantsAndReturnRoot`, `hoistLoopInvariantPartialBuiltinsAndReturnRoot`, `ensureUniqueBinderSymbols`, improved SAT/direct recursion in `handleRecursiveTerms`, deferred `Case(Constr 0)` multi-arg packing, and opt-in `factorColdBuiltinArgs` and `optimizeBindingLayout` (`scopeAndOrderBindingsAndReturnRoot`) passes.
- **Shared effect-free IR analysis (`isEffectFree`).**
  Unified pure/effect-free term analysis across `inlineSingleUseLetBindingsAndReturnRoot` and `removeUnusedVarsAndReturnRoot` so unused lambda parameters whose arguments may error or trace are never erroneously dropped.

### Fixes

- **Declaring-scope anchor for partial `IRLetted` bindings (`handleLetted`, `ExpressifyCtx`, `TirLettedExpr`).**
  Tagged `IRFunc` / `IRDelayed` nodes with `fnScopeSym` and `IRLetted` nodes with `declaringScope` (and loop-body `underConditional = true`), preventing partial bindings from floating above their declaring function/thunk or across conditional branches; fixed `allEagerFnScope` aggregation across multiple refs.
- **Invalidated cached `TirFuncExpr._deps` after `expressify`.**
  Cleared `TirFuncExpr._deps` via `invalidateDeps()` when `expressify` rewrites `func.body.stmts` in place, fixing missed transitive recursion detection in nested closures.
- **Parent-pointer hygiene in `coalesceSingleBranchCasesAndReturnRoot`.**
  Fixed stale parent mutation when eliminating dead single-branch `Case(Constr 0)` wrappers at the root.

## v0.6.4

Streaming execution-budget and script-size profiler (`pebble profile`) plus additional IR and UPLC optimization passes (`opt/pebble-v3-uplc` branch).

### Tooling

- **Streaming execution-budget and script-size profiler (`pebble profile`, `Compiler.profileTest`, `Compiler.profileScript`).**
  Added low-memory streaming CPU/memory execution profiling, script-size breakdown, source
  coverage, fee/economics estimates, optimization hints, JSON export, and baseline `--diff`
  comparisons for both test runs (`--test`) and replayed saved evaluations (`--eval`).

### Optimizations

- **Integer native constant folding & commutative hoisting (`rewriteNativesAppliedToConstantsAndReturnRoot`, `hoistPartialBuiltins`).**
  Added constant `subtractInteger` and `multiplyInteger` folding plus trace-guarded `multiplyInteger`
  partial application hoisting; extended `hoistPartialBuiltins` with commutative operand
  canonicalization and integer builtins (`addInteger`, `subtractInteger`, `multiplyInteger`,
  `equalsInteger`).
- **Expanded single-use let-binding inliner (`inlineSingleUseLetBindingsAndReturnRoot`).**
  Beta-reduces single-use, dead, and `IRVar` arguments across `Case(Constr(0, args), [IRFunc])`
  multi-field packings and multi-parameter `IRApp`s, replaces quadratic root restarts with
  local stack reprocessing, and preserves exact trace semantics by skipping cloning for
  trace-bearing `IRVar`s.
- **Closed UPLC constant folding (`foldClosedConstantsAndReturnRoot`, opt-in `uplcOptimizations.foldClosedConstants`).**
  Evaluates closed constant redexes bottom-up and along top-level spine bindings using
  `@harmoniclabs/plutus-machine`, replacing redexes only when flat encoding size does not grow.

## v0.6.3

Windows path support, top-level `using` statements, compiler correctness fixes for mutable
variables and loops, and Plutus V3 UPLC optimization passes (partial-builtin hoisting,
V3 bitwise totality, and post-let eta-reduction).

### Language

- **Top-level `using` statements.** Module-level `using { ... } = std.builtins;` and
  `using alias = ns;` declarations (previously parsed but ignored at top level) are now
  resolved across module scopes before function bodies are compiled.
- **Callable function-valued struct fields.** Calling a function stored in a struct field
  now expressifies cleanly without failing variable lookup.

### Optimizations

- **Hoisting under-saturated pure builtin applications (`hoistPartialBuiltins`).** Closed and
  loop-invariant partial applications of pure builtins (`andByteString`, `orByteString`,
  `xorByteString`, `sliceByteString`, `integerToByteString`, `appendByteString`,
  `consByteString`, `byteStringToInteger`) are hoisted out of loops and reusable functions
  and deduplicated across shared prefixes.
- **Plutus V3 bitwise totality and floating.** Added all total Plutus V3 bitwise builtins
  and under-saturated partial builtins to `isSafeToFloatOutOfLambda` and `expressify` /
  `loopResultIsForced`, preserving `forceHoist` metadata in `replaceHoistedWithLetted` with
  hash-cache short-circuiting.
- **Post-let eta-reduction.** Extended `etaReduceLambdasAndReturnRoot` to run post-let with
  Plutus V3 builtin arities, multi-parameter `IRFunc` application-spine tracking, and a
  let-redex guard preserving `trace` elimination invariants.
- **Compile-time scaling on deep IR/TIR graphs.** O(1) `expandedWeight` caching and shared
  expression references in `TirLettedExpr.clone()`, fast-path non-recursive check in
  anonymous `TirFuncExpr.isRecursive()`, and constant folding for negative integer literals
  in `TirUnaryMinus`.

### Fixes

- **Prevented re-expressifying already-expressified `TirLettedExpr` bodies.** Re-walking
  previously expressified `TirLettedExpr` nodes in later scopes where a mutable `let` had
  been reassigned could corrupt lexical capture or create a self-cycle in `deps()`.
- **Deterministic `TirWhileStmt.deps()` ordering.** Sorted loop dependency lists so
  generated loop parameter order is deterministic across runs.
- **A project under a Windows path compiles.** On Windows `pebble compile` and
  `pebble export` stopped, whatever the project, with
  `entry file does not exist: C:\project//C:\project/src/index.pebble`. The compiler builds
  its paths with `/`: a root written with `\` (what Node.js gives on Windows) was one
  segment, the entry resolved against it did not start with it, and the root was put in
  front once more. A file given by its Windows path (the entries of `pebble test`) kept
  its `\`, so its imports resolved from `/`: a test file importing another file did not
  find it.

  A path that starts at a drive is now read with either separator, and the paths made
  from it are written with its own: an import of `C:\project\src\index.pebble` is
  `C:\project\src\lib.pebble`, the spelling Node.js gives, so a tool finds its files under
  the names it knows them by. Nothing resolves above the drive. Diagnostics name a file
  that way too; source maps name their sources from the project's root, as on every
  system (`src/index.pebble`). The fix is in the compiler, so it holds for any tool that
  gives the `Compiler` a Windows `root` or `entry`: an editor checking a file that has
  imports, for one.
- **`pebble repl --config` from a directory on another drive** (pebble-cli). The session
  resolves relative imports from the working directory when that is in the project. From
  another drive `path.relative` gives the working directory whole: it was taken for a
  directory of the project, and `import { f } from "./src/f.pebble";` was looked for under
  `/C:/Users/...`. The session now sits at the project's root, as from any other directory
  outside the project.

### Tests and CI

- The path functions on Windows paths, and a project of four files exported, tested and
  checked from memory under `C:\project`, each file under the one name Node.js gives it:
  same bytes, source map and failure locations as under `/project`. They run on every
  system.
- CI on Windows runs all the CLI's tests again (four failed since they were added in
  0.6.0, on the two bugs above), and for the first time the source map demo and the golden
  tests of the examples, which come after them.

## v0.6.2

`match` and `case` on an integer, `fail` as an arm of an expression, and one statement with
its `;` as the body of an `if` or of a `when`. Nothing changes for a program that compiled
with 0.6.1: it compiles to the same bytes (the examples of this repository do, and so do the
contracts the changes were checked on).

### Language

- **`match` and `case` on an `int`.** The arms are integer literals:

  ```ts
  match n {
      when 0: return a;
      when 1: return b;
      else fail;
  }

  const price = case tier is 0 => 100 is 1 => 250 is 2 => 900 else fail;
  ```

  A literal is decimal, `0x…`, `0b…` or `0o…`, and can be negative. Each integer is named at
  most once, and no list of literals covers every integer, so the `else` arm is required. An
  `int` could only be compared until now: `match` and `case` took structs, optionals and enums.

  Arms on integers close to each other compile to **one** UPLC `case` on the integer (which
  takes `n` as it takes the constructor of index `n`): the cost is the same whatever the
  integer is, where a chain of `if( n == … )` pays one comparison for every arm it goes
  through.

  | sixteen arms returning a constant      | bytes | cpu, first arm | cpu, last arm | mem, first | mem, last |
  |----------------------------------------|------:|---------------:|--------------:|-----------:|----------:|
  | `if( n == 0 ) return …;` sixteen times |   205 |      1,236,433 |     2,981,428 |      7,501 |    13,516 |
  | `case n is 0 => … else fail`           |    60 |         96,100 |        96,100 |        700 |       700 |
  | `case n is 0 => … else 0`              |    80 |        425,227 |       425,227 |      2,202 |     2,202 |

  - With `else fail` the table is all there is: `case` fails for an integer with no branch,
    which is what the `else` arm does. An arm that only fails keeps its branch.
  - An `else` arm that does something is behind one check of the range (`0 <= n && n < length`),
    and is in the script once however many integers run it.
  - A table that would not start near 0 (`is 48 => … is 57 =>`), or with negative integers,
    is indexed by the distance from the lowest integer.
  - Integers too far apart for a table (`when 0:`, `when 1000:`) are compared one by one, in
    the order of the arms; and so are one or two arms with an `else` arm that does something,
    which the check of the range would cost more than.

- **`fail` as an arm of a `case` expression, and as a branch of `? :`.** Such an arm has no
  value, so it takes no part in the type of the expression: `case o is Some{ value } => value
  else fail`, `n > 0 ? n : fail`. It was `Type 'void' is not assignable to type 'int'`, and the
  only way to fail in an expression was a function that does.

- **One statement with its `;` as the body of an `if`, of an `else` or of a `when`.** An
  assignment, a `fail` with a message and a `trace` left their `;` where it was: a block took
  it for one more (empty) statement, and what follows such a body did not.
  `if( c ) x = 1; else x = 2;` was `Statement expected.`, and `when None{}: fail "none";`
  followed by another arm was `'when' expected.`; only `{ x = 1; }`, or the body on a line of
  its own with no `;`, was accepted. The three statements take their `;`, as `return`, `assert`
  and `break` already did.

### Diagnostics

| Code  | Raised when |
|-------|-------------|
| 30214 | an integer literal is the pattern of an arm, and the value matched is not an `int` |
| 30215 | a value of type `int` is matched by something that is not an integer literal |
| 30216 | two arms name the same integer, however each is written (`when 1:` and `when 0x1:`) |
| 30217 | a `match` or a `case` on an `int` has no `else` arm |

## v0.6.1

No change to the compiler: a contract compiles to the same bytes as with 0.6.0. The
dependencies changed, so that every package manager installs a `pebble` that starts.

- **`@harmoniclabs/bitstream` is a dependency.** The compiler imports it (the flat
  encoding of constants) but did not list it, so it was found only through another
  package's copy. With a strict layout (pnpm with `hoist=false`, Yarn PnP) `pebble` did not
  start: `Cannot find package '@harmoniclabs/bitstream'`. `@harmoniclabs/uplc` 2.0.9 lists
  the two packages it imported the same way (`bitstream`, `obj-utils`).
- **`@harmoniclabs/cbor` ^2.1.0** (was ^2.0.2): `@harmoniclabs/plutus-data` 2.1.1 needs
  2.1.0 (its peer dependency). An install that kept a 2.0.x from an older lockfile warned of
  an incorrect peer dependency and ran `plutus-data` without the 2.1.0 encoding fixes.
- `@harmoniclabs/uplc` ^2.0.9, `@harmoniclabs/cardano-costmodels-ts` ^1.7.0.

## v0.6.0

Milestone 3: the REPL and sourcemaps. `pebble repl` works with the files of the
project it starts in, and a failing script now says where it failed in the Pebble
source, in `pebble test`, in buildooor and in any tool using
`@harmoniclabs/plutus-machine` 3.1.0.

### ⚠ BREAKING: a boolean as data is `Constr 0` when `false`

A `boolean` converted to data is now `Constr 0 []` for `false` and `Constr 1 []` for
`true`: what the documentation says, and what the ledger does (PlutusTx `Bool`). It was the
other way round.

- **A boolean of the ledger's was read inverted.** `IntervalBoundary.isInclusive` is a
  `boolean`: `tx.validityInterval.from.isInclusive` was `false` for a closed bound. (The
  `std.interval` helpers read the constructor themselves since 0.5.0 and were right.)
- **A datum or redeemer built off chain from the documentation** ("Datum and Redeemer
  Flow", rule 5) had its booleans read inverted by the script.
- **What changes for an existing contract**: one with a `boolean` in a datum, a redeemer,
  or any value it serialises or compares as data has a new hash, and reads the booleans of
  UTxOs created for the old script inverted. Contracts with no boolean crossing data are
  unchanged, byte for byte.
- `pebble test` fuzzers and the debugger use the same encoding.

### ⚠ BREAKING: `g1Compress`, `g1Uncompress`, `g1HashToGroup` (and the G2 ones) are the builtins they say

Each was compiled to another's number: on a node `uncompress` ran `hashToGroup`,
`compress` ran `uncompress`, and `hashToGroup` ran `compress`. Plutus encodes
them compress 58, uncompress 59, hashToGroup 60 (65, 66, 67 for G2); the
compiler, and `@harmoniclabs/uplc` before 2.0.8, had them in the order Plutus
declares them. `pebble test` and every off-chain evaluation agreed with the
source, because the machine read the same table (`PEBBLE_BUGS.md`, BUG 86).

- **What changes for an existing contract**: one that uses any of the six has a
  new hash, and for the first time does on a node what its source says. Every
  other contract is unchanged, byte for byte.
- Needs `@harmoniclabs/uplc` 2.0.8.

### Costs of division are the network's protocol version's

`pebble test` and every budget measured with the bundled machine cost `/` and `%`
(`divideInteger`, `modInteger`) as a node at protocol version 11 does: the quadratic of the larger
and the smaller size, with no constant for a first argument of fewer words. A script that reduces
a small number modulo a large one costs 55,376 steps more per call than it was reported to; a
transaction that declared the old figure is refused by such a node as over its budget.
Everything else costs what it did. (`PEBBLE_BUGS.md`, BUG 87; the fix is in
`@harmoniclabs/plutus-machine`.)

### Language

Written as the documentation has them, and refused or broken until now (PEBBLE_BUGS 49-64):

- **Map literals**: `const m: LinearMap<bytes, int> = { #01: 10, #02: 20 };` and the empty
  `{}`. A key is any expression except a bare identifier (`{ a: 1 }` is a struct's field):
  `{ (a): 1 }` uses the variable `a`. Without an expected type the first entry gives the
  map's. Entries keep their order, duplicate keys included.
- **`+` concatenates bytes** (`#dead + #beef`, string literals too), and **`+=` adds whatever
  `+` adds**: it was ints only, so `total += value;` on a `Value` was refused.
- **`const RawConstr{ index, fields } = unConstrData( d );`**, also renamed, with one
  property, without the name, and with `fields` destructured further. A map entry's
  `{ key, value }` can be destructured further too (`value: P{ x }`).
- **`Optional<T>.toData()`**, the encoding a struct field of that type has.
- **Functions and constants in any order.** A function can call one declared below it, read
  a constant declared below it, and be used by a constant above it; so can the members of a
  namespace, which can now also use the functions and constants of their module. Two
  declarations defined in terms of each other are refused with the new error 30210 (each
  was "not defined" for the other): they cannot be compiled.
- **`using { … } = std.crypto.bls12_381;` inside a function or a method** (any namespace's
  functions and constants; it failed in the backend).
- **`is Some{} => …`** in a `case`, and an **`else` arm of a `case`** that reads a variable or
  calls a function (both failed in the backend).
- **An `Optional<T>` is one type wherever it comes from** (PEBBLE_BUGS 65-69). One read out of
  a datum and one made in a function have different encodings; the compiler converted
  between them for call arguments only. It now does for `return`, an annotated `const` or
  `let`, an assignment, the arms of `?:` and `case`, struct fields, list elements and the
  operands of `==` — each was refused ("Type 'Optional<int>' is not assignable to type
  'Optional<int>'"), failed in the backend, or in one case (`maybe == made`) failed at run time.
- **`==` and `!=` on an `Optional`** made in a function or received as a parameter, on the
  result of `find` and `lookup`, and against `undefined`. A type with no equality (a
  function, a BLS12-381 element, an array, a runtime struct) is error 2365 at the operator,
  where it was a backend failure.
- **`List<Optional<T>>`** as a variable's or a parameter's type: its literals, `prepend`,
  and passing a list out of a datum to a function that takes one.
- **A variable narrowed by `is`** (`if( o is Some )`, a `case` arm, `o is Some ? … : …`) is
  still a value of its type: it can be passed to a function, compared, converted to data,
  and returned from the arm that narrowed it.
- **The `else` arm of a `case` expression is type-checked** like the other arms: `case o is
  Some{ value } => value else #aabb`, wanted as an `int`, was accepted.
- **Warning 6134 no longer fires on `n % R`** when `R` is a `const` of a module that is a
  number other than 0 (PEBBLE_BUGS 70): only a divisor that can be 0 can fail.
- **Methods that were offered and had no backend** now work: `xs.reverse()` on a list and
  on a map; `b.toInt()`, `b as int` and `std.bytes.toInt( b )`; `==` on two entries of a map
  and `map.includes( entry )`; `map.find( … )`; `b.decodeUtf8()`. Each was accepted by the
  checker and stopped the backend with an error that named no line.
- **A `case` arm may be a conditional**: `is A{ x } => c ? x : 0` followed by another arm was
  "Statement expected", reported some lines below (PEBBLE_BUGS 76).
- **Warning 6134 no longer fires on a scalar or a point written out in the list of a
  multi-scalar multiplication** (PEBBLE_BUGS 77): the builtin uses every element.
- **A `List` of runtime structs is refused where it is written** (error 30213, PEBBLE_BUGS
  82): no UPLC list holds a constructor term. It was accepted and failed in the back end
  on its first literal. Declare the struct a `data struct`, or keep the values in a
  recursive runtime struct.
- **A cast between two lists** (PEBBLE_BUGS 83): `std.builtins.unListData( d ) as
  List<Asset>` gives the elements of a list read off some data their type; a list of data
  cast to a list of integers decodes each element. Both were accepted and failed in the
  back end. A list of integers as a list of byte strings is refused by the checker.
- **A runtime struct in a field of a runtime struct** (PEBBLE_BUGS 84): reading any field
  of the outer one failed with "simple var decl without init expr".
- **A `string` has one method, `encodeUtf8()`**, which could not be written before. It was
  offered the methods of `bytes` instead (`length`, `slice`, …): those compiled to byte-string
  builtins applied to a string and failed when the script ran. They are now error 2339; ask
  them of `s.encodeUtf8()`. A quoted literal is `bytes`, as before.

- **The parameter of `x => ...` is `const`** (PEBBLE_BUGS 85), like every other parameter
  that does not say `let`: a lambda inside it can capture it. It was flagged as nothing,
  which the capture check reads as a mutable `let` (error 30207), while `( x ) => ...`
  compiled.

### REPL

- `pebble repl` (pebble-cli) reads the project of the working directory: the nearest
  `pebble.config.json` (or `--config`) gives the options, and imports resolve from the
  working directory. It writes nothing.

  ```text
  pebble> import { factorial } from "./src/factorial.pebble";
  pebble> factorial(5)
  120
  cpu: 2766005 | mem: 11221
  ```

- Each line runs as one program: the declarations entered so far, then the line.
  `const`, `let`, `function`, `struct`, `import` and `contract` are kept for the lines
  after; redeclaring a name replaces it (a `let` is shadowed, so its type may change).
  Functions and contracts can use the session's constants. A statement that changes a
  `let` (`total += x`, a loop) is kept, so later lines see the change. A line that
  fails changes nothing.
- Values show with their Pebble type: `P{ x: 1, y: 2 }`, `[1, 2, 3]`, `#abcd`.
  Declarations show nothing, but are computed on their line, so `const z = 1 / 0;`
  fails there.
- Errors point at what was typed: every diagnostic of the line, with the line underlined;
  a failing `assert` or builtin shows where it failed (also inside a function entered
  earlier, or in an imported file) and the open calls.
- `test name() { ... }` runs at once and reports PASS or FAIL with the location. A
  contract is type-checked; its methods need a script context, and naming the contract in
  an expression explains that they run under `pebble test`.
- A line can spend the mainnet per-transaction limit, 10,000,000,000 cpu and 16,500,000
  mem: an endless loop stops with "out of budget" instead of hanging the REPL.
- Commands `:help`, `:list` (the declarations kept), `:reset` and `:quit`. Ctrl+C
  drops the input being typed; twice on an empty line (or Ctrl+D) exits. History is kept
  in `~/.pebble_repl_history` (`PEBBLE_REPL_HISTORY` moves it; empty turns it off).
- Piped input runs every line in order (it used to stop after the first): the output
  reads as a session, and the exit code is 1 if a line failed.
- `ReplSession` is the REPL without a terminal, for other tools: `eval( line )` returns
  the value, the diagnostics and failure with positions in the line, the logs, the
  budget and the tests' results.

### Sourcemaps

- `pebble compile` and `pebble export` write a source map next to the script,
  `out/out.flat.map` (and `<output>.map` with `-o`). The script itself does not
  change: maps on or off, the bytes are identical (checked on every example, the
  four masterpiece contracts and the UPLC-CAPE exports).
- `pebble test` prints the location of a failure and the open calls:

  ```text
    FAIL  small_input  [cpu: 1190152, mem: 6404]
          error: explicit error from uplc
          at check (src/index.pebble:6:5)
          at entry (src/index.pebble:11:15)
          at test small_input (src/index.test.pebble:4:26)
  ```

  `--json` gains `location` and `stack` next to `error`; `TestIterationResult.error`
  gains `location` and `stack`.
- Locations are right where optimizations would mislead a simpler resolver: two
  asserts merged into one `error` report the one whose condition was false; an
  `if( x ) fail;` whose `error` branch is pruned reports the `if`; a helper the
  optimizer copied into its caller still gets its own frame, pointing at the call.
- Options: `sourceMap` (default `true`) and `sourceMapContent` (include the source
  texts, for tools that print the failing line). `Compiler.compileWithSourceMap()`
  and `Compiler.exportWithSourceMap()` return the program and its map without
  writing files.
- The map format belongs to `@harmoniclabs/plutus-machine` (version 1, see its
  README); buildooor 0.3.0 reads it (`sourceMaps` option).

### `removeTraces` works, and the source map keeps the traces

- ⚠ Output change: `removeTraces` was never read, so every build kept its traces. It now
  removes `trace` statements and the messages of `assert` and `fail`, and it is `true` in
  the production options. A contract with traces compiled with it gets smaller and cheaper,
  and gets a new hash: the UPLC-CAPE `two_party_escrow` (11 assert messages) goes from 1354 to
  853 bytes. Set `removeTraces: false` to keep them in the script (the examples do).
- The traces are removed before anything is optimized: the program is byte for byte the one
  the source without them compiles to, so a value computed only for a trace is not computed,
  and the optimizer is free to drop a branch that only failed with a message.
- The source map keeps them (`traces`, `tracePoints`; see the plutus-machine README): where each
  would have run, its message, or, for a message computed from values, its source text and a
  small program computing it. `pebble test`, `pebble debug`, the VS Code debugger, buildooor
  (failing scripts) and `evaluateWithSourceMap` print them back where they would have run, in
  order with the traces the program kept; a computed message is computed on the side, from the
  values the program holds there (`trace acc;` after a loop prints `acc` once the loop has
  computed it), and says so when one is missing.
- `pebble compile` and `pebble export` say how many traces they removed, and name those the
  optimizer left no place for (code it removed because it never runs).
- A computed message reading a helper's parameter printed `<x: not computed by the stripped
  script>` when the optimizer inlined the helper with its argument (`inc( a * 2 )` called once),
  or dropped a parameter only the trace read: no lambda bound it any more. Where the optimizer
  replaces a variable with an expression, the map gets a copy of the trace for that place
  (`of`, see the plutus-machine README) whose program computes it from the expression's values;
  the compile note counts it once.
- The debugger: a statement whose terms all got copied into others (`return acc;` after a loop,
  its value inlined where the call's result is used) had no step, and the debugger made one up
  at the call's exit. The optimizer kept the place a variable use stood for only when it copied
  a letted value in; it keeps it too when it replaces a variable with its value and a binding
  with its body, so the step comes from the terms that ran. The made-up `return` and the touch
  of an untouched failing statement are gone.
- A helper the optimizer reduces to a builtin (`function double( x: int ): int { trace x;
  return x * 2; }` becomes `multiplyInteger 2`) has no lambda left: its traces run whenever
  that value is applied, once per call, reading the argument for the parameter (map trace
  points `when` `5` and `6`). They used to have no place, and never printed.

### Debugger

- `pebble debug` (pebble-cli) records one evaluation, a test (`--test <name>`) or a
  script evaluation buildooor saved (`--eval <file>`, see buildooor's
  `saveFailedEvaluations`), and prints it statement by statement, each call under the
  statement that makes it, with the values the statements declare; the failing statement
  lists every variable in scope:

  ```text
  spend #0 470f22571c405a0a30678ebb863279b31ffd2845dd0b9e17dd9688c2: 5 steps, failed at step 5

  accept  src/index.pebble
    #1   42  const { tx, spendingRef, state: { deadline } } = context;  deadline = 1000000000
    #2   44  const sellerPkh = this.seller                     sellerPkh = #008b47844d92812f…
    #3   45  assert tx.requiredSigners.includes( sellerPkh );
    #4   49  const Finite{ n: txLatest } = tx.validityInterval.to.boundary  txLatest = 1000001000
    #5   50  assert txLatest <= deadline;                      <- failed
               buyer = #0d6a577e9441ad8e…
               seller = #008b47844d92812f…
               price = 10000000
               tx = Tx{ inputs: [TxIn{ … }, TxIn{ … }], refInputs: [], outputs: [TxOut{ … }, TxOut{ … }], fee: 216849, … 12 more }
               spendingRef = <not evaluated>
               deadline = 1000000000
               sellerPkh = #008b47844d92812f…
               txLatest = 1000001000
  failed: explicit error from uplc (cpu 10514744, mem 39056)
  ```

  `--step N` prints one step in full (the open calls, every variable with its whole value),
  `--json` the run as JSON for tools and AI agents, `--all` the variables at every step. It
  exits 0 whenever the evaluation could be shown, passed or failed.
- The steps follow the source, not the machine: the compiled program computes a `const` where
  it is used, merges asserts, hoists what does not depend on the call. Evaluation is pure, so
  each call lists the statements whose terms ran, sorted as written; a call the optimizer
  computed ahead of its caller still shows under the statement that makes it; a loop runs one
  frame per iteration (condition, body, update); a failing run ends at the statement that
  failed.
- Variables carry their source names and types, and the value they have at that statement
  (after reassignments, in that iteration), decoded with the type (`TxOutRef{ id: #…, index: 0 }`,
  `Some{ value: 7 }`, `true` for a boolean read from data); `<not evaluated>` when the run never
  needed the value, `<optimized out>` when the compiler removed the variable. A contract
  method's `const { tx } = context;` shows `tx`.
- The debug information stays in memory: `out.flat.map` does not change, and neither does
  the program. `Compiler.compileWithDebugInfo()` returns it with the program and its map;
  `Compiler.debugTest()` and `Compiler.debugScript()` return a `DebugRun` (steps, frames,
  `variablesAt`, `declaredAt`, `stackAt`, `next` / `prev`); `formatDebugRun`,
  `formatDebugStep`, `debugRunToJson`, `decodeValue` and `formatValue` format it.
- The VS Code extension (pebble-lsp) uses the same runs: a debugger that steps forwards and
  backwards.

### Diagnostics

- New warning 6133: a `const` whose value could fail and that is never used. A value that is
  not used is never computed, so `const ok = checkSigned( tx, owner );` checks nothing: the
  asserts in `checkSigned` never run. The warning covers a `fail`, a division (not by a
  constant other than 0), and calls to the functions and `type` methods of the program's own
  code that assert, fail or divide, themselves or through the functions they call.
- New warning 6134: such a `const` read only on some ways after it. A `const` is computed
  once, at the first point all its reads go through: read only in one branch (an `if`, a
  `match` arm, a branch of `?:`, the right of `&&`), it is computed only there, and the asserts
  in its value do not run on the other ways. Read in two branches it is computed before them;
  read in a loop or a closure, before them. The docs describe it ("When a `const` is
  computed").
- Warnings no longer stop a compilation. `pebble compile` failed on any diagnostic, so a
  program with only a warning (an `is` that is always true, a `!` on a value that is not
  optional) did not compile. Warnings are printed and the script is written.
- `pebble compile` and `pebble export` printed each error twice, then crashed with an uncaught
  exception and its stack trace. They print each error once, then `compilation failed: N
  errors`, and exit with code 1.
- A call written as a statement (`check( tx );`, `xs.length();`) gets error 1395, which says
  why it is not allowed: its value would never be computed. It used to get "'=' expected." and
  then "Statement expected.". An assignment to a field or an element (`p.x = 5;`, `xs[0] = 1;`,
  `p.x++;`) gets error 2364: only variables can be assigned.
- `++` or `--` inside an expression (`return x++;`) crashed the parser with a JavaScript
  error. It now gets "Assignments are statements, not expressions.".
- `for( const x: int of xs )` gets "The left-hand side of a 'for...of' statement cannot use a
  type annotation." at the type. It used to get the initializer error, at the end of the loop
  header.
- A block still open at the end of the file gets "'}' expected.", not "Statement expected.".
- A top-level `const` whose value had an error made each use of it an error too ("'A' is not
  defined", once per function reading it), and so did a function whose body or signature had
  one, at each call. The name is still declared: with its type when the declaration gives one
  (a `const`'s annotation, a function's signature), else its uses report nothing more. The REPL hid these, in the code it
  adds around a line, when the line had an error of its own; it shows every diagnostic now.
- A statement that already has its own error no longer gets "Statement expected." as well,
  and a declaration whose initializer has an error no longer gets "Variable declaration must
  have an initializer".
- Six error codes each belonged to two messages, and only the first message of each pair was
  shown (254, 282, 283, 293, 1365, 1385). The second message of each pair has its own code now
  (297 to 300, 1393, 1394), and generating the messages fails on a duplicate code.
- New errors: 30210 (declarations defined in terms of each other), 30211 (a map literal
  where another type is expected) and 30212 (a bare identifier as the key of a map literal;
  the message gives the `(a): v` form).
- Warning 6134 was raised for a `const` read by an assert and by the statement after it, when
  the assert only passes it to a function that may not need it
  (`const total = toValue( v ); assert out.value.contains( total ); sum = sum.union( total );`).
  The two reads meet before the assert, where the value is computed on every way. The same
  holds for the condition of an `if` and what a `match` matches, next to their branches.

### Fixes

- ⚠ Wrong code: two modules that each declared a function of the same name ran one another's.
  Functions were registered in the program under their bare name next to their unique one,
  and every call resolved through the bare name: the last module to declare `helper` owned it
  for all of them, silently. The same held for two generic functions of the same name, for
  an imported function and a private one of another module, and for two modules importing
  different functions under one alias; and `export` took the first `main` any module
  declared, a library's before the entry file's. A name now means what its own module says.
- ⚠ Wrong code: a `match` with an `else:` arm. A variable assigned there kept its old value
  after the `match` (or made the function return a value of the wrong type), a `return`
  there was lost, and a `continue` there skipped the loop's update: the loop never ended.
  Five analyses looked at the named arms only.
- ⚠ A valid script could fail: `xs.head()` and `xs.tail()` of the same list, both inside an
  `if`, were turned into one destructuring of `xs` placed around the whole function body, so
  it ran on every way through, taken or not. In a loop that consumes a list one item per
  matching element (`if( match ) { const x = xs.head(); xs = xs.tail(); … }`) the script
  failed as soon as the list was empty, on an iteration that read nothing. The destructuring
  now goes where one of the two reads was certain to run.
- `find` on a `List<int>` or a `List<bytes>` returned an `Optional` that failed whatever
  read it (`unIData :: not data value`): `match`, `case` and `const Some{ value } = …`. The
  element found is now encoded as every `Some` payload is. Lists of structs are unchanged.
- A method an alias declares, called on a variable annotated with the alias
  (`const a: Amount = n; a.double()`), failed in the backend: the method was looked up on the
  type of the value the variable was declared with. It is the receiver's declared type's.

- ⚠ Output change: consecutive asserts were merged into one condition that computed every
  condition, the last one first. With `assert x > 10 else "a"; assert x > 20 else "b";`,
  `f( 5 )` printed "b"; with three such asserts it printed all three messages, out of order;
  and every run paid for every condition. Each assert is now checked in turn, in source order,
  and fails on its own: only the first false one's message prints, and the conditions after it
  are not computed. Scripts with consecutive asserts change, most of them get smaller and
  cheaper (bytes: escrow 814 → 794, vesting 907 → 862, stewardship 5523 → 5313, masterpiece
  4410 → 4313; the marketplace grows, 3029 → 3099; the escrow's tests cost about a third less).
- A condition comparing with a constant is rebuilt by the optimizer (to share
  `lessThanInteger 10`), and the rebuilt condition lost its source information: its range,
  the assert it checks, the removed traces it prints. It keeps them now. When the comparison is
  turned around (`x < 20` checked as `20 <= x`, the branches swapped), the source map marks the
  assert's condition negated: plutus-machine's `asserts` entries take an optional `negated`,
  and trace points a `when` `4`.
- A value read by an assert's condition and after the assert was copied into each use, as for
  separate dispatch arms, so the path that validates could decode a field twice. A `case`
  branch whose other branches all fail (an assert, `if( c ) fail;`, a `match` whose other arms
  fail) is the only way on: a value computed before it is shared. It changes nothing on a run
  that does not fail; on a run where the value fails as well as the assert, the failure is the
  value's.
- A builtin used once inside a function was bound outside it, by the rule that computes a value
  once instead of on every call of a lambda: a binding and an application more, for a value
  that costs nothing to compute.
- ⚠ Security: a loop that reassigns one variable could be left out of the compiled script,
  along with every `assert` in it. This happened when the loop's result was overwritten
  before being read (`rest = xs;` after the loop), was read only by a `const` that is never
  used, or was read only in a branch (then the loop ran only when the branch was taken). The
  0.4.0 fix for masterpiece BUG 26 covered only a result that is never read. Now the loop is
  kept unless the statements after it certainly compute its result, or the loop cannot fail
  and certainly ends (a `for...of`, or a `for` counting to a bound its body does not change).
  No example's script changes.
- The pass removing unused variables lost arguments when a function did not get exactly one
  argument per parameter. A function returning a function (`[[(λa. λb. …) A] B]`, as letted
  and hoisted values are bound) lost `B` when `a` was unused, so the program was left a
  lambda where a value was expected. A function applied to its first arguments only lost the
  parameters still waiting for theirs. It showed in the message of a removed trace, compiled
  on its own (`trace decoded;` in a function without parameters failed with "cannot force
  Lambda"). The arguments of an application wrapping a `case` that applies a function were
  also read in the wrong order. No example's script changes.
- `show()` of a `LinearMap` printed each key and value as the CBOR of its data
  (`{01: 41ab, 16: 42cdef}`): they are decoded with their types first (`{1: ab, 22: cdef}`).
- `fail "message";` never printed its message: it compiled to `trace( message, error )`, whose
  `error` argument fails before `trace` runs. The failure now waits for the message.
- A variable declared in a block that shadowed one of its function kept the outer value:
  `let x = 1; { let x = 5; return x; }` returned 1 (with another type, the outer value of
  the wrong type). Blocks are compiled inline, where both had the same name; a shadowing
  declaration now gets its own.
- `for( const x of [ 1, 2, 3 ] )` typed `x` as `T`: the list literal took the loop's
  `List<T>` hint as its type (`total += x` did not type-check, and a list of bytes literals
  failed in the backend).
- A source made of declarations alone failed with "ERROR 101: Contract is missing" in
  `Compiler.runRepl`, after printing every function the compiler knew; an assignment as
  its last statement became `return x = 5;` ("ERROR 2810"). The function list was printed
  by every compilation that reached that error.
- A second compilation in the same process (the language server, `pebble test` over several
  files, any tool) got a source map listing the first one's source again, with terms mapped to
  it: `_compTimeDropN` handed out its shared `drop` templates uncloned, and the first
  compilation's passes rewrote them in place (their hoisted `tailList` became that
  compilation's letted one, with its range).
- An assert whose comparison the optimizer flipped to drop its `error` branch (`y < 20`
  checked as `20 <= y`) was located at the term that failed: with `const y = x * 2;`, the `2`.
  A `case` that lost failing branches now records the failure they stood for (the source map's
  new optional `failures`), and a false assert condition is the failure whatever term fails;
  twin asserts report the assert statement (`24:5`), not its operand (`24:12`).
- `fail "message";` was a type error ("Type 'bytes' is not assignable to type
  'string'"): `fail` did not cast the string literal as `assert ... else` does.
- Statement ranges, used by diagnostics: declarations started at the end of the
  previous statement (on the line before); an `assert` covered only its `;`
  (or only the keyword, with `else`); `fail` and `trace` only their last token;
  `match` started after its keyword.
- `pebble export -o` and `pebble compile -o` copied `out.flat` before it was written
  (a 0-byte file): the compiler awaited none of its writes.
- `completeCompilerOptions` replaced the caller's `targetUplcVersion` with the
  default.
- A REPL line no longer writes `out/out.flat`.
- `pebble test` without `compilerVersion` in the config uses the running compiler,
  as `pebble compile` does.
- A missing import was reported twice, once without a location, and an import of a path
  above the project root twice, the second time as "File '' not found". Each is reported
  once, at the import.
- `import { b as c }` bound `b`: the alias was parsed, then ignored, so `c` was "not
  defined". It binds `c`.
- An exported function or `const` whose declaration had an error was declared in its file
  but not exported, so every file importing it reported "Module has no exported member". It
  is exported all the same, with its type when the declaration gives one.
- An empty file was "not found".
- The range of a declared name (a `const`, a `let`, a parameter, a destructured field, a
  contract) started at the token before it, so an error on a name underlined `const x` or
  `( r`. It is the name.
- The parser printed token names to the console on three syntax errors (a contract member it
  does not know, `data` without `struct`, a `for` loop's updates), next to the diagnostic.
- Script size: a function was compiled once per call, or once per branch of a `case` it was
  called from. Four causes, each enough by itself:
  - the passes that turn a test of a list into a `case` (and three more) gave each copy of
    the term they rewrote variables of its own, so the copies of one function were no longer
    recognized as one. A rewrite now takes its variables from what it rewrites;
  - a term kept the hash it had before what it holds was replaced (the setters stopped
    forgetting it when the hashes were put back, in October 2025). Terms that differed passed for
    equal, and one of their values was bound for both; equal ones passed for different.
    `PEBBLE_DBG_HASHES=1` checks after every pass that no hash is stale;
  - the walk of the tree, after replacing a term, skipped the branches of a `case` it had
    not visited yet: builtins were wrapped, and the compiler's own lowered, in one method of
    a contract and not in the others (which is what the repeated sweeps of the backend were
    working around);
  - a function that hashes or serialises passed for expensive work, to be bound in each
    branch that reads it and not once above them: a copy of its body per branch.

  A Merkle Patricia Forestry proof check is 1,135 bytes called once and 1,180 called four
  times (it was 3,471 and 12,705); a contract of five methods using it went from 22,089
  bytes to 4,175. Scripts with no such function change by a few bytes either way: recompile
  and compare hashes before relying on a script address.

### PEBBLE_BUGS 49 to 88, one line each

The repro, the root cause and the fix of each are in `PEBBLE_BUGS.md`, and the tests in
`compiler.jacquardBugs.0_6_0.test.ts` (49 to 77), `compiler.jacquardBugs.0_6_0.sharing.test.ts`
(78 to 81), `compiler.jacquardBugs.0_6_0.steps.test.ts` (82 to 85) and
`IRNativeTag.flatTags.test.ts` (86). 87 and 88 are not the compiler's: they are fixed and tested
in the packages named. The sections above describe the same fixes by what they change for a
program.

- **49**: the `else` arm of a `case` expression could not read a variable or call a function.
- **50**: `Some{}`, binding no field, failed in the backend as a `case` pattern.
- **51**: the `else:` arm of a `match` lost its assignments and returns; its `continue` never ended.
- **52**: `find` on a list of ints or of bytes returned an `Optional` that failed whatever read it.
- **53**: `using { … } = std.<namespace>;` inside a function or a method failed in the backend.
- **54**: map literals, `{}` and `{ #01: 10 }`, were documented and not implemented.
- **55**: `Optional<T>.toData()` did not exist.
- **56**: a function or a constant was visible only below its declaration.
- **57**: `bytes + bytes` was refused, and `+=` added ints only.
- **58**: `const RawConstr{ index, fields } = unConstrData( d );` was refused.
- **59**: warning 6134 was raised for a `const` read by an assert and by the statement after it.
- **60**: a boolean as data was `Constr 0` when `true`; it is when `false` now (breaking, above).
- **61**: two modules that each declared a function of the same name ran one another's.
- **62**: a method of an alias, on a variable annotated with the alias, failed in the backend.
- **63**: the functions of a namespace could not use the functions and constants of their module.
- **64**: `xs.head()` and `xs.tail()` in an `if` ran when it was not taken: an empty list failed.
- **65**: an `Optional` read from a datum fit one made in a function only as a call argument.
- **66**: `==` on an `Optional` made in a function or a type with no equality failed in the backend.
- **67**: `List<Optional<T>>` as a variable's or a parameter's type failed in the backend.
- **68**: the `else` arm of a `case` expression was not type-checked.
- **69**: a variable narrowed by `is` or by a `case` arm could not be used as the type it has.
- **70**: warning 6134 was raised for `n % R`, with `R` a module's constant other than 0.
- **71**: `reverse()` on a list or on a map was accepted and failed in the backend.
- **72**: `b.toInt()`, `b as int`, `std.bytes.toInt( b )` were accepted and failed in the backend.
- **73**: `==` on two entries of a map, and `map.includes( entry )`, failed in the backend.
- **74**: `map.find( … )` failed in the backend.
- **75**: `b.decodeUtf8()` failed in the backend; a string had `bytes`' methods, not `encodeUtf8()`.
- **76**: a `case` arm of the form `c ? a : b` took the next arm for its own ("Statement expected").
- **77**: warning 6134 was raised for a value in a list written for a multi-scalar multiplication.
- **78**: each copy of a rewritten term got new variables: a function was compiled once per call.
- **79**: a term kept the hash it had before what it holds was replaced.
- **80**: after replacing a term, the walk of the tree skipped the `case` branches not yet visited.
- **81**: a function that hashes passed for expensive work and was bound in every branch calling it.
- **82**: `List<T>` with `T` a runtime struct was accepted and failed in the backend: error 30213.
- **83**: a cast between two lists, `xs as List<T>`, was accepted and failed in the backend.
- **84**: a runtime struct in a field of a runtime struct: reading the outer failed in the backend.
- **85**: the parameter of `x => ...` was not `const`: a lambda inside it could not capture it.
- **86**: BLS `compress`, `uncompress` and `hashToGroup` had each other's numbers (breaking, above).
- **87**: not the compiler (plutus-machine): `/` and `%` by a larger number were costed too low.
- **88**: not the compiler (uplc, plutus-data): a program's printed text did not read back as it.

### Editors: `check()`

`Compiler.check()` is what the language server runs on every change. It now answers for the
text as it is while it is being written, and for every file of the project.

- `check()` goes past errors: every file and statement the parser kept is type-checked,
  whatever errors the others have. A file with a parse error was not checked at all (no types,
  no other errors), nor was a file importing one with errors, and a function with an error in
  its body had no types. `compile()` is unchanged: it stops at the first file with errors.
  Test discovery keeps the old behaviour (`check({ pastErrors: false })`).
- `CheckResult.symbols` indexes the declarations of the checked files and the uses of each:
  functions, parameters, constants, variables, structs with their constructors and fields,
  methods, type aliases, enums, tests and imports. That is what an editor needs for go to
  definition, references, rename and completion: `symbolAt`, `definitionOf` (through
  imports), `references` (an alias, `import { a as b }`, is a name of its own),
  `declarationsOf` and `visibleAt` (the names visible at a position, the innermost first).
- The type map (`CheckResult.sourceTypeMap`) knows the file of each entry. It held the
  entries of every file the check compiled with their offsets only, so a position in the
  entry was answered with a type from an imported file at the same offset (in the
  masterpiece contract, at 477 of its 2,059 identifiers). `typeAt( file, offset )` and
  `entriesOf( file )` answer for any file; `typeAtOffset` and `allEntries`, for the entry.
- `tokenize( text )` gives the tokens of a text with their ranges, read the way the parser
  reads them, for tools that look at the text around a position.

## v0.5.0

Milestone 2 release: the built-in test framework is complete, and the
standard library grows the "common dApp patterns" layer.

### ⚠ BREAKING: shortcut structs are list-encoded

The FORM of a single-constructor struct declaration now picks its data
encoding:

```ts
struct ListEncoded { a: int }                                 // List [ I a ]
struct SingleConstrEncoded { SingleConstrEncoded { a: int } } // Constr 0 [ I a ]
```

- **The shortcut form is encoded as `listData( fields )`.** Up to 0.4.x it
  was `constrData( 0, fields )`. The list is one constructor tag smaller
  and cheaper to decode, and it is the encoding Plutus V4 uses for the
  product types of the ledger API (plutus-ledger-api >= 1.69).
- **The explicit single-constructor form is always `constrData( 0, fields )`**
  — use it where the value must match a `Constr 0` that something else
  produces or expects.
- Multi-constructor structs are unchanged.
- **A `contract`'s datum and redeemer are NOT affected**: the types derived
  from its `state`s and methods stay constructor-encoded, so a contract's
  on-chain interface only changes through the user-declared structs it
  uses as field types.
- **Migration.** Recompiling a contract that declares shortcut structs
  changes its script bytes (hence its address) and the encoding of those
  values. Set `"encodingStrategy": "legacy"` in `pebble.config.json` to
  keep the 0.4.x encoding — verified on the four mainnet
  `the-cardano-masterpiece` validators, which recompile byte-identically
  under `"legacy"` — or rewrite the affected structs in the explicit form.
- `encodingStrategy` is now `"minimal" | "legacy"`, default `"minimal"`
  (was `"default" | "minimal"`, default `"default"`). `"default"` is still
  accepted as the old spelling of `"legacy"`.
- **The list encoding now works on every lowering path.** It existed since
  0.4.x behind the `untagged` keyword, but only parameter field access,
  `case` and `is` honoured it; a list-encoded struct bound to a `const`,
  cast from `data`, destructured, used as a loop variable, nested in
  another struct, or instantiated from a generic was still decoded with
  `unConstrData` and failed at runtime
  (`unConstrData :: not a data constructor`). All of these are fixed and
  covered by `compiler.structEncodingForms.test.ts`, which asserts
  evaluated results.
- List-encoded structs get the same decode-once field extraction as
  constructor-encoded ones.
- A cast between two data structs of the same shape but different
  encoding is now a compile error (it was the identity at runtime, so it
  only moved the failure to the first field access).
- `untagged` is accepted on structs declared inside a `namespace`.
- Runtime (SoP) structs carry the encoding of their declaration for the
  conversions to and from `data`.

### Test framework (`pebble test`)

- **Typed default fuzzers for every practical parameter type.** Property
  tests now fuzz `bytes`, `string`, `data`, enums, `Optional<T>` (both
  encodings — SoP optionals and runtime structs are passed as UPLC 1.2
  `constr` terms), `List<T>`, `LinearMap<K,V>`, `Value`, data structs
  (driven off the struct's constructors and field types, recursion-safe)
  and runtime (SoP) structs, in addition to the existing `int`/`bool`.
  Generators are seeded, deterministic, and edge-biased (zero/±1/int
  bounds, empty/hash-length byte strings, empty/singleton collections).
- **`via <expr>` fuzzers are now executable.** The compiler synthesizes a
  `( seed: int ) => T` entry point from the `via` expression — either a
  function of that shape or a plain `T` value (a degenerate constant
  fuzzer, e.g. `via 42`) — and the runner CEK-evaluates it with a fresh
  seed each iteration. Fuzzed values must be constant-representable
  (SoP-typed fuzzer results are rejected with a located reason).
- **Shrinking.** When a property test fails, the runner greedily minimizes
  the failing input tuple (integers log-converge toward the smallest
  counterexample; byte strings, strings, lists and maps shrink
  structurally) and reports the minimal inputs alongside the original
  failure. Shrink evaluations do not count toward the reported budget.
- **CLI**: `pebble test --json` emits machine-readable results (budgets
  included); `--bail` stops at the first failing file; failing property
  reports show the minimal counterexample.

### Standard library

- **Value arithmetic**: `negate`, `equals`, `subtract`, `isZero`, `geq`,
  `leq` as `Value` methods and under `std.value`, plus the
  `std.value.singleton( policy, name, amount )` and
  `std.value.assetClass( policy, name )` constructors,
  `Value.amountOfAsset( ac )`, the `AssetClass` prelude struct and the
  `POSIXTime` alias.
- **Script-context helpers** (methods on the prelude types, mirrored under
  `std.tx` / `std.interval`): `Tx.signedBy( pkh )`,
  `Tx.findInput( ref )`, `Tx.outputsToCredential( c )`,
  `Tx.inputsFromCredential( c )`, `Tx.valuePaidTo( addr )`,
  `TxOut.inlineDatum()`, `Interval.lowerBoundFinite()`,
  `Interval.upperBoundFinite()`, `Interval.contains( t )`,
  `Interval.isEntirelyAfter( t )`, `Interval.isEntirelyBefore( t )`.
  The interval helpers read `isInclusive` with the LEDGER bool encoding
  (PlutusTx: `False = Constr 0`, `True = Constr 1`).
- **Lists**: `std.list.at` (returns `Optional<T>`), `concat`, `reverse`,
  `sum`, `count`.
- **LinearMap**: `std.linearMap.has`, `insert` (replace-or-prepend),
  `remove`.
- Fix: single-constructor prelude structs now carry their method table on
  the type itself (`methodNamesPtr`), enabling methods on `Tx`, `TxOut`
  and `Interval`.

### `targetPlutusVersion` compiler option

- New `pebble.config.json` / `CompilerOptions` field
  `targetPlutusVersion: "v3" | "experimental-v4"` (default `"v3"`,
  case-insensitive). The context type NAMES are always the same —
  `ScriptContext`, `Tx`, `TxIn`, `TxOut`, `Address`, `ScriptInfo`,
  `ScriptPurpose` — and this option decides **which ledger-API family
  defines them**. There are no suffixed variants and no mixing: exactly
  one family exists per compilation, so flipping the target re-types the
  same source against the other context shape.
- The plain `"v4"` spelling is **reserved until Plutus V4 is active on
  mainnet** (the Dijkstra hard fork) and rejected with guidance; the
  `experimental-` prefix makes the pre-release nature of the Dijkstra
  shapes explicit while CIP-0118 is still Proposed. When the fork lands,
  `"v4"` becomes the name and `"experimental-v4"` will keep working as
  an alias.
- **`contract` declarations compile under `"experimental-v4"`**: the
  purpose dispatch derives against whichever context family the target
  selects (the V4 `Withdraw` arm keeps the `credential` field name — an
  `AccountId` is a credential — so every pre-existing purpose keeps
  working), and `context.tx` is the V4 `Tx`.
- **New `guard` contract method keyword** for the Plutus V4 guarding
  purpose (CIP-0112 / CIP-0118):

  ```ts
  contract Batch {
      guard check() {
          const { guardIndex, topTxInfo } = context;
          match topTxInfo {
              when Some{ value: top }: { /* top-level: whole batch visible */ }
              when None{}: { /* executing inside a sub-transaction */ }
          }
      }
  }
  ```

  `context.guardIndex` and `context.topTxInfo` (`Optional<TopTxInfo>`)
  are available in guard methods. Guard methods are appended LAST in the
  merged direct-redeemer union, so adding a guard to an existing contract
  never changes the tags of its other methods. `guard` requires
  `targetPlutusVersion` `"experimental-v4"` (or newer): under `"v3"` it
  is rejected with a located diagnostic naming the option; inside a
  `state` it is a parse error (states only have spend methods).
- **New `top` / `nested` execution-level keywords for contract methods**
  (Plutus V4 nested transactions, CIP-0118): `top <purpose>` declares a
  method valid only in the top-level transaction, `nested <purpose>` one
  valid only inside a sub-transaction — `nested spend`, `top guard`,
  `nested mint`, ... A purpose keyword without a level keyword defaults
  to `top`. The derived contract body matches `tx.subTxIx` **before**
  the purpose (`None` → top-level methods, `Some` → nested methods), and
  a level with no methods is unconditionally `fail` — so **a contract
  written without any level keyword always fails when executed inside a
  sub-transaction**. Levels apply to state spend methods too, and the
  merged redeemer union / tag order is level-independent (a contract
  compiled under `"v3"` with `top` keywords is byte-identical to one
  without). Under `"v3"` `nested` is rejected with a located diagnostic
  naming the option; `top`/`nested` remain usable as identifiers (a state
  field named `top` still parses).

### Plutus V4 (Dijkstra) prelude types

- The full V4 script-context type family, mirroring
  **plutus-ledger-api 1.71.0.0** (1.68 introduced `PlutusLedgerApi.V4`
  and `dijkstraPV = 12`; 1.69 changed the encoding of its product types,
  see below; 1.71 renamed a field of `TopTxInfoSimplified`), under the SAME names as
  the V3 family: `ScriptContext` (4 fields, incl. the executing
  script's own hash), `Tx` (19 fields — no fee, no requiredSigners;
  adds `subTxIx`, `directDeposits`, `accountBalanceIntervals`,
  `guards`, `requiredTopLevelGuards`), `TxOut`/`TxIn`/`Address`,
  `POSIXTimeRange` (plain optional bounds), `AccountId`,
  `AccountBalanceInterval(s)`, the account-based `TxCert`,
  `ScriptPurpose` (script hash in every constructor, new `Guarding`),
  `ScriptInfo` (incl. `Guard` with the CIP-0118 `TopTxInfo` whole-batch
  view) and `TopTxInfo(Simplified)`.
- **V4 product types are list-encoded.** plutus-ledger-api 1.69 encodes
  every single-constructor type of the V4 ledger API as a plain `List` of
  fields instead of `Constr 0 fields`: `ScriptContext`, `Tx`, `TxIn`,
  `TxOut`, `Address`, `POSIXTimeRange`, `TopTxInfo`,
  `TopTxInfoSimplified`, and the products V4 shares with V3 by name —
  `TxOutRef` (also as governance action id), `Rational`,
  `ProtocolVersion`, `ConstitutionInfo`, `ProposalProcedure`,
  `AssetClass`. The shared ones are list-encoded under
  `"experimental-v4"` and stay `Constr 0` under `"v3"`;
  `std.value.assetClass` and `Value.amountOfAsset` follow the target.
  Sum types keep their constructor indices.
- **`TopTxInfoSimplified.redeemerHashes: List<ScriptHash>`** replaces
  `scriptPurposes: List<ScriptPurpose>` (plutus-ledger-api 1.71: the
  aggregated batch view keeps only the script hashes of the redeemers).
- **Validated against the ACTUAL library encodings, not the source
  reading**: `compiler.v4Prelude.test.ts` decodes golden fixtures
  generated by running plutus-ledger-api 1.71's own `toData` on sample
  values of every V4 type (55 fixtures, every constructor covered) back
  through the pebble types on the CEK machine. The generator is vendored
  at `scripts/v4-fixtures`.
- The Dijkstra hard fork has not happened and CIP-0118 is still
  Proposed, so these types may track upstream changes until the fork;
  they exist only under `targetPlutusVersion: "experimental-v4"` and the
  default V3 prelude is untouched.

### Fixed

- **⚠ `match` with an `else` arm on a data struct with 3+ constructors
  sent EVERY value to the `else` branch.** The case lowering placed one
  shared wildcard-body IR node into every unmatched branch slot; IR
  nodes are single-parent, mutated-in-place trees, so the sharing
  corrupted the dispatch and the whole `match` collapsed into the
  wildcard body at compile time (2-constructor structs used the
  wildcard once and were unaffected — which is why the escrow examples
  never hit it). Every wildcard placement now clones
  (`TirCaseExpr.ts`). Exhaustive matches were always correct, and the
  deployed mainnet contracts recompile byte-identically.
- Destructuring through an ALIAS of a data struct
  (`const PubKey{ hash } = accountId;` where `AccountId` aliases
  `Credential`) failed with "deconstruction of non-struct type"; the
  deconstruct paths now unalias first.

### UPLC-CAPE

- New `examples/uplc-cape` project with the open-optimization `fibonacci`
  and `factorial` submissions and the `two_party_escrow` real-world
  contract submission (see `BENCHMARKS.md`).

## v0.4.5

A single fix, but a consequential one: it removes the last known
compute-once hole, and takes compiled size and compile time down with it.

- **⚠ PERFORMANCE (compute-once, across `&&` — second path): a `const`
  whose references all sit INSIDE branches is no longer duplicated per
  branch.** v0.4.4's `&&` fix (below) covers values whose references surface
  in WAVES, which take the single-reference placement path. When every
  reference is already in the tree at once, placement instead takes the
  per-branch DUPLICATION block — and that had no `eagerFnScope` exemption,
  so a `&&` cascade (which lowers to SEQUENTIAL sibling cases, one "branch
  group" per conjunct) gave the value one binding PER CONJUNCT, all of them
  evaluated on the accept path. Whether a validator hit this came down to
  how its references happened to surface rather than to anything in its
  source, which is why two structurally equivalent GravityDex swap handlers
  sat at 0.93x and 7.2x of the reference implementation. A fn-scope-eager
  declaration evaluates once per call regardless of in-function dispatch,
  so it now skips that block entirely. On the affected validator the
  heaviest evaluation went **10.955B -> 0.891B cpu (12x)** and its artifact
  **11.9 kB -> 5.8 kB**. Guarded by a second case in
  `compiler.computeOnceAcrossBranches.test.ts`, which keeps every reference
  out of the first conjunct — that is what arms the duplication block.
- **Compile time drops with it.** The duplication was also inflating the IR
  tree, so removing it cut whole-project build time by an order of
  magnitude. The single validator that had resisted every earlier
  compile-time fix (65.9 min, previously assumed to be an unrelated
  bottleneck) turns out to have been this same defect, and now compiles in
  4.6 min.

Measured across the GravityDex audit corpus (26 validators, same harness and
seed as the 0.4.4 numbers):

| | 0.4.4 | 0.4.5 |
|---|---|---|
| a2t pool validator vs reference impl | 7.2x | **0.94x** |
| a2t family total | — | **88.0% cpu / 83.5% mem** |
| t2t family total | 93.5% / 85.6% | **90.0% / 82.8%** |
| script size vs aiken | 117% | **83%** (smaller on 9 of 10) |
| whole-project compile | ~66 min | **4.7 min** |

Behaviour is unchanged everywhere it was already correct: 844 compiler
tests, the masterpiece regression gate, the 74-case validator matrix and the
t2t / a2t / stable accept+reject harnesses all pass, with no redeemer
encoding drift.

## v0.4.4

Every bug from the GravityDex-port audit is fixed (regression coverage in
`compiler.gravityDexBugs.0_4_3.test.ts`; that file's bug numbering).

- **⚠ CRITICAL: integer constants in (2^30, 2^52) no longer corrupt.** The
  flat encoder in `@harmoniclabs/uplc` delegated naturals up to
  `MAX_SAFE_INTEGER` to 32-bit bitwise chunking, silently truncating every
  emitted integer constant with |value| in (2^30, 2^52) — e.g. 1e15 became
  1e15 mod 2^30. Fixed in `@harmoniclabs/uplc` 2.0.7 (now the minimum
  dependency); const-folded sums and folded int-list elements landing in
  the window are covered too.
- **⚠ Requires `@harmoniclabs/cbor` >= 2.0.2.** That release fixes two
  bignum defects reachable from Pebble through `data` constants: integers
  below -(2^64) could not be serialised AT ALL (`CborNegInt` stored the
  tag-3 payload in place of the value, so the encoder rejected its own
  object with "encoding invalid negative integer as CBOR"), and every
  integer above 2^64 fell into a warn-and-recover path that printed a
  "please report this issue" warning and dumped the object to the console
  on each occurrence.
- **⚠ CORRECTNESS: loop control flow at any nesting depth.** A new
  `LoopEscape` channel threads `break`/`continue` results through
  intermediate `if`/`match` layers, and `return` wrapping has a single
  owner (the nearest state layer, bubbling one level at a time):
  - `return` inside a loop body no longer crashes the backend, and at
    nesting depth ≥ 2 no longer SILENTLY returns the wrong value;
  - `break` under two or more `if` levels exits the loop instead of
    trapping ("constructor tag out of range");
  - `continue` now advances the iterator: a fresh copy of the loop's
    update statements is spliced before every user `continue`, fixing the
    for/for-of infinite loop it always caused, at any depth.
  (Also fixes a 0.4.3 regression where the loop-state type was mutated
  through the clone-interning of struct types, deleting its early-return
  constructor.)
- **`export function` is visible module-wide.** Statement hoisting now
  classifies through `export` wrappers, so exported declarations keep
  their group ordering; previously every exported declaration sank below
  all plain ones and a non-exported function could not reference an
  exported one declared first.
- **`n < (s + 1)` parses as a comparison.** The speculative generic-call
  interpretation of `<` rolls back any diagnostics it recorded while
  failing, instead of leaking a bogus "')' expected".
- **Bare struct literals resolve.** A struct declaration (and a struct
  import) now registers its constructors for bare literal construction —
  `const s = SW{ a: x };` works without a type annotation or `using`,
  including inside loop and `test` bodies.
- **`std.builtins.mkNilData()` evaluates.** The nullary Pebble builtin is
  now a delayed UPLC builtin applied to unit, matching the zero-arg
  calling convention; previously runtime failed with "cannot force
  builtin mkNilData that has already received all its arguments".
- Unknown properties on loop-bound map entries (`e.fst`) error with the
  same 2339 diagnostic as everywhere else (regression-covered).
- **⚠ CORRECTNESS: free-variable analysis is properly scoped.** The
  binding-placement machinery's `getUnboundedVars` collected bound binder
  symbols in one flat set over the whole value — since cloned IR reuses
  binder symbols, a cloned binder fragment anywhere masked genuinely FREE
  occurrences of the same symbol elsewhere; mis-detected "closed" values
  were hoisted to the program root with dangling references, crashing the
  final lowering with "Variable not found in scope chain" on large
  validators (GravityDex BUG 13 — const-bound closures passed to
  higher-order functions). The analysis is now path-scoped; the audit's
  failing token-pool configuration compiles clean.
- **⚠ CORRECTNESS: application regrouping bails on reused binder symbols.**
  A second, independent cause of the same "Variable not found in scope
  chain" crash: `groupIndependentApplications` keys arguments by parameter
  SYMBOL, and cloned IR reuses those symbols — so a collapsed application
  chain could hold the same symbol twice (silently dropping one argument
  from the symbol-keyed map) or hold one that also occurs free at the
  regrouping root (masking a real dependency, since free occurrences are
  subtracted). Either way bindings moved across their own references. Both
  configurations are now detected and the original chain kept, which is
  always sound. This is what unblocked `adaStateContract`.
- **⚠ PERFORMANCE (compute-once): a `const` captured by a loop no longer
  re-evaluates per iteration.** A binding whose value the compiler cannot
  prove total (any user-function call) and whose references sit inside a
  loop was inlined into the loop body — the GravityDex audit measured a
  fold paying a FULL `isqrt` per element (12.29M cpu each; 71× the
  reference implementation on the real swap path, pushing the protocol
  past its own fee cap). Such bindings are now placed ONCE, just above
  the loop's recursive node — faithful to the source's
  eager-at-declaration `const` semantics — and the same rescue applies at
  branch-root placements. Regression-guarded by an evaluated
  marginal-cost-per-element test (`compiler.computeOnce.test.ts`).
- **⚠ PERFORMANCE (compute-once, through closures): a `const` captured by
  a lambda passed to a higher-order function no longer re-evaluates per
  call.** The dominant real-world shape puts the recursion in the CALLEE
  (a predicate handed to a fold), so the loop-only rescue above never saw
  it and the value was buried inside the closure: measured 23.81M cpu per
  fold element. Placement now floats such a binding above the outermost
  lambda it does not depend on, governed by an evaluation-frequency
  automaton — a multi-arm dispatch edge blocks the lift (hoisting an
  arm-specific value above dispatch would run it on foreign arms) unless
  an enclosing loop above it justifies pre-loop evaluation. Now 1.15M
  per element.
- **⚠ PERFORMANCE (compute-once, across `&&`): a `const` referenced from
  several conjuncts of a boolean cascade no longer re-evaluates per
  conjunct.** A `&&` chain lowers to SEQUENTIAL sibling `IRCase`s (each
  conjunct cases on the previous one's result), so per-branch bindings of
  a shared value never nest — every conjunct re-bound and re-computed it.
  The GravityDex swap validator re-ran one oracle fold 44 times: a single
  script evaluation cost 28.35B cpu. Declarations at the unconditional
  top level of a function are now marked `eagerFnScope` (source evaluates
  them exactly once per call regardless of any in-function dispatch), and
  their placement ignores dispatch debt, settling in ONE binding. That
  eval now costs 1.67B; the validator's compiled size fell from 20.4 kB
  to 7.2 kB. Guarded by `compiler.computeOnceAcrossBranches.test.ts`,
  which asserts cost does not scale with conjunct count. The complementary
  guarantee — that no binding is floated onto a path the source would not
  have evaluated — is guarded by `compiler.lazyLambdaConst.test.ts`
  (a failing `const` inside an uninvoked lambda must not run).
- **Duplicate nested bindings of the same value are dropped.** Shared
  bindings surface in waves during placement, and a wave that could not
  reuse an existing binder created its own binding of the same value —
  when one nests inside another's scope, the inner one is pure waste
  (an `IRVar` resolves to the innermost binder, which binds the same
  value). Such re-bindings are now removed.
- **OPTIMIZATION: predicate closures eta-reduce to partial builtin
  applications.** `const isTarget = (e: int) => e == captured;` compiles
  to `equalsInteger captured` (commutative flip), and `\x -> f x` reduces
  to `f` when `x` is not free in `f` — no closure allocation, fewer
  captures for the binding-placement machinery. Guarded so nothing
  effectful ever moves from call time to build time
  (`etaReduceLambdasAndReturnRoot`).
- **⚠ PERFORMANCE: compile time was quadratic in program size.** Several
  IR passes drove their worklist with `pop()` + `unshift(...)`, and three
  helpers collected application spines with `args.unshift(arg)`. Both look
  like ordinary FIFO code and neither changes the emitted script by a single
  byte — but `Array.prototype.unshift` moves every element already in the
  array, so walking a tree cost O(nodes^2) in hidden memmove. Measured on a
  6.6 kB validator: 630k visits against a worklist peaking at 11.5k entries,
  i.e. **5.5 billion element moves in one pass call**. All of them now use an
  index-advanced queue (same visit order) or `push` + a single `reverse`.
  Measured on the GravityDex corpus, with byte-identical output: the two
  worst passes **181.1s -> 4.6s (39x)**, `stateContract` **4.7 -> 2.0 min**,
  and the largest validator **65.9 -> 6.3 min (10x)**. `getSortedLettedSet`
  also replaced a linear `indexOf` per term with a map lookup.
  Regression-guarded by `compiler.compileWorkBounds.test.ts`, which asserts
  on DETERMINISTIC operation counts (identical on every machine) and their
  scaling, never on wall-clock time.
- **PERFORMANCE: large-validator exports are significantly faster.** The
  binding-placement pass searched the WHOLE program once per shared
  binding (quadratic; measured 26% of a near-hour GravityDex export) —
  it now searches from the binding's anchor scope. Array-like IR proxies
  iterate their backing array directly (was ~9%). Measured: a real
  8.8 kB validator export dropped from 77.5 s to under 60 s with
  byte-identical output; the compiler's own suite runs ~2× faster.
- **Internal scope-chain errors identify the mis-placed binding.** A
  "Variable not found in scope chain" failure is always a compiler bug, and
  it used to surface with no indication of WHERE. It now reports the
  offending variable's IR ancestry (binder chain with parameter names), so
  the bad placement is identifiable from the error alone.
- **Const-bound struct literals no longer poison the enclosing function.**
  `const c = S { a: x, b: 2 };` inside any function resolves (same
  constructor-registration fix as the bare-literal item above); previously
  every later reference to the enclosing function failed with
  "is not defined" naming the function.

## v0.4.3

Generic and recursive struct declarations, for both the data and the runtime
(SoP) encodings; regression coverage in `compiler.genericStructs.test.ts`
and `compiler.recursiveStructs.test.ts`.

- **Generic structs.** `struct Box<T> { v: T }` declares a generic struct
  template; `Box<int>` in any type position instantiates it through the same
  machinery as the native `List`/`Optional`/`LinearMap` generics. Works for
  plain, `data` and `runtime` declarations, with any number of type
  parameters, nested applications (`Box<Box<int>>`, `Box<List<int>>`), and
  generic-struct fields referencing other generic structs. Instantiations
  are distinct types: `Pair<int, bytes>` is not assignable to
  `Pair<bytes, int>`. Generic structs can be exported and imported across
  files, and appear in generic function signatures
  (`function unbox<T>( b: Box<T> ): T`) — with the type arguments INFERRED
  at the call site (`unbox( b )` with `b: Box<int>` binds `T = int`; the
  unifier matches applied generic structs argument-wise, so it also
  terminates on recursive ones like `Tree<T>` and rejects inconsistent
  bindings). Wrong-arity applications
  (`Box<int, bytes>`) and duplicate type-parameter names are compile errors;
  methods on generic structs are rejected with a clear "not supported yet"
  diagnostic.
- **Recursive structs.** A struct's fields can now reference the struct
  itself, a struct declared later in the file, or form mutually-recursive
  groups — `struct IntList { Nil{} Cons{ value: int, next: IntList } }`
  previously failed with "`IntList` is not defined". Struct names are
  forward-declared before any field compiles, and every compile-time type
  walk (concreteness, cloning, decode-once field extraction, the show/data
  encoders) now terminates on self-referential types.
- **Generic + recursive combined.** `struct Tree<T> { Leaf{ value: T }
  Branch{ value: T, left: Tree<T>, right: Tree<T> } }` works for both
  encodings; instantiation preserves the recursive structure
  (`Tree<int>`'s branches are `Tree<int>` by reference).
- **Recursion across the data boundary.** Data-encoded recursion is fully
  supported — values decode lazily, one level per `case`, so building,
  matching and recursive traversal all evaluate on-chain. A recursive
  `runtime struct` is runtime-only: building, matching and field access
  work, but converting one to/from `data` (datum/redeemer boundary,
  `as data`) is a clear compile error steering to `data struct`, never a
  compiler hang.
- **Runtime structs as function parameters.** A runtime-only struct can now
  be passed to and returned from functions; previously the parameter type
  silently failed to resolve (only its data encoding was consulted). A
  runtime struct field typed with another runtime struct no longer silently
  drops the field.
- **Type-parameter fidelity.** Cloning a `TirTypeParam` no longer loses its
  identity symbol, which substitution relies on.
- **⚠ CORRECTNESS: `data struct` with a `List<…>` field no longer
  miscompiles.** Converting a list with non-data elements to `data` consed
  the mapped elements onto a nil of the wrong list type (a runtime
  `mkCons :: incongruent list types` trap in every data struct holding a
  `List<int>`-style field) and never wrapped the inline result in
  `listData`; additionally, constant list literals in struct fields ran a
  nested compilation inside the outer compile's context, corrupting the
  outer pipeline (backend crashes). Nested eager compiles now run isolated
  on a clone; regression matrix (field type × encoding, asserted by
  evaluation) in `compiler.structFieldRoundTrip.test.ts`.
- **Generic type aliases.** `type Al<T> = List<T>` (and aliases of generic
  structs, multi-param aliases, aliases in signatures, exported aliases)
  instantiate through the same machinery as generic structs, with arity and
  duplicate-param diagnostics.
- **User interface impls compile.** The `self` receiver of a
  `type X implements I { m( self ) … }` block is now typed with the
  implementing type, so user-defined impls (e.g. a custom `show` or
  `toData`) compile and override the built-in derivation — including when
  resolved as the dictionary of a constrained generic.
- **`.toData()` is a universal method.** Every data-encodable value
  converts with `x.toData()` (identity for already-data-encoded types), and
  a `<T implements ToData>` generic body can call it on `T`-typed values —
  each instantiation dispatches to the built-in conversion or the user's
  impl. Recursive `runtime struct`s remain rejected at the data boundary.
- **Re-exports.** `export * from "./lib.pebble"` and
  `export { x, y as z } from "./lib.pebble"` merge the referenced file's
  exported symbols into the re-exporting file's exports (chains work; per
  TS semantics the names are NOT brought into the local scope; missing
  members and collisions are clear errors). Tests in
  `compiler.reExports.test.ts`.
- **⚠ CORRECTNESS: `Optional` values follow one payload convention
  everywhere.** The named `Some{ value: … }` literal stored its payload
  raw while every consumer expected data — so a `Some` built in Pebble and
  matched with `case` trapped at runtime ("unIData :: not data value"),
  standalone or as a struct field. The literal now encodes the payload,
  and the optional data-conversion branches were aligned to the same
  convention. An optional field in a `runtime struct` also no longer
  crashes the compiler (a two-constructor optional was being flattened as
  a single-constructor struct), and generic data structs instantiated at
  `Optional<…>` construct correctly.
- **⚠ CORRECTNESS: cloning a `case` IR node no longer shares its
  scrutinee.** The shared node let one compilation's in-place pipeline
  mutations poison every other tree using the same (module-level) helper —
  the "only closed terms can be hoisted" backend crash on a `bool` field
  in a multi-constructor `data struct`, and a source of order-dependent
  miscompiles. Emitted bytecode can shift slightly as a result (the
  redeemer wire format is unchanged — verified by the executing parity
  tests before re-recording the pinned snapshot).
- **Struct-field round-trip matrix.** `compiler.structFieldRoundTrip.test.ts`
  now evaluates every common field type × both encodings × single-ctor /
  multi-ctor / generic instantiation — the class of silent field-encoding
  bugs (27, 41, 42, 43, 44, 45) is under permanent guard.
- **`Value` fields in data structs.** A native `Value` in a data-encoded
  struct round-trips (`valueData`/`unValueData`); previously the encoder
  had no Value branch and export died with an internal message after a
  clean `check`.
- **`case` expressions are no longer newline-sensitive.** The case parser
  consumed the semicolon that terminates the ENCLOSING statement, so
  `const x = case … ; return x;` on one line failed with "Unexpected
  token" while the multi-line form parsed — formatting changed semantics.
  (A stray `;` immediately before `)` inside a parenthesized case — only
  ever accepted because of that quirk — no longer parses.)
- **Namespace-qualified struct constructors.** `M.S.C{ v: n }` (and deeper
  paths like `A.B.S.C{ … }`) construct through the namespace, with the same
  local-visibility rule as qualified type annotations; previously only the
  two-segment `Type.Constructor{ … }` form parsed and the qualified form
  died with "Unexpected token".
- **Generic types in cast position.** `as LinearMap<bytes, bytes>` (and
  `as Box<int>` for user generics) resolves instead of "'LinearMap' is not
  defined", and re-typing a `LinearMap`'s keys/values lowers as the
  identity — making the documented
  `std.builtins.unMapData( d ) as LinearMap<…>` idiom work end to end (the
  aliased workaround previously threw at export too).

## v0.4.2

Type-system audit fixes, from an independent audit; regression coverage in
`compiler.auditBugs.0_4_1.test.ts`.

- **⚠ CORRECTNESS: SoP (`runtime struct`) multi-constructor literals ran
  the wrong `case` arm.** Every SoP struct literal was emitted as
  `IRConstr(0, …)` regardless of which constructor was named, so matching a
  non-first variant silently ran the first arm. Now uses the constructor's
  real index.
- **`case` expressions are checked like `match` statements**: a
  non-exhaustive `case` with no wildcard is now a compile error, and arms
  with incompatible types are rejected via a type join instead of silently
  taking the first arm's type.
- **`export()` surfaces diagnostics** instead of draining them and
  succeeding — it now throws on any ERROR (warnings tolerated), matching
  `compile()`/`run()`. This unmasked that the `Show` interface was unwired
  for structs, `Value`, and `trace` of a Show-able value — all now wired
  through `_showIR`.
- **Return-type inference recurses** into `if`/`match`/loop/block bodies, so
  a function whose returns are all nested (`if(..) return a else return b`)
  infers correctly instead of `void`.
- **Generic type declarations no longer crash the compiler**: generic
  structs/aliases/interfaces emit located "not supported yet" diagnostics,
  and a generic container in a generic signature (`function wrap<T>():
  List<T>`) now lowers symbolically and monomorphizes instead of throwing.
- **Parser**: interface method signatures may end with `;`; nested `match`
  patterns parse and `else:` is accepted, with nested *refinement* patterns
  giving one clear diagnostic pointing at the bind-then-`case` workaround;
  `export`/`private` on namespace members parse, and `export … from`
  re-export gives a clear "not supported yet" diagnostic.
- **Qualified type paths no longer leak**: `M.T` resolves only members of
  `M`, not any file-level type reachable by walking scopes.
- **`List.map` / `LinearMap.map` work with a lambda.** The callback's output
  type (`(A) => B`) is now inferred from the lambda instead of leaving `B`
  unresolved — previously `l.map( x => x + 1 )` failed with the maximally
  confusing "Type `(int) => T` is not assignable to type `(int) => T`" (a
  type not assignable to itself). Type-changing maps (`int -> bytes`,
  `int -> bool`) work too.
- **Higher-order functions can be declared.** A function type can now be
  written in a parameter annotation with TypeScript syntax —
  `function ap( f: (a: int) => int, x: int ): int { return f( x ); }` — so
  users can write their own `map`/`fold`/etc. Lambdas passed to a user
  higher-order function get exactly the same treatment as those passed to
  the built-in combinators: the `const`-only capture rule still applies, and
  a captured expensive `const` is still evaluated once (not per call).

## v0.4.1

- **New `std.value.zero`** — the empty native `Value`. There is no UPLC
  constant of the builtin Value type, so it is built at runtime from an
  empty map (`unValueData( mapData( mkNilPairData( () ) ) )`) and HOISTED:
  however many times a contract mentions it the script builds it once, and
  scripts that never mention it don't contain it. Carries the full `Value`
  method table (`.lovelaces()`, `.amountOf(..)`, `.union(..)`, ...) and
  works as the identity for `+` / `union` and as a loop-accumulator seed.

- A namespace member that is a VALUE can now be dotted further —
  `std.value.zero.lovelaces()` — instead of being rejected as an
  incomplete namespace path.

- **⚠ SECURITY: a loop whose checks were its only purpose was DELETED.**
  When a loop's single reassigned variable was dead after the loop, its
  result was bound as a letted constant nothing referenced — and letteds
  only materialize at their references, so the whole loop, asserts
  included, never reached the compiled script. A validator's "for every
  owned item, require the holder's signature" loop compiled to nothing
  (masterpiece BUG 26: anyone could edit anyone's plot; the reduced repro
  compiled to a 36-byte always-accept script). Such loops now keep the SoP
  lowering, where the loop call is a `case` scrutinee and is therefore
  always evaluated. Perf-neutral; affected scripts get bigger because the
  missing checks are back. **Recompile and redeploy any contract with a
  loop whose checks are its only effect.** Covered by 13 tests in
  `compiler.masterpieceBugs.0_4_0.effectOnlyLoop.test.ts` (`for`/`while`/
  `for-of`, sequential and nested loops, per-iteration and no-over-run
  checks, a structural check, and the `find`-destructure symptom).

## v0.4.0

Planned as 0.3.7; promoted to 0.4.0 for scope: cross-contract type
access, a long list of miscompilation fixes, one breaking encoding
change, and an optimizer campaign that cut the benchmark contracts'
CPU, memory and size by 2-3x (see "Performance").

### Features

- **`export contract C { ... }` is now legal.** Exports the contract's
  TYPE-level symbols (derived from method signatures only): `import { C }`
  enables `od as C` and `od as C.State`. Non-exported contracts stay
  opaque. Covered by `compiler.contractExports.test.ts`.

- **New `redeemerof` type operator.** `redeemerof C` is the union of the
  contract's direct methods; `redeemerof C.State` is that state's
  spend-method union. Works in casts, matches, annotations, behind
  namespaces, and can be named with `type X = redeemerof C;`. Contextual
  keyword — a user type named `redeemerof` keeps working. Misuse gets
  diagnostics 30201-30206.

- **Import cycles are allowed for type/contract exchange** (the "each
  validates the other's UTxOs" pattern): files in a cycle get a
  types-only pre-pass. Importing a VALUE across an unfinished cycle is
  diagnostic 6056. Covered by `compiler.circularImports.test.ts`.

- **⚠ BREAKING: one merged redeemer union per contract's direct
  methods**, tagged in order *spend, mint, withdraw, certify, propose,
  vote*; method names must be unique across purposes (diagnostic 30200).
  Contracts with a SINGLE direct-method purpose (the common case) stay
  byte-identical to 0.3.6; contracts mixing purposes change their
  redeemer encoding and must be redeployed. Per-state redeemers
  unchanged.

- **New rule: lambdas can only capture `const` bindings** (diagnostic
  30207). Closures cannot observe later `let` reassignments on-chain, so
  such code silently misread; loop bodies are unaffected.

- Fixed `pebble run` breaking on `import { X } from "..."`.

### Fixes

Miscompilations reported from `the-cardano-masterpiece` against 0.3.6,
each covered by a `compiler.masterpieceBugs.*` regression test:

- **⚠ Redeemer field extractors could run in OTHER dispatch arms**
  (`force headList []` from a sibling method): letted placement climbed
  out of `Case` branches; it now stops at branch boundaries. Recompile
  contracts with multiple methods per purpose.

- **⚠ Extractors shared by several arms still ran in every arm** (their
  LCA sat above the dispatch): non-closed shared letteds are now
  duplicated into each referencing branch.

- **⚠ Single-use letted values could escape their dispatch arm** (BUG 23:
  editing one method miscompiled an untouched one): the one placement
  climb without the branch stop now has it.

- **⚠ Repeated same-constructor destructures corrupted earlier bindings**
  (two `const Some{ value: x } = ...` in one method remapped the first
  binding to the second): user patterns now key SSA renames by binding
  name, not struct field name. Could silently validate with the wrong
  subject — recompile.

- **⚠ PERF: `const`s referenced inside lambdas re-evaluated per call**
  (measured up to 58.8B CPU on-chain): total `const` values now float
  out of closures and evaluate once; const integer arithmetic — including
  division by a non-zero constant (BUG 24) — is comptime-evaluated for
  the totality check. Placement changes compiled bytes: recompiling with
  0.4.0 can change script hashes; data encodings are unaffected.

- **⚠ `Value ==` failed on values with negative quantities (burns)**:
  now lowered as `equalsData(valueData a, valueData b)` — exact,
  order-independent, total. `contains` keeps its per-spec semantics.

- **⚠ Bare fallback `spend` is now reachable for ill-formed datums**: the
  state dispatch guards the decode instead of crashing before the
  fallback could run.

- **IR rewrite pass could silently replace the program with a dead
  fragment** (stale queued nodes of already-replaced subtrees).

- **Custom natives could survive to the forcing pass**
  (`getNRequiredForces ... -48`): the drain loop now re-runs native
  lowering to a fixpoint.

- **Under-forced / double-forced shared builtin bindings** (three root
  causes); a structural audit test now verifies every compiled builtin
  carries exactly its required forces.

- **`lookup` on a typed `LinearMap` compared the key RAW**
  (`equalsData :: not data`): keys are now converted to data at the call
  site.

- **Prelude types usable in cast position** (`tagData as TxOutRef`
  previously "not defined").

- **Doc fix: single-state contract datum ABI** is (and always was) the
  wrapped `Constr 0 [fields]` form, not bare fields.

- **Note on the parameter ABI** (not a code change): contract `param`s
  are applied as their RUNTIME representation — native constants for
  scalars, plain data for data-encoded types. Do not wrap scalar params
  in `DataB`/`DataI` off-chain.

- Companion fixes in `@harmoniclabs/plutus-machine` (3.0.5): the CEK
  machine halts immediately on builtin errors, matching the node
  (scripts the node rejects no longer pass locally), and a `case` on an
  error value propagates the underlying message. Update the machine
  wherever tx evaluation happens off-chain.

### Performance

Optimizer campaign driven by CEK-level profiling of the
`the-cardano-masterpiece` contracts (full analysis in that repo's
`BENCHMARK_ANALYSIS.md`). Policy is
MEMORY-FIRST: machine steps carry memory cost, and real transactions hit
the memory limit before the CPU limit.

- **Decode-once field extraction**: property accesses on the same
  data-struct subject share one set of field extractors instead of
  re-decoding at every access site (scripts -15-22%, init CPU
  2.26B -> 1.39B).

- **`.length()`** is a recursive counter (~200k CPU per element) instead
  of `lengthOfArray(listToArray(xs))` (20-360M per call).

- **Letted grouping across loop continuations**: grouping no longer
  splits at delays, eliminating per-iteration re-evaluations (226 in the
  masterpiece contract, incl. duplicate sha256-of-14KB chains).

- **Expensive closed values bind per dispatch arm** instead of running at
  the script root on every execution (~350M saved per unrelated method).

- **List helper templates** (`find`, `lookup`, `some`, `every`,
  `filter`) use case binders instead of per-element
  `headList`/`tailList` (~180k per element per pass).

- **Late single-use inline pass** clears bindings minted by the UPLC
  optimization passes themselves (91 -> 14 residual).

- **Raw-data `amountOf`**: fresh-fromData subjects walk the raw
  `unMapData` pair-list instead of paying `unValueData`'s whole-map
  conversion (~7M per call). Not applied where the extra steps would
  raise memory.

- **Data round-trip elimination (IR peephole)**: always-safe
  decode-after-encode rewrites (`unX(X(v)) -> v`,
  `headList(mkCons(x, xs)) -> x`, `unConstrData(constrData(...))`).

## v0.3.6

Bug fixes (all reported against `0.3.5` from the `the-cardano-masterpiece`
project, each covered by a regression test under
`src/compiler/__tests__/compiler.masterpieceBugs.0_3_5*.test.ts`):

- **Multi-use functions are no longer inlined at every call site (script size
  multiplied).** Each call site converted its own copy of the function body to
  IR with fresh symbols; since IR hashing is symbol-identity based, the copies
  hashed differently and the hash-based sharing pass treated each as
  single-use, inlining a full copy of the body per call. The conversion is now
  memoized per function (symbol-preserving clones per site), so all call sites
  hash identically and the body is bound once. Measured on real contracts:
  17704 → 8107 and 7458 → 4292 bytes, with no source changes.

- **Qualified type names (`Ns.Type`, `Struct.Constructor`, `Contract.State`).**
  The type parser stopped at the first identifier, so `od as SC.First` parsed
  as `(od as SC).First` (ERROR 2339) and state/struct variants could not be
  named as types at all. Dotted type paths now parse (TS-style; type args bind
  to the last segment) and resolve as namespace members or as the struct/state
  union NARROWED to the named constructor — decoding checks the constructor's
  tag in the parent type, so casting the wrong variant fails at runtime
  instead of silently mis-decoding.

- **Context-destructured variables resolve inside nested struct/array
  literals.** After `const { tx, policy } = context;`, using `policy` as a
  field value of a (nested) struct literal failed with `'policy' is not
  defined` — the contract-body renamer did not recurse into container-literal
  elements/field values.

- **`let` accumulator assigned in `if` branches no longer crashes IR
  generation** (`variable 'k' is missing in […]`). When a reassigned variable
  was threaded through a previous branch's continuation under a fresh SSA
  name, the next branch's initial state still referenced the original name.

- **"only closed terms can be hoisted" crash with two-plus validators.**
  Case-arm field bindings (registered under raw method-parameter names)
  shadowed same-named parameters of hoisted helper functions across the whole
  scope chain, capturing the enclosing match's binders inside the hoisted
  body. Scope lookup is now innermost-out, and hoisted bodies convert in a
  fresh root scope. Covers both reported shapes: a struct-param function with
  a second `mint`, and a builtin-typed helper called from two state `spend`
  methods.

- **`export const` works across modules, and same-named consts in different
  modules no longer collide** (previously `not_implemented::…::const_redefinition_check`).
  Top-level constants are now keyed by a file-unique name (like functions) and
  registered in the module's exports.

- **`LinearMap<K, V>` is accepted in type positions** (struct fields, `type`
  alias targets, annotations). It was only registered under its internal tir
  key, so the source-level name never resolved outside inference. Also fixed
  two missing-`return` fall-throughs for `List`/`LinearMap` in the type
  parser's keyword path.

- **A global const defined from another const no longer crashes when used
  inside a free function** (`variable 'LINE_LENGTH' is missing`). Const-to-const
  references in top-level initializers are now resolved before hoisting.

- **Nested index expression with a loop variable no longer crashes**
  (`variable 'n' not found in the context`, e.g.
  `tx.refInputs[ idxs[n] ]` in a loop building accumulators). The sorted-array
  merge helper used by dependency tracking inserted mid-array elements at the
  front, corrupting `deps()` and leaking the loop variable into the threaded
  loop state.

## v0.3.5

- **`case`-arm field aliases no longer shadow same-named outer variables
  (silent miscompilation).** Deconstructing `is P{ field: alias } => …`
  registered the binding under the struct FIELD name instead of `alias`, so a
  parameter/variable in scope that happened to share the field's name read the
  field's value instead of its own. The rename is now keyed by the name the body actually references.

- **`pebble export --function-name <fn> --entry <file>` works without a config.**
  It previously threw `… config is missing "compilerVersion"` when no
  `pebble.config.json` was present.
  Same fix applied to `pebble compile`.

- **`std.crypto.bls12_381.multiScalarMul` (CIP-381) is now available** as a
  convenience alias for the G1 variant (`g1MultiScalarMul` / `g2MultiScalarMul`
  remain).

## v0.3.4

- **Fixed `invalid deBruijn index` crash on multi-purpose contracts.** A contract
  with a single `spend` doing indexed UTxO access (`tx.inputs[i]` / `tx.outputs[j]`)
  alongside two or more `mint` methods failed to compile. Such contracts now
  compile correctly.

## v0.3.3

- **Relational operators on `Value`.** `<`, `<=`, `>`, `>=` now work on the
  native `Value` type (previously rejected as "not assignable to int"), lowering
  to the `valueContains` builtin over the value **partial** order:
  `a <= b` → `valueContains(b,a)`, `a >= b` → `valueContains(a,b)`,
  `a < b` → `valueContains(a,b) ? false : valueContains(b,a)`, and `>` the
  mirror. Strict `<`/`>` are real partial-order comparisons (incomparable values
  are false in both directions), not `!(>=)`. (`==` `===` `!=` `!==` and `+`
  `-` / unary `-` were already supported.)

- **Loops no longer drop reassigned accumulators (silent miscompilation).** The
  variables threaded through a loop are `reassigned ∩ stmt.deps()`, filtered with
  `keepSortedStrArrInplace` — which needs both inputs sorted, but `stmt.deps()`
  was unsorted, so accumulators were spuriously dropped and frozen at their
  initial value (wrong result, no diagnostic). Sorting the deps fixes it. Covers
  both reported cases: a loop reassigning two-plus accumulators (only one
  threaded), and a loop whose single accumulator update binds the helper-call
  args to inner `let`s (accumulator frozen).

- **`boolean == boolean` now compiles.** Boolean equality lowered to the
  `_equalBoolean` native, which had no implementation ("unknown (negative)
  native … `_equalBoolean`"). Implemented as `if a then b else !b`.

- **`bool` is accepted as an alias for `boolean`.** Previously `bool` →
  `'bool' is not defined`.

- **`std.crypto.bls12_381.g1MultiScalarMul` / `g2MultiScalarMul` (CIP-381).**
  The MSM builtins are now surfaced in the stdlib (`(List<int>, List<G1|G2>)
  -> G1|G2`); `List<G1>`/`List<G2>` are now valid UPLC list element types. (The
  bundled JS test evaluator has an unrelated `instanceof` bug in its MSM point
  check, so the value is verified to compile, not evaluated in-process.)

- **Diagnostic printer no longer crashes on synthetic ranges.** `Source.lineAt`
  threw "pos out of range" for mock/internal ranges (which use `-1`), aborting
  the whole diagnostic pass and hiding every later error. Out-of-range positions
  are now clamped.

- **`pebble test` surfaces compile errors instead of reporting "0 total".** A
  test file that fails to compile produces no test descriptors, so `test()`
  returned `[]` without throwing and the CLI dropped the error. The CLI now
  prints the compile diagnostics (and exits non-zero).

## v0.3.2

Bug fixes (all reported against `0.3.x`, each now covered by a regression test
under `src/compiler/__tests__/compiler.bugReport*.test.ts`):

- **`match` statement parsing.** The subject of `match subject { … }` was parsed
  as a struct literal, swallowing the block `{`; struct-literal interpretation is
  now suppressed for the subject. Also, a `match` whose cases are all
  non-terminating now compiles (merged through a common SoP state, like `if`).

- **`case`-arm bodies allow relational operators unparenthesized.** `is A{ n } => n > 0`
  truncated at `n` because the arm body was parsed above relational precedence
  (to stop at the next `is`), which also excluded `>`, `<`, `==`, … `is` is now a
  low-precedence arm separator, so the body absorbs tighter operators. A binary
  `is` at the top of a body must still be parenthesized (`=> ( x is Foo )`).

- **`case` pattern binders are arm-scoped.** Two mutually-exclusive arms reusing
  a binder name (e.g. `is PubKey{ hash } => hash` / `is Script{ hash } => hash`)
  were rejected as "Duplicate identifier". Each arm now compiles its pattern in
  its own scope.

- **Sum-type struct as a contract-method parameter.** `spend run( a: Action )`
  crashed ("'Action' is not defined" / "pos out of range"). The synthetic
  redeemer/datum/state type is now registered in the contract's source scope, so
  its field types resolve.

- **`Optional<data>` encoding mismatch.** `context.optionalDatum` (data-encoded)
  couldn't be passed where an `Optional<data>` parameter (SoP-encoded) was
  expected. The two encodings are genuinely incompatible, so rather than allow it
  silently, a real conversion (the same one `as` performs) is now inserted at
  call-argument boundaries when only the `Optional` encoding differs.

- **Custom (negative-tag) IR natives in complex contracts.** Compilation could
  fail with "getNRequiredForces … input was: -NN". The constant-folding rewrite
  that runs after native replacement can itself introduce custom natives (e.g.
  `equalsInteger(x, 0)` → `_isZero(x)`); these are now lowered by a second
  replacement pass instead of surviving as bare `IRNative`s.

- **`bytes` ops resolve as methods.** Only `.length()`/`.slice()` worked;
  `.concat()`, `.indexAt()`, `.equals()`, the comparisons and `.toInt()` now
  resolve as methods too (type checker + lowering), in addition to their
  `std.bytes.*` namespace forms.

- **Same fold in two scopes no longer hangs the compiler.** Using one unrolled
  fold in two `test`s/functions looped forever in `_makeAllNegativeNativesHoisted`:
  a `tailList` that is the direct value of an `IRLetted` could never be wrapped
  (`IRLetted.set value` unwraps the hoisted), so it was re-wrapped indefinitely.
  Such already-letted natives are now skipped; compile time is linear in the
  number of folds again.
