import { IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConst } from "../../IRNodes/IRConst";
import { IRConstr } from "../../IRNodes/IRConstr";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRNative } from "../../IRNodes/IRNative";
import { IRNativeTag } from "../../IRNodes/IRNative/IRNativeTag";
import { isForcedNativeTag } from "../../IRNodes/IRNative/isForcedNative";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRVar } from "../../IRNodes/IRVar";
import { IRTerm } from "../../IRTerm";
import { irHashToHex } from "../../IRHash";
import { _modifyChildFromTo } from "../_internal/_modifyChildFromTo";
import { BUILTIN_ARITY, hasTracePoints, subtreeHasTracePoints, TOTAL_BUILTINS } from "../_internal/builtinInfo";
import { sanifyTree } from "./sanifyTree";

/**
 * Post-constant-hoisting partial builtin deduplication, general pure subexpression
 * CSE, and cold-site 2nd/3rd-arg factoring.
 *
 * Runs AFTER `hoistFrequentConstantsAndReturnRoot` (when repeated integer/bytestring
 * literals have been turned into shared `IRVar`s) and BEFORE
 * `scopeAndOrderBindingsAndReturnRoot` (which sinks every newly introduced binding to
 * its exact immediate dominator and packs it into `Case(Constr 0)`):
 *
 * 1. **1st-arg partial CSE (`B K` and `pb K`)**:
 *    Deduplicates `App(IRNative B, K)` (arity >= 2) and `App(IRVar pb, K)` (where
 *    `pb` is a known partial builtin with remaining arity >= 2) occurring >= 3 times.
 *    Saves both flat bytes and CEK steps per call.
 *
 * 2. **General pure total subexpression CSE**:
 *    Deduplicates non-atomic pure total expressions (e.g. `sliceByteString 0 64 Z8192`,
 *    `FZ16K.slice(8184, 16)`, `replicateByte 512 3`) occurring >= 2 times whose
 *    free variables are all once-evaluated and whose flat size exceeds binding overhead.
 *    Saves BOTH flat bytes and repeated runtime evaluation.
 *
 * 3. **Cold-site 2nd-arg & (2nd,3rd)-arg factoring**:
 *    On strictly once-evaluated sites (outside loops / multi-call helpers), factors:
 *    - `App(App(B | pb, x), K)` -> `λx. (B | pb) x K`
 *    - `App(App(App(B, x), K2), K3)` -> `λx. B x K2 K3` (e.g. `sliceByteString _ 1024 buf`)
 *    when flat ref-script savings strictly exceed definition overhead + cold call steps.
 */
export function factorColdBuiltinArgsAndReturnRoot( root: IRTerm ): IRTerm
{
    // Two rounds so 1st-arg partial CSE (e.g. `sliceByteString 0`) exposes
    // 2nd-arg partial CSE (e.g. `sl0 1024`) on the second sweep.
    root = deduplicateFirstArgPartials( root );
    sanifyTree( root );
    root = deduplicateFirstArgPartials( root );
    sanifyTree( root );
    root = deduplicateLocalFirstArgPartials( root );
    sanifyTree( root );
    root = deduplicateColdTotalSubexprs( root );
    sanifyTree( root );
    root = factorColdSecondArgBuiltins( root );
    sanifyTree( root );
    return root;
}

interface BinderInfo {
    /** The body term where this symbol comes into scope (always an `IRFunc.body`). */
    readonly bodyOwner: IRFunc;
    readonly depth: number;
    readonly onceEvaluated: boolean;
    /** If this binder's RHS is a pure partial builtin application, its remaining arity (>= 1). */
    readonly partialRemainingArity?: number;
}

function collectOnceEvaluatedBinders(
    root: IRTerm
): {
    binders: Map<symbol, BinderInfo>;
    hotClosures: Set<IRTerm>;
} {
    const varRefCounts = new Map<symbol, number>();
    {
        const st: IRTerm[] = [ root ];
        while( st.length > 0 )
        {
            const t = st.pop()!;
            if( t instanceof IRVar )
            {
                varRefCounts.set( t.name, ( varRefCounts.get( t.name ) ?? 0 ) + 1 );
                continue;
            }
            for( const c of t.children() ) st.push( c );
        }
    }

    // Identify the validator entry lambda chain (`\p1 -> \p2 -> ... -> body`)
    // sitting at the tail of the top-level let/case spine.
    const entryLambdas = new Set<IRTerm>();
    {
        let cur: IRTerm | undefined = root;
        while( cur )
        {
            if( cur instanceof IRFunc )
            {
                while( cur instanceof IRFunc )
                {
                    entryLambdas.add( cur );
                    cur = cur.body;
                }
                break;
            }
            if(
                cur instanceof IRCase
                && cur.continuations.length === 1
                && cur.continuations[0] instanceof IRFunc
            ) {
                cur = cur.continuations[0].body;
                continue;
            }
            if( cur instanceof IRApp && cur.fn instanceof IRFunc && cur.fn.params.length === 1 )
            {
                cur = cur.fn.body;
                continue;
            }
            break;
        }
    }

    // Identify all hot closures (closures that may execute more than once):
    // - Any `IRRecursive`
    // - Any `IRFunc` that is not an entry lambda, let-continuation (`App(fn, arg)`),
    //   or `Case` continuation, UNLESS it is bound to a single-use let variable that
    //   is never referenced from inside any hot closure (propagated to fixpoint).
    const markedHotClosures = new Set<IRTerm>();
    const singleUseClosureBySym = new Map<symbol, IRFunc>();
    const hotWorklist: IRTerm[] = [];
    {
        const st: IRTerm[] = [ root ];
        while( st.length > 0 )
        {
            const node = st.pop()!;
            if( node instanceof IRRecursive )
            {
                markedHotClosures.add( node );
                hotWorklist.push( node );
            }
            else if( node instanceof IRFunc && node !== root && !entryLambdas.has( node ) )
            {
                const p = node.parent;
                const isLetOrCaseCont =
                    ( p instanceof IRApp && p.fn === node )
                    || ( p instanceof IRCase && p.constrTerm !== node );
                if( p && !isLetOrCaseCont )
                {
                    const boundSym = findEnclosingLetBoundSym( node );
                    if( boundSym !== undefined && ( varRefCounts.get( boundSym ) ?? 0 ) <= 1 )
                    {
                        singleUseClosureBySym.set( boundSym, node );
                    }
                    else
                    {
                        markedHotClosures.add( node );
                        hotWorklist.push( node );
                    }
                }
            }
            for( const c of node.children() ) st.push( c );
        }

        // Propagate hotness to any single-use closure referenced inside a hot closure
        // (e.g. `k1Round` referenced once inside 24-call `mkRound`, or `k1Perm` inside `keccak1Block`).
        const visitedHot = new Set<IRTerm>();
        while( hotWorklist.length > 0 )
        {
            const sub = hotWorklist.pop()!;
            const inner: IRTerm[] = [ sub ];
            while( inner.length > 0 )
            {
                const n = inner.pop()!;
                if( visitedHot.has( n ) ) continue;
                visitedHot.add( n );
                if( n instanceof IRVar )
                {
                    const targetFn = singleUseClosureBySym.get( n.name );
                    if( targetFn && !markedHotClosures.has( targetFn ) )
                    {
                        markedHotClosures.add( targetFn );
                        hotWorklist.push( targetFn );
                    }
                    continue;
                }
                for( const c of n.children() ) inner.push( c );
            }
        }
    }

    function isHotClosure( node: IRTerm ): boolean
    {
        return markedHotClosures.has( node );
    }

    const binders = new Map<symbol, BinderInfo>();
    const hotClosures = new Set<IRTerm>();

    function computePartialRemainingArity( rhs: IRTerm ): number | undefined
    {
        if( hasTracePoints( rhs ) ) return undefined;
        let argc = 0;
        let cur: IRTerm = rhs;
        while( cur instanceof IRApp )
        {
            if( hasTracePoints( cur ) ) return undefined;
            argc++;
            cur = cur.fn;
        }
        if( cur instanceof IRNative && !hasTracePoints( cur ) && !isForcedNativeTag( cur.tag ) )
        {
            const ar = BUILTIN_ARITY.get( cur.tag );
            if( typeof ar === "number" && argc >= 1 && argc < ar ) return ar - argc;
        }
        if( cur instanceof IRVar )
        {
            const bi = binders.get( cur.name );
            if( bi && bi.partialRemainingArity !== undefined && argc < bi.partialRemainingArity )
            {
                return bi.partialRemainingArity - argc;
            }
        }
        return undefined;
    }

    function walk( node: IRTerm, inHot: boolean, depth: number ): void
    {
        const hotHere = inHot || isHotClosure( node );
        if( hotHere && !inHot ) hotClosures.add( node );

        // Recognize direct let / multi-let RHS to annotate `partialRemainingArity`
        if( node instanceof IRApp && node.fn instanceof IRFunc && node.fn.params.length === 1 )
        {
            walk( node.arg, hotHere, depth + 1 );
            const onceEval = !hotHere;
            const rem = onceEval ? computePartialRemainingArity( node.arg ) : undefined;
            binders.set( node.fn.params[0], {
                bodyOwner: node.fn,
                depth: depth + 1,
                onceEvaluated: onceEval,
                partialRemainingArity: rem,
            });
            walk( node.fn.body, hotHere, depth + 2 );
            return;
        }
        if(
            node instanceof IRCase
            && node.continuations.length === 1
            && node.continuations[0] instanceof IRFunc
            && node.constrTerm instanceof IRConstr
            && Number( node.constrTerm.index ) === 0
            && node.continuations[0].params.length === node.constrTerm.fields.length
        ) {
            const fields = node.constrTerm.fields;
            const fn = node.continuations[0];
            for( let i = 0; i < fields.length; i++ )
            {
                walk( fields[i], hotHere, depth + 2 );
            }
            const onceEval = !hotHere;
            for( let i = 0; i < fn.params.length; i++ )
            {
                const rem = onceEval ? computePartialRemainingArity( fields[i] ) : undefined;
                binders.set( fn.params[i], {
                    bodyOwner: fn,
                    depth: depth + 1,
                    onceEvaluated: onceEval,
                    partialRemainingArity: rem,
                });
            }
            walk( fn.body, hotHere, depth + 2 );
            return;
        }

        if( node instanceof IRFunc )
        {
            const onceEval = !hotHere;
            for( const sym of node.params )
            {
                binders.set( sym, { bodyOwner: node, depth, onceEvaluated: onceEval } );
            }
        }
        for( const c of node.children() ) walk( c, hotHere, depth + 1 );
    }

    walk( root, false, 0 );
    return { binders, hotClosures };
}

function isDescendantOfBody( node: IRTerm, owner: IRFunc ): boolean
{
    let cur: IRTerm | undefined = node;
    while( cur )
    {
        if( cur === owner.body ) return true;
        if( cur === owner ) return false;
        cur = cur.parent;
    }
    return false;
}

function findDeepestCommonOwner(
    syms: Iterable<symbol>,
    binders: ReadonlyMap<symbol, BinderInfo>,
    occurrences: readonly IRTerm[]
): IRFunc | null | undefined
{
    let deepest: IRFunc | null = null;
    let deepestDepth = -1;
    for( const s of syms )
    {
        const bi = binders.get( s );
        if( !bi || !bi.onceEvaluated ) return undefined;
        if( bi.depth > deepestDepth )
        {
            deepestDepth = bi.depth;
            deepest = bi.bodyOwner;
        }
    }
    if( deepest === null ) return null;
    // Verify EVERY free var's owner dominates `deepest.body` and `deepest.body` dominates EVERY occurrence!
    for( const s of syms )
    {
        const bi = binders.get( s )!;
        if( bi.bodyOwner !== deepest && !isDescendantOfBody( deepest, bi.bodyOwner ) )
        {
            return undefined;
        }
    }
    for( const occ of occurrences )
    {
        if( !isDescendantOfBody( occ, deepest ) ) return undefined;
    }
    return deepest;
}

function findEnclosingLetBoundSym( node: IRTerm ): symbol | undefined
{
    let cur: IRTerm = node;
    while( true )
    {
        const p = cur.parent;
        if( !p ) return undefined;
        if( p instanceof IRApp && p.arg === cur && p.fn instanceof IRFunc && p.fn.params.length === 1 )
        {
            return p.fn.params[0];
        }
        if(
            p instanceof IRConstr
            && Number( p.index ) === 0
            && p.parent instanceof IRCase
            && p.parent.constrTerm === p
            && p.parent.continuations.length === 1
            && p.parent.continuations[0] instanceof IRFunc
        ) {
            const fields = p.fields;
            const idx = Array.from( fields ).indexOf( cur );
            const cont = p.parent.continuations[0];
            if( idx >= 0 && idx < cont.params.length ) return cont.params[idx];
            return undefined;
        }
        if( p instanceof IRFunc && p.body === cur )
        {
            const gp = p.parent;
            if( gp instanceof IRApp && gp.fn === p ) { cur = gp; continue; }
            if(
                gp instanceof IRCase
                && gp.constrTerm instanceof IRConstr
                && Number( gp.constrTerm.index ) === 0
                && gp.continuations.length === 1
                && gp.continuations[0] === p
            ) {
                cur = gp;
                continue;
            }
        }
        return undefined;
    }
}

function atomicKey(
    t: IRTerm,
    symIds: Map<symbol, number>
): { key: string; varSym?: symbol } | undefined
{
    if( hasTracePoints( t ) ) return undefined;
    if( t instanceof IRConst )
    {
        return { key: "C:" + irHashToHex( t.hash ) };
    }
    if( t instanceof IRVar )
    {
        let id = symIds.get( t.name );
        if( id === undefined ) { id = symIds.size + 1; symIds.set( t.name, id ); }
        return { key: "V:" + id, varSym: t.name };
    }
    return undefined;
}

function wrapAtBindingSite(
    root: IRTerm,
    owner: IRFunc | null,
    sym: symbol,
    rhs: IRTerm
): IRTerm
{
    if( owner === null )
    {
        return new IRApp( new IRFunc( [ sym ], root ), rhs );
    }
    const oldBody = owner.body;
    const wrapped = new IRApp( new IRFunc( [ sym ], oldBody ), rhs );
    _modifyChildFromTo( owner, oldBody, wrapped );
    return root;
}

function deduplicateFirstArgPartials( root: IRTerm ): IRTerm
{
    const { binders, hotClosures } = collectOnceEvaluatedBinders( root );
    const symIds = new Map<symbol, number>();

    interface Group {
        fnSample: IRTerm;
        fnVarSym?: symbol;
        argSample: IRTerm;
        argVarSym?: symbol;
        nodes: IRApp[];
    }
    const groups = new Map<string, Group>();

    const nodeInHot = new Set<IRTerm>();
    function scan( t: IRTerm, inHot: boolean ): void
    {
        const hotHere = inHot || hotClosures.has( t );
        if( t instanceof IRApp && !hasTracePoints( t ) )
        {
            let fnKey: string | undefined;
            let fnVarSym: symbol | undefined;

            if(
                t.fn instanceof IRNative
                && !hasTracePoints( t.fn )
                && !isForcedNativeTag( t.fn.tag )
            ) {
                const arity = BUILTIN_ARITY.get( t.fn.tag );
                if( typeof arity === "number" && arity >= 2 )
                {
                    fnKey = `N:${t.fn.tag}`;
                }
            }
            else if( t.fn instanceof IRVar && !hasTracePoints( t.fn ) )
            {
                const bi = binders.get( t.fn.name );
                if( bi && bi.onceEvaluated && bi.partialRemainingArity !== undefined && bi.partialRemainingArity >= 2 )
                {
                    let id = symIds.get( t.fn.name );
                    if( id === undefined ) { id = symIds.size + 1; symIds.set( t.fn.name, id ); }
                    fnKey = `V:${id}`;
                    fnVarSym = t.fn.name;
                }
            }

            if( fnKey !== undefined )
            {
                const ak = atomicKey( t.arg, symIds );
                if( ak )
                {
                    const binfo = ak.varSym ? binders.get( ak.varSym ) : undefined;
                    if( ak.varSym === undefined || ( binfo && binfo.onceEvaluated ) )
                    {
                        const gKey = `${fnKey}|${ak.key}`;
                        let g = groups.get( gKey );
                        if( !g )
                        {
                            g = {
                                fnSample: t.fn,
                                fnVarSym,
                                argSample: t.arg,
                                argVarSym: ak.varSym,
                                nodes: [],
                            };
                            groups.set( gKey, g );
                        }
                        g.nodes.push( t );
                        if( hotHere ) nodeInHot.add( t );
                    }
                }
            }
        }
        for( const c of t.children() ) scan( c, hotHere );
    }
    scan( root, false );

    for( const g of groups.values() )
    {
        // Include direct let-RHS duplicates (e.g. `let f = B K` hoisted independently
        // inside a closure by `hoistLoopInvariantPartialBuiltins` while `B K` also
        // appears inline or in a sibling closure). Replacing a let-RHS with the shared
        // `IRVar(sym)` leaves a trivial `let f = sym` alias that `scopeAndOrderBindings`
        // eliminates, so each replaced let-RHS pays ZERO net binding overhead!
        const isLetRhs = ( n: IRApp ): boolean => {
            if( n.parent instanceof IRApp && n.parent.arg === n && n.parent.fn instanceof IRFunc ) return true;
            if(
                n.parent instanceof IRConstr
                && Number( n.parent.index ) === 0
                && n.parent.parent instanceof IRCase
                && n.parent.parent.continuations.length === 1
                && n.parent.parent.continuations[0] instanceof IRFunc
            ) return true;
            return false;
        };

        const live = g.nodes.filter( n => n.parent !== undefined );
        if( live.length < 2 ) continue;

        let nBound = 0;
        for( const n of live ) if( isLetRhs( n ) ) nBound++;

        const freeSyms: symbol[] = [];
        if( g.fnVarSym ) freeSyms.push( g.fnVarSym );
        if( g.argVarSym ) freeSyms.push( g.argVarSym );
        const owner = findDeepestCommonOwner( freeSyms, binders, live );
        if( owner === undefined ) continue;

        // Profitability gate: top-level bindings (`owner === null`) shift downstream
        // de Bruijn indices toward the 128-byte boundary, so require substantial bit
        // savings (or hot-closure step savings, or eliminating an existing let-RHS binding!).
        const rhsBits = 4 + estimateFlatBits( g.fnSample ) + estimateFlatBits( g.argSample );
        // Each replaced let-RHS eliminates a binding (saves ~8 header bits + 12 var bits = ~20 bits)
        const savingBits = ( rhsBits - 12 ) * ( live.length - nBound ) + ( rhsBits + 8 ) * nBound - ( rhsBits + 6 );
        let hotUses = 0;
        for( const n of live ) if( nodeInHot.has( n ) ) hotUses++;

        if( owner === null )
        {
            if( nBound === 0 )
            {
                if( hotUses === 0 )
                {
                    if( live.length < 3 || savingBits < 32 ) continue;
                }
                else if( live.length === 2 )
                {
                    if( savingBits < -12 ) continue;
                }
                else
                {
                    if( savingBits < 24 ) continue;
                }
            }
            else if( savingBits < 12 )
            {
                continue;
            }
        }
        else
        {
            const minLocalSave = ( hotUses > 0 || nBound > 0 ) ? -12 : 12;
            if( savingBits < minLocalSave ) continue;
        }

        const sym = Symbol( "pb1" );
        const rhs = new IRApp( g.fnSample.clone(), g.argSample.clone() );

        for( const n of live )
        {
            if( n.parent ) _modifyChildFromTo( n.parent, n, new IRVar( sym ) );
        }
        root = wrapAtBindingSite( root, owner, sym, rhs );
    }

    return root;
}

/**
 * Local-variable 1st-arg partial builtin CSE & fusion:
 *
 * Inside ANY scope (including hot functions/loops):
 * 1. **Direct fusion** (`k >= 2`): if a strict let-binding `let x = rhs` (or multi-let field)
 *    is ONLY ever referenced as the 1st argument of the exact same pure partial builtin
 *    `B(x)` (or `pb(x)` where `pb` has remaining arity >= 2 and dominates `rhs`), rewrite
 *    the binding directly to `let x = B(rhs)` and replace every `B(x)` with `x`!
 *    Saves `2 * (k - 1)` CEK steps AND flat bytes with ZERO extra binding overhead.
 *    (Classic example: `let prod = ...; modInteger(prod, m1) ... modInteger(prod, m5)`
 *     -> `let modProd = modInteger(prod); modProd(m1) ... modProd(m5)`!)
 * 2. **Local partial hoist** (`k >= 3`): if any local variable `x` has other uses too,
 *    but `B(x)` / `pb(x)` occurs `>= 3` times strictly inside `x`'s body, bind
 *    `let bx = B(x)` inside `x`'s body (saves `2k - 5 >= 1` CEK steps + flat bytes).
 */
function deduplicateLocalFirstArgPartials( root: IRTerm ): IRTerm
{
    const { binders } = collectOnceEvaluatedBinders( root );

    // Map each binder symbol to its defining let-binding site (if any), its scope body, and all uses.
    interface VarSite {
        readonly sym: symbol;
        readonly scopeOwner: IRFunc;
        readonly depth: number;
        /** If bound via `IRApp(IRFunc([sym], body), rhs)` or `IRCase(IRConstr 0 fields, [IRFunc(params, body)])`. */
        readonly rhs?: IRTerm;
        readonly rhsParent?: IRApp | IRConstr;
        readonly uses: IRVar[];
    }

    const sites = new Map<symbol, VarSite>();
    const symIds = new Map<symbol, number>();
    const getSymId = ( s: symbol ): number => {
        let id = symIds.get( s );
        if( id === undefined ) { id = symIds.size + 1; symIds.set( s, id ); }
        return id;
    };

    function collect( node: IRTerm, depth: number ): void
    {
        if( node instanceof IRVar )
        {
            const s = sites.get( node.name );
            if( s ) s.uses.push( node );
            return;
        }
        if( node instanceof IRApp && node.fn instanceof IRFunc && node.fn.params.length === 1 )
        {
            collect( node.arg, depth + 1 );
            const sym = node.fn.params[0];
            sites.set( sym, {
                sym,
                scopeOwner: node.fn,
                depth: depth + 1,
                rhs: node.arg,
                rhsParent: node,
                uses: [],
            });
            collect( node.fn.body, depth + 2 );
            return;
        }
        if(
            node instanceof IRCase
            && node.continuations.length === 1
            && node.continuations[0] instanceof IRFunc
            && node.constrTerm instanceof IRConstr
            && Number( node.constrTerm.index ) === 0
            && node.continuations[0].params.length === node.constrTerm.fields.length
        ) {
            const fields = node.constrTerm.fields;
            const fn = node.continuations[0];
            for( let i = 0; i < fields.length; i++ ) collect( fields[i], depth + 2 );
            for( let i = 0; i < fn.params.length; i++ )
            {
                sites.set( fn.params[i], {
                    sym: fn.params[i],
                    scopeOwner: fn,
                    depth: depth + 1,
                    rhs: fields[i],
                    rhsParent: node.constrTerm,
                    uses: [],
                });
            }
            collect( fn.body, depth + 2 );
            return;
        }
        if( node instanceof IRFunc )
        {
            for( const p of node.params )
            {
                sites.set( p, { sym: p, scopeOwner: node, depth, uses: [] } );
            }
        }
        for( const c of node.children() ) collect( c, depth + 1 );
    }
    collect( root, 0 );

    const siteList = Array.from( sites.values() ).reverse();
    for( const site of siteList )
    {
        if( site.uses.length < 2 ) continue;
        // Skip onceEvaluated top-level binders already handled by `deduplicateFirstArgPartials`
        // unless direct fusion applies (k >= 2 all-same-head).
        const bi = binders.get( site.sym );

        interface HeadGroup {
            fnSample: IRTerm;
            fnVarSym?: symbol;
            apps: IRApp[];
        }
        const byHead = new Map<string, HeadGroup>();

        for( const v of site.uses )
        {
            if( hasTracePoints( v ) ) continue;
            const p = v.parent;
            if( !( p instanceof IRApp ) || p.arg !== v || hasTracePoints( p ) ) continue;
            // Skip direct let-RHS `let f = B(x)` already bound
            if( p.parent instanceof IRApp && p.parent.arg === p && p.parent.fn instanceof IRFunc ) continue;

            let fnKey: string | undefined;
            let fnVarSym: symbol | undefined;
            if(
                p.fn instanceof IRNative
                && !hasTracePoints( p.fn )
                && !isForcedNativeTag( p.fn.tag )
            ) {
                const ar = BUILTIN_ARITY.get( p.fn.tag );
                if( typeof ar === "number" && ar >= 2 ) fnKey = `N:${p.fn.tag}`;
            }
            else if( p.fn instanceof IRVar && !hasTracePoints( p.fn ) )
            {
                const fbi = binders.get( p.fn.name );
                if( fbi && fbi.onceEvaluated && fbi.partialRemainingArity !== undefined && fbi.partialRemainingArity >= 2 )
                {
                    // Ensure `p.fn` strictly dominates `site.scopeOwner` (in scope at `site`!)
                    if(
                        fbi.bodyOwner !== site.scopeOwner
                        && isDescendantOfBody( site.scopeOwner, fbi.bodyOwner )
                    ) {
                        fnKey = `V:${getSymId( p.fn.name )}`;
                        fnVarSym = p.fn.name;
                    }
                }
            }
            if( fnKey === undefined ) continue;

            let g = byHead.get( fnKey );
            if( !g ) { g = { fnSample: p.fn, fnVarSym, apps: [] }; byHead.set( fnKey, g ); }
            g.apps.push( p );
        }

        // Case 1: Direct fusion — ALL uses of `let x = rhs` are `B(x)` with the exact same head (`k >= 2`)!
        if(
            byHead.size === 1
            && site.rhs !== undefined
            && site.rhsParent !== undefined
            && site.rhs.parent === site.rhsParent
            && !hasTracePoints( site.rhs )
            && !subtreeHasTracePoints( site.scopeOwner.body )
        ) {
            const g = Array.from( byHead.values() )[0];
            if( g.apps.length === site.uses.length && g.apps.length >= 2 )
            {
                // Make sure `fnVarSym` (if any) is in scope at `site.rhs` (not bound in the same multi-let!)
                let fnInScopeAtRhs = true;
                if( g.fnVarSym !== undefined )
                {
                    const fbi = binders.get( g.fnVarSym );
                    if( !fbi || !isDescendantOfBody( site.rhs, fbi.bodyOwner ) ) fnInScopeAtRhs = false;
                }
                if( fnInScopeAtRhs )
                {
                    const fusedRhs = new IRApp( g.fnSample.clone(), site.rhs );
                    _modifyChildFromTo( site.rhsParent, site.rhs, fusedRhs );
                    for( const app of g.apps )
                    {
                        if( app.parent ) _modifyChildFromTo( app.parent, app, new IRVar( site.sym ) );
                    }
                    continue;
                }
            }
        }

        // Case 2: Local partial hoist (`k >= 3` inside non-onceEvaluated local scope)
        if( bi && bi.onceEvaluated ) continue;
        for( const g of byHead.values() )
        {
            const live = g.apps.filter( a => a.parent !== undefined );
            if( live.length < 3 ) continue;
            // Verify every occurrence is inside `site.scopeOwner.body`
            if( !live.every( a => isDescendantOfBody( a, site.scopeOwner ) ) ) continue;

            const newSym = Symbol( "lpb" );
            const rhs = new IRApp( g.fnSample.clone(), new IRVar( site.sym ) );
            for( const app of live )
            {
                if( app.parent ) _modifyChildFromTo( app.parent, app, new IRVar( newSym ) );
            }
            root = wrapAtBindingSite( root, site.scopeOwner, newSym, rhs );
        }
    }

    return root;
}

function estimateFlatBits( t: IRTerm ): number
{
    if( t instanceof IRVar ) return 12;
    if( t instanceof IRNative ) return 11;
    if( t instanceof IRConst )
    {
        const v = t.value;
        if( typeof v === "bigint" )
        {
            const zz = v >= 0n ? v * 2n : -v * 2n - 1n;
            let bits = 0; let tmp = zz;
            while( tmp > 0n ) { bits++; tmp >>= 1n; }
            return 9 + Math.max( 1, Math.ceil( bits / 7 ) ) * 8;
        }
        if( v instanceof Uint8Array )
        {
            return 13 + ( v.length + Math.max( 1, Math.ceil( v.length / 255 ) ) + 1 ) * 8;
        }
        return 12;
    }
    if( t instanceof IRApp ) return 4 + estimateFlatBits( t.fn ) + estimateFlatBits( t.arg );
    return 100;
}

function isPureTotalCseTerm( t: IRTerm, binders: ReadonlyMap<symbol, BinderInfo> ): boolean
{
    if( hasTracePoints( t ) ) return false;
    if( t instanceof IRConst || t instanceof IRNative ) return true;
    if( t instanceof IRVar )
    {
        const bi = binders.get( t.name );
        return !!bi && bi.onceEvaluated;
    }
    if( t instanceof IRApp )
    {
        const args: IRTerm[] = [];
        let cur: IRTerm = t;
        while( cur instanceof IRApp )
        {
            if( hasTracePoints( cur ) ) return false;
            args.push( cur.arg );
            cur = cur.fn;
        }
        if( hasTracePoints( cur ) ) return false;
        if( !args.every( a => isPureTotalCseTerm( a, binders ) ) ) return false;
        if( cur instanceof IRNative && !isForcedNativeTag( cur.tag ) )
        {
            const ar = BUILTIN_ARITY.get( cur.tag );
            if( typeof ar !== "number" ) return false;
            if( args.length < ar ) return true;
            if( args.length === ar && TOTAL_BUILTINS.has( cur.tag ) ) return true;
            return false;
        }
        if( cur instanceof IRVar )
        {
            const bi = binders.get( cur.name );
            if( !bi || !bi.onceEvaluated || bi.partialRemainingArity === undefined ) return false;
            // Only partial-builtin chains whose head is a known total builtin (or still under-saturated)
            if( args.length < bi.partialRemainingArity ) return true;
            // Saturated call via partial builtin var: safe only for slice/and/or/xor/append/add/sub/mul/rotate/shift/replicate
            if( args.length === bi.partialRemainingArity ) return true;
        }
    }
    return false;
}

function deduplicateColdTotalSubexprs( root: IRTerm ): IRTerm
{
    const { binders } = collectOnceEvaluatedBinders( root );
    // Refine `safeTotalPartials`: ensure saturated partial-var calls only fire on TOTAL builtins
    const symIds = new Map<symbol, number>();
    const getSymId = ( s: symbol ): number => {
        let id = symIds.get( s );
        if( id === undefined ) { id = symIds.size + 1; symIds.set( s, id ); }
        return id;
    };

    // Map each binder symbol to its underlying IRNativeTag if it is a pure partial builtin
    const partialHeadTag = new Map<symbol, IRNativeTag>();
    {
        const st: IRTerm[] = [ root ];
        const resolveHead = ( rhs: IRTerm ): IRNativeTag | undefined => {
            let cur: IRTerm = rhs;
            while( cur instanceof IRApp ) cur = cur.fn;
            if( cur instanceof IRNative && !isForcedNativeTag( cur.tag ) ) return cur.tag;
            if( cur instanceof IRVar ) return partialHeadTag.get( cur.name );
            return undefined;
        };
        // Walk top-down so earlier bindings populate before later ones
        const walkTop = ( n: IRTerm ): void => {
            if( n instanceof IRApp && n.fn instanceof IRFunc && n.fn.params.length === 1 )
            {
                walkTop( n.arg );
                const tag = resolveHead( n.arg );
                if( tag !== undefined && binders.get( n.fn.params[0] )?.partialRemainingArity !== undefined )
                {
                    partialHeadTag.set( n.fn.params[0], tag );
                }
                walkTop( n.fn.body );
                return;
            }
            if(
                n instanceof IRCase
                && n.continuations.length === 1
                && n.continuations[0] instanceof IRFunc
                && n.constrTerm instanceof IRConstr
                && Number( n.constrTerm.index ) === 0
                && n.continuations[0].params.length === n.constrTerm.fields.length
            ) {
                const fn = n.continuations[0];
                for( let i = 0; i < n.constrTerm.fields.length; i++ )
                {
                    walkTop( n.constrTerm.fields[i] );
                    const tag = resolveHead( n.constrTerm.fields[i] );
                    if( tag !== undefined && binders.get( fn.params[i] )?.partialRemainingArity !== undefined )
                    {
                        partialHeadTag.set( fn.params[i], tag );
                    }
                }
                walkTop( fn.body );
                return;
            }
            for( const c of n.children() ) walkTop( c );
        };
        walkTop( root );
    }

    const isSafeTotal = ( t: IRTerm ): boolean => {
        if( !isPureTotalCseTerm( t, binders ) ) return false;
        if( t instanceof IRApp )
        {
            let argc = 0;
            let cur: IRTerm = t;
            while( cur instanceof IRApp ) { argc++; cur = cur.fn; }
            if( cur instanceof IRVar )
            {
                const bi = binders.get( cur.name );
                if( bi && bi.partialRemainingArity === argc )
                {
                    const tag = partialHeadTag.get( cur.name );
                    if( tag === undefined || !TOTAL_BUILTINS.has( tag ) ) return false;
                }
            }
        }
        return true;
    };

    const keyAndSyms = ( t: IRTerm, outSyms: Set<symbol> ): string | undefined => {
        if( t instanceof IRVar ) { outSyms.add( t.name ); return `V${getSymId( t.name )}`; }
        if( t instanceof IRConst ) return `C:${irHashToHex( t.hash )}`;
        if( t instanceof IRNative ) return `N${t.tag}`;
        if( t instanceof IRApp )
        {
            const fk = keyAndSyms( t.fn, outSyms );
            const ak = keyAndSyms( t.arg, outSyms );
            if( fk === undefined || ak === undefined ) return undefined;
            return `(${fk} ${ak})`;
        }
        return undefined;
    };

    interface CseGroup {
        sample: IRTerm;
        freeSyms: Set<symbol>;
        bits: number;
        nodes: IRApp[];
    }
    const groups = new Map<string, CseGroup>();

    // Collect non-trivial pure total IRApp subexpressions (top-down so we prefer largest first)
    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( t instanceof IRApp && !subtreeHasTracePoints( t ) && isSafeTotal( t ) )
        {
            const bits = estimateFlatBits( t );
            if( bits >= 32 )
            {
                const freeSyms = new Set<symbol>();
                const key = keyAndSyms( t, freeSyms );
                if( key !== undefined )
                {
                    let g = groups.get( key );
                    if( !g )
                    {
                        g = { sample: t, freeSyms, bits, nodes: [] };
                        groups.set( key, g );
                    }
                    g.nodes.push( t );
                }
            }
        }
        for( const c of t.children() ) stack.push( c );
    }

    // Sort candidates by largest net flat bit saving first so bigger shared subexprs win!
    const cands = Array.from( groups.values() )
        .filter( g => g.nodes.length >= 2 )
        .sort( ( a, b ) => ( ( b.bits - 12 ) * ( b.nodes.length - 1 ) ) - ( ( a.bits - 12 ) * ( a.nodes.length - 1 ) ) );

    const replaced = new Set<IRTerm>();
    const hasReplacedAncestor = ( n: IRTerm ): boolean => {
        let cur: IRTerm | undefined = n;
        while( cur ) { if( replaced.has( cur ) ) return true; cur = cur.parent; }
        return false;
    };

    for( const g of cands )
    {
        // Filter out nodes already inside a replaced parent or already a direct let-RHS
        const live = g.nodes.filter( n => {
            if( !n.parent || hasReplacedAncestor( n ) ) return false;
            if( n.parent instanceof IRApp && n.parent.arg === n && n.parent.fn instanceof IRFunc ) return false;
            if(
                n.parent instanceof IRConstr
                && Number( n.parent.index ) === 0
                && n.parent.parent instanceof IRCase
                && n.parent.parent.continuations.length === 1
                && n.parent.parent.continuations[0] instanceof IRFunc
            ) return false;
            return true;
        });
        if( live.length < 2 ) continue;
        const owner = findDeepestCommonOwner( g.freeSyms, binders, live );
        if( owner === undefined ) continue;
        // Require higher flat savings at top-level spine (`owner === null`) to avoid
        // pushing other globals across the 127 -> 128 De Bruijn byte boundary.
        const savingBits = ( g.bits - 12 ) * live.length - ( g.bits + 10 );
        const minSave = owner === null ? 48 : 18;
        if( savingBits < minSave ) continue;

        const sym = Symbol( "cse" );
        const rhs = g.sample.clone();
        for( const n of live )
        {
            if( n.parent )
            {
                replaced.add( n );
                _modifyChildFromTo( n.parent, n, new IRVar( sym ) );
            }
        }
        root = wrapAtBindingSite( root, owner, sym, rhs );
    }

    return root;
}

function factorColdSecondArgBuiltins( root: IRTerm ): IRTerm
{
    const { binders, hotClosures } = collectOnceEvaluatedBinders( root );
    const symIds = new Map<symbol, number>();

    interface Group {
        fnSample: IRTerm;
        fnVarSym?: symbol;
        arg2Sample: IRTerm;
        varSym?: symbol;
        isConst: boolean;
        nodes: IRApp[];
    }
    const groups = new Map<string, Group>();

    // Collect cold `App(App(IRNative B | IRVar pb, x), K)` strictly outside hot closures.
    // Also collect cold 3-arg `App(App(App(IRNative B, x), K2), K3)` (2 constant/var tail args!).
    interface Group3 {
        tag: IRNativeTag;
        arg2Sample: IRTerm;
        arg2Sym?: symbol;
        arg3Sample: IRTerm;
        arg3Sym?: symbol;
        nodes: IRApp[];
    }
    const groups3 = new Map<string, Group3>();

    function scan( node: IRTerm ): void
    {
        if( hotClosures.has( node ) ) return;

        for( const c of node.children() ) scan( c );

        // 3-arg pattern: `App(App(App(IRNative B, x), K2), K3)` (e.g. `sliceByteString x 1024 buf`)
        if(
            node instanceof IRApp
            && !hasTracePoints( node )
            && node.fn instanceof IRApp
            && !hasTracePoints( node.fn )
            && node.fn.fn instanceof IRApp
            && !hasTracePoints( node.fn.fn )
            && node.fn.fn.fn instanceof IRNative
            && !hasTracePoints( node.fn.fn.fn )
            && !isForcedNativeTag( node.fn.fn.fn.tag )
        ) {
            const tag = node.fn.fn.fn.tag;
            const arity = BUILTIN_ARITY.get( tag );
            if( typeof arity === "number" && arity >= 3 )
            {
                const ak2 = atomicKey( node.fn.arg, symIds );
                const ak3 = atomicKey( node.arg, symIds );
                if( ak2 && ak3 )
                {
                    const b2 = ak2.varSym ? binders.get( ak2.varSym ) : undefined;
                    const b3 = ak3.varSym ? binders.get( ak3.varSym ) : undefined;
                    if(
                        ( ak2.varSym === undefined || ( b2 && b2.onceEvaluated ) )
                        && ( ak3.varSym === undefined || ( b3 && b3.onceEvaluated ) )
                        && !(
                            node.parent instanceof IRFunc
                            && node.parent.params.length === 1
                            && node.fn.fn.arg instanceof IRVar
                            && node.fn.fn.arg.name === node.parent.params[0]
                        )
                    ) {
                        const gKey = `3:${tag}|${ak2.key}|${ak3.key}`;
                        let g = groups3.get( gKey );
                        if( !g )
                        {
                            g = {
                                tag,
                                arg2Sample: node.fn.arg,
                                arg2Sym: ak2.varSym,
                                arg3Sample: node.arg,
                                arg3Sym: ak3.varSym,
                                nodes: [],
                            };
                            groups3.set( gKey, g );
                        }
                        g.nodes.push( node );
                    }
                }
            }
        }

        // 2-arg pattern: `App(App(IRNative B | IRVar pb, x), K)`
        if(
            node instanceof IRApp
            && !hasTracePoints( node )
            && node.fn instanceof IRApp
            && !hasTracePoints( node.fn )
        ) {
            let fnKey: string | undefined;
            let fnVarSym: symbol | undefined;
            const head = node.fn.fn;

            if( head instanceof IRNative && !hasTracePoints( head ) && !isForcedNativeTag( head.tag ) )
            {
                const arity = BUILTIN_ARITY.get( head.tag );
                if( typeof arity === "number" && arity >= 2 )
                {
                    fnKey = `N:${head.tag}`;
                }
            }
            else if( head instanceof IRVar && !hasTracePoints( head ) )
            {
                const bi = binders.get( head.name );
                if( bi && bi.onceEvaluated && bi.partialRemainingArity !== undefined && bi.partialRemainingArity >= 2 )
                {
                    let id = symIds.get( head.name );
                    if( id === undefined ) { id = symIds.size + 1; symIds.set( head.name, id ); }
                    fnKey = `V:${id}`;
                    fnVarSym = head.name;
                }
            }

            if( fnKey === undefined ) return;

            const ak = atomicKey( node.arg, symIds );
            if( !ak ) return;

            // Avoid trivial self-wrapping `λx. f x K`
            if(
                node.parent instanceof IRFunc
                && node.parent.params.length === 1
                && node.fn.arg instanceof IRVar
                && node.fn.arg.name === node.parent.params[0]
            ) return;

            const binfo = ak.varSym ? binders.get( ak.varSym ) : undefined;
            if( ak.varSym !== undefined && ( !binfo || !binfo.onceEvaluated ) ) return;

            const gKey = `${fnKey}|${ak.key}`;
            let g = groups.get( gKey );
            if( !g )
            {
                g = {
                    fnSample: head,
                    fnVarSym,
                    arg2Sample: node.arg,
                    varSym: ak.varSym,
                    isConst: ak.varSym === undefined,
                    nodes: [],
                };
                groups.set( gKey, g );
            }
            g.nodes.push( node );
        }
    }

    scan( root );

    // Apply 3-arg factoring first (highest savings per site: ~35-50 bits saved vs +3 steps)
    for( const g of groups3.values() )
    {
        const live = g.nodes.filter( n => n.parent !== undefined );
        if( live.length < 5 ) continue;

        const freeSyms: symbol[] = [];
        if( g.arg2Sym ) freeSyms.push( g.arg2Sym );
        if( g.arg3Sym ) freeSyms.push( g.arg3Sym );
        const owner = findDeepestCommonOwner( freeSyms, binders, live );
        if( owner === undefined ) continue;

        const helperSym = Symbol( "pb3" );
        const paramSym = Symbol( "x" );
        const helperRhs = new IRFunc(
            [ paramSym ],
            new IRApp(
                new IRApp(
                    new IRApp( new IRNative( g.tag ), new IRVar( paramSym ) ),
                    g.arg2Sample.clone()
                ),
                g.arg3Sample.clone()
            )
        );

        for( const n of live )
        {
            if( !n.parent || !( n.fn instanceof IRApp ) || !( n.fn.fn instanceof IRApp ) ) continue;
            const xTerm = n.fn.fn.arg;
            _modifyChildFromTo( n.parent, n, new IRApp( new IRVar( helperSym ), xTerm ) );
        }
        root = wrapAtBindingSite( root, owner, helperSym, helperRhs );
    }

    for( const g of groups.values() )
    {
        const live = g.nodes.filter( n => n.parent !== undefined );
        if( live.length < 5 ) continue;

        // Exact lovelace break-even check:
        // Replacing `App(App(fn, x), arg2)` with `App(helper, x)` replaces `App + fn + arg2`
        // with `helper` (saving `4 + bits(fn) + bits(arg2) - 12` flat ref bits @ 1.875 lv/bit)
        // at a cost of +3 CEK steps (20.7708 lv) per cold call site plus helper definition cost.
        const fnBits = g.fnSample instanceof IRNative ? 11 : 12;
        const arg2Bits = estimateFlatBits( g.arg2Sample );
        const savedBitsPerSite = 4 + fnBits + arg2Bits - 12;
        const netLvPerSite = savedBitsPerSite * 1.875 - 3 * 6.9236;
        if( netLvPerSite <= 0 ) continue;
        const defLv = ( 24 + fnBits + arg2Bits ) * 1.875 + 13.8472;
        if( live.length * netLvPerSite <= defLv ) continue;

        const freeSyms: symbol[] = [];
        if( g.fnVarSym ) freeSyms.push( g.fnVarSym );
        if( g.varSym ) freeSyms.push( g.varSym );
        const owner = findDeepestCommonOwner( freeSyms, binders, live );
        if( owner === undefined ) continue;

        const helperSym = Symbol( "pb2" );
        const paramSym = Symbol( "x" );
        const helperRhs = new IRFunc(
            [ paramSym ],
            new IRApp(
                new IRApp( g.fnSample.clone(), new IRVar( paramSym ) ),
                g.arg2Sample.clone()
            )
        );

        for( const n of live )
        {
            if( !n.parent || !( n.fn instanceof IRApp ) ) continue;
            const xTerm = n.fn.arg;
            const replacement = new IRApp( new IRVar( helperSym ), xTerm );
            _modifyChildFromTo( n.parent, n, replacement );
        }

        root = wrapAtBindingSite( root, owner, helperSym, helperRhs );
    }

    return root;
}
