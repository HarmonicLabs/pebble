import { isClosedTerm, prettyUPLC, type UPLCTerm } from "@harmoniclabs/uplc";
import type { IRTerm } from "../IRTerm";
import { IRLetted } from "../IRNodes/IRLetted";
import { IRHoisted } from "../IRNodes/IRHoisted";
import { IRConst } from "../IRNodes/IRConst";
import { _modifyChildFromTo } from "./_internal/_modifyChildFromTo";
import { _makeAllNegativeNativesHoisted } from "./_internal/_makeAllNegativeNativesHoisted";
import { includesNode } from "./_internal/includesNode";
import { handleLettedAndReturnRoot } from "./subRoutines/handleLetted";
import { handleHoistedAndReturnRoot } from "./subRoutines/handleHoistedAndReturnRoot";
import { replaceNativesAndReturnRoot } from "./subRoutines/replaceNatives";
import { replaceClosedLettedWithHoisted } from "./subRoutines/replaceClosedLettedWithHoisted";
import { hoistForcedNatives } from "./subRoutines/hoistForcedNatives";
import { iterTree } from "./_internal/iterTree";
import { isForcedNativeTag } from "../IRNodes/IRNative/isForcedNative";
import { handleRootRecursiveTerm } from "./subRoutines/handleRecursiveTerms";
import { CompilerOptions, completeCompilerOptions, defaultOptions } from "./CompilerOptions";
import { replaceHoistedWithLetted } from "./subRoutines/replaceHoistedWithLetted";
import { IRApp, IRCase, IRConstr, IRFunc, IRNative, IRVar } from "../IRNodes";
import { replaceForcedNativesWithHoisted } from "./subRoutines/replaceForcedNativesWithHoisted";
import { hoistPartialBuiltins } from "./subRoutines/hoistPartialBuiltins";
import { hoistLoopInvariantPartialBuiltinsAndReturnRoot } from "./subRoutines/hoistLoopInvariantPartialBuiltinsAndReturnRoot";
import { hoistFrequentConstantsAndReturnRoot } from "./subRoutines/hoistFrequentConstantsAndReturnRoot";
import { factorColdBuiltinArgsAndReturnRoot } from "./subRoutines/factorColdBuiltinArgsAndReturnRoot";
import { scopeAndOrderBindingsAndReturnRoot } from "./subRoutines/scopeAndOrderBindingsAndReturnRoot";
import { ensureUniqueBinderSymbols } from "./subRoutines/ensureUniqueBinderSymbols";
import {
    groupMultiArgCallsAndReturnRoot,
    performUplcOptimizationsAndReturnRoot,
} from "./subRoutines/performUplcOptimizationsAndReturnRoot/performUplcOptimizationsAndReturnRoot";
import { etaReduceLambdasAndReturnRoot } from "./subRoutines/etaReduceLambdasAndReturnRoot";
import { rewriteNativesAppliedToConstantsAndReturnRoot } from "./subRoutines/rewriteNativesAppliedToConstantsAndReturnRoot";
import { eliminateDataRoundTripsAndReturnRoot } from "./subRoutines/eliminateDataRoundTripsAndReturnRoot";
import { rewriteToCaseOverConstAndReturnRoot } from "./subRoutines/rewriteToCaseOverConstAndReturnRoot";
import { rewriteHeadTailInCaseConsAndReturnRoot } from "./subRoutines/rewriteHeadTailInCaseConsAndReturnRoot";
import { introduceCaseForDualHeadTailAndReturnRoot } from "./subRoutines/introduceCaseForDualHeadTailAndReturnRoot";
import { lowerPairsAndListsToCaseAndReturnRoot } from "./subRoutines/lowerPairsAndListsToCaseAndReturnRoot";
import { inlineSingleUseLetBindingsAndReturnRoot } from "./subRoutines/inlineSingleUseLetBindingsAndReturnRoot";
import { coalesceSingleBranchCasesAndReturnRoot } from "./subRoutines/coalesceSingleBranchCasesAndReturnRoot";
import { _debug_assertClosedIR, onlyHoistedAndLetted, prettyIR, prettyIRJsonStr, prettyIRText } from "../utils";
import { ToUplcCtx } from "./ctx/ToUplcCtx";
import type { UplcMarks } from "../sourceMap/uplcMarks";
import { removeUnusedVarsAndReturnRoot } from "./subRoutines/removeUnusedVarsAndReturnRoot/removeUnusedVarsAndReturnRoot";
import { IRRecursive } from "../IRNodes/IRRecursive";
import { ensureProperlyForcedBuiltinsAndReturnRoot } from "./subRoutines/performUplcOptimizationsAndReturnRoot/ensureProperlyForcedBuiltinsAndReturnRoot";
import { _debug_assertFreshHashes } from "../utils/assertFreshHashes";
import { foldClosedConstantsAndReturnRoot } from "./subRoutines/foldClosedConstantsAndReturnRoot";




const __dbgClosed = !!process.env.PEBBLE_DBG_CLOSED;
/**
 * PEBBLE_DBG_HASHES=1 -> after every pass, no node remembers the hash of a term it no longer is
 * (read at each compilation and not once for all: a test turns it on for what it compiles)
 */
let __dbgHashes = false;
/** PEBBLE_DBG_STAGES=1 -> per-pass wall time + resulting tree size */
const __dbgStages = !!process.env.PEBBLE_DBG_STAGES;
let __stageT0 = 0;
const __stageTotals = new Map<string, { ms: number, calls: number }>();
function __treeSize( t: IRTerm ): number
{
    let n = 0;
    const stack: IRTerm[] = [ t ];
    while( stack.length )
    {
        const x = stack.pop()!;
        n++;
        const cs = ( x as any ).children;
        if( Array.isArray( cs ) ) for( const c of cs ) if( c ) stack.push( c );
    }
    return n;
}
/** cumulative across every `compileIRToUPLC` call in the process; the LAST
 *  report printed is the authoritative one */
let __lastReportedMs = 0;
export function __dbgStageReport(): void
{
    if( !__dbgStages ) return;
    const rows = [ ...__stageTotals ].sort( ( a, b ) => b[1].ms - a[1].ms );
    const tot = rows.reduce( ( acc, r ) => acc + r[1].ms, 0 );
    // only report once the numbers are meaningful, and only when they moved
    if( tot < 5_000 || tot < __lastReportedMs * 1.25 ) return;
    __lastReportedMs = tot;
    console.error( `\n[stages] cumulative ${(tot/1000).toFixed(1)}s` );
    for( const [ name, v ] of rows )
        console.error( `[stages] ${(v.ms/1000).toFixed(1).padStart(8)}s ${(v.ms/tot*100).toFixed(1).padStart(5)}%  x${String(v.calls).padStart(4)}  ${name}` );
}
function dbgClosed( term: IRTerm, stage: string ): void
{
    if( __dbgStages )
    {
        const now = Date.now();
        const prev = __stageTotals.get( stage ) ?? { ms: 0, calls: 0 };
        prev.ms += now - __stageT0;
        prev.calls++;
        __stageTotals.set( stage, prev );
        if( process.env.PEBBLE_DBG_STAGES === "2" )
            console.error( `[stage] ${String(now - __stageT0).padStart(7)}ms  size=${__treeSize(term)}  ${stage}` );
        __stageT0 = Date.now();
    }
    if( __dbgHashes ) _debug_assertFreshHashes( term, stage );
    if( !__dbgClosed ) return;
    try { _debug_assertClosedIR( term ); }
    catch (e) {
        console.error( "[dbgClosed] tree not closed AFTER stage:", stage );
        throw e;
    }
}

/**
 * @param marks when given, receives the source information of every term of the result
 * (see `buildSourceMap`)
 */
export function compileIRToUPLC(
    term: IRTerm,
    paritalOptions: Partial<CompilerOptions> = defaultOptions,
    marks?: UplcMarks
): UPLCTerm
{
    __stageT0 = Date.now();
    // most of the time we are just compiling small
    // pre-execuded terms (hence constants)
    if( term instanceof IRConst ) return ToUplcCtx.root( marks ).convert( term );

    __dbgHashes = !!process.env.PEBBLE_DBG_HASHES;

    ///////////////////////////////////////////////////////////////////////////////
    // ------------------------------------------------------------------------- //
    // --------------------------------- init  --------------------------------- //
    // ------------------------------------------------------------------------- //
    ///////////////////////////////////////////////////////////////////////////////

    const options = completeCompilerOptions( paritalOptions );


    // const debugAsserts = (options as any).debugAsserts ?? false;

    // unwrap top level letted and hoisted;
    while( term instanceof IRLetted || term instanceof IRHoisted )
    {
        // replace with value
        term = term instanceof IRLetted ? term.value : term.hoisted;

        // forget the parent; this is the new root
        term.parent = undefined;
    }

    // debugAsserts && _debug_assertions( term );

    ///////////////////////////////////////////////////////////////////////////////
    // ------------------------------------------------------------------------- //
    // ----------------------------- optimizations ----------------------------- //
    // ------------------------------------------------------------------------- //
    ///////////////////////////////////////////////////////////////////////////////

    // term = preEvaluateDefinedTermsAndReturnRoot( term );
    term = rewriteNativesAppliedToConstantsAndReturnRoot( term );
    dbgClosed( term, "rewriteNativesAppliedToConstantsAndReturnRoot" );
    // predicate closures like `(e: int) => e == captured` become partial
    // builtin applications (`equalsInteger captured`) — fewer closures for
    // the letted machinery to place, cheaper call sites
    term = etaReduceLambdasAndReturnRoot( term );
    dbgClosed( term, "etaReduceLambdasAndReturnRoot" );
    // struct-literal construction consumed in place produces
    // decode-after-encode chains; eliminate them before anything else
    // duplicates or shares them (see eliminateDataRoundTrips docs)
    term = eliminateDataRoundTripsAndReturnRoot( term );
    dbgClosed( term, "eliminateDataRoundTripsAndReturnRoot" );
    // debugAsserts && _debug_assertions( term );

    // removing unused variables BEFORE going into the rest of the compilation
    // helps letted terms to find a better spot (and possibly be inlined instead of hoisted)
    term = removeUnusedVarsAndReturnRoot( term );
    dbgClosed( term, "removeUnusedVarsAndReturnRoot" );
    // debugAsserts && _debug_assertions( term );

    _makeAllNegativeNativesHoisted( term );

    term = replaceNativesAndReturnRoot( term );
    dbgClosed( term, "replaceNativesAndReturnRoot" );
    // re-call rewrite to optimize introduced hoisted
    term = rewriteNativesAppliedToConstantsAndReturnRoot( term );
    dbgClosed( term, "rewriteNativesAppliedToConstantsAndReturnRoot" );
    // the rewrite above can itself introduce custom (negative-tag) natives
    // (eg. `equalsInteger(x, 0)` -> `_isZero(x)`, `addInteger(x, 1)` ->
    // `_increment(x)`); lower those too, otherwise they survive as bare
    // IRNatives and crash the later forcing pass with
    // "getNRequiredForces ... input was: -<tag>". This only surfaced in
    // contracts complex enough for the rewrite to fire on shared/hoisted bodies.
    term = replaceNativesAndReturnRoot( term );
    dbgClosed( term, "replaceNativesAndReturnRoot" );

    // Lower `strictIfThenElse` triple-apps to `IRCase` BEFORE
    // `replaceForcedNativesWithHoisted` would otherwise hoist
    // `(force ifThenElse)` into a shared variable that's no longer
    // pattern-matchable as a native. (`strictChooseList` is already
    // lowered to `IRCase` unconditionally by the earlier
    // `rewriteNativesAppliedToConstantsAndReturnRoot` pass.)
    term = rewriteToCaseOverConstAndReturnRoot( term, options.uplcOptimizations?.optimizeBindingLayout === true );
    dbgClosed( term, "rewriteToCaseOverConstAndReturnRoot" );

    // Inside `case L of cons h t -> body`, replace any `headList(L)` /
    // `tailList(L)` calls within `body` with `h` / `t`. Drop the now-dead
    // `h`/`t` bindings via a fresh unused-vars sweep.
    term = rewriteHeadTailInCaseConsAndReturnRoot( term );
    dbgClosed( term, "rewriteHeadTailInCaseConsAndReturnRoot" );
    term = removeUnusedVarsAndReturnRoot( term );
    dbgClosed( term, "removeUnusedVarsAndReturnRoot" );

    // For every IRFunc body where the same list L is accessed via BOTH
    // `headList(L)` and `tailList(L)`, wrap the body in
    // `case L of cons h t -> body' | nil -> error` and substitute the two
    // builtin calls with `h` / `t`. Empirically (bench.headTailVsCase):
    // one case dispatch costs ~128K CPU vs ~160K for two builtin calls,
    // and only ~9 bytes vs ~16. The previous head/tail-in-case-cons pass
    // can then make a second sweep to substitute any further internal
    // references the new case introduced.
    term = introduceCaseForDualHeadTailAndReturnRoot( term );
    dbgClosed( term, "introduceCaseForDualHeadTailAndReturnRoot" );
    term = rewriteHeadTailInCaseConsAndReturnRoot( term );
    dbgClosed( term, "rewriteHeadTailInCaseConsAndReturnRoot" );
    term = removeUnusedVarsAndReturnRoot( term );
    dbgClosed( term, "removeUnusedVarsAndReturnRoot" );

    // debugAsserts && _debug_assertions( term );

    // unwrap top level letted and hoisted;
    // some natives may be converted to hoisted;
    // this is really just an edge case
    while( term instanceof IRLetted || term instanceof IRHoisted )
    {
        // replace with value
        term = term instanceof IRLetted ? term.value : term.hoisted;

        // forget the parent; this is the new root
        term.parent = undefined;
    }
    
    if(
        term instanceof IRNative ||
        term instanceof IRConst // while we are at it
    ) return ToUplcCtx.root( marks ).convert( term );

    ///////////////////////////////////////////////////////////////////////////////
    // ------------------------------------------------------------------------- //
    // ------------------------------- hoisting -------------------------------- //
    // ------------------------------------------------------------------------- //
    ///////////////////////////////////////////////////////////////////////////////

    // hoist `(force (builtin ifThenElse))` or `(force (force (builtin fstPair)))` etc
    replaceForcedNativesWithHoisted( term );
    dbgClosed( term, "replaceForcedNativesWithHoisted" );

    // debugAsserts && _debug_assertions( term );

    if( options.delayHoists ) replaceHoistedWithLetted( term );
    else replaceClosedLettedWithHoisted( term );
    dbgClosed( term, "replaceHoistedWithLetted" );

    // debugAsserts && _debug_assertions( term );

    // if(
    //     // debugAsserts
    //     && options.delayHoists
    //     && includesNode( term, node => node instanceof IRHoisted )
    // ) {
    //     throw new Error("debug assertion failed: hoisted nodes found while delayHoists is true");
    // }

    // handle letted before hoisted because the tree is smaller
    // and we also have less letted dependecies to handle
    term = handleLettedAndReturnRoot( term );
    dbgClosed( term, "handleLettedAndReturnRoot" );

    // debugAsserts && _debug_assertions( term );

    term = handleHoistedAndReturnRoot( term );
    dbgClosed( term, "handleHoistedAndReturnRoot" );

    // debugAsserts && _debug_assertions( term );

    // replaced hoisted terms might include new letted terms.
    //
    // ALSO: handling letted/hoisted terms can re-materialize custom
    // (negative-tag) IRNatives from cached/cloned values that the earlier
    // `replaceNativesAndReturnRoot` sweeps never saw (this shows up in
    // contracts with enough methods for bodies to be shared — the natives
    // then survive to the forcing pass and crash with
    // "getNRequiredForces ... input was: -<tag>"). Lower them here too;
    // `nativeToIR` introduces fresh IRHoisted wrappers, so the loop keeps
    // draining until natives, letted and hoisted are ALL gone.
    // (What "the earlier sweeps never saw" was, for the most part, the other
    // branches of a `case`: `iterTree` skipped them once it had replaced a
    // term inside one — fixed there. The loop stays for the natives that the
    // values placed here bring with them.)
    while(
        includesNode(
            term,
            node =>
                node instanceof IRLetted
                || node instanceof IRHoisted
                || ( node instanceof IRNative && node.tag < 0 )
        )
    ) {
        term = replaceNativesAndReturnRoot( term );
        dbgClosed( term, "replaceNativesAndReturnRoot" );
        term = handleLettedAndReturnRoot( term );
        dbgClosed( term, "handleLettedAndReturnRoot" );
        term = handleHoistedAndReturnRoot( term );
        dbgClosed( term, "handleHoistedAndReturnRoot" );
    }

    // second round-trip sweep: the letted/hoisted drain exposes
    // encoder/decoder adjacencies that were wrapped in letted/hoisted
    // nodes at the early sweep (constructions bound as letted values)
    term = eliminateDataRoundTripsAndReturnRoot( term );
    dbgClosed( term, "eliminateDataRoundTripsAndReturnRoot" );

    // Hoist closed & loop-invariant partial applications of pure builtins
    // (e.g. `sliceByteString 48 8`, `andByteString False MASK`, `xorByteString False`)
    // on the now-compact drained IR tree, then place the newly introduced bindings.
    if( hoistPartialBuiltins( term ) )
    {
        dbgClosed( term, "hoistPartialBuiltins" );
        if( options.delayHoists ) replaceHoistedWithLetted( term );
        term = handleLettedAndReturnRoot( term );
        term = handleHoistedAndReturnRoot( term );
        dbgClosed( term, "hoistPartialBuiltins:drain" );
    }

    // debugAsserts && _debug_assertions( term );

    ///////////////////////////////////////////////////////////////////////////////
    // ------------------------------------------------------------------------- //
    // --------------------------- translate to UPLC --------------------------- //
    // ------------------------------------------------------------------------- //
    ///////////////////////////////////////////////////////////////////////////////

    // introduces new hoisted terms
    // however we cannot do this before
    // because in order to hanlde letted at the best
    // we need to know where the `IRRecursive` nodes are
    term = handleRootRecursiveTerm( term );
    dbgClosed( term, "handleRootRecursiveTerm" );
    if( options.delayHoists )
    {
        replaceHoistedWithLetted( term );
        term = handleLettedAndReturnRoot( term );
        dbgClosed( term, "handleRootRecursiveTerm:delayHoists" );
    }

    // handle new hoisted terms
    term = handleHoistedAndReturnRoot( term )
    dbgClosed( term, "handleHoistedAndReturnRoot" );

    // debugAsserts && _debug_assertions( term );

    // strictly necessary to check the options
    // otherwise forced natives where already hoisted
    // will be re-hosited; causeing uselsess evaluations
    if( !options.delayHoists ) term = hoistForcedNatives( term );

    // debugAsserts && _debug_assertions( term );

    // at this point we expect the IR to be translable 1:1 to UPLC

    // The loop is needed because after inlining some params, 
    // new params in outer (or sibling) functions can become 
    // single‑use; a single bottom‑up pass doesn’t 
    // “see” those future states.
    //
    // ALWAYS AT LEAST 1 ITERATION
    // const maxInlineIterations = Math.max( 3, 1 );
    // for(
    //     let somethingWasInlined = true,
    //         inlineIterations = 0;
    //     somethingWasInlined
    //     && inlineIterations < maxInlineIterations;
    //     inlineIterations++
    // ) {
    //     const inlineResult = inlineSingleUseAndReturnRoot( term );
    //     term = inlineResult.term;
    //     somethingWasInlined = inlineResult.somethingWasInlined;
    // }

    term = removeUnusedVarsAndReturnRoot( term );
    dbgClosed( term, "removeUnusedVarsAndReturnRoot" );

    // Alpha-rename any duplicate binder symbols left by cloned IR subtrees so
    // downstream grouping, partial-builtin hoisting, and dominator scoping
    // never encounter ambiguous binders.
    ensureUniqueBinderSymbols( term );
    dbgClosed( term, "ensureUniqueBinderSymbols" );

    // Second eta-reduction pass AFTER letted/hoisted resolution: masks and
    // derived constants that were opaque `IRLetted` expressions at the early
    // pass are now bound `IRVar`s, so wrappers like `(x) => andByteString(false, mask, x)`
    // reduce to bare partial applications `andByteString False mask` before
    // single-use inlining and `case`-`constr` packing.
    term = etaReduceLambdasAndReturnRoot( term );
    dbgClosed( term, "etaReduceLambdasAndReturnRoot" );

    // After `handleLettedAndReturnRoot` lowers `IRLetted` into the
    // `IRApp(IRFunc([p], body), value)` shape, this is the first point
    // where the let-as-application pattern is syntactically visible.
    // Run the inliner here (NOT earlier, where lets are still IRLetted
    // nodes the inliner doesn't recognize). Single-use uses trapped
    // inside nested closures are skipped — see the pass for details.
    term = inlineSingleUseLetBindingsAndReturnRoot( term );
    dbgClosed( term, "inlineSingleUseLetBindingsAndReturnRoot" );

    // Post-let PV11 case-over-constant lowering for builtin pairs (`fstPair`/`sndPair`)
    // and lists (`headList`/`tailList` dual access, case-cons substitution, and
    // tail-continuation `f(tailList xs)`). Follow with single-use inlining and DCE so
    // `((λL. case L [...]) rhs)` collapses directly to `case rhs [...]` and dead
    // hoisted pair/list builtin bindings vanish.
    term = lowerPairsAndListsToCaseAndReturnRoot( term );
    dbgClosed( term, "lowerPairsAndListsToCaseAndReturnRoot" );

    term = inlineSingleUseLetBindingsAndReturnRoot( term );
    dbgClosed( term, "inlineSingleUseLetBindingsAndReturnRoot:postPairListCase" );

    term = removeUnusedVarsAndReturnRoot( term );
    dbgClosed( term, "removeUnusedVarsAndReturnRoot:postPairListCase" );

    // Coalesce repeated single-branch `case` field extractions on the same variable
    // and drop dead single-branch `case` nodes on provably `Constr 0` scrutinees.
    term = coalesceSingleBranchCasesAndReturnRoot( term );
    dbgClosed( term, "coalesceSingleBranchCasesAndReturnRoot" );

    // Post-let multi-stage partial builtin hoisting: lifts loop/function-invariant
    // under-saturated partial builtin applications (including multi-stage chains
    // through bound variables like `v11(896)` where `v11 = integerToByteString(false)`
    // or `indexByteString(hBytes)`) immediately outside their enclosing closure.
    term = hoistLoopInvariantPartialBuiltinsAndReturnRoot( term );
    dbgClosed( term, "hoistLoopInvariantPartialBuiltinsAndReturnRoot" );

    term = inlineSingleUseLetBindingsAndReturnRoot( term );
    dbgClosed( term, "inlineSingleUseLetBindingsAndReturnRoot:postPartialHoist" );

    // inlining brings encoders adjacent to their decoders: final sweep
    term = eliminateDataRoundTripsAndReturnRoot( term );
    dbgClosed( term, "eliminateDataRoundTripsAndReturnRoot" );
    term = removeUnusedVarsAndReturnRoot( term );
    dbgClosed( term, "removeUnusedVarsAndReturnRoot" );

    term = performUplcOptimizationsAndReturnRoot( term, options, true );
    dbgClosed( term, "performUplcOptimizationsAndReturnRoot" );

    // the optimization passes can create fresh single-use bindings
    // (case-of-known-constr rewrites etc.) — inline them too
    term = inlineSingleUseLetBindingsAndReturnRoot( term );
    dbgClosed( term, "inlineSingleUseLetBindingsAndReturnRoot:postOpt" );

    term = coalesceSingleBranchCasesAndReturnRoot( term );
    dbgClosed( term, "coalesceSingleBranchCasesAndReturnRoot:postOpt" );

    // Catch eta-redexes (including `case (constr 0 [params]) [fn]`) exposed by post-opt inlining
    term = etaReduceLambdasAndReturnRoot( term );
    dbgClosed( term, "etaReduceLambdasAndReturnRoot:postOpt" );

    // Hoist frequently repeated integer & bytestring literals whose flat
    // encoding savings exceed binding overhead (>= 24 bits net saved).
    term = hoistFrequentConstantsAndReturnRoot( term );
    dbgClosed( term, "hoistFrequentConstantsAndReturnRoot" );

    // Post-constant-hoist 1st-arg partial CSE & cold-site 2nd-arg builtin factoring (opt-in).
    if( options.uplcOptimizations?.factorColdBuiltinArgs === true )
    {
        term = factorColdBuiltinArgsAndReturnRoot( term );
        dbgClosed( term, "factorColdBuiltinArgsAndReturnRoot" );
    }

    // Immediate-dominator scoping, strict single-use setup inlining,
    // weighted reverse-postorder + `_near_users` de Bruijn proximity ordering,
    // `Case(Constr 0)` grouping, and `dbn >= 128` checkpoint aliasing (opt-in).
    if( options.uplcOptimizations?.optimizeBindingLayout === true )
    {
        term = scopeAndOrderBindingsAndReturnRoot( term );
        dbgClosed( term, "scopeAndOrderBindingsAndReturnRoot" );
    }

    // Pack any remaining >= 3-argument calls exposed by post-opt inlining into
    // `Case(Constr 0, [f])` without disturbing the de Bruijn binder order.
    term = groupMultiArgCallsAndReturnRoot( term );
    dbgClosed( term, "groupMultiArgCallsAndReturnRoot" );

    // Rewrite strictIfThenElse into IRCase-over-Const, and prune
    // trailing IRError continuations from any IRCase.
    term = rewriteToCaseOverConstAndReturnRoot( term, options.uplcOptimizations?.optimizeBindingLayout === true );
    dbgClosed( term, "rewriteToCaseOverConstAndReturnRoot" );

    term = ensureProperlyForcedBuiltinsAndReturnRoot( term );
    dbgClosed( term, "ensureProperlyForcedBuiltinsAndReturnRoot" );


    if(
        options.addMarker &&
        options.targetUplcVersion.isV3Friendly()
    )
    {
        term = new IRCase(
            new IRConstr( 0, [] ),
            [
                term,
                // never evaluated
                IRConst.int( 42 )
            ]
        );
    }

    // let irJson = prettyIR( term );
    // console.log(
    //     "final IR before UPLC translation:\n",
    //     irJson.text,
    //     JSON.stringify( onlyHoistedAndLetted( irJson ) )
    // );

    // debugAsserts && _debug_assertions( term );

    // Debug aid: dump the final IR (pretty text, symbol descriptions) to
    // stderr between markers when PEBBLE_DUMP_FINAL_IR is set. Used by the
    // benchmark/optimization tooling in the-cardano-masterpiece.
    if( process.env.PEBBLE_DUMP_FINAL_IR ) {
        console.error( "===IR-DUMP-BEGIN===\n" + prettyIRText( term, 2 ) + "\n===IR-DUMP-END===" );
    }

    let uplc = ToUplcCtx.root( marks ).convert( term );
    if( options.uplcOptimizations?.foldClosedConstants === true )
    {
        uplc = foldClosedConstantsAndReturnRoot( uplc, {
            extraByteBudget: options.uplcOptimizations.foldClosedConstantsExtraByteBudget,
            marks,
        });
    }

    if( !isClosedTerm( uplc ) ) {
        console.error(
            prettyUPLC( uplc ),
        );
        throw new Error(
            "compileIRToUPLC: final UPLC term is not closed:\n" +
            "This is a compiler internal error; please open an issue on github so we can fix this."
        );
    }

    __dbgStageReport();

    return uplc;
}

function _debug_assertions( term: IRTerm ): void
{
    _debug_assertClosedIR( term );
    _debug_assertNoDoubleVars( term );
}

function _debug_assertNoDoubleVars( term: IRTerm ): void
{
    const seen = new Set<symbol>();
    const stack: IRTerm[] = [ term ];
    let current: IRTerm = term;
    while( current = stack.pop()! )
    {
        if(
            current instanceof IRFunc
            || current instanceof IRRecursive
        ) {
            for( const p of current.params )
            {
                if( seen.has( p ) ) {
                    throw new Error("debug assertion failed: double variable detected");
                }
                seen.add( p );
            }
        }

        stack.push( ...current.children() );
    }
}