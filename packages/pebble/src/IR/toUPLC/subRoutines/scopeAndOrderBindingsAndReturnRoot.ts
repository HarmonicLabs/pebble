import { IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConst } from "../../IRNodes/IRConst";
import { IRConstr } from "../../IRNodes/IRConstr";
import { IRDelayed } from "../../IRNodes/IRDelayed";
import { IRError } from "../../IRNodes/IRError";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRNative } from "../../IRNodes/IRNative";
import { IRNativeTag } from "../../IRNodes/IRNative/IRNativeTag";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRVar } from "../../IRNodes/IRVar";
import { IRTerm } from "../../IRTerm";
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
}

/**
 * Dominator-tree binding scoping, strict single-use setup inlining,
 * de Bruijn proximity ordering (`Pre.wrap` + `_near_users`), optimal in-order
 * `Case(Constr 0)` DP packing (`hot.py`), and local aliasing for far outer
 * variables (`dbn >= 128` with >= 6 uses in a startup-created closure).
 */
export function scopeAndOrderBindingsAndReturnRoot( root: IRTerm ): IRTerm
{
    let out = optimizeNode( root, new Set<symbol>() );
    sanifyTree( out );
    out = shortenLongDeBruijnRefs( out );
    sanifyTree( out );
    return out;
}

function optimizeNode( node: IRTerm, runtimeParams: ReadonlySet<symbol> ): IRTerm
{
    const { bindings, body } = extractBindingSpine( node );
    if( bindings.length >= 2 )
    {
        const optSpine = optimizeBindingSpine( bindings, body, runtimeParams );
        return optimizeChildrenOfSpineResult( optSpine, runtimeParams );
    }

    return optimizeChildrenOfSingleNode( node, runtimeParams );
}

function optimizeChildrenOfSpineResult( node: IRTerm, runtimeParams: ReadonlySet<symbol> ): IRTerm
{
    let cur: IRTerm = node;
    while( true )
    {
        if( cur instanceof IRApp && cur.fn instanceof IRFunc && cur.fn.params.length === 1 )
        {
            const newArg = optimizeSubtreeBodies( cur.arg, runtimeParams );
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
            for( let i = 0; i < fields.length; i++ )
            {
                const newF = optimizeSubtreeBodies( fields[i], runtimeParams );
                if( newF !== fields[i] ) _modifyChildFromTo( cur.constrTerm, fields[i], newF );
            }
            cur = cur.continuations[0].body;
            continue;
        }
        break;
    }

    const newBody = optimizeChildrenOfSingleNode( cur, runtimeParams );
    if( newBody !== cur )
    {
        if( cur.parent ) _modifyChildFromTo( cur.parent, cur, newBody );
        else return newBody;
    }
    return node;
}

function optimizeSubtreeBodies( node: IRTerm, runtimeParams: ReadonlySet<symbol> ): IRTerm
{
    if( node instanceof IRFunc )
    {
        const nextParams = new Set<symbol>( runtimeParams );
        for( const p of node.params ) nextParams.add( p );
        const newBody = optimizeNode( node.body, nextParams );
        if( newBody !== node.body ) _modifyChildFromTo( node, node.body, newBody );
        return node;
    }
    return optimizeChildrenOfSingleNode( node, runtimeParams );
}

function optimizeChildrenOfSingleNode( node: IRTerm, runtimeParams: ReadonlySet<symbol> ): IRTerm
{
    if( node instanceof IRFunc )
    {
        const nextParams = new Set<symbol>( runtimeParams );
        for( const p of node.params ) nextParams.add( p );
        const newBody = optimizeNode( node.body, nextParams );
        if( newBody !== node.body ) _modifyChildFromTo( node, node.body, newBody );
        return node;
    }
    if( node instanceof IRCase )
    {
        const newScrut = optimizeNode( node.constrTerm, runtimeParams );
        if( newScrut !== node.constrTerm ) _modifyChildFromTo( node, node.constrTerm, newScrut );
        for( let i = 0; i < node.continuations.length; i++ )
        {
            const cont = node.continuations[i];
            const newCont = optimizeNode( cont, runtimeParams );
            if( newCont !== cont ) _modifyChildFromTo( node, cont, newCont );
        }
        return node;
    }
    if( node instanceof IRApp )
    {
        const newFn = optimizeNode( node.fn, runtimeParams );
        if( newFn !== node.fn ) _modifyChildFromTo( node, node.fn, newFn );
        const newArg = optimizeNode( node.arg, runtimeParams );
        if( newArg !== node.arg ) _modifyChildFromTo( node, node.arg, newArg );
        return node;
    }
    if( node instanceof IRDelayed )
    {
        const newD = optimizeNode( node.delayed, runtimeParams );
        if( newD !== node.delayed ) _modifyChildFromTo( node, node.delayed, newD );
        return node;
    }
    if( node instanceof IRConstr )
    {
        for( let i = 0; i < node.fields.length; i++ )
        {
            const f = node.fields[i];
            const newF = optimizeNode( f, runtimeParams );
            if( newF !== f ) _modifyChildFromTo( node, f, newF );
        }
        return node;
    }
    return node;
}

function optimizeBindingSpine(
    bindings: readonly Binding[],
    body: IRTerm,
    runtimeParams: ReadonlySet<symbol>
): IRTerm
{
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

    // Step 1: Run dominator-tree scoping + near-users ordering on each contiguous safe segment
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

        const seg = bindings.slice( start, i + 1 );
        const nameSet = new Set<symbol>();
        let hasDup = false;
        for( const b of seg )
        {
            if( nameSet.has( b.sym ) ) { hasDup = true; break; }
            nameSet.add( b.sym );
        }

        if( seg.length >= 2 && !hasDup )
        {
            tail = wrapWithDominatorScoping( seg, tail, nameSet );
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
    // calls (never reorders anything, saves `k - 2` CEK steps for every run of `k >= 3`).
    const finalSpine = extractBindingSpine( tail );
    if( finalSpine.bindings.length >= 3 )
    {
        return packConsecutiveIndependentBindings( finalSpine.bindings, finalSpine.body );
    }

    return tail;
}

/**
 * Exact DP (`hot.py:125-145`) over a fixed-order binding sequence:
 * partitions `bindings[0..m-1]` into minimal-CEK-step consecutive mutually-independent
 * chunks (`size <= 2` -> `2 * size` steps as nested `App(Lam)`, `size >= 3` -> `size + 2`
 * steps as `Case(Constr 0)`), strictly preserving left-to-right evaluation order.
 */
function packConsecutiveIndependentBindings( bindings: readonly Binding[], body: IRTerm ): IRTerm
{
    const m = bindings.length;
    if( m < 3 )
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
            if( size >= 3 )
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
        if( size >= 3 )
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

function extractBindingSpine( root: IRTerm ): { bindings: Binding[]; body: IRTerm }
{
    const bindings: Binding[] = [];
    let cur: IRTerm = root;

    while( true )
    {
        if(
            cur instanceof IRApp
            && cur.fn instanceof IRFunc
            && cur.fn.params.length === 1
            && !hasTracePoints( cur )
            && !hasTracePoints( cur.fn )
        ) {
            bindings.push({ sym: cur.fn.params[0], val: cur.arg });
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
                    bindings.push({ sym: fn.params[i], val: fields[i] });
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
                        bindings.push({ sym: appTerms.func.params[i], val: appTerms.args[i] });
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

function isStrictlyTotalExpr( t: IRTerm ): boolean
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
        return Array.from( t.fields ).every( isStrictlyTotalExpr );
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
        if( !args.every( isStrictlyTotalExpr ) ) return false;
        if( cur instanceof IRNative )
        {
            const arity = BUILTIN_ARITY.get( cur.tag );
            if( typeof arity === "number" )
            {
                if( args.length < arity ) return true;
                if( args.length === arity && TOTAL_BUILTINS.has( cur.tag ) ) return true;
            }
        }
    }
    return false;
}

function isDropSafeBinding( val: IRTerm ): boolean
{
    return isStrictlyTotalExpr( val );
}

const ROOT_ID = Symbol("<root>");

function wrapWithDominatorScoping(
    defs: readonly Binding[],
    rootBody: IRTerm,
    nameSet: ReadonlySet<symbol>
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
        const occ = analyzeOccurrences( terms.get( n )!, nameSet );
        occByNode.set( n, occ );
        for( const [ d, info ] of occ )
        {
            const prev = totalOcc.get( d );
            if( !prev ) totalOcc.set( d, { count: info.count, strict: info.strict } );
            else
            {
                prev.count += info.count;
                prev.strict = prev.strict && info.strict;
            }
        }
    }

    const pinnedSet = new Set<symbol>( pinnedDead );
    const inlineSet = new Set<symbol>();
    for( const [ d, info ] of totalOcc )
    {
        if(
            info.count === 1
            && info.strict
            && !pinnedSet.has( d )
            && idom.has( d )
            && !subtreeHasTracePoints( terms.get( d )! )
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
            ordered = optimizeNearUsersOrder( ordered, builtVals, t, sibNeeds, sibUsers );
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
            if( g.length >= 3 )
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
    sibUsers: ReadonlyMap<symbol, Set<symbol>>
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
 * Local variable aliasing for far outer references (`dbn >= 128`):
 *
 * In flat UPLC encoding, a variable reference with de Bruijn index < 128 takes
 * 12 bits (1.5 B), while >= 128 takes 20 bits (2.5 B) — +1 full byte per use!
 * When a top-level startup-created closure (or the validator entry body itself)
 * sits deep under >= 100 outer bindings and references the same far outer
 * binding `v` >= 6 times at `dbn >= 128`, binding a local alias `let v' = v`
 * ONCE immediately outside that closure (packed in `Case(Constr 0)`) costs
 * ~25 bits + 1 startup CEK step (~7 lovelace) and saves `8 * count - 25` bits
 * (>= 3 bytes = >= 45 lovelace ref-script fee) with ZERO extra runtime steps
 * per call!
 */
const MIN_LONG_REFS_TO_ALIAS = 6;

function shortenLongDeBruijnRefs( root: IRTerm ): IRTerm
{
    function walkOnceEvaluated( node: IRTerm, scope: symbol[] ): IRTerm
    {
        if( node instanceof IRApp && node.fn instanceof IRFunc && node.fn.params.length === 1 )
        {
            const newArg = walkOnceEvaluated( node.arg, scope );
            if( newArg !== node.arg ) _modifyChildFromTo( node, node.arg, newArg );
            scope.push( node.fn.params[0] );
            const newBody = walkOnceEvaluated( node.fn.body, scope );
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
                const newF = walkOnceEvaluated( f, scope );
                if( newF !== f ) _modifyChildFromTo( node.constrTerm, f, newF );
            }
            const fn = node.continuations[0];
            for( const p of fn.params ) scope.push( p );
            const newBody = walkOnceEvaluated( fn.body, scope );
            scope.length -= fn.params.length;
            if( newBody !== fn.body ) _modifyChildFromTo( fn, fn.body, newBody );
            return node;
        }

        // Only alias at once-evaluated entry closures / branches when outer scope is deep enough
        if( scope.length < 100 ) return node;
        if( hasTracePoints( node ) ) return node;

        if( node instanceof IRFunc )
        {
            return aliasLongRefsAround( node, scope );
        }
        if( node instanceof IRCase && node.continuations.length >= 2 )
        {
            for( let i = 0; i < node.continuations.length; i++ )
            {
                const cont = node.continuations[i];
                const newCont = walkOnceEvaluated( cont, scope );
                if( newCont !== cont ) _modifyChildFromTo( node, cont, newCont );
            }
            return node;
        }
        return node;
    }

    return walkOnceEvaluated( root, [] );
}

function aliasLongRefsAround( target: IRTerm, outerScope: readonly symbol[] ): IRTerm
{
    const outerPos = new Map<symbol, number>();
    for( let i = 0; i < outerScope.length; i++ ) outerPos.set( outerScope[i], i );
    const baseDepth = outerScope.length;

    // Count references to each outer symbol that currently have de Bruijn index >= 128
    const longRefs = new Map<symbol, IRVar[]>();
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
                if( dbn >= 128 )
                {
                    let arr = longRefs.get( t.name );
                    if( !arr ) { arr = []; longRefs.set( t.name, arr ); }
                    arr.push( t );
                }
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

    // Select outer symbols whose long references >= threshold, capped at 48 aliases
    // so the alias group itself never pushes nearby bindings past 127.
    const toAlias: Array<{ orig: symbol; alias: symbol; vars: IRVar[] }> = [];
    for( const [ orig, vars ] of longRefs )
    {
        if( vars.length < MIN_LONG_REFS_TO_ALIAS ) continue;
        toAlias.push({
            orig,
            alias: Symbol( ( orig.description ?? "v" ) + "_loc" ),
            vars,
        });
    }

    if( toAlias.length === 0 ) return target;
    toAlias.sort( ( a, b ) => b.vars.length - a.vars.length );
    if( toAlias.length > 48 ) toAlias.length = 48;

    // Order most-referenced alias LAST (closest to `target` -> smallest de Bruijn index!)
    toAlias.reverse();

    for( const { orig, alias, vars } of toAlias )
    {
        for( const v of vars )
        {
            ( v as { name: symbol } ).name = alias;
            v.markHashAsInvalid();
        }
        substituteInTracePoints( target, orig, new IRVar( alias ) );
    }

    const parent = target.parent;
    let wrapped: IRTerm = target;
    if( toAlias.length >= 3 )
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
    return wrapped;
}

function analyzeOccurrences( root: IRTerm, names: ReadonlySet<symbol> ): Map<symbol, OccInfo>
{
    const out = new Map<symbol, OccInfo>();
    const stack: Array<{ node: IRTerm; strict: boolean }> = [ { node: root, strict: true } ];

    while( stack.length > 0 )
    {
        const { node: x, strict } = stack.pop()!;
        if( x instanceof IRVar )
        {
            if( names.has( x.name ) )
            {
                const prev = out.get( x.name );
                if( !prev ) out.set( x.name, { count: 1, strict } );
                else
                {
                    prev.count++;
                    prev.strict = prev.strict && strict;
                }
            }
            continue;
        }
        if( x instanceof IRFunc )
        {
            stack.push({ node: x.body, strict: false });
            continue;
        }
        if( x instanceof IRRecursive )
        {
            stack.push({ node: x.body, strict: false });
            continue;
        }
        if( x instanceof IRDelayed )
        {
            stack.push({ node: x.delayed, strict: false });
            continue;
        }
        if( x instanceof IRApp )
        {
            if( x.fn instanceof IRFunc && x.fn.params.length === 1 )
            {
                stack.push({ node: x.fn.body, strict });
            }
            else
            {
                stack.push({ node: x.fn, strict });
            }
            stack.push({ node: x.arg, strict });
            continue;
        }
        if( x instanceof IRConstr )
        {
            for( const f of x.fields ) stack.push({ node: f, strict });
            continue;
        }
        if( x instanceof IRCase )
        {
            stack.push({ node: x.constrTerm, strict });
            const isMultiLet =
                x.constrTerm instanceof IRConstr
                && Number( x.constrTerm.index ) === 0
                && x.continuations.length === 1
                && x.continuations[0] instanceof IRFunc
                && x.continuations[0].params.length === x.constrTerm.fields.length;
            if( isMultiLet )
            {
                stack.push({ node: ( x.continuations[0] as IRFunc ).body, strict });
            }
            else
            {
                for( const b of x.continuations ) stack.push({ node: b, strict: false });
            }
            continue;
        }
        for( const c of x.children() ) stack.push({ node: c, strict });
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
