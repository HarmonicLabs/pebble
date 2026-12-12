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
            if( callEstimate <= 1 ) continue;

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
                // Hoisting a single-occurrence `nArgs`-argument partial adds ~4.5 flat bytes
                // (~68 lovelace ref + 1 startup step ≈ 75 lovelace) and saves `3 * nArgs` CEK
                // steps (~20.8 * nArgs lovelace) on each of the `(callEstimate - 1)` extra calls:
                //  - nArgs >= 2 (~41.5 lv/call): breaks even at callEstimate >= 4.
                //  - nArgs === 1 (~20.8 lv/call): breaks even at callEstimate >= 6.
                // Multi-occurrence partials (>= 2) shrink AST size too and always win at >= 2 calls.
                const sampleArgs = countDirectAppArgs( nodes[0] );
                const minCount =
                    ( sampleArgs >= 2 && callEstimate >= 4 ) || callEstimate >= 6
                        ? 1
                        : 2;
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

function countDirectAppArgs( node: IRApp ): number
{
    let cur: IRTerm = node;
    let argc = 0;
    while( cur instanceof IRApp )
    {
        argc++;
        cur = cur.fn;
    }
    return argc;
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

/**
 * Collect callable closures in post-order (inner before outer) using exact
 * top-down application-surplus tracking.
 *
 * A lambda `IRFunc(params, body)` is immediately beta-reduced (a let-continuation,
 * NOT a callable closure) whenever `surplusArgs >= params.length` — including
 * interleaved curried let-redexes like `((λh1. ((λh2. λh3. entry) v2)) v1) v3`
 * where outer applications feed directly through inner let-bindings.
 */
function collectCallableClosures( root: IRTerm, out: IRFunc[] ): void
{
    interface Frame {
        readonly node: IRTerm;
        readonly surplusArgs: number;
        readonly inCurriedHeader: boolean;
        readonly isCaseCont: boolean;
        visited: boolean;
    }

    const stack: Frame[] = [{
        node: root,
        surplusArgs: 0,
        inCurriedHeader: false,
        isCaseCont: false,
        visited: false,
    }];

    while( stack.length > 0 )
    {
        const frame = stack[stack.length - 1];
        const t = frame.node;
        if( frame.visited )
        {
            stack.pop();
            if(
                t instanceof IRFunc
                && !frame.isCaseCont
                && !frame.inCurriedHeader
                && frame.surplusArgs < Math.max( 1, t.params.length )
            ) {
                out.push( t );
            }
            continue;
        }
        frame.visited = true;

        if( t instanceof IRApp )
        {
            // Push arg first so fn is processed first (post-order order doesn't care between siblings)
            stack.push({ node: t.arg, surplusArgs: 0, inCurriedHeader: false, isCaseCont: false, visited: false });
            stack.push({ node: t.fn, surplusArgs: frame.surplusArgs + 1, inCurriedHeader: false, isCaseCont: false, visited: false });
            continue;
        }

        if( t instanceof IRFunc )
        {
            const arity = Math.max( 1, t.params.length );
            if( frame.isCaseCont )
            {
                // Case continuation consumes the scrutinee's constructor fields; any surplus
                // args applied to the `case` expression pass straight through to `t.body`.
                stack.push({
                    node: t.body,
                    surplusArgs: frame.surplusArgs,
                    inCurriedHeader: false,
                    isCaseCont: false,
                    visited: false,
                });
            }
            else if( frame.surplusArgs >= arity )
            {
                // Immediately beta-reduced let-continuation: consume `arity` args and
                // propagate the remaining surplus into `t.body`.
                stack.push({
                    node: t.body,
                    surplusArgs: frame.surplusArgs - arity,
                    inCurriedHeader: false,
                    isCaseCont: false,
                    visited: false,
                });
            }
            else
            {
                // Callable closure (or inner curried lambda of one): inner direct lambdas
                // are part of this closure's curried header and must NOT be collected separately.
                stack.push({
                    node: t.body,
                    surplusArgs: 0,
                    inCurriedHeader: true,
                    isCaseCont: false,
                    visited: false,
                });
            }
            continue;
        }

        if( t instanceof IRCase )
        {
            const conts = t.continuations;
            for( let i = conts.length - 1; i >= 0; i-- )
            {
                const c = conts[i];
                stack.push({
                    node: c,
                    surplusArgs: frame.surplusArgs,
                    inCurriedHeader: false,
                    isCaseCont: c instanceof IRFunc,
                    visited: false,
                });
            }
            stack.push({
                node: t.constrTerm,
                surplusArgs: 0,
                inCurriedHeader: false,
                isCaseCont: false,
                visited: false,
            });
            continue;
        }

        const children = t.children();
        for( let i = children.length - 1; i >= 0; i-- )
        {
            stack.push({
                node: children[i],
                surplusArgs: 0,
                inCurriedHeader: false,
                isCaseCont: false,
                visited: false,
            });
        }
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
            // Direct single-arg let `((λp. body) cur)` or first arg of multi-param `IRFunc`:
            if( p.fn instanceof IRFunc && p.fn.params.length >= 1 )
            {
                return p.fn.params[0];
            }
            // Curried multi-arg redex `(((λp0 p1 ... pk. body) a0) a1) ... ak`:
            // count how many applications sit to the left of `p` before reaching an `IRFunc`.
            let leftFn: IRTerm = p.fn;
            let argIdx = 1;
            while( leftFn instanceof IRApp )
            {
                argIdx++;
                leftFn = leftFn.fn;
            }
            if( leftFn instanceof IRFunc && argIdx < leftFn.params.length )
            {
                return leftFn.params[argIdx];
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
 * Propagate static call-multiplicity across callable closures (capped at 16):
 *  - Self-recursive closures and closures passed directly to non-let combinators -> 16.
 *  - Entry/top-level spine body closure -> 1.
 *  - Every use of a bound closure `f` inside a callable closure `caller` contributes
 *    `Math.max(1, mult(caller))` calls to `f`; nested closures inherit their enclosing
 *    callable closure's multiplicity.
 */
function computeClosureMultiplicities( root: IRTerm, closures: readonly IRFunc[] ): Map<IRFunc, number>
{
    const MAX_MULT = 16;
    const closureSet = new Set<IRFunc>( closures );
    const mult = new Map<IRFunc, number>();
    const boundSym = new Map<IRFunc, symbol>();
    const symToClosure = new Map<symbol, IRFunc>();
    const enclosingClosure = new Map<IRFunc, IRFunc>();

    for( const fn of closures )
    {
        let init = 0;
        if( fn === root ) init = 1;
        else if( fn.params.length >= 1 && isSelfApplied( fn.body, fn.params[0] ) ) init = MAX_MULT;

        const sym = findBoundSymbolForClosure( fn );
        if( sym !== undefined )
        {
            boundSym.set( fn, sym );
            symToClosure.set( sym, fn );
        }
        else if( fn !== root && init === 0 )
        {
            // Anonymous closure passed as an argument to a combinator (e.g. `compose24`, `list.map`)
            // or returned as a factory result: only treat as hot when NOT nested inside a hot closure
            // (inside a hot closure, an anonymous callback argument is typically a 1-shot CPS
            // continuation, so hoisting single-use partials from it into the enclosing closure adds
            // let-allocation steps on every call without reducing evaluation count).
            const p = fn.parent;
            if( p instanceof IRApp && p.arg === fn && !( p.fn instanceof IRFunc ) )
            {
                init = 1;
            }
            else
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

        // If `fn` is an anonymous closure:
        // - If nested inside another closure `enc`:
        //   - If `fn` is in return position of `enc` (curried factory like `\k -> \x -> ...`),
        //     the returned closure may be called many times -> `MAX_MULT`.
        //   - If `fn` is passed as an argument to a call inside `enc` (1-shot CPS callback),
        //     keep `init = 1` so we don't allocate single-use partial apps on every `enc` call!
        // - If at top-level (no enclosing closure) and passed to a combinator, allow `MAX_MULT`.
        if( sym === undefined && fn !== root && init === 1 )
        {
            const enc = enclosingClosure.get( fn );
            if( enc === undefined )
            {
                const p = fn.parent;
                if( p instanceof IRApp && p.arg === fn && !( p.fn instanceof IRFunc ) )
                {
                    init = MAX_MULT;
                }
            }
            else if( isInReturnPositionOf( fn, enc ) )
            {
                init = MAX_MULT;
            }
        }

        mult.set( fn, init );
    }

    // Also map let-bound partial applications of closures (e.g. `let cascP = makeCasc(k0, ...)`
    // where `makeCasc` is in `symToClosure`) back to their underlying closure so calls to
    // `cascP` propagate call multiplicity into `makeCasc`.
    {
        const letBindings: Array<[ symbol, IRTerm ]> = [];
        const bStack: IRTerm[] = [ root ];
        while( bStack.length > 0 )
        {
            const t = bStack.pop()!;
            if( t instanceof IRApp && t.fn instanceof IRFunc && t.fn.params.length === 1 )
            {
                letBindings.push([ t.fn.params[0], t.arg ]);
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
                for( let i = 0; i < n; i++ ) letBindings.push([ params[i], fields[i] ]);
            }
            for( const c of t.children() ) bStack.push( c );
        }
        let addedAlias = true;
        while( addedAlias )
        {
            addedAlias = false;
            for( const [ sym, rhs ] of letBindings )
            {
                if( symToClosure.has( sym ) ) continue;
                let head: IRTerm = rhs;
                while( head instanceof IRApp ) head = head.fn;
                if(
                    head instanceof IRCase
                    && head.constrTerm instanceof IRConstr
                    && Number( head.constrTerm.index ) === 0
                    && head.continuations.length === 1
                ) {
                    head = head.continuations[0];
                }
                if( head instanceof IRVar )
                {
                    const target = symToClosure.get( head.name );
                    if( target !== undefined )
                    {
                        symToClosure.set( sym, target );
                        addedAlias = true;
                    }
                }
            }
        }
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

    // Fixed-point propagation of *local* call multiplicity per allocation of `fn`
    // (capped at MAX_MULT). Notice we intentionally do NOT inherit `mult(enclosingClosure)`:
    // hoisting a single-use partial out of `fn` right into `enclosingClosure` still executes
    // once per invocation of `enclosingClosure` while paying extra let-binding overhead!
    for( let iter = 0; iter < 6; iter++ )
    {
        let changed = false;
        for( const fn of closures )
        {
            let m = mult.get( fn )!;
            const enc = enclosingClosure.get( fn );
            const uses = callers.get( fn )!;
            if( uses.length > 0 )
            {
                let sum = 0;
                for( const c of uses )
                {
                    if( c === null || c === enc ) sum += 1;
                    else sum += Math.max( 1, mult.get( c )! );
                    if( sum >= MAX_MULT ) { sum = MAX_MULT; break; }
                }
                if( sum > m ) m = sum;
            }
            if( m > MAX_MULT ) m = MAX_MULT;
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

function isInReturnPositionOf( fn: IRFunc, enc: IRFunc ): boolean
{
    let cur: IRTerm = fn;
    while( cur !== enc )
    {
        const p: IRTerm | undefined = cur.parent;
        if( !p ) return false;
        if( p === enc ) return enc.body === cur;
        // Step up through enclosing `let` / `case-constr` wrapper bodies
        if( p instanceof IRFunc && p.body === cur )
        {
            const gp: IRTerm | undefined = p.parent;
            if( gp === enc ) return enc.body === p;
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
            if( gp instanceof IRFunc && gp.body === p )
            {
                cur = p;
                continue;
            }
        }
        return false;
    }
    return false;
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
