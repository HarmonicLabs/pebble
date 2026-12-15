import { IRApp } from "../../../IRNodes/IRApp";
import { IRCase } from "../../../IRNodes/IRCase";
import { IRConstr } from "../../../IRNodes/IRConstr";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { getSortedLettedSet, getLettedTerms, IRLetted } from "../../../IRNodes/IRLetted";
import { IRVar } from "../../../IRNodes/IRVar";
import { IRTerm } from "../../../IRTerm";
import { _addDepths } from "../../_internal/_addDepth";
import { _modifyChildFromTo } from "../../_internal/_modifyChildFromTo";
import { findAllNoHoisted } from "../../_internal/findAll";
import { getMaxScope, getUnboundedVars } from "./groupByScope";
import { IRDelayed } from "../../../IRNodes/IRDelayed";
import { IRForced as IRForced_ } from "../../../IRNodes/IRForced";
import { IRHoisted } from "../../../IRNodes/IRHoisted";
import { iterTree } from "../../_internal/iterTree";
import { lowestCommonAncestor } from "../../_internal/lowestCommonAncestor";
import { isIRTerm } from "../../../utils/isIRTerm";
import { markRecursiveHoistsAsForced } from "../markRecursiveHoistsAsForced";
import { IRConst } from "../../../IRNodes/IRConst";
import { IRError } from "../../../IRNodes/IRError";
import { equalIrHash, IRHash, irHashToHex } from "../../../IRHash";
import { sanifyTree } from "../sanifyTree";
import { compileWork } from "../../_internal/compileWorkCounters";
import { IRRecursive } from "../../../IRNodes/IRRecursive";
import { IRSelfCall } from "../../../IRNodes/IRSelfCall";
import { findHighestRecursiveParent } from "./findHighestRecursiveParent";
import { isSafeToEagerlyEvaluate, containsExpensiveWork } from "./isSafeToFloatOutOfLambda";
import { IRParentTerm } from "../../../utils/isIRParentTerm";
import { IRNative } from "../../../IRNodes/IRNative";
import { isForcedNativeTag } from "../../../IRNodes/IRNative/isForcedNative";
import { lettedToStr, prettyIRInline } from "../../../utils/showIR";
import { IRNativeTag } from "../../../IRNodes/IRNative/IRNativeTag";
import { mergeRanges } from "../../../sourceMap/irRanges";

let __handleLettedCallN = 0;
export function handleLettedAndReturnRoot( term: IRTerm ): IRTerm
{
    __handleLettedCallN++;
    // console.log(" ------------------------------------------- handleLetted ------------------------------------------- ");
    // console.log( prettyIRText( term ))
    // most of the time we are just compiling small
    // pre-execuded terms (hence constants)
    if( term instanceof IRConst ) return term;

    sanifyTree( term );
    
    // TODO: should probably merge `markRecursiveHoistsAsForced` inside `getLettedTerms` to iter once
    markRecursiveHoistsAsForced( term );

    // Normalize away REDUNDANT `IRForced` wrappers over (possibly letted /
    // hoisted) forced-tag natives. An `IRNative` with a forced tag already
    // denotes the ready-to-apply function — the required UPLC `force`s are
    // materialized by `ensureProperlyForcedBuiltins` at each concrete
    // builtin occurrence. Keeping an extra `IRForced( IRLetted( native ) )`
    // alias means that once the shared native binding is made pre-forced,
    // the alias forces it a SECOND time and the machine/node fail with
    // "cannot force builtin ... that has already received all its
    // arguments" (found as an on-chain miscompilation in this repo).
    iterTree( term, ( node: IRTerm ) => {
        if( node instanceof IRForced_ )
        {
            let inner: IRTerm = node.forced;
            while(
                inner instanceof IRLetted
                || inner instanceof IRHoisted
            ) inner = inner instanceof IRLetted ? inner.value : inner.hoisted;
            if(
                inner instanceof IRNative
                && isForcedNativeTag( inner.tag )
            ) {
                _modifyChildFromTo(
                    node.parent,
                    node,
                    node.forced
                );
                return true;
            }
        }
        return undefined;
    });

    // in case there are no letted terms there is no work to do
    while( true )
    {
        // console.log(` ------------------ letted loop ------------------ `);

        const allDirectLetted = getLettedTerms( term, { all: false, includeHoisted: false });
        if( allDirectLetted.length === 0 ) return removeShadowedLettedRebindings( term );

        // // console.log("allDirectLetted", allDirectLetted.map( expandedJsonLettedSetEntry ) );
        
        const sortedLettedSet = getSortedLettedSet( allDirectLetted );

        // console.log("sortedLettedSet", sortedLettedSet.map( expandedJsonLettedSetEntry ) );

        // `sortedLettedSet` is sorted from least to most dependencies
        // so we'll have "0 dependencies" letted terms at the start of the array
        // and "n dependencies" letted terms at the end of the array
        // 
        // we process the "most dependent" terms first
        // so their values are inlined
        // and later, its dependencies will be replaced with `IRVar`
        // whereever these dependent are inlined
        //
        // hence why `pop` (and not `shift`)
        const {
            letted,
            nReferences
        } = sortedLettedSet.pop()!;

        // const shouldLog = (
        //     letted.value instanceof IRApp
        //     && letted.value.fn instanceof IRNative
        //     && letted.value.fn.tag === IRNativeTag.addInteger
        //     && letted.value.arg instanceof IRConst
        //     && letted.value.arg.value === -1n
        // )
        // shouldLog && // console.log("nReferences", nReferences);

        // console.log(` ------------------ working with ${lettedToStr(letted)} ------------------ `);
        // console.log(` ------------------ working with ${lettedToStr(letted)} ------------------ `);
        // if( shouldLog ) {
        //     console.log( prettyIRInline( letted ) );
        // }

        // TOTAL values are FLOATED OUT of enclosing lambdas / loop bodies
        // during placement, so a closure only ever accesses evaluated
        // CONSTANTS (bound variables) — never a computation re-run per
        // call (found in the wild: sha256-of-8KB re-ran 128 times, ~24B
        // CPU steps). Only values that can NEVER fail qualify — floating a
        // partial computation (field extractors etc.) out of a closure that
        // might not run is the bug-12 class of miscompilation, so those
        // keep their lazy in-closure placement.
        // trivial values: inlining is strictly better (computing one again costs no more than
        // reading a variable bound to it)
        const valueIsTrivial = (
            letted.value instanceof IRVar
            || letted.value instanceof IRConst
            || letted.value instanceof IRNative
            || letted.value instanceof IRSelfCall
        );
        const canFloatOutOfLambda = !valueIsTrivial && isSafeToEagerlyEvaluate( letted.value );

        // decode-once field extractors (per-use-site source semantics)
        // that CAN FAIL: sharing them is only allowed where a spine
        // witness proves evaluation-order neutrality (see hasSpineWitness)
        const siteScopedPartial =
            letted.meta.siteScoped === true
            && !isSafeToEagerlyEvaluate( letted.value );


        if( process.env.PEBBLE_DBG_ALL )
            console.error( "[pop]", __handleLettedCallN, letted.name.description, nReferences );
        if( process.env.PEBBLE_DBG_PLACE
            && String( letted.name.description ).includes( process.env.PEBBLE_DBG_PLACE ) )
        {
            const chain: string[] = [];
            let t: IRTerm | undefined = letted as IRTerm;
            while( t && chain.length < 28 ) {
                const p = t.parent as IRTerm | undefined;
                if( !p ) break;
                let d = p.constructor.name;
                if( p instanceof IRFunc ) d += "(" + p.params.map( x => x.description ).join(",") + ")";
                if( p instanceof IRCase && t !== (p as IRCase).constrTerm ) d += "[branch]";
                chain.push( d );
                t = p;
            }
            console.error( "[place]", "call#" + __handleLettedCallN, letted.name.description, "nRefs:", nReferences,
                "underBinder:", refUnderBinderOf( letted, letted.name ),
                "chain:", chain.join(" < ") );
        }
        const wasSingleReferenceButRecursive = nReferences <= 1;

        // late-surfacing instance of an ALREADY-BOUND letted: reuse the
        // enclosing binding instead of re-evaluating (see refUnderBinderOf)
        if(
            wasSingleReferenceButRecursive
            && refUnderBinderOf( letted, letted.name )
        ) {
            process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> reuse-existing-binder" );
            _modifyChildFromTo(
                letted.parent,
                letted,
                new IRVar( letted.name )
            );
            continue;
        }

        // COMPUTE-ONCE rescue for the single-use PARTIAL value whose use
        // site sits inside a LAMBDA (or loop) the value does not depend on
        // — the dominant real-world shape is a captured `const` referenced
        // from a predicate lambda handed to a higher-order fold: the
        // recursion lives in the CALLEE, so `someParentIsRecursive` is
        // false and the inline below would put the value inside the
        // closure, re-running it on every invocation (GravityDex BUG 15 /
        // UPLC_PATTERNS Pattern 1 — measured a full isqrt per fold element
        // on the real swap path). Bind it ONCE just above the outermost
        // eligible lambda instead. Site-scoped extractors keep their
        // per-site semantics.
        if(
            wasSingleReferenceButRecursive
            && !siteScopedPartial
            && !canFloatOutOfLambda // totals already float through placement
            // nothing to compute once
            && !valueIsTrivial
        ) {
            const floatTarget = outermostFloatTargetBetween(
                term,
                [ letted ],
                getUnboundedVars( letted.value ),
                letted.meta.eagerFnScope === true
            );
            if( floatTarget !== undefined && "above" in floatTarget
                && bindAboveNode( letted, floatTarget.above, [ letted ] ) )
            {
                if( process.env.PEBBLE_DBG_ALL ) console.error( "[pop]   -> single-ref float-above-lambda" );
                continue;
            }
        }

        if(
            wasSingleReferenceButRecursive // nReferences <= 1
            && ( !someParentIsRecursive( letted )
                // a site-scoped partial keeps its per-site placement even
                // under recursion: hoisting to a branch root evaluates it
                // eagerly on paths that may never reach the use site
                || siteScopedPartial )
            // floatable values go through placement instead: inlining would
            // keep them inside the closure at the use site
            && !canFloatOutOfLambda
        ) {
            if( process.env.PEBBLE_DBG_ALL ) console.error( "[pop]   -> single-ref inline" );
            _modifyChildFromTo(
                letted.parent,
                letted,
                letted.value
            );
            continue;
        }


        // console.log("--------- not inilning ("+ nReferences +" references)");

        // The nearest ancestor that BINDS one of the value's free vars —
        // the highest position this instance's binding could ever sit.
        // NOTE: unlike `getMaxScope` this deliberately does NOT stop at
        // `IRDelayed`: loop continuations are delayed, and stopping there
        // split one value used in two sequential loop tails into singleton
        // groups that each got INLINED (measured: 226 such re-evaluations
        // in the masterpiece contract, incl. duplicate sha256 chains).
        // Cross-delay sharing is placement-checked below (spine witness
        // for partial values).
        const unboundedForAnchor = getUnboundedVars( letted.value );
        const anchorOf = ( ref: IRTerm ): IRTerm => {
            const refDeclScope = !canFloatOutOfLambda ? ( ref as IRLetted ).meta?.declaringScope : undefined;
            let t: IRTerm | undefined = ref.parent as IRTerm | undefined;
            while( t )
            {
                if(
                    refDeclScope !== undefined
                    && ( t instanceof IRFunc || t instanceof IRDelayed )
                    && t.meta.fnScopeSym === refDeclScope
                ) return t;
                if(
                    ( t instanceof IRFunc || t instanceof IRRecursive )
                    && t.params.some( p => unboundedForAnchor.has( p ) )
                ) return t;
                t = t.parent as IRTerm | undefined;
            }
            return term;
        };
        const myAnchor = anchorOf( letted as IRTerm );

        const maxScope = myAnchor;
        // const maxScope = getMaxScope( letted ) ?? ((): IRTerm => {
        //     if( letted.meta.isClosed || isClosedTerm( letted.value ) )
        //     {
        //         // value is closed (hoisted),
        //         // so the max scope is the entire script
        //         return term;
        //     }
        //     else throw new Error(
        //         `could not find a max scope for letted value with hash ${irHashToHex(letted.hash)}`
        //     );
        // })();

        const lettedTermCanBeHoisted = maxScope === term;

        const minScope = findHighestRecursiveParent( letted, maxScope );
        
        // two walks per placed binding (`sanifyTreeShallow` + the direct
        // same-hash search below); counted so tests can assert the pass
        // does not regain per-binding rescans it had eliminated.
        // Neither walk needs to descend into another `IRLetted`'s `.value`
        // (entry `sanifyTree(term)` already fixed internal pointers and any
        // nested `IRLetted` is excluded anyway until its container is placed).
        compileWork.placementScans += 2;
        sanifyTreeSkipLettedValues( maxScope );
        const lettedHash = letted.hash;

        const sameLettedRefs = findDirectLettedByHash( maxScope, lettedHash )
        .filter( ref => anchorOf( ref as IRTerm ) === myAnchor );
        const allEagerFnScope = sameLettedRefs.length > 0 && sameLettedRefs.every( r => r.meta.eagerFnScope === true );

        // console.log("sameLettedRefs", sameLettedRefs.length );

        if( sameLettedRefs.length <= 0 ) {
            console.warn(
                "how did you get here? 0 references found for letted term;\n" +
                "the compiler can easly recover this edge case, but something funny is going on with this contract.\n\n"+
                "!!! PLEASE OPEN AN ISSUE ON GITHUB (https://github.com/HarmonicLabs/plu-ts/issues) !!!\n"
            );
            continue;
        }


        if( sameLettedRefs.every( r => refUnderBinderOf( r as IRTerm, letted.name ) ) )
        {
            if( process.env.PEBBLE_DBG_ALL ) console.error( "[pop]   -> multi-ref reuse-existing-binder" );
            for( const ref of sameLettedRefs )
                _modifyChildFromTo( ref.parent, ref, new IRVar( ref.name ) );
            continue;
        }

        // always inline letted vars
        if(
            letted.value instanceof IRVar
            || letted.value instanceof IRSelfCall
            || (
                letted.value instanceof IRNative
                && !isForcedNativeTag( letted.value.tag )
            )
        ) {
            // console.log("inlining letted (value is var) with value", prettyIRText( letted.value ) )
            if( process.env.PEBBLE_DBG_ALL ) console.error( "[pop]   -> var-inline" );
            for( const elem of sameLettedRefs )
            {
                // inline
                _modifyChildFromTo(
                    elem.parent,
                    elem,
                    elem.value
                );
            }
            continue;
        }

        // from here on one value is bound for every reference (sourcemaps)
        for( const ref of sameLettedRefs ) mergeRanges( letted.value, ref.value );

        let lca: IRTerm | undefined = minScope ?? sameLettedRefs[0];

        // When `minScope` is present (because the popped `letted` sits inside an
        // `IRRecursive`), `lca` starts at `minScope`, NOT `sameLettedRefs[0]`.
        // Starting the loop at `j = 1` skipped `sameLettedRefs[0]` whenever it
        // lay outside `minScope`, leaving `sameLettedRefs[0]` replaced by an
        // unbound `IRVar`!
        const lcaStart = minScope ? 0 : 1;
        for( let j = lcaStart; j < sameLettedRefs.length; j++ )
        {
            if( lca === maxScope ) break;
            const prevLca: IRTerm = lca; 
            lca = lowestCommonAncestor( lca, sameLettedRefs[j], maxScope );
            if( !isIRTerm( lca ) )
            {
                lca = prevLca;
            };
        }

        if( wasSingleReferenceButRecursive )
        {
            // Hoist outside the highest enclosing `IRRecursive` (without escaping
            // past an enclosing `IRCase` branch/guard or free-var binder), rather
            // than blindly wrapping the global script root when `unbounded.size === 0`
            // (which taxed every unused branch and early-exit path at startup).
            const unbounded = getUnboundedVars( letted.value );
            let entryFuncsForRec: Set<IRTerm> | undefined = undefined;
            let tmp: IRTerm = lca;
            let lowestOutsideRecursive: IRTerm | undefined = undefined;
            let seenRecursive = false;
            while( true )
            {
                const tmpParent = tmp.parent;
                if( !tmpParent ) break;
                if(
                    tmpParent instanceof IRCase
                    && tmp !== tmpParent.constrTerm
                    && (
                        !isOnlyNonFailingBranch( tmpParent, tmp )
                        || (
                            seenRecursive
                            && !( tmp instanceof IRFunc )
                            && (
                                tmpParent.continuations.length > 1
                                || !isSafeToEagerlyEvaluate( tmpParent.constrTerm, 48 )
                            )
                            && !hasEnclosingReusableScope(
                                tmpParent,
                                maxScope,
                                entryFuncsForRec ?? ( entryFuncsForRec = collectEntryFuncs( term ) )
                            )
                        )
                    )
                ) {
                    if( seenRecursive && lowestOutsideRecursive === undefined )
                    {
                        lowestOutsideRecursive = tmp;
                    }
                    break;
                }
                tmp = tmpParent as unknown as IRTerm;
                if( tmp instanceof IRRecursive ) {
                    seenRecursive = true;
                    if( tmp.params.some( p => unbounded.has( p ) ) ) break;
                    lca = tmp;
                    lowestOutsideRecursive = undefined;
                    continue;
                }
                if( tmp instanceof IRDelayed ) {
                    lca = tmp;
                    if( seenRecursive && lowestOutsideRecursive === undefined ) lowestOutsideRecursive = tmp;
                    continue;
                }
                if( tmp instanceof IRFunc ) {
                    if( tmp.params.some( p => unbounded.has( p ) ) ) {
                        break;
                    }
                    lca = tmp;
                    if( seenRecursive && lowestOutsideRecursive === undefined ) lowestOutsideRecursive = tmp;
                }
            }
            if( lowestOutsideRecursive !== undefined )
            {
                lca = lowestOutsideRecursive;
            }
            else if( unbounded.size === 0 && !seenRecursive )
            {
                for( const ref of sameLettedRefs ) {
                    _modifyChildFromTo(
                        ref.parent,
                        ref,
                        new IRVar( ref.name )
                    );
                }
                term = new IRApp(
                    new IRFunc(
                        [ letted.name ],
                        term
                    ),
                    letted.value,
                );
                process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> closed-single-ref-hoist" );
                continue;
            }
        }


        if( !isIRTerm( lca ) )
        {
            throw new Error(
                "letting nodes with hash " + irHashToHex( lettedHash ) + " from different trees"
            );
        }

        const realLca = lca;

        // If EVERY reference reaches the LCA by crossing INTO a `Case`
        // branch, and MORE THAN ONE distinct branch is involved, the letted
        // cannot be shared at the LCA at all: the LCA sits at/above the
        // dispatch, and the machine evaluates only the selected branch — a
        // shared binding there would run in EVERY arm. This is the same
        // miscompilation class as the climb-out guard below, but for refs
        // SPREAD ACROSS arms (e.g. two sibling mint methods whose redeemers
        // share a field extractor `headList(dropList(k, fields))`): the
        // branch-boundary stop below can never trigger because the climb
        // starts already outside the branches. Duplicate the binding per
        // branch instead — each branch gets its own copy at its root.
        {
            const topCrossingOf = ( node: IRTerm ): IRTerm | undefined => {
                let cur: IRTerm = node;
                let found: IRTerm | undefined = undefined;
                while( cur !== realLca )
                {
                    const p = cur.parent;
                    if( !p ) break;
                    if(
                        p instanceof IRCase
                        && cur !== p.constrTerm
                        && !isOnlyNonFailingBranch( p, cur )
                    ) found = cur;
                    cur = p as unknown as IRTerm;
                }
                return found;
            };
            const branchGroups = new Map<IRTerm, IRLetted[]>();
            let allRefsCrossBranches = true;
            for( const ref of sameLettedRefs )
            {
                const branch = topCrossingOf( ref );
                if( !branch ) { allRefsCrossBranches = false; break; }
                const arr = branchGroups.get( branch ) ?? [];
                arr.push( ref );
                branchGroups.set( branch, arr );
            }
            if(
                allRefsCrossBranches
                && branchGroups.size > 1
                // fn-scope-eager USER declarations evaluate once per call in
                // source semantics REGARDLESS of in-function dispatch, so
                // they must NOT be duplicated per branch: `&&` cascades
                // lower to SEQUENTIAL sibling cases, every conjunct is its
                // own "branch group", and each per-branch copy on the taken
                // path re-evaluates the value plus its cloned dependency
                // chain (GravityDex BUG 16: consts referenced from 13-20
                // conjuncts got that many bindings — the a2t swap path cost
                // 7x plu-ts while the structurally identical t2t one, whose
                // refs happened to surface in singleton waves and took the
                // already-eagerFnScope-aware single-ref path, was at
                // parity). They fall through to the general placement path,
                // whose float rescue may ignore dispatch debt for them.
                && !allEagerFnScope
                // NON-CLOSED values need the per-branch duplication:
                // evaluating them outside their branch is the actual
                // miscompilation (field extractors crash on foreign arms).
                // CLOSED values (shared forced-native bindings, hoisted
                // constants) are safe to share above the dispatch — and
                // duplicating them breaks the binding of letted terms
                // nested in their values — EXCEPT expensive ones
                // (hash-grade work): sharing those above the dispatch
                // taxes every arm that never uses them, so they get
                // per-arm bindings like non-closed values.
                && (
                    getUnboundedVars( letted.value ).size > 0
                    || containsExpensiveWork( letted.value )
                )
            )
            {
                // RECURSIVE placement: the top-level branch groups can be
                // PURPOSE-dispatch arms while the references live in deeper
                // STATE/method arms. Binding at the outer branch root would
                // evaluate the value for EVERY inner arm (hash-identical
                // extractors exist across arms, e.g. `unIData(headList(
                // redeemerFields))` for two different methods' first int
                // field) — a foreign arm's redeemer then crashes the
                // extractor (masterpiece hatch: `headList :: empty list`).
                // Descend through nested crossings until the group's refs
                // no longer all cross a deeper branch, and bind there.
                const isPartialValue = !isSafeToEagerlyEvaluate( letted.value );
                const isPartialOrExpensive = isPartialValue || containsExpensiveWork( letted.value );
                const work: { root: IRTerm, refs: IRLetted[] }[] =
                    [ ...branchGroups ].map( ([ branch, refs ]) => ({ root: branch, refs }) );
                while( work.length > 0 )
                {
                    const { root, refs } = work.pop()!;
                    // regroup THIS group's refs by their topmost crossing
                    // strictly BELOW `root`
                    const subGroups = new Map<IRTerm, IRLetted[]>();
                    let allCross = true;
                    for( const ref of refs )
                    {
                        let cur: IRTerm = ref as IRTerm;
                        let found: IRTerm | undefined = undefined;
                        while( cur !== root )
                        {
                            const p = cur.parent;
                            if( !p ) break;
                            if(
                                p instanceof IRCase
                                && cur !== ( p as IRCase ).constrTerm
                                && (
                                    !isOnlyNonFailingBranch( p, cur )
                                    || (
                                        !( cur instanceof IRFunc )
                                        && isPartialOrExpensive
                                        && (
                                            p.continuations.length > 1
                                            || !isSafeToEagerlyEvaluate( p.constrTerm, 48 )
                                        )
                                    )
                                )
                            )
                                found = cur;
                            cur = p as unknown as IRTerm;
                        }
                        if( !found ) { allCross = false; break; }
                        const arr = subGroups.get( found ) ?? [];
                        arr.push( ref );
                        subGroups.set( found, arr );
                    }
                    if( allCross && subGroups.size > 0 )
                    {
                        // descend one level per group
                        for( const [ subBranch, subRefs ] of subGroups )
                            work.push({ root: subBranch, refs: subRefs });
                        continue;
                    }
                    // bind here: some ref is reached from `root` without
                    // crossing a deeper branch. For PARTIAL values still
                    // require a full spine witness (lambdas/delays also
                    // defer) — else keep per-site semantics.
                    if( isPartialValue && !hasSpineWitness( root, refs ) )
                    {
                        // COMPUTE-ONCE rescue (GravityDex BUG 15) — see the
                        // sibling sites: bind above a common recursion
                        // instead of re-evaluating per iteration; when no
                        // single binder covers every ref but all paths are
                        // dispatch-debt-free, bind AT the root below.
                        // (never eagerFnScope here: those skip this whole
                        // per-branch duplication block via the outer guard)
                        const dec = outermostFloatTargetBetween( root, refs, getUnboundedVars( letted.value ) );
                        if( dec !== undefined && "above" in dec && bindAboveNode( letted, dec.above, refs ) )
                        { process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> branch-dup float-above" ); continue; }
                        if( !( dec !== undefined && "atPlacement" in dec && letted.meta.siteScoped !== true ) )
                        {
                            process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> branch-dup inlinePerRef" );
                            inlinePerRef( refs );
                            continue;
                        }
                        process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> branch-dup atPlacement" );
                    }
                    const rootParent = root.parent;
                    if( !rootParent ) { process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> branch-dup rootless inline" ); inlinePerRef( refs ); continue; }
                    process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> branch-dup normal-bind" );
                    const newNode = new IRApp(
                        new IRFunc(
                            [ letted.name ],
                            root
                        ),
                        letted.value.clone(),
                        { __src__ : letted.meta.__src__ }
                    );
                    _modifyChildFromTo(
                        rootParent,
                        root,
                        newNode
                    );
                    for( const ref of refs )
                    {
                        _modifyChildFromTo(
                            ref.parent,
                            ref,
                            new IRVar( ref.name )
                        );
                    }
                }
                continue;
            }
        }

        // point to the first func or delay node above the lca
        // (worst case scenario we hit the maxScope; which is an IRFunc)
        // IRFuncs should always be under IRRecursives if any
        //
        // NEVER climb OUT of a `Case` branch: int-scrutinee dispatch
        // branches are bare terms (neither IRFunc nor IRDelayed), and the
        // machine evaluates ONLY the selected branch — hoisting a letted
        // above the Case makes it run in EVERY arm. For per-arm redeemer
        // field extractors that is a real MISCOMPILATION: one method's
        // `headList(dropList(k, fields))` runs against another method's
        // shorter redeemer and crashes on-chain (`force headList []`).
        // instead we stop at the branch root and wrap the branch itself.
        //
        // floatable (total, hash-grade) values additionally climb PAST
        // lambda binders whose parameters they don't reference — hoisting
        // closure-invariant and loop-invariant work out of per-call bodies.
        // delays and case-branch edges still stop the climb.
        let caseBranchOwner: IRCase | undefined = undefined;
        {
            const floatUnbounded = canFloatOutOfLambda
                ? getUnboundedVars( letted.value )
                : undefined;
            let entryFuncs: Set<IRTerm> | undefined = undefined;
            let partialOrExpensive: boolean | undefined = undefined;
            let chosen: IRTerm | undefined = undefined;
            let cur: IRTerm | undefined = lca;
            while( cur )
            {
                if( cur instanceof IRFunc || cur instanceof IRDelayed )
                {
                    chosen = cur;
                    if( !canFloatOutOfLambda ) break;
                    if( cur instanceof IRDelayed ) break; // never cross delays
                    if( cur === maxScope ) break;
                    if( cur.params.some( p => floatUnbounded!.has( p ) ) ) break;
                    // keep climbing past this lambda
                }
                const curParent: IRParentTerm | undefined = cur.parent;
                if(
                    curParent instanceof IRCase
                    && cur !== curParent.constrTerm
                )
                {
                    if( !isOnlyNonFailingBranch( curParent, cur ) )
                    {
                        if( chosen === undefined ) caseBranchOwner = curParent;
                        break;
                    }
                    // A single-non-failing-branch `IRCase` (an `assert cond;`,
                    // or the continuation of a non-terminating `if`/`match` that
                    // can fail/trace in its arms) is STILL a guard:
                    //  1. Never float a partial or expensive post-guard binding
                    //     ABOVE `curParent` (unless hoisting out of an enclosing loop).
                    //  2. On the once-evaluated entrypoint spine (no enclosing
                    //     reusable helper or loop above `curParent`), also stop
                    //     pure/hoisted bindings right inside `cur` so early-failing
                    //     guards never pay startup cost for unused post-guard helpers.
                    const isFailingGuard =
                        !( cur instanceof IRFunc )
                        && (
                            curParent.continuations.length > 1
                            || !isSafeToEagerlyEvaluate( curParent.constrTerm, 48 )
                        );
                    if( isFailingGuard )
                    {
                        const stopPartial =
                            chosen === undefined
                            && (
                                partialOrExpensive ?? (
                                    partialOrExpensive =
                                        !isSafeToEagerlyEvaluate( letted.value )
                                        || containsExpensiveWork( letted.value )
                                )
                            )
                            && !hasEnclosingRecursiveBetween( curParent, maxScope );
                        const stopEntrySpine =
                            !hasEnclosingReusableScope(
                                curParent,
                                maxScope,
                                entryFuncs ?? ( entryFuncs = collectEntryFuncs( term ) )
                            );
                        if( stopPartial || stopEntrySpine )
                        {
                            chosen = undefined;
                            caseBranchOwner = curParent;
                            break;
                        }
                    }
                }
                cur = ( curParent as IRTerm | undefined ) ?? undefined;
            }
            if( chosen !== undefined ) lca = chosen;
            else if( caseBranchOwner !== undefined ) lca = cur; // the branch root
            else lca = undefined; // climbed past the root -> hoist path below
        }

        if( caseBranchOwner !== undefined && isIRTerm( lca ) )
        {
            // place AT the branch root: `branch` becomes
            // `[(λ name . branch) value]` — evaluated only when the branch
            // is actually selected
            const branchTerm = lca;
            if( !isSafeToEagerlyEvaluate( letted.value ) && !hasSpineWitness( branchTerm, sameLettedRefs ) )
            {
                // COMPUTE-ONCE rescue (GravityDex BUG 15): if every use
                // site sits under one recursion between here and the refs,
                // inlining puts the value INSIDE the loop and re-evaluates
                // it per iteration (measured 71x cpu on real fold-heavy
                // validators). A user `const` is eager-at-declaration in
                // source semantics, so binding it ONCE just above the loop
                // is faithful — bind above the recursion instead. When no
                // single binder covers every ref but all paths are
                // dispatch-debt-free, bind AT the branch root below.
                const dec = outermostFloatTargetBetween( branchTerm, sameLettedRefs, getUnboundedVars( letted.value ), allEagerFnScope );
                if( dec !== undefined && "above" in dec && bindAboveNode( letted, dec.above, sameLettedRefs ) )
                { process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> branch-root float-above" ); continue; }
                if( !( dec !== undefined && "atPlacement" in dec && letted.meta.siteScoped !== true ) )
                {
                    process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> branch-root inlinePerRef" );
                    inlinePerRef( sameLettedRefs );
                    continue;
                }
                process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> branch-root atPlacement" );
            }
            process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> branch-root normal-bind" );
            const lettedValue = letted.value.clone();
            const newNode = new IRApp(
                new IRFunc(
                    [ letted.name ],
                    branchTerm
                ),
                lettedValue,
                { __src__ : letted.meta.__src__ }
            );
            _modifyChildFromTo(
                caseBranchOwner,
                branchTerm,
                newNode
            );

            for( const ref of sameLettedRefs )
            {
                _modifyChildFromTo(
                    ref.parent,
                    ref,
                    new IRVar( ref.name )
                );
            }
            continue;
        }

        if( !isIRTerm( lca ) )
        {
            if( !lettedTermCanBeHoisted )
            throw new Error(
                "lowest common ancestor outside the max scope"
            );

            lca = realLca;
            process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> handle-as-hoisted" );
            const tmpRoot = handleLettedAsHoistedAndReturnRoot(
                letted,
                realLca, // lca
                sameLettedRefs,
                term
            );

            if( lca === maxScope || !lca.parent ) term = tmpRoot;
            
            continue;
        }

        if( !isSafeToEagerlyEvaluate( letted.value ) && letted.meta.siteScoped !== true )
        {
            // COMPUTE-ONCE rescue (GravityDex BUG 15, multi-ref shape): the
            // climbed lca may sit INSIDE a lambda handed to a fold (invoked
            // per element) — search the whole anchor span for the outermost
            // binder eligible under the dispatch-debt automaton and bind
            // there instead.
            const floatDec = outermostFloatTargetBetween( maxScope, sameLettedRefs, getUnboundedVars( letted.value ), allEagerFnScope );
            if( floatDec !== undefined && "above" in floatDec && bindAboveNode( letted, floatDec.above, sameLettedRefs ) )
            {
                if( process.env.PEBBLE_DBG_ALL ) console.error( "[pop]   -> pre-bind float-above" );
                continue;
            }
        }

        // the climb above only exits normally on an IRFunc / IRDelayed
        // (the case-branch break path `continue`d already)
        const parentNode = lca as IRFunc | IRRecursive | IRDelayed;
        const parentNodeDirectChild = (
            parentNode instanceof IRFunc ||
            parentNode instanceof IRRecursive
        ) ? parentNode.body : parentNode.delayed;

        if( !isSafeToEagerlyEvaluate( letted.value ) && !hasSpineWitness( parentNodeDirectChild, sameLettedRefs ) )
        {
            // COMPUTE-ONCE rescue (GravityDex BUG 15): same as the
            // branch-root site above — when the placement scope IS a
            // recursion (or one sits between it and every ref), bind ONCE
            // above the recursive node instead of inlining the value into
            // the loop body. NB placing at `IRRecursive.body` would ALSO
            // re-evaluate per recursive call (the body re-derives under
            // the fixpoint), hence above the NODE.
            if( parentNode instanceof IRRecursive
                && bindAboveNode( letted, parentNode, sameLettedRefs ) )
            { process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> lca above-recursive" ); continue; }
            const dec = parentNode instanceof IRRecursive
                ? undefined
                : outermostFloatTargetBetween( parentNodeDirectChild, sameLettedRefs, getUnboundedVars( letted.value ), allEagerFnScope );
            if( dec !== undefined && "above" in dec && bindAboveNode( letted, dec.above, sameLettedRefs ) )
            { process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> lca float-above" ); continue; }
            if( !( dec !== undefined && "atPlacement" in dec && letted.meta.siteScoped !== true ) )
            {
                // every use site is behind a conditional/deferred edge and
                // no loop is involved: keep per-site semantics
                process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> lca inlinePerRef" );
                inlinePerRef( sameLettedRefs );
                continue;
            }
            process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> lca atPlacement" );
            // atPlacement: fall through to the normal binding below —
            // `parentNodeDirectChild` dominates every ref and all paths
            // are dispatch-debt-free (source `const` is eager anyway)
        }

        // now we replace
        process.env.PEBBLE_DBG_ALL && console.error( "[pop]   -> lca normal-bind" );
        const lettedValue = letted.value.clone();

        const newNode = new IRApp(
            new IRFunc(
                [ letted.name ],
                parentNodeDirectChild
            ),
            lettedValue,
            { __src__ : letted.meta.__src__ }
        );

        // replace child with new node
        if( parentNode instanceof IRFunc || parentNode instanceof IRRecursive ) parentNode.body = newNode;
        else parentNode.delayed = newNode;

        for( const ref of sameLettedRefs )
        {
            _modifyChildFromTo(
                ref.parent,
                ref,
                new IRVar( ref.name )
            );
        }

        // const delayed = parentNode instanceof IRDelayed;
        // let finalMaxScope: IRFunc | IRDelayed = parentNode;
        // while(!(
        //     finalMaxScope instanceof IRFunc ||
        //     finalMaxScope instanceof IRDelayed
        // ))
        // {
        //     finalMaxScope = (finalMaxScope as any).parent as any
        // }
        // // // console.log("final max scope (delayed: " + delayed + ")" , prettyIRText( finalMaxScope ) )
    }
}





/**
 * `true` when EVERY reference already sits inside the scope of an existing
 * binder of `sym` (an earlier compile round bound this same letted value —
 * same hash, same symbol — somewhere above). Reusing the ancestor binding
 * is sound (every IR pass is semantics-preserving) and avoids NESTING a
 * second binder of the same symbol: nested same-symbol binders capture
 * each other's references, and cloned values can DIVERGE under later
 * per-instance rewrites (the BUG 23/25 family). Binder symbols must stay
 * hash-derived and shared — IR hashing is symbol-identity-based, so
 * per-site fresh symbols would break hash-dedup of equivalent terms.
 */
function allRefsUnderBinderOf( refs: IRLetted[], sym: symbol ): boolean
{
    return refs.length > 0 && refs.every( ref => {
        let t: IRTerm | undefined = ref as IRTerm;
        while( t )
        {
            const p = t.parent as IRTerm | undefined;
            if(
                p instanceof IRFunc
                && p.params.includes( sym )
            ) return true;
            t = p;
        }
        return false;
    });
}

/**
 * `branch` is a branch of `cs` and every other branch fails (an `error`, or a function returning
 * one; a value with no branch fails too): whenever `cs` does not fail, `branch` runs. Crossing
 * into it is not a dispatch: a value computed before `cs` instead of in `branch` changes nothing
 * on any run that does not fail anyway. The success branch of an assert, `if( c ) fail;`, a
 * `match` whose other arms fail, and a single-branch `case` (destructuring, an application of a
 * function to several arguments) are such branches.
 */
function isOnlyNonFailingBranch( cs: IRCase, branch: IRTerm ): boolean
{
    for( const c of cs.continuations ) if( c !== branch && !alwaysFails( c ) ) return false;
    return true;
}

/** `t` fails as soon as it runs: an `error`, or a function whose body is one (a branch taking fields) */
function alwaysFails( t: IRTerm ): boolean
{
    while( t instanceof IRFunc ) t = t.body;
    return t instanceof IRError;
}

/**
 * SPINE WITNESS: `true` if at least one reference is reached from `from`
 * without crossing any deferring/conditional edge — i.e. whenever `from`
 * is evaluated, that reference (and hence the letted value) is evaluated
 * too. Placing a binding at `from` is then evaluation-order-neutral.
 *
 * Deferring/conditional edges: entering a `Case` BRANCH (only the selected
 * one runs), entering an `IRFunc`/`IRRecursive` BODY (runs only when
 * applied — possibly zero times), entering an `IRDelayed` (runs only when
 * forced).
 *
 * Used for `meta.siteScoped` letted values (decode-once field extractors):
 * their source semantics are per-use-site, so a PARTIAL (can-fail) value
 * must never be evaluated on a path where no use site would have run it.
 */
function hasSpineWitness( from: IRTerm, refs: IRLetted[] ): boolean
{
    return refs.some( ref => {
        let cur: IRTerm = ref as IRTerm;
        while( cur !== from )
        {
            const p = cur.parent as IRTerm | undefined;
            if( !p ) return false; // `from` not an ancestor: no witness
            if( p instanceof IRCase && cur !== ( p as IRCase ).constrTerm && !isOnlyNonFailingBranch( p, cur ) ) return false;
            if( ( p instanceof IRFunc || p instanceof IRRecursive ) && cur === ( p as any ).body ) return false;
            if( p instanceof IRDelayed ) return false;
            cur = p;
        }
        return true;
    });
}

/** replace every reference with its own copy of the value (per-site
 *  semantics: exactly what the source expressed before sharing) */
function inlinePerRef( refs: IRLetted[] ): void
{
    if( process.env.PEBBLE_DBG_INLINE && refs.length > 0 )
    {
        const err = new Error();
        console.error(
            "[inlinePerRef]", refs[0].name.description, "nRefs:", refs.length,
            "site:", String( err.stack ).split("\n")[2]?.trim()
        );
    }
    for( const ref of refs )
    {
        _modifyChildFromTo(
            ref.parent,
            ref,
            ref.value
        );
    }
}


/**
 * `true` if `ref` sits inside the scope of an existing binder of `sym`.
 * Used ONLY on the single-reference path: an instance of an
 * already-placed letted can surface in a later scan (it was nested inside
 * ANOTHER letted's value when the group was bound, and got attached with
 * that value's clone). Inlining it would re-evaluate the shared value —
 * measured as whole extra sha256 chains in the masterpiece benchmark
 * (BUG 16 "case 2"). Since a binder of the same symbol binds the same
 * (hash-identical) value, pointing the reference at it is sound and free.
 */
function refUnderBinderOf( ref: IRTerm, sym: symbol ): boolean
{
    let t: IRTerm | undefined = ref;
    while( t )
    {
        const p = t.parent as IRTerm | undefined;
        if( p instanceof IRFunc && p.params.includes( sym ) ) return true;
        t = p;
    }
    return false;
}

function handleLettedAsHoistedAndReturnRoot(
    letted: IRLetted,
    lca: IRTerm,
    sameLettedRefs: IRLetted[],
    currentRoot: IRTerm
): IRTerm
{
    const lettedHash = letted.hash;
    let parentNode: IRParentTerm | undefined = lca.parent;
    const parentNodeDirectChild = lca;

    // now we replace
    const lettedValue = letted.value; //.clone();

    // no need to modify letted value dbns, since closed
    // modifyValueToLetDbns( lettedValue, getDiffDbn( letted, parentNode ) );

    const newNode = new IRApp(
        new IRFunc(
            [ letted.name ],
            parentNodeDirectChild
        ),
        lettedValue,
        { __src__ : letted.meta.__src__ }
    );

    // replace child with new node
    if( parentNode )
    {
        _modifyChildFromTo(
            parentNode,
            parentNodeDirectChild,
            newNode
        );
    }
    else
    {
        currentRoot = newNode;
    }

    for( const ref of sameLettedRefs )
    {
        _modifyChildFromTo(
            ref.parent,
            ref,
            new IRVar( ref.name )
        );
    }

    return currentRoot;
}

function someParentIsRecursive( term: IRTerm ): boolean
{
    let parent: IRParentTerm;;
    while( parent = term.parent! ) {
        if( parent instanceof IRRecursive ) return true;
        term = parent;
    }
    return false;
}

function hasEnclosingRecursiveBetween( term: IRTerm, stopAt: IRTerm | undefined ): boolean
{
    let cur: IRTerm | undefined = term;
    while( cur && cur !== stopAt )
    {
        const p: IRParentTerm | undefined = cur.parent;
        if( !p ) return false;
        if( p instanceof IRRecursive ) return true;
        cur = p as IRTerm;
    }
    return false;
}

/**
 * Collect the once-evaluated entrypoint `IRFunc`s reachable down the root
 * let-spine (without entering reusable helper closures or branches).
 */
function collectEntryFuncs( root: IRTerm ): Set<IRTerm>
{
    const entryFuncs = new Set<IRTerm>();
    let cur: IRTerm | undefined = root;
    while( cur )
    {
        if( cur instanceof IRFunc )
        {
            entryFuncs.add( cur );
            cur = cur.body;
            continue;
        }
        if(
            cur instanceof IRCase
            && cur.continuations.length === 1
            && cur.continuations[0] instanceof IRFunc
        ) {
            entryFuncs.add( cur.continuations[0] );
            cur = cur.continuations[0].body;
            continue;
        }
        if( cur instanceof IRApp )
        {
            let head: IRTerm = cur;
            let nApps = 0;
            while( head instanceof IRApp )
            {
                head = head.fn;
                nApps++;
            }
            if( head instanceof IRFunc )
            {
                entryFuncs.add( head );
                cur = head.body;
                continue;
            }
        }
        break;
    }
    return entryFuncs;
}

/**
 * `true` if any enclosing `IRRecursive`, `IRDelayed`, or non-entry reusable
 * `IRFunc` lies strictly between `term` and `stopAt`.
 */
function hasEnclosingReusableScope(
    term: IRTerm,
    stopAt: IRTerm | undefined,
    entryFuncs: ReadonlySet<IRTerm>
): boolean
{
    let cur: IRTerm | undefined = term;
    while( cur && cur !== stopAt )
    {
        const p: IRParentTerm | undefined = cur.parent;
        if( !p ) return false;
        if( p instanceof IRRecursive || p instanceof IRDelayed ) return true;
        if( p instanceof IRFunc && !entryFuncs.has( p ) )
        {
            // Single-shot `IRCase` continuation or immediate let-lambda runs at most once.
            const isSingleShotCaseCont =
                p.parent instanceof IRCase
                && p.parent.constrTerm !== p;
            const isImmediateLetLam =
                p.parent instanceof IRApp
                && p.parent.fn === p;
            if( !isSingleShotCaseCont && !isImmediateLetLam ) return true;
        }
        cur = p as IRTerm;
    }
    return false;
}
/**
 * The OUTERMOST binder (`IRFunc` / `IRRecursive`) lying strictly between
 * `placement` and EVERY reference — i.e. the lambda or loop whose body
 * would re-run the value on every call/iteration. The same node must serve
 * all references.
 *
 * Anything bound INSIDE a lambda is recomputed per invocation, and a
 * predicate lambda handed to a fold is invoked once per element — this is
 * why the loop-only version of this rescue missed the dominant real-world
 * shape (a captured `const` referenced inside a lambda ARGUMENT of a
 * higher-order function, the recursion living in the callee).
 *
 * Guards:
 * - a `Case` BRANCH edge aborts the search: binding above a dispatch would
 *   evaluate the value in every arm (that is a real miscompilation for
 *   arm-specific values, e.g. redeemer field extractors);
 * - a binder of one of the value's own free variables stops the climb —
 *   the value cannot leave that binder's scope.
 *
 * Floating out of a lambda is semantics-preserving for Pebble because a
 * source `const` is EAGER at its declaration: the lazy in-closure placement
 * is a compiler artifact, not the source's meaning.
 */
function outermostFloatTargetBetween(
    placement: IRTerm,
    refs: IRLetted[],
    valueFreeVars: Set<symbol>,
    /**
     * `true` for fn-scope-eager user declarations (`meta.eagerFnScope`):
     * source evaluates them once per function run REGARDLESS of in-function
     * dispatch, so branch edges carry no debt — only free-var barriers
     * bound the float. This is what lets a value referenced across the
     * arms of a lowered `&&` cascade (sequential SIBLING branches — each
     * conjunct is a new case on the PREVIOUS case's result, so per-branch
     * bindings never nest and were re-evaluated per conjunct: measured 44
     * re-bindings of one oracle fold = a 20x cpu blowup on real swaps)
     * settle in ONE binding below its anchor.
     */
    ignoreDispatch: boolean = false
): { above: IRFunc | IRRecursive } | { atPlacement: true } | undefined
{
    let common: IRFunc | IRRecursive | undefined = undefined;
    let conflict = false;
    let missing = false;
    // `{ atPlacement }` eligibility: every ref must be reachable from
    // `placement` with NO dispatch debt and NO free-var barrier — then
    // binding AT the placement (which dominates all refs) evaluates the
    // value exactly once, matching source `const` eagerness. This is the
    // MIXED multi-ref shape: one ref captured inside a lambda handed to a
    // fold, siblings referenced directly — no single binder covers both,
    // so `above` is unresolvable, yet per-ref inlining re-runs the value
    // per fold element (measured 355M cpu/element on the swap-path
    // microcosm).
    let allReachPlacementDebtFree = true;
    for( const ref of refs )
    {
        let cur: IRTerm = ref as IRTerm;
        let outermost: IRFunc | IRRecursive | undefined = undefined;
        let barrier = false;
        const refDeclScope = ref.meta.declaringScope;
        // Evaluation-frequency automaton. Binding above a target T makes
        // the value run whenever T's position is reached, so every
        // MULTI-continuation `Case` branch edge (a real dispatch — only
        // the selected arm runs) crossed on the way to T needs a
        // justification. Exiting an enclosing RECURSION provides one: a
        // source `const` declared outside the loop evaluates before the
        // loop regardless of any in-loop dispatch (eager-at-declaration
        // semantics). Nothing justifies evaluating on a FOREIGN dispatch
        // arm (masterpiece BUG 23: a redeemer extractor lifted past method
        // dispatch crashed the other methods) — so a dispatch edge makes
        // further lambdas ineligible until an `IRRecursive` above it
        // clears the debt. Single-continuation `Case`s are mere
        // destructuring (the loop machinery is made of them): free.
        let pendingDispatch = false;
        while( cur !== placement )
        {
            const p = cur.parent as IRTerm | undefined;
            if( !p ) break; // ran past the (possibly re-rooted) placement
            if(
                p instanceof IRCase
                && cur !== ( p as IRCase ).constrTerm
                && !isOnlyNonFailingBranch( p, cur )
            ) pendingDispatch = !ignoreDispatch;
            else if( p === placement )
            {
                // Reached `placement` itself (`IRFunc` / `IRDelayed` / etc.):
                // never select `placement` as `outermost` (would bind ABOVE it).
                cur = p;
                break;
            }
            else if(
                refDeclScope !== undefined
                && ( p instanceof IRFunc || p instanceof IRDelayed )
                && p.meta.fnScopeSym === refDeclScope
            )
            {
                // Cannot float a partial binding above the function/thunk that declared it.
                barrier = true;
                break;
            }
            else if( p instanceof IRDelayed )
            {
                if( !ignoreDispatch ) pendingDispatch = true;
            }
            else if( p instanceof IRFunc )
            {
                // cannot leave the scope of a binder the value depends on
                if( p.params.some( s => valueFreeVars.has( s ) ) ) { barrier = true; break; }
                // A single-branch `IRCase` continuation (`const { a, b } = expr`) or immediate
                // `let` lambda (`(λx. body) rhs`) executes at most once per evaluation of its
                // enclosing node — it is NOT a reusable closure or loop. Binding ABOVE it
                // never reduces execution count, and wrapping an `IRCase` continuation in
                // `(λv. \fields -> body) val` destroys the `IRCase(scrut, [IRFunc])` shape
                // needed by downstream inlining, call-multiplicity, and hotness analyses.
                const isSingleShotCaseCont =
                    p.parent instanceof IRCase
                    && p.parent.constrTerm !== p
                    && isOnlyNonFailingBranch( p.parent, p );
                const isImmediateLetLam =
                    p.parent instanceof IRApp
                    && p.parent.fn === p;
                if( !pendingDispatch && !isSingleShotCaseCont && !isImmediateLetLam ) outermost = p;
            }
            else if( p instanceof IRRecursive )
            {
                if( p.params.some( s => valueFreeVars.has( s ) ) ) { barrier = true; break; }
                pendingDispatch = false;
                outermost = p;
            }
            cur = p;
        }
        if( cur !== placement || pendingDispatch || barrier )
            allReachPlacementDebtFree = false;
        if( outermost === undefined ) missing = true;
        else if( common === undefined ) common = outermost;
        else if( common !== outermost ) conflict = true;
    }
    if( !missing && !conflict && common !== undefined ) return { above: common };
    if( allReachPlacementDebtFree ) return { atPlacement: true };
    return undefined;
}

/**
 * Bind `letted`'s value ONCE just above `recNode`
 * (`recNode` becomes `[(λ name . recNode) value]`) and replace every
 * reference with the bound variable. Returns `false` (caller falls back)
 * when the node has no parent to attach the binding to.
 */
function bindAboveNode( letted: IRLetted, recNode: IRFunc | IRRecursive, refs: IRLetted[] ): boolean
{
    const recParent = recNode.parent;
    if( recParent === undefined ) return false;

    const lettedValue = letted.value.clone();
    const newNode = new IRApp(
        new IRFunc(
            [ letted.name ],
            recNode
        ),
        lettedValue,
        { __src__ : letted.meta.__src__ }
    );
    _modifyChildFromTo( recParent, recNode, newNode );

    for( const ref of refs )
    {
        _modifyChildFromTo(
            ref.parent,
            ref,
            new IRVar( ref.name )
        );
    }
    return true;
}

/**
 * Letted instances surface in WAVES (clones nested inside other letteds'
 * values are excluded from earlier groups and re-appear once their container
 * is placed), and each wave that could not reuse an existing binder created
 * its OWN binding of the SAME value. Bindings nested inside the scope of
 * another binder of the same symbol are pure waste: every one on the taken
 * path re-evaluates the identical value (measured 43 nested re-bindings of
 * one oracle fold on the GravityDex swap accept path — a 20x cpu blowup)
 * and duplicates its code. Since an `IRVar` resolves to the INNERMOST
 * binder, dropping the inner binding re-points its body's references at the
 * ancestor binder of the same symbol, which binds a hash-identical value —
 * semantics preserved, one evaluation and one copy saved.
 *
 * The innermost-binder rule is honored by comparing against the TOP of a
 * per-symbol stack, and any FOREIGN binder of a tracked symbol (multi-param
 * lambda, recursion, differently-valued let) pushes an unmatchable sentinel
 * so duplicates are never merged across it.
 */
let __shadowedRemoved = 0;
function removeShadowedLettedRebindings( root: IRTerm ): IRTerm
{
    /** binder frames entered so far on this path; every binder gets a
     *  monotonically increasing id, so "was this bound after that let?"
     *  is a single integer comparison */
    let nextBinderId = 0;
    /** innermost binding id per bound symbol (stack per symbol) */
    const boundAt = new Map<symbol, number[]>();
    /** id of the innermost enclosing LET of each letted symbol */
    const letAt = new Map<symbol, number[]>();

    const push = ( m: Map<symbol, number[]>, sym: symbol, id: number ): void => {
        const arr = m.get( sym );
        if( arr ) arr.push( id );
        else m.set( sym, [ id ] );
    };
    const pop = ( m: Map<symbol, number[]>, sym: symbol ): void => {
        const arr = m.get( sym );
        if( !arr ) return;
        arr.pop();
        if( arr.length === 0 ) m.delete( sym );
    };
    const topOf = ( m: Map<symbol, number[]>, sym: symbol ): number | undefined => {
        const arr = m.get( sym );
        return arr && arr.length > 0 ? arr[ arr.length - 1 ] : undefined;
    };

    const isLetShape = ( t: IRTerm ): t is IRApp & { fn: IRFunc } =>
        t instanceof IRApp
        && t.fn instanceof IRFunc
        && t.fn.params.length === 1;

    type Frame =
        | { node: IRTerm }
        | { enter: symbol, isLet: boolean, id: number }
        | { exit: symbol, isLet: boolean };
    const stack: Frame[] = [ { node: root } ];
    while( stack.length > 0 )
    {
        const fr = stack.pop()!;
        if( "enter" in fr ) {
            push( boundAt, fr.enter, fr.id );
            if( fr.isLet ) push( letAt, fr.enter, fr.id );
            continue;
        }
        if( "exit" in fr ) {
            pop( boundAt, fr.exit );
            if( fr.isLet ) pop( letAt, fr.exit );
            continue;
        }
        let node = fr.node;

        // Collapse shadowed re-bindings sitting at this position.
        //
        // Match on SYMBOL identity, not on the value's hash: a letted
        // symbol belongs to exactly ONE letted family (one source
        // declaration), so every binding of it binds the semantically
        // identical value. The two args' HASHES routinely differ only in
        // REPRESENTATION — one clone still has its nested dependencies
        // inline where the other's were already replaced by variables —
        // which is why comparing hashes finds nothing to merge.
        //
        // Dropping the inner binding re-points its body's references at
        // the ancestor binding of the same symbol (an `IRVar` resolves to
        // the innermost binder), saving one evaluation and one copy.
        //
        // Guard: only if the inner value cannot depend on anything bound
        // AFTER the outer binding. Otherwise the two bindings are the same
        // declaration seen under different instantiations of an enclosing
        // binder (e.g. once per loop iteration) and are NOT interchangeable.
        while( isLetShape( node ) )
        {
            const sym = ( node.fn as IRFunc ).params[0];
            const outerLetId = topOf( letAt, sym );
            if( outerLetId === undefined ) break; // no ancestor LET of sym
            let dependsOnNewerBinder = false;
            for( const free of getUnboundedVars( node.arg ) )
            {
                const at = topOf( boundAt, free );
                if( at !== undefined && at > outerLetId ) { dependsOnNewerBinder = true; break; }
            }
            if( dependsOnNewerBinder ) break;
            const body = ( node.fn as IRFunc ).body;
            const parent = node.parent;
            if( parent ) _modifyChildFromTo( parent, node, body );
            else { root = body; body.parent = undefined; }
            node = body;
            __shadowedRemoved++;
        }

        if( isLetShape( node ) )
        {
            const sym = ( node.fn as IRFunc ).params[0];
            const id = nextBinderId++;
            // pops in order: arg (outer scope), enter, body (extended scope), exit
            stack.push( { exit: sym, isLet: true } );
            stack.push( { node: ( node.fn as IRFunc ).body } );
            stack.push( { enter: sym, isLet: true, id } );
            stack.push( { node: node.arg } );
            continue;
        }
        if( node instanceof IRFunc || node instanceof IRRecursive )
        {
            const id = nextBinderId++;
            for( const p of node.params ) stack.push( { exit: p, isLet: false } );
            stack.push( { node: node.body } );
            for( const p of node.params ) stack.push( { enter: p, isLet: false, id } );
            continue;
        }
        if( node instanceof IRApp ) { stack.push( { node: node.fn }, { node: node.arg } ); continue; }
        if( node instanceof IRDelayed ) { stack.push( { node: node.delayed } ); continue; }
        if( node instanceof IRForced_ ) { stack.push( { node: node.forced } ); continue; }
        if( node instanceof IRCase )
        {
            stack.push( { node: node.constrTerm } );
            for( const c of node.continuations ) stack.push( { node: c } );
            continue;
        }
        if( node instanceof IRHoisted ) { stack.push( { node: node.hoisted } ); continue; }
        if( node instanceof IRLetted ) { stack.push( { node: node.value } ); continue; }
    }
    if( process.env.PEBBLE_DBG_ALL || process.env.PEBBLE_DBG_SHADOW )
        console.error( "[shadowed-rebindings-removed]", __shadowedRemoved );
    return root;
}

/**
 * Repairs `parent` pointers across the active tree skeleton while deliberately
 * NOT descending into `IRLetted.value` or `IRHoisted.hoisted`. Entry
 * `sanifyTree(term)` already sanifies every nested value once; skipping them
 * inside the per-letted loop eliminates exponential rescans on deep DAGs of
 * cloned `IRLetted`s while remaining 100% identical for all reachable parents.
 */
function sanifyTreeSkipLettedValues( root: IRTerm ): void
{
    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const ir = stack.pop()!;
        if( ir instanceof IRApp )
        {
            if( ir.fn.parent !== ir ) ir.fn = ir.fn.clone();
            else stack.push( ir.fn );
            if( ir.arg.parent !== ir ) ir.arg = ir.arg.clone();
            else stack.push( ir.arg );
        }
        else if( ir instanceof IRFunc || ir instanceof IRRecursive )
        {
            if( ir.body.parent !== ir ) ir.body = ir.body.clone();
            else stack.push( ir.body );
        }
        else if( ir instanceof IRLetted )
        {
            if( ir.value.parent !== ir ) ir.value = ir.value.clone();
        }
        else if( ir instanceof IRHoisted )
        {
            if( ir.hoisted.parent !== ir ) ir.hoisted = ir.hoisted.clone();
        }
        else if( ir instanceof IRDelayed )
        {
            if( ir.delayed.parent !== ir ) ir.delayed = ir.delayed.clone();
            else stack.push( ir.delayed );
        }
        else if( ir instanceof IRForced_ )
        {
            if( ir.forced.parent !== ir ) ir.forced = ir.forced.clone();
            else stack.push( ir.forced );
        }
        else if( ir instanceof IRConstr )
        {
            for( let i = 0; i < ir.fields.length; i++ )
            {
                const field: IRTerm = ir.fields[i];
                if( field.parent !== ir ) ir.fields[i] = field.clone();
                else stack.push( ir.fields[i] );
            }
        }
        else if( ir instanceof IRCase )
        {
            if( ir.constrTerm.parent !== ir ) ir.constrTerm = ir.constrTerm.clone();
            else stack.push( ir.constrTerm );
            for( let i = 0; i < ir.continuations.length; i++ )
            {
                const cont: IRTerm = ir.continuations[i];
                if( cont.parent !== ir ) ir.continuations[i] = cont.clone();
                else stack.push( ir.continuations[i] );
            }
        }
    }
}

/**
 * Finds all direct (non-nested) `IRLetted` occurrences under `root` whose hash
 * equals `targetHash`, without ever descending into `IRLetted.value` or
 * `IRHoisted.hoisted`.
 */
function findDirectLettedByHash( root: IRTerm, targetHash: IRHash ): IRLetted[]
{
    const found: IRLetted[] = [];
    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const node = stack.pop()!;
        if( node instanceof IRHoisted ) continue;
        if( node instanceof IRLetted )
        {
            if( equalIrHash( node.hash, targetHash ) ) found.push( node );
            continue;
        }
        const children = node.children();
        for( let i = children.length - 1; i >= 0; i-- )
        {
            stack.push( children[i] );
        }
    }
    return found;
}
