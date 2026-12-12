import { IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConst } from "../../IRNodes/IRConst";
import { IRConstr } from "../../IRNodes/IRConstr";
import { IRDelayed } from "../../IRNodes/IRDelayed";
import { IRError } from "../../IRNodes/IRError";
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
import { getApplicationTerms } from "../utils/getApplicationTerms";
import { substituteInTracePoints } from "../../sourceMap/irTraces";
import { sanifyTree } from "./sanifyTree";

interface Binding {
    readonly sym: symbol;
    val: IRTerm;
}

interface OccInfo {
    count: number;
    strict: boolean;
    atMostOnce: boolean;
}

/**
 * Dominator-tree binding scoping, strict single-use setup inlining,
 * spine preamble flattening + pure structural CSE, de Bruijn proximity
 * ordering (`Pre.wrap` + `_near_users`), cost-aware `Case(Constr 0)` DP
 * packing (`hot.py`), and collateral-aware checkpoint aliasing for far outer
 * variables (`dbn >= 128`).
 */
export function scopeAndOrderBindingsAndReturnRoot( root: IRTerm ): IRTerm
{
    const varRefCounts = countAllVarRefs( root );
    let out = optimizeNode( root, new Set<symbol>(), false, varRefCounts, true );
    sanifyTree( out );
    out = shortenLongDeBruijnRefs( out );
    sanifyTree( out );
    return out;
}

function optimizeNode(
    node: IRTerm,
    runtimeParams: ReadonlySet<symbol>,
    inRepeatedScope: boolean,
    varRefCounts: ReadonlyMap<symbol, number>,
    isRootSpine: boolean
): IRTerm
{
    const { bindings, body } = extractBindingSpine( node );
    if( bindings.length >= 2 )
    {
        const optSpine = optimizeBindingSpine( bindings, body, runtimeParams, inRepeatedScope, varRefCounts, isRootSpine );
        return optimizeChildrenOfSpineResult( optSpine, runtimeParams, inRepeatedScope, varRefCounts, isRootSpine );
    }

    return optimizeChildrenOfSingleNode( node, runtimeParams, inRepeatedScope, varRefCounts, isRootSpine );
}

function bindingIsRepeated(
    sym: symbol,
    rhs: IRTerm,
    inRepeatedScope: boolean,
    varRefCounts: ReadonlyMap<symbol, number>
): boolean
{
    if( inRepeatedScope ) return true;
    if( rhs instanceof IRRecursive ) return true;
    return ( varRefCounts.get( sym ) ?? 0 ) > 1;
}

function optimizeChildrenOfSpineResult(
    node: IRTerm,
    runtimeParams: ReadonlySet<symbol>,
    inRepeatedScope: boolean,
    varRefCounts: ReadonlyMap<symbol, number>,
    isRootSpine: boolean
): IRTerm
{
    let cur: IRTerm = node;
    while( true )
    {
        if( cur instanceof IRApp && cur.fn instanceof IRFunc && cur.fn.params.length === 1 )
        {
            const childRep = bindingIsRepeated( cur.fn.params[0], cur.arg, inRepeatedScope, varRefCounts );
            const newArg = optimizeSubtreeBodies( cur.arg, runtimeParams, childRep, varRefCounts );
            if( newArg !== cur.arg ) _modifyChildFromTo( cur, cur.arg, newArg );
            cur = cur.fn.body;
            continue;
        }
        if(
            cur instanceof IRCase
            && cur.continuations.length === 1
            && cur.continuations[0] instanceof IRFunc
            && cur.constrTerm instanceof IRConstr
            && Number( cur.constrTerm.index ) === 0
            && cur.continuations[0].params.length === cur.constrTerm.fields.length
        ) {
            const fields = cur.constrTerm.fields;
            const params = cur.continuations[0].params;
            for( let i = 0; i < fields.length; i++ )
            {
                const childRep = bindingIsRepeated( params[i], fields[i], inRepeatedScope, varRefCounts );
                const newF = optimizeSubtreeBodies( fields[i], runtimeParams, childRep, varRefCounts );
                if( newF !== fields[i] ) _modifyChildFromTo( cur.constrTerm, fields[i], newF );
            }
            cur = cur.continuations[0].body;
            continue;
        }
        break;
    }

    // Tail of a top-level spine (e.g. validator entrypoint `\pk \msg \sig -> body`)
    // inherits `inRepeatedScope` (still once-evaluated if top-level!), while once we
    // enter past the entry lambdas into a body spine (`runtimeParams.size > 0`), it is
    // no longer the root entry spine.
    const newBody = optimizeChildrenOfSingleNode( cur, runtimeParams, inRepeatedScope, varRefCounts, isRootSpine && runtimeParams.size === 0 );
    if( newBody !== cur )
    {
        if( cur.parent ) _modifyChildFromTo( cur.parent, cur, newBody );
        else return newBody;
    }
    return node;
}

function optimizeSubtreeBodies(
    node: IRTerm,
    runtimeParams: ReadonlySet<symbol>,
    childRepeated: boolean,
    varRefCounts: ReadonlyMap<symbol, number>
): IRTerm
{
    if( node instanceof IRFunc )
    {
        const nextParams = new Set<symbol>( runtimeParams );
        for( const p of node.params ) nextParams.add( p );
        const newBody = optimizeNode( node.body, nextParams, childRepeated, varRefCounts, false );
        if( newBody !== node.body ) _modifyChildFromTo( node, node.body, newBody );
        return node;
    }
    return optimizeChildrenOfSingleNode( node, runtimeParams, childRepeated, varRefCounts, false );
}

function optimizeChildrenOfSingleNode(
    node: IRTerm,
    runtimeParams: ReadonlySet<symbol>,
    inRepeatedScope: boolean,
    varRefCounts: ReadonlyMap<symbol, number>,
    isRootSpine: boolean
): IRTerm
{
    if( node instanceof IRFunc )
    {
        const nextParams = new Set<symbol>( runtimeParams );
        for( const p of node.params ) nextParams.add( p );
        // Only consecutive leading entry lambdas (`\pk -> \msg -> \sig -> body`) stay on
        // the root entry chain; once we hit the body inside the entry lambdas, any nested
        // lambda is a local closure (`isRootSpine = false`).
        const bodyIsEntryChain = isRootSpine && node.body instanceof IRFunc;
        const newBody = optimizeNode( node.body, nextParams, inRepeatedScope, varRefCounts, bodyIsEntryChain );
        if( newBody !== node.body ) _modifyChildFromTo( node, node.body, newBody );
        return node;
    }
    if( node instanceof IRCase )
    {
        const newScrut = optimizeNode( node.constrTerm, runtimeParams, inRepeatedScope, varRefCounts, false );
        if( newScrut !== node.constrTerm ) _modifyChildFromTo( node, node.constrTerm, newScrut );
        for( let i = 0; i < node.continuations.length; i++ )
        {
            const cont = node.continuations[i];
            const newCont = optimizeNode( cont, runtimeParams, inRepeatedScope, varRefCounts, false );
            if( newCont !== cont ) _modifyChildFromTo( node, cont, newCont );
        }
        return node;
    }
    if( node instanceof IRApp )
    {
        const newFn = optimizeNode( node.fn, runtimeParams, inRepeatedScope, varRefCounts, false );
        if( newFn !== node.fn ) _modifyChildFromTo( node, node.fn, newFn );
        const newArg = optimizeNode( node.arg, runtimeParams, inRepeatedScope, varRefCounts, false );
        if( newArg !== node.arg ) _modifyChildFromTo( node, node.arg, newArg );
        return node;
    }
    if( node instanceof IRDelayed )
    {
        const newD = optimizeNode( node.delayed, runtimeParams, inRepeatedScope, varRefCounts, false );
        if( newD !== node.delayed ) _modifyChildFromTo( node, node.delayed, newD );
        return node;
    }
    if( node instanceof IRConstr )
    {
        for( let i = 0; i < node.fields.length; i++ )
        {
            const f = node.fields[i];
            const newF = optimizeNode( f, runtimeParams, inRepeatedScope, varRefCounts, false );
            if( newF !== f ) _modifyChildFromTo( node, f, newF );
        }
        return node;
    }
    return node;
}

function optimizeBindingSpine(
    bindings: readonly Binding[],
    body: IRTerm,
    runtimeParams: ReadonlySet<symbol>,
    inRepeatedScope: boolean,
    varRefCounts: ReadonlyMap<symbol, number>,
    isRootSpine: boolean
): IRTerm
{
    // Once-evaluated spines: `Case(Constr 0)` costs (19 - 3k) flat bits vs nested `App(Lam)`:
    // at k = 3 (+10 bits = +18.75 lv ref > 6.92 lv exec) it loses;
    // at k = 4 (+7 bits = +13.13 lv ref vs 13.85 lv exec + shorter group eval depth) it wins!
    // Inside repeated closures/loops, k >= 3 always wins.
    const minPackSize = inRepeatedScope ? 3 : 4;

    const runtimeDependent = new Set<symbol>( runtimeParams );
    const isSafe: boolean[] = new Array( bindings.length );
    for( let i = 0; i < bindings.length; i++ )
    {
        const b = bindings[i];
        const usesRt = referencesAny( b.val, runtimeDependent );
        if( usesRt ) runtimeDependent.add( b.sym );
        if( !hasNoErrorOrTrace( b.val ) )
        {
            isSafe[i] = false;
        }
        else if( !usesRt )
        {
            isSafe[i] = true;
        }
        else
        {
            isSafe[i] = isStrictlyTotalExpr( b.val );
        }
    }

    // Step 1: Run pure structural CSE + dominator-tree scoping + near-users ordering on each contiguous safe segment
    let tail: IRTerm = body;
    let i = bindings.length - 1;
    while( i >= 0 )
    {
        if( !isSafe[i] )
        {
            tail = new IRApp(
                new IRFunc( [ bindings[i].sym ], tail ),
                bindings[i].val
            );
            i--;
            continue;
        }

        let start = i;
        while( start > 0 && isSafe[ start - 1 ] ) start--;

        let seg = bindings.slice( start, i + 1 );
        const nameSet = new Set<symbol>();
        let hasDup = false;
        for( const b of seg )
        {
            if( nameSet.has( b.sym ) ) { hasDup = true; break; }
            nameSet.add( b.sym );
        }

        if( seg.length >= 2 && !hasDup )
        {
            const cse = deduplicateSafeSpineSegment( seg, tail );
            seg = cse.seg;
            tail = cse.tail;
            const allowEntryTail = isRootSpine && runtimeParams.size === 0;
            if( !inRepeatedScope && seg.length >= 2 )
            {
                const inl = inlineSmallColdBindingsInSegment( seg, tail, allowEntryTail );
                seg = inl.seg;
                tail = inl.tail;
            }
            const postNames = new Set<symbol>( seg.map( b => b.sym ) );
            if( seg.length >= 2 )
            {
                tail = wrapWithDominatorScoping( seg, tail, postNames, minPackSize, allowEntryTail );
            }
            else if( seg.length === 1 )
            {
                tail = new IRApp( new IRFunc( [ seg[0].sym ], tail ), seg[0].val );
            }
        }
        else
        {
            for( let k = seg.length - 1; k >= 0; k-- )
            {
                tail = new IRApp(
                    new IRFunc( [ seg[k].sym ], tail ),
                    seg[k].val
                );
            }
        }
        i = start - 1;
    }

    // Step 2: Optimal in-order DP `Case(Constr 0)` packing over the full resulting spine!
    // Packing consecutive mutually-independent bindings in their EXACT original order
    // preserves identical left-to-right CBV evaluation order even for impure / user-fn
    // calls (never reorders anything, saves `k - 2` CEK steps for every run of `k >= minPackSize`).
    const finalSpine = extractBindingSpine( tail, false );
    if( finalSpine.bindings.length >= minPackSize )
    {
        return packConsecutiveIndependentBindings( finalSpine.bindings, finalSpine.body, minPackSize );
    }

    return tail;
}

/**
 * Pure structural CSE over a contiguous safe spine segment:
 * deduplicates identical pure/total expressions (e.g. partial builtins or derived
 * constants hoisted independently into sibling closures and flattened into the spine).
 */
function deduplicateSafeSpineSegment(
    seg: readonly Binding[],
    tail: IRTerm
): { seg: Binding[]; tail: IRTerm }
{
    const symIds = new Map<symbol, number>();
    const getSymId = ( s: symbol ): number => {
        let id = symIds.get( s );
        if( id === undefined ) { id = symIds.size + 1; symIds.set( s, id ); }
        return id;
    };

    const keyOf = ( t: IRTerm, localDepth: Map<symbol, number>, depth: number ): string | undefined => {
        if( hasTracePoints( t ) ) return undefined;
        if( t instanceof IRVar )
        {
            const ld = localDepth.get( t.name );
            return ld !== undefined ? `L${depth - ld}` : `G${getSymId( t.name )}`;
        }
        if( t instanceof IRConst ) return `C:${irHashToHex( t.hash )}`;
        if( t instanceof IRNative ) return `N:${t.tag}`;
        if( t instanceof IRApp )
        {
            const fk = keyOf( t.fn, localDepth, depth );
            if( fk === undefined ) return undefined;
            const ak = keyOf( t.arg, localDepth, depth );
            if( ak === undefined ) return undefined;
            return `A(${fk},${ak})`;
        }
        if( t instanceof IRConstr )
        {
            const parts: string[] = [];
            for( const f of t.fields )
            {
                const fk = keyOf( f, localDepth, depth );
                if( fk === undefined ) return undefined;
                parts.push( fk );
            }
            return `K${t.index}[${parts.join(",")}]`;
        }
        if( t instanceof IRFunc )
        {
            const nextDepth = new Map( localDepth );
            let d = depth;
            for( const p of t.params ) nextDepth.set( p, ++d );
            const bk = keyOf( t.body, nextDepth, d );
            if( bk === undefined ) return undefined;
            return `F${t.params.length}(${bk})`;
        }
        return undefined;
    };

    const keyToSym = new Map<string, symbol>();
    const subst = new Map<symbol, IRTerm>();
    const outSeg: Binding[] = [];

    for( const b of seg )
    {
        let val = b.val;
        if( subst.size > 0 )
        {
            val = substituteMap( val, subst );
        }
        if( isStrictlyTotalExpr( val ) && hasNoErrorOrTrace( val ) && !subtreeHasTracePoints( val ) )
        {
            // Skip trivial single-var aliases or bare constants (already handled / cheap)
            const isNonTrivial = !( val instanceof IRVar );
            if( isNonTrivial )
            {
                const k = keyOf( val, new Map(), 0 );
                if( k !== undefined )
                {
                    const existing = keyToSym.get( k );
                    if( existing !== undefined )
                    {
                        subst.set( b.sym, new IRVar( existing ) );
                        continue;
                    }
                    keyToSym.set( k, b.sym );
                }
            }
        }
        outSeg.push({ sym: b.sym, val });
    }

    if( subst.size === 0 ) return { seg: outSeg, tail };

    for( const [ sym, repl ] of subst )
    {
        substituteInTracePoints( tail, sym, repl );
    }
    const newTail = substituteMap( tail, subst );
    return { seg: outSeg, tail: newTail };
}

/**
 * Generalized cost-based cold small-binding inliner (`retain.py:inline_small`).
 *
 * On a once-evaluated (`!inRepeatedScope`) spine segment, inlines small zero-work
 * bindings (small integer/bytestring literals, unforced natives, or under-saturated
 * partial builtin applications of vars/small literals) whenever:
 *   1. Every occurrence is in a cold (at-most-once-evaluated) context OR the RHS is
 *      a zero-cost literal/unforced-native atom (never multiplying runtime work!).
 *   2. Total cost (flat ref bits + CEK step cost of binding) strictly decreases:
 *      removing 1 binding saves 8 header bits + 12*uses var bits + 2 CEK steps
 *      (~13.85 lv) + lowers outer de Bruijn depths by 1, vs `(uses - 1) * rhsBits`
 *      for duplicating the small RHS.
 */
function estimateSmallZeroWorkRhsBits(
    t: IRTerm,
    builtinRemainingArity: ReadonlyMap<symbol, number>
): { bits: number; isZeroCostAtom: boolean } | undefined
{
    if( hasTracePoints( t ) ) return undefined;
    if( t instanceof IRConst )
    {
        if( typeof t.value === "bigint" )
        {
            const abs = t.value < 0n ? -t.value : t.value;
            const zz = t.value >= 0n ? ( t.value << 1n ) : ( ( -t.value << 1n ) - 1n );
            let valBytes = 1;
            let q = zz >> 7n;
            while( q > 0n ) { valBytes++; q >>= 7n; }
            if( abs > 1n << 40n ) return undefined;
            return { bits: 10 + valBytes * 8, isZeroCostAtom: true };
        }
        if( t.value instanceof Uint8Array )
        {
            if( t.value.length > 4 ) return undefined;
            return { bits: 10 + ( t.value.length + 2 ) * 8, isZeroCostAtom: true };
        }
        if( typeof t.value === "boolean" )
        {
            return { bits: 11, isZeroCostAtom: true };
        }
        return undefined;
    }
    if( t instanceof IRNative && !isForcedNativeTag( t.tag ) )
    {
        return { bits: 11, isZeroCostAtom: true };
    }
    if( t instanceof IRVar )
    {
        return { bits: 12, isZeroCostAtom: true };
    }
    if( t instanceof IRApp )
    {
        const args: IRTerm[] = [];
        let cur: IRTerm = t;
        while( cur instanceof IRApp )
        {
            if( hasTracePoints( cur ) ) return undefined;
            args.push( cur.arg );
            cur = cur.fn;
        }
        if( hasTracePoints( cur ) ) return undefined;
        let remArity: number | undefined;
        let headBits = 0;
        if( cur instanceof IRNative && !isForcedNativeTag( cur.tag ) )
        {
            remArity = BUILTIN_ARITY.get( cur.tag );
            headBits = 11;
        }
        else if( cur instanceof IRVar )
        {
            remArity = builtinRemainingArity.get( cur.name );
            headBits = 12;
        }
        // STRICT: only under-saturated partial builtin applications (zero builtin compute!)
        if( typeof remArity !== "number" || args.length >= remArity || args.length > 2 )
        {
            return undefined;
        }
        let bits = headBits + args.length * 4;
        for( const a of args )
        {
            const ai = estimateSmallZeroWorkRhsBits( a, builtinRemainingArity );
            if( !ai || !ai.isZeroCostAtom ) return undefined;
            bits += ai.bits;
        }
        if( bits > 40 ) return undefined;
        return { bits, isZeroCostAtom: false };
    }
    return undefined;
}

function recordBuiltinArity(
    sym: symbol,
    val: IRTerm,
    map: Map<symbol, number>
): void
{
    if( val instanceof IRNative )
    {
        const a = BUILTIN_ARITY.get( val.tag );
        if( typeof a === "number" && a > 0 ) map.set( sym, a );
        return;
    }
    if( val instanceof IRVar )
    {
        const a = map.get( val.name );
        if( typeof a === "number" && a > 0 ) map.set( sym, a );
        return;
    }
    if( val instanceof IRApp )
    {
        let argc = 0;
        let cur: IRTerm = val;
        while( cur instanceof IRApp ) { argc++; cur = cur.fn; }
        let base: number | undefined;
        if( cur instanceof IRNative ) base = BUILTIN_ARITY.get( cur.tag );
        else if( cur instanceof IRVar ) base = map.get( cur.name );
        if( typeof base === "number" && base > argc ) map.set( sym, base - argc );
    }
}

function countColdAndHotRefs(
    root: IRTerm,
    targets: ReadonlySet<symbol>,
    counts: Map<symbol, { total: number; anyHot: boolean }>,
    allowEntryTail: boolean,
    allowOuterOnceFunc: boolean
): void
{
    const st: Array<{ node: IRTerm; hot: boolean; onEntryTail: boolean; enteredLam: boolean; outerOnce: boolean }> = [
        { node: root, hot: false, onEntryTail: allowEntryTail, enteredLam: false, outerOnce: allowOuterOnceFunc }
    ];
    while( st.length > 0 )
    {
        const { node: x, hot, onEntryTail, enteredLam, outerOnce } = st.pop()!;
        if( x instanceof IRVar )
        {
            if( targets.has( x.name ) )
            {
                const e = counts.get( x.name );
                if( !e ) counts.set( x.name, { total: 1, anyHot: hot } );
                else { e.total++; if( hot ) e.anyHot = true; }
            }
            continue;
        }
        if( x instanceof IRApp )
        {
            if( x.fn instanceof IRFunc && x.fn.params.length === 1 )
            {
                st.push({ node: x.fn.body, hot, onEntryTail: onEntryTail && !enteredLam, enteredLam, outerOnce });
                st.push({ node: x.arg, hot, onEntryTail: false, enteredLam: true, outerOnce: false });
            }
            else
            {
                st.push({ node: x.fn, hot, onEntryTail: false, enteredLam: true, outerOnce: false });
                st.push({ node: x.arg, hot, onEntryTail: false, enteredLam: true, outerOnce: false });
            }
            continue;
        }
        if( x instanceof IRCase )
        {
            st.push({ node: x.constrTerm, hot, onEntryTail: false, enteredLam: true, outerOnce: false });
            const isMultiLet =
                x.constrTerm instanceof IRConstr
                && Number( x.constrTerm.index ) === 0
                && x.continuations.length === 1
                && x.continuations[0] instanceof IRFunc
                && x.continuations[0].params.length === x.constrTerm.fields.length;
            if( isMultiLet )
            {
                st.push({ node: ( x.continuations[0] as IRFunc ).body, hot, onEntryTail: onEntryTail && !enteredLam, enteredLam, outerOnce });
            }
            else
            {
                for( const b of x.continuations )
                {
                    if( b instanceof IRFunc )
                    {
                        st.push({ node: b.body, hot, onEntryTail: false, enteredLam: true, outerOnce: false });
                    }
                    else
                    {
                        st.push({ node: b, hot, onEntryTail: false, enteredLam: true, outerOnce: false });
                    }
                }
            }
            continue;
        }
        if( x instanceof IRFunc )
        {
            if( onEntryTail )
            {
                st.push({ node: x.body, hot, onEntryTail: true, enteredLam: true, outerOnce: false });
            }
            else if( outerOnce )
            {
                st.push({ node: x.body, hot, onEntryTail: false, enteredLam: true, outerOnce: false });
            }
            else
            {
                st.push({ node: x.body, hot: true, onEntryTail: false, enteredLam: true, outerOnce: false });
            }
            continue;
        }
        if( x instanceof IRRecursive || x instanceof IRDelayed )
        {
            for( const c of x.children() ) st.push({ node: c, hot: true, onEntryTail: false, enteredLam: true, outerOnce: false });
            continue;
        }
        for( const c of x.children() ) st.push({ node: c, hot, onEntryTail: false, enteredLam: true, outerOnce: false });
    }
}

function inlineSmallColdBindingsInSegment(
    seg: readonly Binding[],
    tail: IRTerm,
    allowEntryTail: boolean
): { seg: Binding[]; tail: IRTerm }
{
    let curSeg = seg.map( b => ({ sym: b.sym, val: b.val }) );
    let curTail = tail;

    for( let round = 0; round < 3; round++ )
    {
        const arityMap = new Map<symbol, number>();
        for( const b of curSeg ) recordBuiltinArity( b.sym, b.val, arityMap );

        const symSet = new Set<symbol>( curSeg.map( b => b.sym ) );
        const refInfo = new Map<symbol, { total: number; anyHot: boolean }>();
        // Walk `curTail` first, then `curSeg` in reverse topological order so that when
        // visiting `b.val`, `refInfo.get(b.sym)` already reflects ALL downstream uses of `b`!
        countColdAndHotRefs( curTail, symSet, refInfo, allowEntryTail, false );
        for( let idx = curSeg.length - 1; idx >= 0; idx-- )
        {
            const b = curSeg[idx];
            const bInfo = refInfo.get( b.sym );
            const isSingleColdUse = bInfo !== undefined && bInfo.total === 1 && !bInfo.anyHot;
            countColdAndHotRefs( b.val, symSet, refInfo, false, isSingleColdUse );
        }

        const toInline = new Map<symbol, IRTerm>();
        for( const b of curSeg )
        {
            const info = refInfo.get( b.sym );
            if( !info || info.total <= 1 || info.total > 4 ) continue;
            if( subtreeHasTracePoints( b.val ) ) continue;
            const est = estimateSmallZeroWorkRhsBits( b.val, arityMap );
            if( !est ) continue;
            // Never inline a non-atom partial application into a hot closure/loop
            if( info.anyHot && !est.isZeroCostAtom ) continue;

            // Net lovelace profit (ref bits @ 1.875 lv/bit + 2 CEK steps @ 6.9236 lv/step = 13.85 lv).
            // Removing a binder from a long spine also eliminates collateral dbn >= 128 refs.
            const savedBits = 8 + info.total * 12 - ( info.total - 1 ) * est.bits;
            const extraExecLv = est.isZeroCostAtom ? 0 : ( info.total - 1 ) * 6.9236;
            const netLv = savedBits * 1.875 + 13.8472 - extraExecLv;
            if( netLv >= 0 )
            {
                const usesInlined = referencesAny( b.val, new Set( toInline.keys() ) );
                if( !usesInlined )
                {
                    toInline.set( b.sym, b.val );
                }
            }
        }

        if( toInline.size === 0 ) break;

        const nextSeg: Binding[] = [];
        for( const b of curSeg )
        {
            if( toInline.has( b.sym ) ) continue;
            const newVal = substituteMapCloning( b.val, toInline );
            nextSeg.push({ sym: b.sym, val: newVal });
        }
        for( const [ sym, repl ] of toInline )
        {
            substituteInTracePoints( curTail, sym, repl );
        }
        curTail = substituteMapCloning( curTail, toInline );
        curSeg = nextSeg;
    }

    return { seg: curSeg, tail: curTail };
}

function substituteMapCloning( root: IRTerm, map: ReadonlyMap<symbol, IRTerm> ): IRTerm
{
    if( root instanceof IRVar )
    {
        const repl = map.get( root.name );
        return repl ? repl.clone() : root;
    }

    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        const children = t.children();
        for( const child of children )
        {
            if( child instanceof IRVar )
            {
                const repl = map.get( child.name );
                if( repl )
                {
                    _modifyChildFromTo( t as any, child, repl.clone() );
                    continue;
                }
            }
            stack.push( child );
        }
    }
    return root;
}

/**
 * Exact DP (`hot.py:125-145`) over a fixed-order binding sequence:
 * partitions `bindings[0..m-1]` into minimal-CEK-step consecutive mutually-independent
 * chunks (`size <= 2` -> `2 * size` steps as nested `App(Lam)`, `size >= 3` -> `size + 2`
 * steps as `Case(Constr 0)`), strictly preserving left-to-right evaluation order.
 */
function packConsecutiveIndependentBindings(
    bindings: readonly Binding[],
    body: IRTerm,
    minPackSize: number = 3
): IRTerm
{
    const m = bindings.length;
    if( m < minPackSize )
    {
        let t = body;
        for( let i = m - 1; i >= 0; i-- )
        {
            t = new IRApp( new IRFunc( [ bindings[i].sym ], t ), bindings[i].val );
        }
        return t;
    }

    // Precompute which binding symbols each `bindings[i].val` references (among `bindings`)
    const allSyms = new Set<symbol>( bindings.map( b => b.sym ) );
    const refs: Set<symbol>[] = new Array( m );
    for( let i = 0; i < m; i++ )
    {
        const s = new Set<symbol>();
        const st: IRTerm[] = [ bindings[i].val ];
        while( st.length > 0 )
        {
            const x = st.pop()!;
            if( x instanceof IRVar )
            {
                if( allSyms.has( x.name ) ) s.add( x.name );
                continue;
            }
            for( const c of x.children() ) st.push( c );
        }
        refs[i] = s;
    }

    // Also precompute whether each binding has traces (never merge traced lets)
    const traced: boolean[] = bindings.map( b => hasTracePoints( b.val ) );

    const bestCost: number[] = new Array( m + 1 ).fill( Number.POSITIVE_INFINITY );
    const prevSplit: number[] = new Array( m + 1 ).fill( 0 );
    bestCost[0] = 0;

    for( let i = 1; i <= m; i++ )
    {
        // Singleton step `j = i - 1`
        bestCost[i] = bestCost[ i - 1 ] + 2;
        prevSplit[i] = i - 1;

        if( traced[ i - 1 ] ) continue;

        // Extend backwards while `bindings[j..i-1]` are mutually independent
        // (no binding `q` in `j..i-1` references an earlier `bindings[r].sym` for `j <= r < q`,
        // and no duplicate sym inside the chunk).
        const chunkBound = new Set<symbol>([ bindings[ i - 1 ].sym ]);
        // Collect all vars referenced by `bindings[j+1..i-1]` to check if `bindings[j].sym` is needed
        const chunkNeeded = new Set<symbol>( refs[ i - 1 ] );

        for( let j = i - 2; j >= 0; j-- )
        {
            if( traced[j] ) break;
            const symJ = bindings[j].sym;
            if( chunkBound.has( symJ ) || chunkNeeded.has( symJ ) ) break;

            chunkBound.add( symJ );
            for( const r of refs[j] ) chunkNeeded.add( r );

            const size = i - j;
            if( size >= minPackSize )
            {
                const cand = bestCost[j] + size + 2;
                if( cand < bestCost[i] )
                {
                    bestCost[i] = cand;
                    prevSplit[i] = j;
                }
            }
        }
    }

    // Reconstruct optimal chunks from `m` back to `0`
    let t: IRTerm = body;
    let cur = m;
    while( cur > 0 )
    {
        const start = prevSplit[ cur ];
        const size = cur - start;
        if( size >= minPackSize )
        {
            const slice = bindings.slice( start, cur );
            t = new IRCase(
                new IRConstr( 0, slice.map( b => b.val ) ),
                [ new IRFunc( slice.map( b => b.sym ), t ) ]
            );
        }
        else
        {
            for( let k = cur - 1; k >= start; k-- )
            {
                t = new IRApp(
                    new IRFunc( [ bindings[k].sym ], t ),
                    bindings[k].val
                );
            }
        }
        cur = start;
    }

    return t;
}

function extractBindingSpine(
    root: IRTerm,
    flattenPurePreambles: boolean = true
): { bindings: Binding[]; body: IRTerm }
{
    const bindings: Binding[] = [];
    const seenSyms = new Set<symbol>();
    let cur: IRTerm = root;

    const pushBinding = ( sym: symbol, val: IRTerm ): void => {
        if( flattenPurePreambles )
        {
            // Flatten strict pure/total preambles of strict spine bindings:
            // `let f = (let a = pure1; let b = pure2; tail)` -> `let a = pure1; let b = pure2; let f = tail`
            // Enables cross-closure CSE and unified Case(Constr 0) packing while
            // dominator scoping automatically sinks single-user bindings right back.
            const inner = extractBindingSpine( val, false );
            if( inner.bindings.length > 0 )
            {
                let allPureAndFresh = true;
                const localSyms = new Set<symbol>();
                for( const ib of inner.bindings )
                {
                    if(
                        seenSyms.has( ib.sym )
                        || localSyms.has( ib.sym )
                        || ib.sym === sym
                        || !isStrictlyTotalExpr( ib.val )
                        || !hasNoErrorOrTrace( ib.val )
                    ) {
                        allPureAndFresh = false;
                        break;
                    }
                    localSyms.add( ib.sym );
                }
                if( allPureAndFresh )
                {
                    for( const ib of inner.bindings )
                    {
                        seenSyms.add( ib.sym );
                        bindings.push( ib );
                    }
                    seenSyms.add( sym );
                    bindings.push({ sym, val: inner.body });
                    return;
                }
            }
        }
        seenSyms.add( sym );
        bindings.push({ sym, val });
    };

    while( true )
    {
        if(
            cur instanceof IRApp
            && cur.fn instanceof IRFunc
            && cur.fn.params.length === 1
            && !hasTracePoints( cur )
            && !hasTracePoints( cur.fn )
        ) {
            pushBinding( cur.fn.params[0], cur.arg );
            cur = cur.fn.body;
            continue;
        }
        if(
            cur instanceof IRCase
            && cur.continuations.length === 1
            && cur.continuations[0] instanceof IRFunc
            && cur.constrTerm instanceof IRConstr
            && Number( cur.constrTerm.index ) === 0
            && !hasTracePoints( cur )
            && !hasTracePoints( cur.constrTerm )
            && !hasTracePoints( cur.continuations[0] )
        ) {
            const fn = cur.continuations[0];
            const fields = cur.constrTerm.fields;
            if( fn.params.length === fields.length && fields.length >= 1 )
            {
                for( let i = 0; i < fields.length; i++ )
                {
                    pushBinding( fn.params[i], fields[i] );
                }
                cur = fn.body;
                continue;
            }
        }
        // Also recognize curried multi-arg immediate applications `((λa b. body) arg0) arg1`
        if( cur instanceof IRApp && !( cur.fn instanceof IRFunc ) && !hasTracePoints( cur ) )
        {
            const appTerms = getApplicationTerms( cur );
            if(
                appTerms
                && appTerms.func instanceof IRFunc
                && appTerms.func.params.length === appTerms.args.length
                && appTerms.args.length >= 2
                && !hasTracePoints( appTerms.func )
            ) {
                let anyTraced = false;
                let walk: IRTerm = cur;
                while( walk instanceof IRApp )
                {
                    if( hasTracePoints( walk ) ) { anyTraced = true; break; }
                    walk = walk.fn;
                }
                if( !anyTraced )
                {
                    for( let i = 0; i < appTerms.args.length; i++ )
                    {
                        pushBinding( appTerms.func.params[i], appTerms.args[i] );
                    }
                    cur = appTerms.func.body;
                    continue;
                }
            }
        }
        break;
    }

    return { bindings, body: cur };
}

function hasNoErrorOrTrace( val: IRTerm ): boolean
{
    const stack: IRTerm[] = [ val ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( hasTracePoints( t ) ) return false;
        if( t instanceof IRError ) return false;
        if( t instanceof IRNative && t.tag === IRNativeTag.trace ) return false;
        for( const c of t.children() ) stack.push( c );
    }
    return true;
}

function referencesAny( val: IRTerm, syms: ReadonlySet<symbol> ): boolean
{
    if( syms.size === 0 ) return false;
    const stack: IRTerm[] = [ val ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( t instanceof IRVar )
        {
            if( syms.has( t.name ) ) return true;
            continue;
        }
        for( const c of t.children() ) stack.push( c );
    }
    return false;
}

function isStrictlyTotalExpr( t: IRTerm, knownTotalFns?: ReadonlyMap<symbol, number> ): boolean
{
    if( hasTracePoints( t ) ) return false;
    if(
        t instanceof IRFunc
        || t instanceof IRRecursive
        || t instanceof IRConst
        || t instanceof IRVar
        || t instanceof IRDelayed
        || t instanceof IRNative
    ) return true;
    if( t instanceof IRConstr )
    {
        return Array.from( t.fields ).every( f => isStrictlyTotalExpr( f, knownTotalFns ) );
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
        if( !args.every( a => isStrictlyTotalExpr( a, knownTotalFns ) ) ) return false;
        if( cur instanceof IRNative )
        {
            const arity = BUILTIN_ARITY.get( cur.tag );
            if( typeof arity === "number" )
            {
                if( args.length < arity ) return true;
                if( args.length === arity && TOTAL_BUILTINS.has( cur.tag ) ) return true;
            }
        }
        if( cur instanceof IRVar && knownTotalFns )
        {
            const remArity = knownTotalFns.get( cur.name );
            if( typeof remArity === "number" && args.length <= remArity ) return true;
        }
    }
    return false;
}

/**
 * Infers the callable total-function arity of `val` given earlier total functions in scope.
 * Soundly handles:
 * - Bare total natives (`IRNative`) and under-saturated partial applications of total natives/vars.
 * - Non-recursive `IRFunc` whose body is strictly total (e.g. `rep2`, `rep4`, `grayHalve`).
 */
function inferTotalFnArity( val: IRTerm, knownTotalFns: ReadonlyMap<symbol, number> ): number | undefined
{
    if( hasTracePoints( val ) ) return undefined;
    if( val instanceof IRNative && !isForcedNativeTag( val.tag ) && TOTAL_BUILTINS.has( val.tag ) )
    {
        return BUILTIN_ARITY.get( val.tag );
    }
    if( val instanceof IRVar )
    {
        return knownTotalFns.get( val.name );
    }
    if( val instanceof IRFunc )
    {
        if( isStrictlyTotalExpr( val.body, knownTotalFns ) ) return val.params.length;
        return undefined;
    }
    if( val instanceof IRApp )
    {
        const args: IRTerm[] = [];
        let cur: IRTerm = val;
        while( cur instanceof IRApp )
        {
            if( hasTracePoints( cur ) ) return undefined;
            args.push( cur.arg );
            cur = cur.fn;
        }
        if( hasTracePoints( cur ) ) return undefined;
        if( !args.every( a => isStrictlyTotalExpr( a, knownTotalFns ) ) ) return undefined;
        let baseArity: number | undefined;
        if( cur instanceof IRNative && !isForcedNativeTag( cur.tag ) && TOTAL_BUILTINS.has( cur.tag ) )
        {
            baseArity = BUILTIN_ARITY.get( cur.tag );
        }
        else if( cur instanceof IRVar )
        {
            baseArity = knownTotalFns.get( cur.name );
        }
        if( typeof baseArity === "number" && args.length < baseArity )
        {
            return baseArity - args.length;
        }
    }
    return undefined;
}

function isDropSafeBinding( val: IRTerm ): boolean
{
    return isStrictlyTotalExpr( val );
}

const ROOT_ID = Symbol("<root>");

function wrapWithDominatorScoping(
    defs: readonly Binding[],
    rootBody: IRTerm,
    nameSet: ReadonlySet<symbol>,
    minPackSize: number = 3,
    allowEntryTail: boolean = false
): IRTerm
{
    const terms = new Map<symbol, IRTerm>();
    for( let i = 0; i < defs.length; i++ )
    {
        terms.set( defs[i].sym, defs[i].val );
    }
    terms.set( ROOT_ID, rootBody );

    const usesMap = new Map<symbol, symbol[]>();
    const getUses = ( nodeSym: symbol ): symbol[] => {
        let u = usesMap.get( nodeSym );
        if( u !== undefined ) return u;
        const term = terms.get( nodeSym )!;
        const seen = new Set<symbol>();
        const out: symbol[] = [];
        const stack: IRTerm[] = [ term ];
        while( stack.length > 0 )
        {
            const x = stack.pop()!;
            if( x instanceof IRVar )
            {
                if( nameSet.has( x.name ) && !seen.has( x.name ) )
                {
                    seen.add( x.name );
                    out.push( x.name );
                }
                continue;
            }
            const children = x.children();
            for( let i = children.length - 1; i >= 0; i-- ) stack.push( children[i] );
        }
        usesMap.set( nodeSym, out );
        return out;
    };

    const postOrder: symbol[] = [];
    const visited = new Set<symbol>([ ROOT_ID ]);
    const dfsStack: Array<{ node: symbol; uses: symbol[]; idx: number }> = [
        { node: ROOT_ID, uses: getUses( ROOT_ID ), idx: 0 }
    ];
    while( dfsStack.length > 0 )
    {
        const top = dfsStack[ dfsStack.length - 1 ];
        if( top.idx >= top.uses.length )
        {
            postOrder.push( top.node );
            dfsStack.pop();
            continue;
        }
        const nxt = top.uses[ top.idx++ ];
        if( !visited.has( nxt ) )
        {
            visited.add( nxt );
            dfsStack.push({ node: nxt, uses: getUses( nxt ), idx: 0 });
        }
    }

    const pinnedDead: symbol[] = [];
    for( const d of defs )
    {
        if( !visited.has( d.sym ) && !isDropSafeBinding( d.val ) )
        {
            pinnedDead.push( d.sym );
        }
    }
    if( pinnedDead.length > 0 )
    {
        const rootUses = getUses( ROOT_ID );
        for( const p of pinnedDead )
        {
            if( !visited.has( p ) )
            {
                rootUses.push( p );
                visited.add( p );
                const subStack: Array<{ node: symbol; uses: symbol[]; idx: number }> = [
                    { node: p, uses: getUses( p ), idx: 0 }
                ];
                while( subStack.length > 0 )
                {
                    const top = subStack[ subStack.length - 1 ];
                    if( top.idx >= top.uses.length )
                    {
                        postOrder.splice( postOrder.length - 1, 0, top.node );
                        subStack.pop();
                        continue;
                    }
                    const nxt = top.uses[ top.idx++ ];
                    if( !visited.has( nxt ) )
                    {
                        visited.add( nxt );
                        subStack.push({ node: nxt, uses: getUses( nxt ), idx: 0 });
                    }
                }
            }
        }
    }

    const rpo = postOrder.slice().reverse();
    const rpoNum = new Map<symbol, number>();
    for( let i = 0; i < rpo.length; i++ ) rpoNum.set( rpo[i], i );

    const users = new Map<symbol, symbol[]>();
    for( const n of rpo ) users.set( n, [] );
    for( const n of rpo )
    {
        for( const d of getUses( n ) ) users.get( d )!.push( n );
    }

    const idom = new Map<symbol, symbol>();
    idom.set( ROOT_ID, ROOT_ID );

    const meet = ( a: symbol, b: symbol ): symbol => {
        while( a !== b )
        {
            while( rpoNum.get( a )! > rpoNum.get( b )! ) a = idom.get( a )!;
            while( rpoNum.get( b )! > rpoNum.get( a )! ) b = idom.get( b )!;
        }
        return a;
    };

    for( let i = 1; i < rpo.length; i++ )
    {
        const n = rpo[i];
        const ps = users.get( n )!;
        let dom = ps[0];
        for( let j = 1; j < ps.length; j++ ) dom = meet( dom, ps[j] );
        idom.set( n, dom );
    }

    const kids = new Map<symbol, symbol[]>();
    for( const n of rpo ) kids.set( n, [] );
    for( let i = 1; i < rpo.length; i++ )
    {
        const n = rpo[i];
        kids.get( idom.get( n )! )!.push( n );
    }

    const occByNode = new Map<symbol, Map<symbol, OccInfo>>();
    const totalOcc = new Map<symbol, OccInfo>();
    for( const n of rpo )
    {
        const occ = analyzeOccurrences( terms.get( n )!, nameSet, allowEntryTail && n === ROOT_ID );
        occByNode.set( n, occ );
        for( const [ d, info ] of occ )
        {
            const prev = totalOcc.get( d );
            if( !prev ) totalOcc.set( d, { count: info.count, strict: info.strict, atMostOnce: info.atMostOnce } );
            else
            {
                prev.count += info.count;
                prev.strict = prev.strict && info.strict;
                prev.atMostOnce = prev.atMostOnce && info.atMostOnce;
            }
        }
    }

    const knownTotalFns = new Map<symbol, number>();
    for( const d of defs )
    {
        const ar = inferTotalFnArity( d.val, knownTotalFns );
        if( typeof ar === "number" && ar > 0 ) knownTotalFns.set( d.sym, ar );
    }

    const pinnedSet = new Set<symbol>( pinnedDead );
    const inlineSet = new Set<symbol>();
    for( const [ d, info ] of totalOcc )
    {
        const val = terms.get( d )!;
        const isZeroCostAtom =
            val instanceof IRConst
            || ( val instanceof IRNative && !isForcedNativeTag( val.tag ) )
            || ( val instanceof IRVar && ( kids.get( d )?.length ?? 0 ) === 0 );
        const canSinkIntoBranch =
            info.atMostOnce
            && isStrictlyTotalExpr( val, knownTotalFns )
            && !( val instanceof IRFunc && !isSmallExpr( val ) );
        if(
            info.count === 1
            && ( info.strict || isZeroCostAtom || canSinkIntoBranch )
            && !pinnedSet.has( d )
            && idom.has( d )
            && !subtreeHasTracePoints( val )
        ) {
            inlineSet.add( d );
        }
    }

    const allRefsCache = new Map<symbol, Map<symbol, number>>();
    const getAllRefs = ( n: symbol ): Map<symbol, number> => {
        const cached = allRefsCache.get( n );
        if( cached ) return cached;
        const acc = new Map<symbol, number>();
        const own = occByNode.get( n )!;
        for( const [ d, info ] of own ) acc.set( d, info.count );
        for( const c of kids.get( n )! )
        {
            for( const [ d, cnt ] of getAllRefs( c ) )
            {
                acc.set( d, ( acc.get( d ) ?? 0 ) + cnt );
            }
        }
        allRefsCache.set( n, acc );
        return acc;
    };

    const postIdx = new Map<symbol, number>();
    for( let i = 0; i < postOrder.length; i++ ) postIdx.set( postOrder[i], i );

    function buildNode( node: symbol ): IRTerm
    {
        let t = terms.get( node )!;
        let ch = kids.get( node )!;
        if( ch.length === 0 ) return t;

        const ownOcc = occByNode.get( node )!;
        const toInline = new Map<symbol, IRTerm>();
        const remaining: symbol[] = [];
        for( const c of ch )
        {
            if( inlineSet.has( c ) && ownOcc.has( c ) )
            {
                toInline.set( c, buildNode( c ) );
            }
            else
            {
                remaining.push( c );
            }
        }

        if( toInline.size > 0 )
        {
            for( const [ sym, val ] of toInline )
            {
                substituteInTracePoints( t, sym, val );
            }
            t = substituteMap( t, toInline );
        }

        ch = remaining;
        if( ch.length === 0 ) return t;

        const chSet = new Set<symbol>( ch );
        const sibNeeds = new Map<symbol, Set<symbol>>();
        for( const c of ch )
        {
            const acc = new Set<symbol>();
            const st = getUses( c ).slice();
            const seen = new Set<symbol>();
            while( st.length > 0 )
            {
                const u = st.pop()!;
                if( seen.has( u ) ) continue;
                seen.add( u );
                if( chSet.has( u ) ) acc.add( u );
                else
                {
                    const uu = usesMap.get( u );
                    if( uu ) for( const x of uu ) st.push( x );
                }
            }
            sibNeeds.set( c, acc );
        }

        const sibUsers = new Map<symbol, Set<symbol>>();
        for( const c of ch ) sibUsers.set( c, new Set() );
        for( const c of ch )
        {
            for( const d of sibNeeds.get( c )! ) sibUsers.get( d )!.add( c );
        }

        const weight = new Map<symbol, number>();
        for( const c of ch ) weight.set( c, ownOcc.get( c )?.count ?? 0 );

        const left = new Set<symbol>( ch );
        const back: symbol[] = [];
        while( left.size > 0 )
        {
            let bestPick: symbol | undefined;
            let bestW = -1;
            let bestOrder = -1;
            for( const c of left )
            {
                let blocked = false;
                for( const u of sibUsers.get( c )! )
                {
                    if( left.has( u ) ) { blocked = true; break; }
                }
                if( blocked ) continue;
                const w = weight.get( c )!;
                const ord = postIdx.get( c )!;
                if( bestPick === undefined || w > bestW || ( w === bestW && ord > bestOrder ) )
                {
                    bestPick = c;
                    bestW = w;
                    bestOrder = ord;
                }
            }
            if( bestPick === undefined ) break;
            back.push( bestPick );
            left.delete( bestPick );
            for( const [ d, cnt ] of getAllRefs( bestPick ) )
            {
                if( weight.has( d ) ) weight.set( d, weight.get( d )! + cnt );
            }
        }

        let ordered = back.reverse();

        const builtVals = new Map<symbol, IRTerm>();
        for( const c of ordered ) builtVals.set( c, buildNode( c ) );

        if( ordered.length >= 24 )
        {
            ordered = optimizeNearUsersOrder( ordered, builtVals, t, sibNeeds, sibUsers, minPackSize );
        }
        if( ordered.length >= minPackSize )
        {
            ordered = coalesceIndependentPacks( ordered, builtVals, t, sibNeeds, minPackSize );
        }

        // Partition `ordered` into consecutive mutually-independent groups
        const groups: symbol[][] = [];
        let cur: symbol[] = [];
        let curSet = new Set<symbol>();
        for( const c of ordered )
        {
            let dependsOnCur = false;
            for( const d of sibNeeds.get( c )! )
            {
                if( curSet.has( d ) ) { dependsOnCur = true; break; }
            }
            if( dependsOnCur )
            {
                groups.push( cur );
                cur = [];
                curSet = new Set();
            }
            cur.push( c );
            curSet.add( c );
        }
        if( cur.length > 0 ) groups.push( cur );

        for( let gi = groups.length - 1; gi >= 0; gi-- )
        {
            const g = groups[gi];
            const vals = g.map( c => builtVals.get( c )! );
            if( g.length >= minPackSize )
            {
                t = new IRCase(
                    new IRConstr( 0, vals ),
                    [ new IRFunc( g.slice(), t ) ]
                );
            }
            else
            {
                for( let j = g.length - 1; j >= 0; j-- )
                {
                    t = new IRApp(
                        new IRFunc( [ g[j] ], t ),
                        vals[j]
                    );
                }
            }
        }

        return t;
    }

    return buildNode( ROOT_ID );
}

function optimizeNearUsersOrder(
    initialOrder: symbol[],
    builtVals: ReadonlyMap<symbol, IRTerm>,
    bodyTerm: IRTerm,
    sibNeeds: ReadonlyMap<symbol, Set<symbol>>,
    sibUsers: ReadonlyMap<symbol, Set<symbol>>,
    minPackSize: number = 5
): symbol[]
{
    const nameSet = new Set<symbol>( initialOrder );
    type RefEdge = { user: symbol | null; target: symbol; depth: number };
    const refs: RefEdge[] = [];

    const collectRefs = ( user: symbol | null, term: IRTerm ): void => {
        const stack: Array<{ t: IRTerm; d: number }> = [ { t: term, d: 0 } ];
        while( stack.length > 0 )
        {
            const { t, d } = stack.pop()!;
            if( t instanceof IRVar )
            {
                if( nameSet.has( t.name ) ) refs.push({ user, target: t.name, depth: d });
                continue;
            }
            if( t instanceof IRFunc )
            {
                stack.push({ t: t.body, d: d + t.params.length });
                continue;
            }
            if( t instanceof IRRecursive )
            {
                stack.push({ t: t.body, d: d + 1 });
                continue;
            }
            for( const c of t.children() ) stack.push({ t: c, d });
        }
    };

    for( const s of initialOrder ) collectRefs( s, builtVals.get( s )! );
    collectRefs( null, bodyTerm );

    const bindPos = new Map<symbol | null, number>();
    const evalPos = new Map<symbol | null, number>();
    const scoreLongRefs = ( ord: readonly symbol[] ): number => {
        bindPos.clear();
        evalPos.clear();
        let grpStart = 0;
        const grpSet = new Set<symbol>();
        for( let i = 0; i < ord.length; i++ )
        {
            const c = ord[i];
            let dep = false;
            for( const d of sibNeeds.get( c )! )
            {
                if( grpSet.has( d ) ) { dep = true; break; }
            }
            if( dep )
            {
                if( i - grpStart >= minPackSize )
                {
                    for( let k = grpStart; k < i; k++ ) evalPos.set( ord[k], grpStart );
                }
                else
                {
                    for( let k = grpStart; k < i; k++ ) evalPos.set( ord[k], k );
                }
                grpStart = i;
                grpSet.clear();
            }
            bindPos.set( c, i );
            grpSet.add( c );
        }
        if( ord.length - grpStart >= minPackSize )
        {
            for( let k = grpStart; k < ord.length; k++ ) evalPos.set( ord[k], grpStart );
        }
        else
        {
            for( let k = grpStart; k < ord.length; k++ ) evalPos.set( ord[k], k );
        }
        bindPos.set( null, ord.length );
        evalPos.set( null, ord.length );

        let count = 0;
        for( let i = 0; i < refs.length; i++ )
        {
            const r = refs[i];
            if( r.depth + evalPos.get( r.user )! - bindPos.get( r.target )! >= 128 ) count++;
        }
        return count;
    };

    let order = initialOrder.slice();
    let best = scoreLongRefs( order );
    if( best === 0 ) return order;

    const offsets = [ -64, -32, -16, -8, 8, 16, 32, 64 ];
    for( let iter = 0; iter < 4; iter++ )
    {
        let improved = false;
        const snapshot = order.slice();
        for( const g of snapshot )
        {
            const at = order.indexOf( g );
            const rest = order.slice( 0, at ).concat( order.slice( at + 1 ) );
            const restPos = new Map<symbol, number>();
            for( let i = 0; i < rest.length; i++ ) restPos.set( rest[i], i );

            let lo = 0;
            for( const dep of sibNeeds.get( g )! )
            {
                const p = restPos.get( dep );
                if( p !== undefined && p + 1 > lo ) lo = p + 1;
            }
            let hi = rest.length;
            for( const usr of sibUsers.get( g )! )
            {
                const p = restPos.get( usr );
                if( p !== undefined && p < hi ) hi = p;
            }
            if( lo >= hi ) continue;

            const cands = new Set<number>([ lo, hi ]);
            for( const off of offsets )
            {
                const q = at + off;
                if( q >= lo && q <= hi ) cands.add( q );
            }
            for( const usr of sibUsers.get( g )! )
            {
                const p = restPos.get( usr );
                if( p !== undefined && p >= lo && p <= hi ) cands.add( p );
            }
            for( const dep of sibNeeds.get( g )! )
            {
                const p = restPos.get( dep );
                if( p !== undefined && p + 1 >= lo && p + 1 <= hi ) cands.add( p + 1 );
            }

            let bestQ = at;
            for( const q of cands )
            {
                if( q === at ) continue;
                const trial = rest.slice( 0, q ).concat( [ g ], rest.slice( q ) );
                const sc = scoreLongRefs( trial );
                if( sc < best )
                {
                    best = sc;
                    bestQ = q;
                    improved = true;
                }
            }
            if( bestQ !== at )
            {
                order = rest.slice( 0, bestQ ).concat( [ g ], rest.slice( bestQ ) );
                if( best === 0 ) return order;
            }
        }
        if( !improved ) break;
    }

    return order;
}

/**
 * Constrained layer-coalescing pass: pulls nearby mutually-independent bindings
 * into consecutive runs so `Case(Constr 0)` packing forms larger packs (saving
 * both CEK steps and flat bits) without ever increasing `dbn >= 128` references.
 */
function coalesceIndependentPacks(
    initialOrder: symbol[],
    builtVals: ReadonlyMap<symbol, IRTerm>,
    bodyTerm: IRTerm,
    sibNeeds: ReadonlyMap<symbol, Set<symbol>>,
    minPackSize: number
): symbol[]
{
    const n = initialOrder.length;
    if( n < minPackSize ) return initialOrder;

    const nameSet = new Set<symbol>( initialOrder );
    type RefEdge = { user: symbol | null; target: symbol; depth: number };
    const refs: RefEdge[] = [];
    const collectRefs = ( user: symbol | null, term: IRTerm ): void => {
        const stack: Array<{ t: IRTerm; d: number }> = [ { t: term, d: 0 } ];
        while( stack.length > 0 )
        {
            const { t, d } = stack.pop()!;
            if( t instanceof IRVar )
            {
                if( nameSet.has( t.name ) ) refs.push({ user, target: t.name, depth: d });
                continue;
            }
            if( t instanceof IRFunc )
            {
                stack.push({ t: t.body, d: d + t.params.length });
                continue;
            }
            if( t instanceof IRRecursive )
            {
                stack.push({ t: t.body, d: d + 1 });
                continue;
            }
            for( const c of t.children() ) stack.push({ t: c, d });
        }
    };
    for( const s of initialOrder ) collectRefs( s, builtVals.get( s )! );
    collectRefs( null, bodyTerm );

    const pos = new Map<symbol | null, number>();
    const scoreLongRefs = ( ord: readonly symbol[] ): number => {
        pos.clear();
        for( let i = 0; i < ord.length; i++ ) pos.set( ord[i], i );
        pos.set( null, ord.length );
        let count = 0;
        for( let i = 0; i < refs.length; i++ )
        {
            const r = refs[i];
            if( r.depth + pos.get( r.user )! - pos.get( r.target )! >= 128 ) count++;
        }
        return count;
    };

    let order = initialOrder.slice();
    let curLong = scoreLongRefs( order );
    const WINDOW = 24;

    // Repeatedly coalesce runs left-to-right: whenever `order[i]` starts a dependency
    // break against the current independent group `order[grpStart..i-1]`, pull any
    // binding `order[j]` (`i < j <= i + WINDOW`) that is independent of `order[grpStart..j-1]`
    // into the current group if doing so does not increase `dbn >= 128` references.
    let grpStart = 0;
    const grpSet = new Set<symbol>();
    let i = 0;
    while( i < n )
    {
        const sym = order[i];
        let depOnGrp = false;
        for( const d of sibNeeds.get( sym )! )
        {
            if( grpSet.has( d ) ) { depOnGrp = true; break; }
        }
        if( !depOnGrp )
        {
            grpSet.add( sym );
            i++;
            continue;
        }

        // Look ahead for a binding `order[j]` that does not depend on any symbol in `order[grpStart..j-1]`
        let pulled = false;
        const limit = Math.min( n, i + WINDOW );
        const blockedSet = new Set<symbol>( grpSet );
        for( let j = i; j < limit; j++ )
        {
            const cand = order[j];
            if( j > i )
            {
                let depOnBlocked = false;
                for( const d of sibNeeds.get( cand )! )
                {
                    if( blockedSet.has( d ) ) { depOnBlocked = true; break; }
                }
                if( !depOnBlocked )
                {
                    // Trial move `cand` from `j` to `i`
                    const trial = order.slice( 0, i ).concat( [ cand ], order.slice( i, j ), order.slice( j + 1 ) );
                    const sc = scoreLongRefs( trial );
                    if( sc <= curLong )
                    {
                        order = trial;
                        curLong = sc;
                        grpSet.add( cand );
                        i++;
                        pulled = true;
                        break;
                    }
                }
            }
            blockedSet.add( cand );
        }
        if( !pulled )
        {
            // Close current group and start fresh at `i`
            grpStart = i;
            grpSet.clear();
            grpSet.add( order[i] );
            i++;
        }
    }

    return order;
}

/**
 * Collateral-aware De Bruijn checkpoint & closure aliasing for far outer references (`dbn >= 128`).
 *
 * In flat UPLC encoding, a variable reference with de Bruijn index < 128 takes
 * 12 bits (1.5 B), while >= 128 takes 20 bits (2.5 B) — +1 full byte (15 lv) per use!
 *
 * At deep once-evaluated spine checkpoints (`scope.length >= 115`) and around startup-created
 * closures / validator entry bodies (`scope.length >= 100`), greedily selects outer bindings
 * to re-alias locally using the EXACT flat-bit + CEK-step profit formula while accounting
 * for every collateral un-aliased variable shifted from `dbn == 127` to `128`.
 */
const MAX_CHECKPOINT_ALIASES = 48;

function countAllVarRefs( root: IRTerm ): Map<symbol, number>
{
    const counts = new Map<symbol, number>();
    const st: IRTerm[] = [ root ];
    while( st.length > 0 )
    {
        const t = st.pop()!;
        if( t instanceof IRVar )
        {
            counts.set( t.name, ( counts.get( t.name ) ?? 0 ) + 1 );
            continue;
        }
        for( const c of t.children() ) st.push( c );
    }
    return counts;
}

function findEnclosingSingleUseLetSym( node: IRTerm ): symbol | undefined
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
            const idx = Array.from( p.fields ).indexOf( cur );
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

const MAX_CHECKPOINT_EXEC_MULT = 8;

function setInnermostAliasBody( wrapped: IRTerm, addedCount: number, oldBody: IRTerm, newBody: IRTerm ): void
{
    if( newBody === oldBody ) return;
    if( addedCount >= 4 && wrapped instanceof IRCase && wrapped.continuations[0] instanceof IRFunc )
    {
        _modifyChildFromTo( wrapped.continuations[0], oldBody, newBody );
        return;
    }
    let cur: IRTerm = wrapped;
    for( let i = 0; i < addedCount - 1; i++ )
    {
        if( cur instanceof IRApp && cur.fn instanceof IRFunc ) cur = cur.fn.body;
        else return;
    }
    if( cur instanceof IRApp && cur.fn instanceof IRFunc )
    {
        _modifyChildFromTo( cur.fn, oldBody, newBody );
    }
}

function shortenLongDeBruijnRefs( root: IRTerm ): IRTerm
{
    const varRefCounts = countAllVarRefs( root );

    function walkRegion( node: IRTerm, scope: symbol[], lastCpDepth: number, execMult: number ): IRTerm
    {
        // Insert a spine-level checkpoint alias pack whenever we've walked >= 24 bindings
        // past the last checkpoint in a deep spine (`scope.length >= 96`), OR right at the
        // validator entry lambda tail (`isEntryLambdaTail`) when `scope.length >= 96`!
        const forceEntryCp = node instanceof IRFunc && isEntryLambdaTail( node ) && scope.length >= 96;
        if(
            scope.length >= 96
            && ( forceEntryCp || scope.length - lastCpDepth >= 24 )
            && !hasTracePoints( node )
            && isSpineOrEntryNode( node )
        ) {
            const cp = tryInsertAliasesAround( node, scope, /* rewriteAllUses */ true, execMult );
            if( cp.addedAliases.length > 0 )
            {
                for( const a of cp.addedAliases ) scope.push( a );
                const nextCpDepth = scope.length;
                const newNode = walkRegion( node, scope, nextCpDepth, execMult );
                scope.length -= cp.addedAliases.length;
                setInnermostAliasBody( cp.wrapped, cp.addedAliases.length, node, newNode );
                return cp.wrapped;
            }
            // Do NOT jump `lastCpDepth` all the way to `scope.length` on failure so a
            // slightly deeper point (e.g. entry tail or mid-function spine) is still tried!
            lastCpDepth = Math.max( lastCpDepth, scope.length - 12 );
        }

        if( node instanceof IRApp && node.fn instanceof IRFunc && node.fn.params.length === 1 )
        {
            const newArg = walkRegion( node.arg, scope, lastCpDepth, execMult );
            if( newArg !== node.arg ) _modifyChildFromTo( node, node.arg, newArg );
            scope.push( node.fn.params[0] );
            const newBody = walkRegion( node.fn.body, scope, lastCpDepth, execMult );
            scope.pop();
            if( newBody !== node.fn.body ) _modifyChildFromTo( node.fn, node.fn.body, newBody );
            return node;
        }
        if(
            node instanceof IRCase
            && node.continuations.length === 1
            && node.continuations[0] instanceof IRFunc
            && node.constrTerm instanceof IRConstr
            && Number( node.constrTerm.index ) === 0
            && node.continuations[0].params.length === node.constrTerm.fields.length
        ) {
            for( let i = 0; i < node.constrTerm.fields.length; i++ )
            {
                const f = node.constrTerm.fields[i];
                const newF = walkRegion( f, scope, lastCpDepth, execMult );
                if( newF !== f ) _modifyChildFromTo( node.constrTerm, f, newF );
            }
            const fn = node.continuations[0];
            for( const p of fn.params ) scope.push( p );
            const newBody = walkRegion( fn.body, scope, lastCpDepth, execMult );
            scope.length -= fn.params.length;
            if( newBody !== fn.body ) _modifyChildFromTo( fn, fn.body, newBody );
            return node;
        }

        if( node instanceof IRFunc && !hasTracePoints( node ) )
        {
            // Determine execution multiplicity of this lambda's body:
            // - Entry lambda chain (`\pk \msg \sig -> ...`): inherits `execMult` (1)
            // - Let-bound closure `f` referenced `k` times (`1 <= k <= MAX_CHECKPOINT_EXEC_MULT`):
            //   inherits `execMult * k` (exact CEK cost multiplier for checkpoints inside `f`!).
            let innerExecMult: number | undefined;
            if( isEntryLambdaTail( node ) )
            {
                innerExecMult = execMult;
            }
            else
            {
                const boundSym = findEnclosingSingleUseLetSym( node );
                if( boundSym !== undefined )
                {
                    const callCount = Math.max( 1, varRefCounts.get( boundSym ) ?? 1 );
                    const mult = execMult * callCount;
                    if( mult <= MAX_CHECKPOINT_EXEC_MULT ) innerExecMult = mult;
                }
            }

            // First try aliasing OUTSIDE this closure (costs only `execMult` at closure creation!)
            // For once-evaluated closures (`innerExecMult === 1`), rewrite all uses so inner
            // deep spines also get short de Bruijn indices!
            if( scope.length >= 80 )
            {
                const cp = tryInsertAliasesAround( node, scope, /* rewriteAllUses */ innerExecMult === 1, execMult );
                if( cp.addedAliases.length > 0 )
                {
                    for( const a of cp.addedAliases ) scope.push( a );
                    if( innerExecMult !== undefined )
                    {
                        walkCurriedFuncBody( node, scope, scope.length, innerExecMult );
                    }
                    scope.length -= cp.addedAliases.length;
                    return cp.wrapped;
                }
            }
            // Walk inside entry lambdas and low-call-count closures so deep inner spines
            // (e.g. a 1-call or 4-call function with 60+ local lets) can insert inner checkpoints!
            if( innerExecMult !== undefined )
            {
                // Reset `lastCpDepth` if we crossed into a once-evaluated closure body after
                // a long preamble so the body spine immediately checks for outer-var checkpoints!
                const nextCpDepth = innerExecMult === 1 ? Math.min( lastCpDepth, scope.length - 24 ) : lastCpDepth;
                walkCurriedFuncBody( node, scope, nextCpDepth, innerExecMult );
            }
            return node;
        }

        if( node instanceof IRCase )
        {
            const newScrut = walkRegion( node.constrTerm, scope, lastCpDepth, execMult );
            if( newScrut !== node.constrTerm ) _modifyChildFromTo( node, node.constrTerm, newScrut );
            for( let i = 0; i < node.continuations.length; i++ )
            {
                const cont = node.continuations[i];
                const newCont = walkRegion( cont, scope, lastCpDepth, execMult );
                if( newCont !== cont ) _modifyChildFromTo( node, cont, newCont );
            }
            return node;
        }
        if( node instanceof IRApp )
        {
            const newFn = walkRegion( node.fn, scope, lastCpDepth, execMult );
            if( newFn !== node.fn ) _modifyChildFromTo( node, node.fn, newFn );
            const newArg = walkRegion( node.arg, scope, lastCpDepth, execMult );
            if( newArg !== node.arg ) _modifyChildFromTo( node, node.arg, newArg );
            return node;
        }
        if( node instanceof IRConstr )
        {
            for( let i = 0; i < node.fields.length; i++ )
            {
                const f = node.fields[i];
                const newF = walkRegion( f, scope, lastCpDepth, execMult );
                if( newF !== f ) _modifyChildFromTo( node, f, newF );
            }
            return node;
        }
        return node;
    }

    // Walks through a curried `IRFunc` chain (`\a -> \b -> ... -> spine`) without
    // multiplying `execMult` again on each curried parameter, then enters the inner spine!
    function walkCurriedFuncBody( fn: IRFunc, scope: symbol[], lastCpDepth: number, bodyExecMult: number ): void
    {
        const pushed = fn.params.length;
        for( const p of fn.params ) scope.push( p );
        if( fn.body instanceof IRFunc && !hasTracePoints( fn.body ) )
        {
            walkCurriedFuncBody( fn.body, scope, lastCpDepth, bodyExecMult );
        }
        else
        {
            const newBody = walkRegion( fn.body, scope, lastCpDepth, bodyExecMult );
            if( newBody !== fn.body ) _modifyChildFromTo( fn, fn.body, newBody );
        }
        scope.length -= pushed;
    }

    return walkRegion( root, [], 0, 1 );
}

function isSpineOrEntryNode( node: IRTerm ): boolean
{
    if( node instanceof IRApp && node.fn instanceof IRFunc && node.fn.params.length === 1 ) return true;
    if(
        node instanceof IRCase
        && node.continuations.length === 1
        && node.continuations[0] instanceof IRFunc
    ) return true;
    if( node instanceof IRFunc && isEntryLambdaTail( node ) ) return true;
    return false;
}

function isEntryLambdaTail( fn: IRFunc ): boolean
{
    // A lambda is on the validator entry tail iff walking up from `fn` through
    // enclosing `IRFunc` bodies, `let`-spine `IRApp(IRFunc, arg)` nodes, and
    // `Case(Constr 0, [IRFunc])` multi-let spines reaches the root WITHOUT ever
    // crossing an `IRApp.arg`, `IRConstr.fields`, `IRCase.constrTerm`, or `IRRecursive`.
    let cur: IRTerm = fn;
    while( true )
    {
        const p: IRTerm | undefined = cur.parent;
        if( !p ) return true;
        if( p instanceof IRFunc && p.body === cur )
        {
            cur = p;
            continue;
        }
        if( p instanceof IRApp && p.fn === cur )
        {
            cur = p;
            continue;
        }
        if(
            p instanceof IRCase
            && p.constrTerm instanceof IRConstr
            && Number( p.constrTerm.index ) === 0
            && p.continuations.length === 1
            && p.continuations[0] === cur
        ) {
            cur = p;
            continue;
        }
        return false;
    }
}

function aliasPackCostExactLovelace(
    chosen: readonly symbol[],
    outerPos: ReadonlyMap<symbol, number>,
    baseDepth: number,
    execMult: number = 1
): number
{
    const k = chosen.length;
    if( k <= 0 ) return 0;
    let varBitsSum = 0;
    for( let i = 0; i < k; i++ )
    {
        const p = outerPos.get( chosen[i] )!;
        const origDbn = baseDepth - 1 - p + ( k <= 3 ? i : 0 );
        varBitsSum += origDbn >= 128 ? 20 : 12;
    }
    if( k <= 3 )
    {
        const bits = k * 8 + varBitsSum;
        return ( bits / 8 ) * 15 + execMult * k * 2 * 6.9236;
    }
    const bits = 19 + k * 5 + varBitsSum;
    return ( bits / 8 ) * 15 + execMult * ( k + 2 ) * 6.9236;
}

function tryInsertAliasesAround(
    target: IRTerm,
    outerScope: readonly symbol[],
    rewriteAllUses: boolean,
    execMult: number = 1
): { wrapped: IRTerm; addedAliases: symbol[] }
{
    const outerPos = new Map<symbol, number>();
    for( let i = 0; i < outerScope.length; i++ ) outerPos.set( outerScope[i], i );
    const baseDepth = outerScope.length;

    interface OuterRef {
        readonly node: IRVar;
        readonly orig: symbol;
        readonly dbn: number;
        readonly innerDepth: number;
    }
    const allRefs: OuterRef[] = [];
    const refsBySym = new Map<symbol, OuterRef[]>();

    const stack: Array<{ t: IRTerm; innerDepth: number }> = [ { t: target, innerDepth: 0 } ];
    while( stack.length > 0 )
    {
        const { t, innerDepth } = stack.pop()!;
        if( t instanceof IRVar )
        {
            const p = outerPos.get( t.name );
            if( p !== undefined && !hasTracePoints( t ) )
            {
                const dbn = baseDepth + innerDepth - 1 - p;
                const ref: OuterRef = { node: t, orig: t.name, dbn, innerDepth };
                allRefs.push( ref );
                let arr = refsBySym.get( t.name );
                if( !arr ) { arr = []; refsBySym.set( t.name, arr ); }
                arr.push( ref );
            }
            continue;
        }
        if( t instanceof IRFunc )
        {
            stack.push({ t: t.body, innerDepth: innerDepth + t.params.length });
            continue;
        }
        if( t instanceof IRRecursive )
        {
            stack.push({ t: t.body, innerDepth: innerDepth + 1 });
            continue;
        }
        for( const c of t.children() ) stack.push({ t: c, innerDepth });
    }

    // Filter candidate outer symbols that have >= 3 refs currently at dbn >= 100
    // (including symbols near 127 that would otherwise cross 127 -> 128 collaterally!)
    const candidates: symbol[] = [];
    for( const [ sym, refs ] of refsBySym )
    {
        let longish = 0;
        for( const r of refs )
        {
            if( r.dbn >= 100 && r.innerDepth < 120 ) longish++;
        }
        if( longish >= 3 ) candidates.push( sym );
    }
    if( candidates.length === 0 ) return { wrapped: target, addedAliases: [] };

    // Count baseline long refs (dbn >= 128) across ALL outer refs in `target`
    let baseLong = 0;
    for( const r of allRefs ) if( r.dbn >= 128 ) baseLong++;
    if( baseLong < 3 ) return { wrapped: target, addedAliases: [] };

    // Greedily pick outer symbols maximizing net long-refs eliminated (accounting for exact +1
    // de Bruijn shift on every un-aliased outer variable!).
    const chosen: symbol[] = [];
    const chosenSet = new Set<symbol>();
    const prefixProfit: number[] = [ 0 ];
    const remainingCands = new Set<symbol>( candidates );

    // Precompute exact long-ref count given a chosen set (fast: |allRefs| <= ~2000, <= 48 steps)
    const countLongAfter = ( picked: ReadonlySet<symbol> ): number => {
        const shift = picked.size;
        let cnt = 0;
        for( let i = 0; i < allRefs.length; i++ )
        {
            const r = allRefs[i];
            if( picked.has( r.orig ) )
            {
                // Rewritten ref sits at innerDepth + (position in alias pack < shift)
                if( r.innerDepth + shift - 1 >= 128 ) cnt++;
            }
            else
            {
                if( r.dbn + shift >= 128 ) cnt++;
            }
        }
        return cnt;
    };

    for( let step = 0; step < MAX_CHECKPOINT_ALIASES && remainingCands.size > 0; step++ )
    {
        const curShift = chosen.length;
        let bestSym: symbol | undefined;
        let bestScore = -1;
        for( const cand of remainingCands )
        {
            const refs = refsBySym.get( cand )!;
            let saved = 0;
            let ownAt127 = 0;
            for( let i = 0; i < refs.length; i++ )
            {
                const r = refs[i];
                const nowLong = r.dbn + curShift >= 128;
                const afterLong = r.innerDepth + curShift >= 128;
                if( nowLong && !afterLong ) saved++;
                else if( !nowLong && afterLong ) saved--;
                if( r.dbn + curShift === 127 && r.innerDepth + curShift < 128 ) ownAt127++;
            }
            // Prefer cheaper-to-alias vars (`origDbn < 128` saves 15 lv vs `origDbn >= 128`!)
            const p = outerPos.get( cand )!;
            const origBonus = ( baseDepth - 1 - p < 128 ) ? 0.5 : 0;
            const score = saved + ownAt127 + origBonus;
            if( score > bestScore && ( saved + ownAt127 ) > 0 )
            {
                bestScore = score;
                bestSym = cand;
            }
        }

        if( bestSym === undefined ) break;
        chosen.push( bestSym );
        chosenSet.add( bestSym );
        remainingCands.delete( bestSym );

        const bestLongAfter = countLongAfter( chosenSet );
        const totalElim = baseLong - bestLongAfter;
        const costLv = aliasPackCostExactLovelace( chosen, outerPos, baseDepth, execMult );
        prefixProfit.push( totalElim * 15 - costLv );
    }

    // Take the prefix `bestK` with strictly maximal positive net lovelace savings!
    let bestK = 0;
    let bestProfit = 0;
    for( let k = 1; k < prefixProfit.length; k++ )
    {
        if( prefixProfit[k] > bestProfit )
        {
            bestProfit = prefixProfit[k];
            bestK = k;
        }
    }
    if( bestK === 0 ) return { wrapped: target, addedAliases: [] };

    const finalChosen = chosen.slice( 0, bestK );
    const toAlias = finalChosen.map( orig => ({
        orig,
        alias: Symbol( ( orig.description ?? "v" ) + "_loc" ),
        refs: refsBySym.get( orig )!,
    }));

    // Order most-referenced alias LAST (closest to `target` -> smallest de Bruijn index!)
    toAlias.sort( ( a, b ) => a.refs.length - b.refs.length );

    for( const { orig, alias, refs } of toAlias )
    {
        for( const r of refs )
        {
            if( rewriteAllUses || r.dbn + bestK >= 128 )
            {
                ( r.node as { name: symbol } ).name = alias;
                r.node.markHashAsInvalid();
            }
        }
        substituteInTracePoints( target, orig, new IRVar( alias ) );
    }

    const parent = target.parent;
    let wrapped: IRTerm = target;
    if( toAlias.length >= 4 )
    {
        wrapped = new IRCase(
            new IRConstr( 0, toAlias.map( a => new IRVar( a.orig ) ) ),
            [ new IRFunc( toAlias.map( a => a.alias ), target ) ]
        );
    }
    else
    {
        for( let i = toAlias.length - 1; i >= 0; i-- )
        {
            wrapped = new IRApp(
                new IRFunc( [ toAlias[i].alias ], wrapped ),
                new IRVar( toAlias[i].orig )
            );
        }
    }

    if( parent ) _modifyChildFromTo( parent, target, wrapped );
    return { wrapped, addedAliases: toAlias.map( a => a.alias ) };
}

function isSmallExpr( t: IRTerm ): boolean
{
    let n = 0;
    const st: IRTerm[] = [ t ];
    while( st.length > 0 )
    {
        const x = st.pop()!;
        n++;
        if( n > 64 ) return false;
        for( const c of x.children() ) st.push( c );
    }
    return true;
}

function analyzeOccurrences(
    root: IRTerm,
    names: ReadonlySet<symbol>,
    allowEntryTail: boolean
): Map<symbol, OccInfo>
{
    const out = new Map<symbol, OccInfo>();
    const stack: Array<{ node: IRTerm; strict: boolean; atMostOnce: boolean; onEntryTail: boolean; enteredLam: boolean }> = [
        { node: root, strict: true, atMostOnce: true, onEntryTail: allowEntryTail, enteredLam: false }
    ];

    while( stack.length > 0 )
    {
        const { node: x, strict, atMostOnce, onEntryTail, enteredLam } = stack.pop()!;
        if( x instanceof IRVar )
        {
            if( names.has( x.name ) )
            {
                const prev = out.get( x.name );
                if( !prev ) out.set( x.name, { count: 1, strict, atMostOnce } );
                else
                {
                    prev.count++;
                    prev.strict = prev.strict && strict;
                    prev.atMostOnce = prev.atMostOnce && atMostOnce;
                }
            }
            continue;
        }
        if( x instanceof IRFunc )
        {
            const entry = onEntryTail;
            stack.push({
                node: x.body,
                strict: strict && entry,
                atMostOnce: atMostOnce && entry,
                onEntryTail: entry,
                enteredLam: true
            });
            continue;
        }
        if( x instanceof IRRecursive )
        {
            stack.push({ node: x.body, strict: false, atMostOnce: false, onEntryTail: false, enteredLam: true });
            continue;
        }
        if( x instanceof IRDelayed )
        {
            stack.push({ node: x.delayed, strict: false, atMostOnce: false, onEntryTail: false, enteredLam: true });
            continue;
        }
        if( x instanceof IRApp )
        {
            if( x.fn instanceof IRFunc && x.fn.params.length === 1 )
            {
                stack.push({ node: x.fn.body, strict, atMostOnce, onEntryTail: onEntryTail && !enteredLam, enteredLam });
            }
            else
            {
                stack.push({ node: x.fn, strict, atMostOnce, onEntryTail: false, enteredLam: true });
            }
            stack.push({ node: x.arg, strict, atMostOnce, onEntryTail: false, enteredLam: true });
            continue;
        }
        if( x instanceof IRConstr )
        {
            for( const f of x.fields ) stack.push({ node: f, strict, atMostOnce, onEntryTail: false, enteredLam: true });
            continue;
        }
        if( x instanceof IRCase )
        {
            stack.push({ node: x.constrTerm, strict, atMostOnce, onEntryTail: false, enteredLam: true });
            const isMultiLet =
                x.constrTerm instanceof IRConstr
                && Number( x.constrTerm.index ) === 0
                && x.continuations.length === 1
                && x.continuations[0] instanceof IRFunc
                && x.continuations[0].params.length === x.constrTerm.fields.length;
            if( isMultiLet )
            {
                stack.push({
                    node: ( x.continuations[0] as IRFunc ).body,
                    strict,
                    atMostOnce,
                    onEntryTail: onEntryTail && !enteredLam,
                    enteredLam
                });
            }
            else
            {
                // Case branches execute at most once per case evaluation (never multiply work!)
                // Note: single-case branch continuations that are lambdas taking constructor
                // fields ALSO execute at most once per case evaluation.
                for( const b of x.continuations )
                {
                    if( b instanceof IRFunc )
                    {
                        stack.push({ node: b.body, strict: false, atMostOnce, onEntryTail: false, enteredLam: true });
                    }
                    else
                    {
                        stack.push({ node: b, strict: false, atMostOnce, onEntryTail: false, enteredLam: true });
                    }
                }
            }
            continue;
        }
        for( const c of x.children() ) stack.push({ node: c, strict, atMostOnce, onEntryTail: false, enteredLam: true });
    }

    return out;
}

function substituteMap( root: IRTerm, map: ReadonlyMap<symbol, IRTerm> ): IRTerm
{
    if( root instanceof IRVar )
    {
        const repl = map.get( root.name );
        if( repl ) return repl;
        return root;
    }

    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        const children = t.children();
        for( const child of children )
        {
            if( child instanceof IRVar )
            {
                const repl = map.get( child.name );
                if( repl )
                {
                    _modifyChildFromTo( t as any, child, repl );
                    continue;
                }
            }
            stack.push( child );
        }
    }
    return root;
}
