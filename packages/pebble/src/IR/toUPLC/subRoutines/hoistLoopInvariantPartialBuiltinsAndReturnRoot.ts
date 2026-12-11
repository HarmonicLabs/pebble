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
import { BUILTIN_ARITY, hasTracePoints } from "../_internal/builtinInfo";

interface BuiltinVarInfo {
    readonly tag: IRNativeTag;
    readonly applied: number;
    readonly arity: number;
}

/**
 * Post-let multi-stage partial builtin hoisting.
 *
 * Unlike the pre-let `hoistPartialBuiltins` pass (which only sees direct
 * `IRNative` heads), this pass runs AFTER `handleLetted` / `handleHoisted` /
 * `inlineSingleUse` and follows let-bound variables to their underlying
 * under-saturated builtin applications (e.g. `v11(896)` where
 * `v11 = integerToByteString(false)`, or `indexByteString(hBytes)` inside a
 * loop).
 *
 * Because applying `k < arity(B)` atomic arguments (`IRVar` / `IRConst`) to
 * ANY builtin `B` never executes `B` and never fails, hoisting invariant
 * partial applications immediately outside the enclosing callable function or
 * recursive loop is always sound, eliminates per-call/per-iteration CEK
 * allocation steps, and keeps the hoisted binding right next to its user
 * (1-byte de Bruijn index).
 */
export function hoistLoopInvariantPartialBuiltinsAndReturnRoot( root: IRTerm ): IRTerm
{
    for( let round = 0; round < 6; round++ )
    {
        const defs = collectBuiltinDefs( root );
        const closures: IRFunc[] = [];
        collectCallableClosures( root, closures );
        const multiplicities = computeClosureMultiplicities( root, closures );
        let changed = false;

        for( const fn of closures )
        {
            // Skip stale detached nodes
            if( fn !== root && fn.parent === undefined ) continue;

            // Unwrap multi-lambda header `λa. λb. body` so we hoist outside the
            // entire curried function entry rather than between its parameters.
            const outerParams = new Set<symbol>();
            let innerBody: IRTerm = fn;
            while( innerBody instanceof IRFunc )
            {
                for( const p of innerBody.params ) outerParams.add( p );
                innerBody = innerBody.body;
            }

            // Collect all variables bound anywhere inside `fn` (header + inner lambdas)
            const boundInFn = new Set<symbol>( outerParams );
            collectBoundSymbols( innerBody, boundInFn );

            const callEstimate = multiplicities.get( fn ) ?? 1;
            const minCount = callEstimate >= 3 ? 1 : 2;

            // Find maximal invariant under-saturated partial builtin applications in `innerBody`
            const candsByKey = new Map<string, IRApp[]>();
            const symIds = new Map<symbol, number>();
            let nextSymId = 1;
            const symKey = ( s: symbol ): number => {
                let id = symIds.get( s );
                if( id === undefined ) { id = nextSymId++; symIds.set( s, id ); }
                return id;
            };

            const stack: IRTerm[] = [ innerBody ];
            while( stack.length > 0 )
            {
                const t = stack.pop()!;
                if( t instanceof IRApp )
                {
                    if( isInvariantPartialBuiltin( t, defs, boundInFn ) )
                    {
                        const key = partialAppKey( t, symKey );
                        let list = candsByKey.get( key );
                        if( !list ) { list = []; candsByKey.set( key, list ); }
                        list.push( t );
                        continue; // maximal prefix — don't hoist inner sub-prefix separately
                    }
                }
                const children = t.children();
                for( let i = children.length - 1; i >= 0; i-- )
                {
                    stack.push( children[i] );
                }
            }

            const toHoist: Array<{ sym: symbol; term: IRApp; nodes: IRApp[] }> = [];
            for( const nodes of candsByKey.values() )
            {
                if( nodes.length < minCount ) continue;
                // Ensure every node is still attached and not nested inside another
                const live = nodes.filter( n => n.parent !== undefined );
                if( live.length < minCount ) continue;
                const sym = Symbol("pb");
                toHoist.push({ sym, term: live[0].clone() as IRApp, nodes: live });
            }

            if( toHoist.length === 0 ) continue;

            for( const { sym, nodes } of toHoist )
            {
                for( const n of nodes )
                {
                    if( n.parent ) _modifyChildFromTo( n.parent, n, new IRVar( sym ) );
                }
            }

            // Wrap `fn` immediately outside with the newly hoisted partial builtins
            const parent = fn.parent;
            let wrapped: IRTerm = fn;
            if( toHoist.length >= 3 )
            {
                wrapped = new IRCase(
                    new IRConstr( 0, toHoist.map( h => h.term ) ),
                    [ new IRFunc( toHoist.map( h => h.sym ), fn ) ]
                );
            }
            else
            {
                for( let i = toHoist.length - 1; i >= 0; i-- )
                {
                    wrapped = new IRApp(
                        new IRFunc( [ toHoist[i].sym ], wrapped ),
                        toHoist[i].term
                    );
                }
            }

            if( parent ) _modifyChildFromTo( parent, fn, wrapped );
            else root = wrapped;

            changed = true;
        }

        if( !changed ) break;
    }

    return root;
}

/**
 * Resolve every let-bound variable (`IRApp(IRFunc)` and `IRCase(IRConstr 0, [IRFunc])`)
 * whose RHS is a bare builtin or an under-saturated partial application of a builtin.
 */
function collectBuiltinDefs( root: IRTerm ): Map<symbol, BuiltinVarInfo>
{
    const bindings: Array<[ symbol, IRTerm ]> = [];
    const stack: IRTerm[] = [ root ];

    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if(
            t instanceof IRCase
            && t.constrTerm instanceof IRConstr
            && Number( t.constrTerm.index ) === 0
            && t.continuations.length === 1
            && t.continuations[0] instanceof IRFunc
        ) {
            const fn = t.continuations[0];
            const fields = t.constrTerm.fields;
            if( fn.params.length === fields.length )
            {
                for( let i = 0; i < fields.length; i++ )
                {
                    bindings.push([ fn.params[i], fields[i] ]);
                }
            }
        }
        else if(
            t instanceof IRApp
            && t.fn instanceof IRFunc
            && t.fn.params.length === 1
        ) {
            bindings.push([ t.fn.params[0], t.arg ]);
        }
        for( const c of t.children() ) stack.push( c );
    }

    const defs = new Map<symbol, BuiltinVarInfo>();
    let progress = true;
    while( progress )
    {
        progress = false;
        for( const [ sym, rhs ] of bindings )
        {
            if( defs.has( sym ) ) continue;
            const info = resolveBuiltinSpine( rhs, defs );
            if( info && info.applied < info.arity )
            {
                defs.set( sym, info );
                progress = true;
            }
        }
    }
    return defs;
}

function resolveBuiltinSpine( term: IRTerm, defs: ReadonlyMap<symbol, BuiltinVarInfo> ): BuiltinVarInfo | undefined
{
    if( term instanceof IRNative )
    {
        if( isForcedNativeTag( term.tag ) ) return undefined;
        const arity = BUILTIN_ARITY.get( term.tag );
        if( typeof arity !== "number" ) return undefined;
        return { tag: term.tag, applied: 0, arity };
    }
    if( term instanceof IRVar )
    {
        return defs.get( term.name );
    }
    if( term instanceof IRApp )
    {
        let cur: IRTerm = term;
        let argc = 0;
        while( cur instanceof IRApp )
        {
            argc++;
            cur = cur.fn;
        }
        const base = resolveBuiltinSpine( cur, defs );
        if( !base ) return undefined;
        if( base.applied + argc > base.arity ) return undefined;
        return { tag: base.tag, applied: base.applied + argc, arity: base.arity };
    }
    return undefined;
}

function isInvariantPartialBuiltin(
    node: IRApp,
    defs: ReadonlyMap<symbol, BuiltinVarInfo>,
    boundInFn: ReadonlySet<symbol>
): boolean
{
    let cur: IRTerm = node;
    let argc = 0;
    while( cur instanceof IRApp )
    {
        if( hasTracePoints( cur ) ) return false;
        const arg = cur.arg;
        if( hasTracePoints( arg ) ) return false;
        if( arg instanceof IRVar )
        {
            if( boundInFn.has( arg.name ) ) return false;
        }
        else if( !( arg instanceof IRConst ) )
        {
            return false;
        }
        argc++;
        cur = cur.fn;
    }

    if( hasTracePoints( cur ) ) return false;
    if( cur instanceof IRVar )
    {
        if( boundInFn.has( cur.name ) ) return false;
        const info = defs.get( cur.name );
        if( !info ) return false;
        return info.applied + argc < info.arity;
    }
    if( cur instanceof IRNative )
    {
        if( isForcedNativeTag( cur.tag ) ) return false;
        const arity = BUILTIN_ARITY.get( cur.tag );
        return typeof arity === "number" && argc < arity;
    }
    return false;
}

function partialAppKey( node: IRApp, symKey: ( s: symbol ) => number ): string
{
    const parts: string[] = [];
    let cur: IRTerm = node;
    while( cur instanceof IRApp )
    {
        const arg = cur.arg;
        if( arg instanceof IRVar ) parts.push( "V:" + symKey( arg.name ) );
        else if( arg instanceof IRConst ) parts.push( "C:" + irHashToHex( arg.hash ) );
        else parts.push( "?" );
        cur = cur.fn;
    }
    if( cur instanceof IRVar ) parts.push( "HV:" + symKey( cur.name ) );
    else if( cur instanceof IRNative ) parts.push( "HN:" + cur.tag );
    return parts.join( "|" );
}

function isImmediateLetOrCaseCont( fn: IRFunc ): boolean
{
    const p = fn.parent;
    if( !p ) return false;
    if( p instanceof IRApp && p.fn === fn ) return true;
    if( p instanceof IRCase && Array.from( p.continuations ).includes( fn ) ) return true;
    // Also skip inner lambdas of a curried lambda `λa. λb. body` (handled at outer `λa`),
    // but NOT a callable lambda that sits as the body of a let/case continuation (`let x = ... in λy. ...`)!
    if( p instanceof IRFunc && p.body === fn && !isImmediateLetOrCaseCont( p ) ) return true;
    return false;
}

function collectCallableClosures( root: IRTerm, out: IRFunc[] ): void
{
    // Post-order traversal so inner loops hoist before outer functions
    const stack: Array<{ node: IRTerm; visited: boolean }> = [ { node: root, visited: false } ];
    while( stack.length > 0 )
    {
        const top = stack.pop()!;
        const t = top.node;
        if( top.visited )
        {
            if( t instanceof IRFunc && !isImmediateLetOrCaseCont( t ) )
            {
                out.push( t );
            }
            continue;
        }
        stack.push({ node: t, visited: true });
        for( const c of t.children() ) stack.push({ node: c, visited: false });
    }
}

function collectBoundSymbols( node: IRTerm, out: Set<symbol> ): void
{
    const stack: IRTerm[] = [ node ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( t instanceof IRFunc )
        {
            for( const p of t.params ) out.add( p );
        }
        else if( t instanceof IRRecursive )
        {
            out.add( t.name );
        }
        for( const c of t.children() ) stack.push( c );
    }
}

/**
 * If `fn` is the final value of a let-binding RHS (possibly wrapped in local
 * `let`/`case-constr` setup bindings like `let k = ... in λx. ...`), return
 * the symbol bound to it.
 */
function findBoundSymbolForClosure( fn: IRFunc ): symbol | undefined
{
    let cur: IRTerm = fn;
    while( true )
    {
        const p: IRTerm | undefined = cur.parent;
        if( !p ) return undefined;

        if( p instanceof IRApp && p.arg === cur )
        {
            if( p.fn instanceof IRFunc && p.fn.params.length === 1 )
            {
                return p.fn.params[0];
            }
            return undefined;
        }
        if(
            p instanceof IRConstr
            && Number( p.index ) === 0
            && p.parent instanceof IRCase
            && p.parent.continuations.length === 1
            && p.parent.continuations[0] instanceof IRFunc
        ) {
            const idx = Array.from( p.fields ).indexOf( cur );
            const cont = p.parent.continuations[0];
            if( idx >= 0 && idx < cont.params.length ) return cont.params[idx];
            return undefined;
        }

        // Unwrap enclosing let/case-constr setup around `cur`:
        // `((λx. cur) rhs)` or `case (constr 0 [...]) [λ... cur]`
        if( p instanceof IRFunc && p.body === cur )
        {
            const gp: IRTerm | undefined = p.parent;
            if( gp instanceof IRApp && gp.fn === p )
            {
                cur = gp;
                continue;
            }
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

/**
 * Propagate static call-multiplicity across callable closures (capped at 4):
 *  - Self-recursive closures and closures passed directly to non-let combinators -> 4.
 *  - Entry/top-level spine body closure -> 1.
 *  - Every use of a bound closure `f` inside a callable closure `caller` contributes
 *    `Math.max(1, mult(caller))` calls to `f`; nested closures inherit their enclosing
 *    callable closure's multiplicity.
 *
 * A 1-arg partial builtin costs 3 nodes and breaks even at 3 calls (`3*(3-1) > 3+2`).
 */
function computeClosureMultiplicities( root: IRTerm, closures: readonly IRFunc[] ): Map<IRFunc, number>
{
    const closureSet = new Set<IRFunc>( closures );
    const mult = new Map<IRFunc, number>();
    const boundSym = new Map<IRFunc, symbol>();
    const symToClosure = new Map<symbol, IRFunc>();
    const enclosingClosure = new Map<IRFunc, IRFunc>();

    for( const fn of closures )
    {
        let init = 0;
        if( fn === root ) init = 1;
        else if( fn.params.length >= 1 && isSelfApplied( fn.body, fn.params[0] ) ) init = 4;

        const sym = findBoundSymbolForClosure( fn );
        if( sym !== undefined )
        {
            boundSym.set( fn, sym );
            symToClosure.set( sym, fn );
        }
        else if( fn !== root )
        {
            // Check if passed directly as an argument to a combinator (not a let) or entry body
            const p = fn.parent;
            if( p instanceof IRApp && p.arg === fn && !( p.fn instanceof IRFunc ) )
            {
                init = 4;
            }
            else if( init === 0 )
            {
                init = 1;
            }
        }

        let anc: IRTerm | undefined = fn.parent;
        while( anc !== undefined )
        {
            if( anc instanceof IRFunc && closureSet.has( anc ) )
            {
                enclosingClosure.set( fn, anc );
                break;
            }
            anc = anc.parent;
        }

        mult.set( fn, init );
    }

    // Record every caller context (`IRFunc | null`) for each use of a bound closure symbol
    const callers = new Map<IRFunc, Array<IRFunc | null>>();
    for( const fn of closures ) callers.set( fn, [] );

    const stack: Array<{ node: IRTerm; curClosure: IRFunc | null }> = [ { node: root, curClosure: null } ];
    while( stack.length > 0 )
    {
        const { node: t, curClosure } = stack.pop()!;
        if( t instanceof IRVar )
        {
            const target = symToClosure.get( t.name );
            if( target !== undefined ) callers.get( target )!.push( curClosure );
            continue;
        }
        const nextClosure = ( t instanceof IRFunc && closureSet.has( t ) ) ? t : curClosure;
        for( const c of t.children() ) stack.push({ node: c, curClosure: nextClosure });
    }

    // Fixed-point propagation (monotone, bounded by 4 -> converges in <= 6 passes)
    for( let iter = 0; iter < 6; iter++ )
    {
        let changed = false;
        for( const fn of closures )
        {
            let m = mult.get( fn )!;
            const enc = enclosingClosure.get( fn );
            if( enc !== undefined )
            {
                const em = mult.get( enc )!;
                if( em > m ) m = em;
            }
            const uses = callers.get( fn )!;
            if( uses.length > 0 )
            {
                let sum = 0;
                for( const c of uses )
                {
                    sum += c === null ? 1 : Math.max( 1, mult.get( c )! );
                    if( sum >= 4 ) { sum = 4; break; }
                }
                if( sum > m ) m = sum;
            }
            if( m > 4 ) m = 4;
            if( m !== mult.get( fn )! )
            {
                mult.set( fn, m );
                changed = true;
            }
        }
        if( !changed ) break;
    }

    return mult;
}

function isSelfApplied( body: IRTerm, selfSym: symbol ): boolean
{
    const stack: IRTerm[] = [ body ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if(
            t instanceof IRApp
            && t.fn instanceof IRVar && t.fn.name === selfSym
            && t.arg instanceof IRVar && t.arg.name === selfSym
        ) return true;
        if(
            t instanceof IRCase
            && t.continuations.length === 1
            && t.continuations[0] instanceof IRVar
            && t.continuations[0].name === selfSym
            && t.constrTerm instanceof IRConstr
            && t.constrTerm.fields.length >= 1
            && t.constrTerm.fields[0] instanceof IRVar
            && t.constrTerm.fields[0].name === selfSym
        ) return true;
        for( const c of t.children() ) stack.push( c );
    }
    return false;
}
