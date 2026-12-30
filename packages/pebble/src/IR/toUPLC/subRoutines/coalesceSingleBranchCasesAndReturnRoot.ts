import { IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConst } from "../../IRNodes/IRConst";
import { IRConstr } from "../../IRNodes/IRConstr";
import { IRDelayed } from "../../IRNodes/IRDelayed";
import { IRError } from "../../IRNodes/IRError";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRNative } from "../../IRNodes/IRNative";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRVar } from "../../IRNodes/IRVar";
import { IRTerm } from "../../IRTerm";
import { _modifyChildFromTo } from "../_internal/_modifyChildFromTo";
import { hasTracePoints, subtreeHasTracePoints } from "../_internal/builtinInfo";
import { substituteInTracePoints } from "../../sourceMap/irTraces";
import { sanifyTree } from "./sanifyTree";

/**
 * Coalesces repeated single-branch `case` unpackings on the same `IRVar` and
 * drops dead single-branch `case` unpackings on known `Constr 0` scrutinees.
 *
 * 1. **Dead single-branch `case` elimination**:
 *    When `case scrut of [\f0..fk-1 -> body]` never references any of `f0..fk-1`
 *    in `body` AND `scrut` is provably a `Constr 0` value with no observable
 *    effects (an already-evaluated `IRVar` bound to `IRConstr(0, ...)`, to a
 *    call of a function that always returns `IRConstr(0, ...)`, or already
 *    matched by an enclosing 1-branch `IRCase`), replace the `case` with `body`.
 *
 * 2. **Single-branch `case` coalescing (field-access deduplication)**:
 *    When the same `IRVar(x)` is matched by `>= 2` single-branch
 *    `case x of [\f0..fk-1 -> ...]` expressions (all with arity `k`) inside the
 *    same scope and at least one occurrence is strictly evaluated at their
 *    immediate dominator `dom` (so hoisting `case x` to `dom` is 100% sound in
 *    CBV even if `x` were not `Constr 0`), wrap `dom` in a single
 *    `case x of [\u0..uk-1 -> dom']` and substitute every redundant `case x`
 *    inside `dom'` directly with its unpacked body (`u_i` for field projections).
 */
export function coalesceSingleBranchCasesAndReturnRoot( root: IRTerm ): IRTerm
{
    let didChange = true;
    for( let iter = 0; didChange && iter < 256; iter++ )
    {
        didChange = false;
        sanifyTree( root );
        const r1 = eliminateDeadSingleBranchCases( root );
        root = r1.root;
        if( r1.changed ) didChange = true;

        sanifyTree( root );
        const r2 = coalesceRepeatedVarCases( root );
        root = r2.root;
        if( r2.changed ) didChange = true;
    }
    sanifyTree( root );
    return root;
}

// ---------------------------------------------------------------------------
// 1. Dead single-branch `case` elimination
// ---------------------------------------------------------------------------

function alwaysReturnsConstr0( term: IRTerm, knownConstr0Vars: ReadonlySet<symbol>, knownConstr0Fns: ReadonlyMap<symbol, number> ): boolean
{
    let cur: IRTerm = term;
    while( true )
    {
        if( cur instanceof IRConstr && Number( cur.index ) === 0 ) return true;
        if( cur instanceof IRVar ) return knownConstr0Vars.has( cur.name );
        if( cur instanceof IRApp && cur.fn instanceof IRFunc && cur.fn.params.length === 1 )
        {
            cur = cur.fn.body;
            continue;
        }
        if( cur instanceof IRCase )
        {
            if( cur.continuations.length === 0 ) return false;
            for( let i = 0; i < cur.continuations.length; i++ )
            {
                const c = cur.continuations[i];
                if( !alwaysReturnsConstr0( c instanceof IRFunc ? c.body : c, knownConstr0Vars, knownConstr0Fns ) )
                    return false;
            }
            return true;
        }
        if( cur instanceof IRApp )
        {
            let head: IRTerm = cur;
            let nArgs = 0;
            while( head instanceof IRApp )
            {
                head = head.fn;
                nArgs++;
            }
            if( head instanceof IRVar )
            {
                const arity = knownConstr0Fns.get( head.name );
                if( arity !== undefined && nArgs === arity ) return true;
            }
        }
        return false;
    }
}

function collectKnownConstr0Info( root: IRTerm ): {
    knownConstr0Vars: Set<symbol>;
    knownConstr0Fns: Map<symbol, number>;
}
{
    const knownConstr0Vars = new Set<symbol>();
    const knownConstr0Fns = new Map<symbol, number>();

    const varBindings: Array<{ sym: symbol; rhs: IRTerm }> = [];
    const fnBindings: Array<{ sym: symbol; arity: number; body: IRTerm }> = [];

    const recordBinding = ( sym: symbol, rhs: IRTerm ) => {
        varBindings.push({ sym, rhs });
        // Peel any pure let-preamble around a curried function value
        let cur: IRTerm = rhs;
        while( true )
        {
            if( cur instanceof IRApp && cur.fn instanceof IRFunc && cur.fn.params.length === 1 )
            {
                cur = cur.fn.body;
                continue;
            }
            if(
                cur instanceof IRCase
                && cur.constrTerm instanceof IRConstr
                && Number( cur.constrTerm.index ) === 0
                && cur.continuations.length === 1
                && cur.continuations[0] instanceof IRFunc
            ) {
                cur = cur.continuations[0].body;
                continue;
            }
            break;
        }
        if( cur instanceof IRFunc )
        {
            let inner: IRTerm = cur;
            let arity = 0;
            while( inner instanceof IRFunc )
            {
                arity += inner.params.length;
                inner = inner.body;
            }
            fnBindings.push({ sym, arity, body: inner });
        }
    };

    const st: IRTerm[] = [ root ];
    while( st.length > 0 )
    {
        const t = st.pop()!;
        if( t instanceof IRApp && t.fn instanceof IRFunc && t.fn.params.length === 1 )
        {
            recordBinding( t.fn.params[0], t.arg );
        }
        else if(
            t instanceof IRCase
            && t.constrTerm instanceof IRConstr
            && Number( t.constrTerm.index ) === 0
            && t.continuations.length === 1
            && t.continuations[0] instanceof IRFunc
        ) {
            const fields = t.constrTerm.fields;
            const params = t.continuations[0].params;
            const n = Math.min( fields.length, params.length );
            for( let i = 0; i < n; i++ ) recordBinding( params[i], fields[i] );
        }
        for( const c of t.children() ) st.push( c );
    }

    let progress = true;
    while( progress )
    {
        progress = false;
        for( const { sym, arity, body } of fnBindings )
        {
            if( knownConstr0Fns.has( sym ) ) continue;
            if( alwaysReturnsConstr0( body, knownConstr0Vars, knownConstr0Fns ) )
            {
                knownConstr0Fns.set( sym, arity );
                progress = true;
            }
        }
        for( const { sym, rhs } of varBindings )
        {
            if( knownConstr0Vars.has( sym ) ) continue;
            if( alwaysReturnsConstr0( rhs, knownConstr0Vars, knownConstr0Fns ) )
            {
                knownConstr0Vars.add( sym );
                progress = true;
            }
        }
    }

    return { knownConstr0Vars, knownConstr0Fns };
}

function referencesAnySym( root: IRTerm, syms: ReadonlySet<symbol> ): boolean
{
    const st: IRTerm[] = [ root ];
    while( st.length > 0 )
    {
        const t = st.pop()!;
        if( t instanceof IRVar && syms.has( t.name ) ) return true;
        for( const c of t.children() ) st.push( c );
    }
    return false;
}

function isPureSimpleTerm( term: IRTerm ): boolean
{
    if( term instanceof IRVar || term instanceof IRConst || term instanceof IRNative || term instanceof IRFunc || term instanceof IRDelayed )
    {
        return !hasTracePoints( term );
    }
    if( term instanceof IRConstr )
    {
        if( hasTracePoints( term ) ) return false;
        for( let i = 0; i < term.fields.length; i++ )
        {
            if( !isPureSimpleTerm( term.fields[i] ) ) return false;
        }
        return true;
    }
    return false;
}

function eliminateDeadSingleBranchCases( root: IRTerm ): { root: IRTerm; changed: boolean }
{
    const { knownConstr0Vars, knownConstr0Fns } = collectKnownConstr0Info( root );
    let changed = false;

    function walk( node: IRTerm, matchedVars: ReadonlyMap<symbol, number> ): IRTerm
    {
        if(
            node instanceof IRCase
            && node.continuations.length === 1
            && node.continuations[0] instanceof IRFunc
            && !hasTracePoints( node )
        ) {
            const cont = node.continuations[0];
            const scrut = node.constrTerm;
            const paramSet = new Set<symbol>( cont.params );

            const scrutIsKnownConstr0 =
                ( scrut instanceof IRVar && (
                    knownConstr0Vars.has( scrut.name )
                    || matchedVars.get( scrut.name ) === cont.params.length
                ) )
                || (
                    scrut instanceof IRConstr
                    && Number( scrut.index ) === 0
                    && scrut.fields.length === cont.params.length
                    && isPureSimpleTerm( scrut )
                );

            if( scrutIsKnownConstr0 && !referencesAnySym( cont.body, paramSet ) )
            {
                const body = walk( cont.body, matchedVars );
                changed = true;
                return body;
            }

            // Recurse into scrutinee and continuation; inside continuation, if scrut is IRVar, it's now matched!
            const newScrut = walk( scrut, matchedVars );
            if( newScrut !== scrut ) _modifyChildFromTo( node, scrut, newScrut );

            let nextMatched = matchedVars;
            if( newScrut instanceof IRVar )
            {
                const s = new Map<symbol, number>( matchedVars );
                s.set( newScrut.name, cont.params.length );
                nextMatched = s;
            }
            const newBody = walk( cont.body, nextMatched );
            if( newBody !== cont.body ) _modifyChildFromTo( cont, cont.body, newBody );
            return node;
        }

        const children = node.children();
        for( let i = 0; i < children.length; i++ )
        {
            const c = children[i];
            const nc = walk( c, matchedVars );
            if( nc !== c ) _modifyChildFromTo( node as any, c, nc );
        }
        return node;
    }

    const out = walk( root, new Map<symbol, number>() );
    if( out !== root ) out.parent = undefined;
    return { root: out, changed };
}

// ---------------------------------------------------------------------------
// 2. Coalesce repeated single-branch `case x of [\f0..fk-1 -> ...]` on same IRVar
// ---------------------------------------------------------------------------

interface CaseOcc {
    readonly node: IRCase;
    readonly cont: IRFunc;
    readonly arity: number;
}

function coalesceRepeatedVarCases( root: IRTerm ): { root: IRTerm; changed: boolean }
{
    let changed = false;

    // Collect every single-branch `IRCase(IRVar(x), [IRFunc(params, body)])` grouped by `x`
    // and check each binding scope independently (bottom-up over IRFunc / IRCase continuations).
    // Even simpler and more general: collect ALL occurrences of `IRCase(IRVar(x), [IRFunc])`
    // across the tree, group by `(x, arity)`, and for any group of size >= 2, find the
    // immediate dominator `dom` (lowest common ancestor in the AST that is an expression node
    // in scope of `x` where at least one occurrence is strictly evaluated relative to `dom`!).

    // First map every bound symbol to the exact subtree where it is in scope (its owner IRFunc.body or IRRecursive.body)
    const symScopeRoot = new Map<symbol, IRTerm>();
    {
        const st: IRTerm[] = [ root ];
        while( st.length > 0 )
        {
            const t = st.pop()!;
            if( t instanceof IRFunc )
            {
                for( const p of t.params ) symScopeRoot.set( p, t.body );
            }
            else if( t instanceof IRRecursive )
            {
                symScopeRoot.set( t.name, t.body );
            }
            for( const c of t.children() ) st.push( c );
        }
    }

    // Group candidate cases by `x`
    const byVar = new Map<symbol, CaseOcc[]>();
    {
        const st: IRTerm[] = [ root ];
        while( st.length > 0 )
        {
            const t = st.pop()!;
            if(
                t instanceof IRCase
                && t.constrTerm instanceof IRVar
                && t.continuations.length === 1
                && t.continuations[0] instanceof IRFunc
                && t.continuations[0].params.length >= 1
                && !hasTracePoints( t )
            ) {
                const sym = t.constrTerm.name;
                let arr = byVar.get( sym );
                if( !arr ) { arr = []; byVar.set( sym, arr ); }
                arr.push({ node: t, cont: t.continuations[0], arity: t.continuations[0].params.length });
            }
            for( const c of t.children() ) st.push( c );
        }
    }

    for( const [ sym, occs ] of byVar )
    {
        if( occs.length < 2 ) continue;
        const scopeRoot = symScopeRoot.get( sym );
        if( !scopeRoot ) continue;

        // Partition by arity (all occurrences of a single-ctor struct have identical arity)
        const byArity = new Map<number, CaseOcc[]>();
        for( const o of occs )
        {
            let arr = byArity.get( o.arity );
            if( !arr ) { arr = []; byArity.set( o.arity, arr ); }
            arr.push( o );
        }

        for( const [ arity, group ] of byArity )
        {
            if( group.length < 2 ) continue;

            // Keep only occurrences that are still attached to the tree and still scrutinize `sym`
            const validGroup = group.filter( g =>
                isAttachedToRoot( g.node, root )
                && g.node.constrTerm instanceof IRVar
                && g.node.constrTerm.name === sym
            );
            if( validGroup.length < 2 ) continue;

            // Partition occurrences by their enclosing closure (IRFunc that isn't a direct let/case-cont, or IRRecursive, or IRDelayed)
            // so we NEVER hoist a case OUT of a closure or across a branch where `x` might not be unpacked,
            // UNLESS we place it inside the tightest enclosing closure/branch where it IS strictly evaluated!
            const clusters = clusterByStrictEnclosingRegion( validGroup, scopeRoot );

            for( const cluster of clusters )
            {
                if( cluster.length < 2 ) continue;

                // Compute lowest common ancestor of `cluster` inside the region
                const lca = findLowestCommonExprAncestor( cluster.map( c => c.node ), scopeRoot );
                if( !lca ) continue;

                // Verify that `lca` is strictly inside `scopeRoot` (or equal to `scopeRoot`)
                if( !isDescendantOrEqual( lca, scopeRoot ) ) continue;

                // Ensure `target` is an expression position, never an `IRFunc` node itself
                // (all occurrences under an `IRFunc` are necessarily inside `fn.body`, and wrapping
                // `fn.body` preserves CBV evaluation order with any enclosing `IRApp.arg`!).
                let target = lca;
                while( target instanceof IRFunc )
                {
                    target = target.body;
                }
                if( !isDescendantOrEqual( target, scopeRoot ) ) continue;
                if( !cluster.every( c => isDescendantOrEqual( c.node, target ) ) ) continue;

                // If `target` IS one of the occurrences `c0`, all other occurrences are inside
                // `c0.cont.body` — simply reuse `c0`'s existing `cont.params`!
                const existingOuter = cluster.find( c => c.node === target );
                if( existingOuter )
                {
                    const outerParams = existingOuter.cont.params;
                    const sortedInner = cluster
                        .filter( c => c !== existingOuter )
                        .sort( ( a, b ) => nodeDepth( b.node ) - nodeDepth( a.node ) );
                    let didSub = false;
                    for( const occ of sortedInner )
                    {
                        if( !isDescendantOrEqual( occ.node, existingOuter.cont.body ) ) continue;
                        if( !isAttachedToRoot( occ.node, root ) ) continue;
                        if( isSymShadowedBetween( sym, existingOuter.cont.body, occ.node ) ) continue;
                        const repl = substituteParamsWithOuter( occ.cont, outerParams );
                        if( occ.node.parent )
                        {
                            _modifyChildFromTo( occ.node.parent, occ.node, repl );
                            didSub = true;
                        }
                    }
                    if( didSub )
                    {
                        // MUST return immediately so the outer loop re-collects `symScopeRoot` and
                        // `byVar`: substituting `occ.cont.params` -> `outerParams` eliminates
                        // `occ.cont.params` binders and rewrites inner `IRCase` scrutinees, so any
                        // remaining entries in `byVar` for those old params are now stale!
                        return { root, changed: true };
                    }
                    continue;
                }

                // Soundness check: at least ONE occurrence in `cluster` must be strictly evaluated
                // whenever `target` is evaluated (so hoisting `case sym` to `target` cannot introduce a new error
                // or extra work on a path that didn't unpack `sym`!).
                const hasStrictOcc = cluster.some( c => isStrictlyEvaluatedIn( c.node, target ) );
                if( !hasStrictOcc ) continue;

                // Make sure no occurrence in `cluster` is shadowed by a re-binding of `sym` between `target` and `occ`
                if( cluster.some( c => isSymShadowedBetween( sym, target, c.node ) ) ) continue;

                // Create fresh unpacked field symbols
                const freshParams: symbol[] = [];
                for( let i = 0; i < arity; i++ )
                {
                    freshParams.push( Symbol( ( sym.description ?? "s" ) + "_f" + i ) );
                }

                // Replace inner occurrences bottom-up (deepest first in case of nesting)
                const sortedCluster = cluster
                    .slice()
                    .sort( ( a, b ) => nodeDepth( b.node ) - nodeDepth( a.node ) );

                let replacedAny = false;
                for( const occ of sortedCluster )
                {
                    if( !isAttachedToRoot( occ.node, root ) ) continue;
                    const repl = substituteParamsWithOuter( occ.cont, freshParams );
                    if( occ.node.parent )
                    {
                        _modifyChildFromTo( occ.node.parent, occ.node, repl );
                        replacedAny = true;
                    }
                }
                if( !replacedAny ) continue;

                // Wrap `target` in `case sym of [\freshParams -> target]`
                const parent = target.parent;
                const wrapped = new IRCase(
                    new IRVar( sym ),
                    [ new IRFunc( freshParams, target ) ]
                );
                if( parent ) _modifyChildFromTo( parent, target, wrapped );
                else root = wrapped;

                changed = true;
                // Break to next outer iteration so tree pointers & scopes stay fresh
                return { root, changed };
            }
        }
    }

    return { root, changed };
}

function substituteParamsWithOuter( cont: IRFunc, outerParams: readonly symbol[] ): IRTerm
{
    const map = new Map<symbol, symbol>();
    for( let i = 0; i < cont.params.length; i++ )
    {
        map.set( cont.params[i], outerParams[i] );
        substituteInTracePoints( cont.body, cont.params[i], new IRVar( outerParams[i] ) );
    }
    let body = cont.body;
    if( body instanceof IRVar )
    {
        const repl = map.get( body.name );
        if( repl ) return new IRVar( repl );
        return body;
    }
    const st: IRTerm[] = [ body ];
    while( st.length > 0 )
    {
        const t = st.pop()!;
        for( const c of t.children() )
        {
            if( c instanceof IRVar )
            {
                const repl = map.get( c.name );
                if( repl )
                {
                    _modifyChildFromTo( t as any, c, new IRVar( repl ) );
                    continue;
                }
            }
            st.push( c );
        }
    }
    return body;
}

function isAttachedToRoot( node: IRTerm, root: IRTerm ): boolean
{
    let cur: IRTerm | undefined = node;
    while( cur )
    {
        if( cur === root ) return true;
        cur = cur.parent;
    }
    return false;
}

function isDescendantOrEqual( node: IRTerm, anc: IRTerm ): boolean
{
    let cur: IRTerm | undefined = node;
    while( cur )
    {
        if( cur === anc ) return true;
        cur = cur.parent;
    }
    return false;
}

function nodeDepth( node: IRTerm ): number
{
    let d = 0;
    let cur: IRTerm | undefined = node.parent;
    while( cur ) { d++; cur = cur.parent; }
    return d;
}

function isSymShadowedBetween( sym: symbol, anc: IRTerm, desc: IRTerm ): boolean
{
    let cur: IRTerm | undefined = desc.parent;
    while( cur && cur !== anc )
    {
        if( cur instanceof IRFunc && cur.params.includes( sym ) ) return true;
        if( cur instanceof IRRecursive && cur.name === sym ) return true;
        cur = cur.parent;
    }
    return false;
}

/**
 * Finds the tightest enclosing non-strict boundary (callable closure, delayed thunk,
 * or multi-branch case arm) above `node` within `scopeRoot`, so we cluster occurrences
 * that live in the same strict control-flow region.
 */
function enclosingRegionKey( node: IRTerm, scopeRoot: IRTerm ): IRTerm
{
    let cur: IRTerm | undefined = node;
    while( cur && cur !== scopeRoot )
    {
        const p: IRTerm | undefined = cur.parent;
        if( !p ) break;
        if( p instanceof IRDelayed ) return cur;
        if( p instanceof IRRecursive ) return cur;
        if( p instanceof IRFunc && p.body === cur )
        {
            const gp: IRTerm | undefined = p.parent;
            const isTransparentLet = gp instanceof IRApp && gp.fn === p && p.params.length === 1;
            const isTransparentMultiLet =
                gp instanceof IRCase
                && gp.constrTerm instanceof IRConstr
                && Number( gp.constrTerm.index ) === 0
                && gp.continuations.length === 1
                && gp.continuations[0] === p;
            const isSingleBranchCaseCont =
                gp instanceof IRCase
                && gp.continuations.length === 1
                && gp.continuations[0] === p;
            if( !isTransparentLet && !isTransparentMultiLet && !isSingleBranchCaseCont )
            {
                return cur;
            }
        }
        if( p instanceof IRCase && p.constrTerm !== cur && p.continuations.length > 1 )
        {
            return cur;
        }
        cur = p;
    }
    return scopeRoot;
}

function clusterByStrictEnclosingRegion( occs: readonly CaseOcc[], scopeRoot: IRTerm ): CaseOcc[][]
{
    const map = new Map<IRTerm, CaseOcc[]>();
    for( const o of occs )
    {
        const key = enclosingRegionKey( o.node, scopeRoot );
        let arr = map.get( key );
        if( !arr ) { arr = []; map.set( key, arr ); }
        arr.push( o );
    }
    return Array.from( map.values() );
}

function findLowestCommonExprAncestor( nodes: readonly IRTerm[], scopeRoot: IRTerm ): IRTerm | undefined
{
    if( nodes.length === 0 ) return undefined;
    const ancestorPath = ( n: IRTerm ): IRTerm[] => {
        const path: IRTerm[] = [];
        let cur: IRTerm | undefined = n;
        while( cur )
        {
            path.push( cur );
            if( cur === scopeRoot ) break;
            cur = cur.parent;
        }
        path.reverse();
        return path;
    };

    const paths = nodes.map( ancestorPath );
    if( paths.some( p => p[0] !== scopeRoot ) ) return undefined;

    let lca: IRTerm = scopeRoot;
    const minLen = Math.min( ...paths.map( p => p.length ) );
    for( let i = 1; i < minLen; i++ )
    {
        const cand = paths[0][i];
        if( paths.every( p => p[i] === cand ) ) lca = cand;
        else break;
    }
    return lca;
}

/**
 * Returns true iff evaluating `anc` is guaranteed to strictly evaluate `desc`
 * (no intervening callable closure, delayed thunk, or multi-branch case arm).
 */
function isStrictlyEvaluatedIn( desc: IRTerm, anc: IRTerm ): boolean
{
    let cur: IRTerm | undefined = desc;
    while( cur && cur !== anc )
    {
        const p: IRTerm | undefined = cur.parent;
        if( !p ) return false;
        if( p instanceof IRDelayed || p instanceof IRRecursive ) return false;
        if( p instanceof IRFunc && p.body === cur )
        {
            const gp: IRTerm | undefined = p.parent;
            const isTransparentLet = gp instanceof IRApp && gp.fn === p && p.params.length === 1;
            const isSingleBranchCaseCont =
                gp instanceof IRCase
                && gp.continuations.length === 1
                && gp.continuations[0] === p;
            if( !isTransparentLet && !isSingleBranchCaseCont ) return false;
        }
        if( p instanceof IRCase && p.constrTerm !== cur && p.continuations.length > 1 )
        {
            return false;
        }
        cur = p;
    }
    return cur === anc;
}
