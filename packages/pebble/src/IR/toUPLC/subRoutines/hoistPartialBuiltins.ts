import { IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConst } from "../../IRNodes/IRConst";
import { IRConstr } from "../../IRNodes/IRConstr";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRHoisted } from "../../IRNodes/IRHoisted";
import { IRLetted } from "../../IRNodes/IRLetted";
import { IRNative } from "../../IRNodes/IRNative";
import { IRNativeTag } from "../../IRNodes/IRNative/IRNativeTag";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRVar } from "../../IRNodes/IRVar";
import { IRTerm } from "../../IRTerm";
import { isClosedIRTerm } from "../../utils/isClosedIRTerm";
import { irMeta } from "../../sourceMap/irRanges";
import { _modifyChildFromTo } from "../_internal/_modifyChildFromTo";
import { BUILTIN_ARITY } from "../_internal/builtinInfo";
import { isForcedNativeTag } from "../../IRNodes/IRNative/isForcedNative";

function isAtomicValue( t: IRTerm ): boolean
{
    if( irMeta( t ).tracePoints?.length ) return false;
    return t instanceof IRConst || t instanceof IRVar || t instanceof IRHoisted;
}

interface PartialMatch {
    tag: IRNativeTag;
    nArgs: number;
    varSyms: symbol[];
}

function matchPartialBuiltin( node: IRApp ): PartialMatch | undefined
{
    let cur: IRTerm = node;
    let nArgs = 0;
    const varSyms: symbol[] = [];
    while( cur instanceof IRApp )
    {
        if( irMeta( cur ).tracePoints?.length ) return undefined;
        if( !isAtomicValue( cur.arg ) ) return undefined;
        if( cur.arg instanceof IRVar ) varSyms.push( cur.arg.name );
        nArgs++;
        cur = cur.fn instanceof IRHoisted ? cur.fn.hoisted : cur.fn;
    }
    if( !( cur instanceof IRNative ) ) return undefined;
    if( isForcedNativeTag( cur.tag ) ) return undefined;
    if( irMeta( cur ).tracePoints?.length ) return undefined;
    const arity = BUILTIN_ARITY.get( cur.tag );
    if( typeof arity !== "number" || arity < 2 || nArgs >= arity ) return undefined;
    return { tag: cur.tag, nArgs, varSyms };
}

/**
 * Runs on the drained IR tree (after initial `handleLetted` + `handleHoisted`),
 * so the tree is compact (O(program size)) and all hoisted/global constants are
 * already plain `IRVar`s.
 *
 * Hoists under-saturated partial applications of pure builtins when:
 *  - All args are `IRConst` (closed) and the prefix is repeated >= 2 times or
 *    inside a loop/reusable function -> wrapped in `IRHoisted`.
 *  - Args include `IRVar`s bound strictly outside an enclosing loop/reusable
 *    function -> wrapped in `IRLetted` (floated above the loop/function by
 *    `handleLettedAndReturnRoot`).
 *
 * Returns `true` if any partial application was wrapped.
 */
export function hoistPartialBuiltins( root: IRTerm ): boolean
{
    const hashCounts = new Map<string, number>();
    // Map each bound symbol to the enclosing "repeated-scope depth" at which it is bound.
    // A partial app at repeatedDepth D whose vars are all bound at depth < D is invariant
    // across at least one enclosing loop or reusable function!
    const symBindDepth = new Map<symbol, number>();
    const symOrder = new Map<symbol, number>();
    let nextSymOrd = 0;
    const recordBinder = ( s: symbol, depth: number ) => {
        symBindDepth.set( s, depth );
        if( !symOrder.has( s ) ) symOrder.set( s, nextSymOrd++ );
    };

    interface Candidate {
        node: IRApp;
        hashKey: string;
        nArgs: number;
        varSyms: symbol[];
        repeatedDepth: number;
    }
    const candidates: Candidate[] = [];

    // Collect once-evaluated entry lambdas (e.g. validator entrypoint sitting at the
    // end of the top-level let-spine) so their bodies are NOT treated as repeated scopes.
    const entryLambdas = new Set<IRTerm>();
    {
        let cur: IRTerm | undefined = root;
        while( cur )
        {
            if( cur instanceof IRFunc )
            {
                entryLambdas.add( cur );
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
                    if( nApps < head.params.length ) entryLambdas.add( head );
                    cur = head.body;
                    continue;
                }
            }
            break;
        }
    }

    // Count syntactic variable references across the tree so that single-use
    // let-bound helper lambdas (`let f = \x -> ... in ... f ...` where `f` is
    // called once and will be inlined downstream) are NOT treated as repeated
    // hot scopes that hoist one-shot partial builtins onto the outer spine.
    const varRefCounts = new Map<symbol, number>();
    {
        const stack: IRTerm[] = [ root ];
        while( stack.length > 0 )
        {
            const t = stack.pop()!;
            if( t instanceof IRVar )
            {
                varRefCounts.set( t.name, ( varRefCounts.get( t.name ) ?? 0 ) + 1 );
                continue;
            }
            for( const c of t.children() ) stack.push( c );
        }
    }

    function isReusableLambda( node: IRTerm ): boolean
    {
        if( node instanceof IRRecursive ) return true;
        if( !( node instanceof IRFunc ) ) return false;
        if( node.parent === undefined || entryLambdas.has( node ) ) return false;
        // Immediate let-redex `(\x -> body) rhs` or direct IRCase continuation runs once
        if( node.parent instanceof IRApp && node.parent.fn === node ) return false;
        if( node.parent instanceof IRCase && node.parent.constrTerm !== node ) return false;
        // Single-use let-bound lambda `(\f -> ... f ...) (\x -> ...)` runs at most once
        // (unless the single use is itself inside an enclosing repeated scope, in which
        // case `repeatedDepth > 0` already propagates into `node`!).
        if(
            node.parent instanceof IRApp
            && node.parent.arg === node
            && node.parent.fn instanceof IRFunc
            && node.parent.fn.params.length === 1
            && ( varRefCounts.get( node.parent.fn.params[0] ) ?? 0 ) <= 1
        ) {
            return false;
        }
        if(
            node.parent instanceof IRConstr
            && Number( node.parent.index ) === 0
            && node.parent.parent instanceof IRCase
            && node.parent.parent.constrTerm === node.parent
            && node.parent.parent.continuations.length === 1
            && node.parent.parent.continuations[0] instanceof IRFunc
        ) {
            const fn = node.parent.parent.continuations[0];
            let idx = -1;
            const fields = node.parent.fields;
            for( let i = 0; i < fields.length; i++ )
            {
                if( fields[i] === node ) { idx = i; break; }
            }
            if( idx >= 0 && idx < fn.params.length && ( varRefCounts.get( fn.params[idx] ) ?? 0 ) <= 1 )
            {
                return false;
            }
        }
        return true;
    }

    function atomRank( t: IRTerm ): number
    {
        if( irMeta( t ).tracePoints?.length ) return Number.POSITIVE_INFINITY;
        if( t instanceof IRConst ) return -1;
        if( t instanceof IRVar ) return symBindDepth.get( t.name ) ?? Number.POSITIVE_INFINITY;
        return Number.POSITIVE_INFINITY;
    }

    function maybeSwapCommutativePair( appB: IRApp, appA: IRApp, repeatedDepth: number ): void
    {
        if(
            irMeta( appB ).tracePoints?.length
            || irMeta( appA ).tracePoints?.length
        ) return;
        const a = appA.arg;
        const b = appB.arg;
        const rankB = atomRank( b );
        if( rankB === Number.POSITIVE_INFINITY ) return;
        // Only swap if `b` is actually hoistable (constant or bound strictly outside
        // the current repeated scope) — never perturb local-variable order like `acc + i`.
        if( rankB !== -1 && rankB >= repeatedDepth ) return;
        const rankA = atomRank( a );
        const shouldSwap =
            rankB < rankA
            || (
                rankB === rankA
                && a instanceof IRVar
                && b instanceof IRVar
                && ( symOrder.get( b.name ) ?? Number.POSITIVE_INFINITY ) < ( symOrder.get( a.name ) ?? Number.POSITIVE_INFINITY )
            );
        if( !shouldSwap ) return;
        const newA = b.clone();
        const newB = a.clone();
        _modifyChildFromTo( appA, a, newA );
        _modifyChildFromTo( appB, b, newB );
    }

    function tryCanonicalizeCommutative( node: IRApp, repeatedDepth: number ): void
    {
        if( !( node.fn instanceof IRApp ) ) return;
        const app1 = node.fn;
        const head1 = app1.fn instanceof IRHoisted ? app1.fn.hoisted : app1.fn;
        if(
            head1 instanceof IRNative
            && (
                head1.tag === IRNativeTag.addInteger
                || head1.tag === IRNativeTag.multiplyInteger
                || head1.tag === IRNativeTag.equalsInteger
                || head1.tag === IRNativeTag.equalsByteString
            )
        ) {
            maybeSwapCommutativePair( node, app1, repeatedDepth );
            return;
        }
        if( app1.fn instanceof IRApp )
        {
            const app0 = app1.fn;
            const head0 = app0.fn instanceof IRHoisted ? app0.fn.hoisted : app0.fn;
            if(
                head0 instanceof IRNative
                && (
                    head0.tag === IRNativeTag.andByteString
                    || head0.tag === IRNativeTag.orByteString
                    || head0.tag === IRNativeTag.xorByteString
                )
            ) {
                maybeSwapCommutativePair( node, app1, repeatedDepth );
            }
        }
    }

    function scan( node: IRTerm, repeatedDepth: number ): void
    {
        if( node instanceof IRApp )
        {
            tryCanonicalizeCommutative( node, repeatedDepth );
            const match = matchPartialBuiltin( node );
            if( match )
            {
                const hashKey = node.hash;
                hashCounts.set( hashKey, ( hashCounts.get( hashKey ) ?? 0 ) + 1 );
                candidates.push({
                    node,
                    hashKey,
                    nArgs: match.nArgs,
                    varSyms: match.varSyms,
                    repeatedDepth,
                });
            }
            scan( node.fn, repeatedDepth );
            scan( node.arg, repeatedDepth );
            return;
        }

        const nextDepth = repeatedDepth + ( isReusableLambda( node ) ? 1 : 0 );
        if( node instanceof IRFunc )
        {
            for( const p of node.params ) recordBinder( p, nextDepth );
        }
        else if( node instanceof IRRecursive )
        {
            recordBinder( node.name, nextDepth );
        }

        for( const child of node.children() )
        {
            scan( child, nextDepth );
        }
    }

    scan( root, 0 );

    if( candidates.length === 0 ) return false;

    // For cold (non-repeated-scope) partial builtins, sum-of-occurrences across
    // mutually-exclusive `IRCase` arms overstates dynamic execution count:
    // hoisting `equalsInteger 4` that appears once in each of 3 disjoint arms
    // adds 5 CEK steps unconditionally at startup while saving at most 2 steps
    // on the taken arm. Compute the maximum number of times each hashKey can
    // execute on a SINGLE execution path (max across IRCase continuations).
    const candidateKeyByNode = new Map<IRTerm, string>();
    for( const c of candidates ) candidateKeyByNode.set( c.node, c.hashKey );

    function computeMaxPathCounts( start: IRTerm ): Map<string, number>
    {
        // Iterative post-order traversal (deep chains can exceed the JS call stack: PEBBLE_BUGS 95).
        const nodes: IRTerm[] = [ start ];
        const visited: boolean[] = [ false ];
        const results = new Map<IRTerm, Map<string, number>>();

        while( nodes.length > 0 )
        {
            const top = nodes.length - 1;
            const node = nodes[ top ];
            if( !visited[ top ] )
            {
                visited[ top ] = true;
                if( node instanceof IRCase )
                {
                    nodes.push( node.constrTerm );
                    visited.push( false );
                    for( let i = node.continuations.length - 1; i >= 0; i-- )
                    {
                        nodes.push( node.continuations[ i ] );
                        visited.push( false );
                    }
                }
                else
                {
                    const ch = node.children();
                    for( let i = ch.length - 1; i >= 0; i-- )
                    {
                        nodes.push( ch[ i ] );
                        visited.push( false );
                    }
                }
                continue;
            }

            nodes.pop();
            visited.pop();

            const acc = new Map<string, number>();
            const ownKey = candidateKeyByNode.get( node );
            if( ownKey !== undefined ) acc.set( ownKey, 1 );

            if( node instanceof IRCase )
            {
                const scrutMap = results.get( node.constrTerm );
                results.delete( node.constrTerm );
                if( scrutMap )
                {
                    for( const [ k, v ] of scrutMap ) acc.set( k, ( acc.get( k ) ?? 0 ) + v );
                }
                const armMax = new Map<string, number>();
                for( const cont of node.continuations )
                {
                    const cm = results.get( cont );
                    results.delete( cont );
                    if( !cm ) continue;
                    for( const [ k, v ] of cm )
                    {
                        const prev = armMax.get( k ) ?? 0;
                        if( v > prev ) armMax.set( k, v );
                    }
                }
                for( const [ k, v ] of armMax ) acc.set( k, ( acc.get( k ) ?? 0 ) + v );
            }
            else
            {
                for( const child of node.children() )
                {
                    const cm = results.get( child );
                    results.delete( child );
                    if( !cm ) continue;
                    for( const [ k, v ] of cm ) acc.set( k, ( acc.get( k ) ?? 0 ) + v );
                }
            }

            if( acc.size > 0 ) results.set( node, acc );
        }

        return results.get( start ) ?? new Map<string, number>();
    }

    const maxPathCounts = computeMaxPathCounts( root );

    // Wrap smaller nArgs first (e.g. `andByteString False` before `andByteString False MASK`)
    // so shared 1-arg flag prefixes are deduplicated across all 2-arg mask applications.
    candidates.sort( ( a, b ) => a.nArgs - b.nArgs );

    let changed = false;

    for( const { node, hashKey, nArgs, varSyms, repeatedDepth } of candidates )
    {
        const parent = node.parent;
        if( !parent || parent instanceof IRHoisted || parent instanceof IRLetted ) continue;

        const isClosed = varSyms.length === 0;
        const allVarsInvariant = varSyms.every( s => ( symBindDepth.get( s ) ?? repeatedDepth ) < repeatedDepth );
        const inRepeatedScope = repeatedDepth > 0 && allVarsInvariant;
        const count = hashCounts.get( hashKey ) ?? 0;
        const pathCount = maxPathCounts.get( hashKey ) ?? 0;

        // Check if parent is also a hoistable partial application extending this node
        const parentIsAlsoPartial =
            parent instanceof IRApp
            && parent.fn === node
            && matchPartialBuiltin( parent ) !== undefined;

        if( parentIsAlsoPartial )
        {
            // Only split off an inner prefix (e.g. `andByteString False`) when it is
            // shared across multiple distinct outer applications.
            const parentCount = hashCounts.get( parent.hash ) ?? 0;
            if( !isClosed ) continue;
            if( count <= parentCount || count < 4 ) continue;
        }
        else
        {
            // Outside repeated scopes, hoisting a partial builtin costs ~5 CEK
            // startup steps and saves ~2 steps per dynamic call, so it only pays
            // off on CPU/mem when >= 3 calls can execute on a single path
            // (`pathCount >= 3`). Inside repeated scopes, `count >= 2` saves
            // CEK steps on every iteration.
            if( inRepeatedScope )
            {
                if( count < 2 ) continue;
            }
            else
            {
                if( pathCount < 3 ) continue;
            }
        }

        if( isClosed && isClosedIRTerm( node ) )
        {
            // Shared across multiple sites: wrap in `IRHoisted` with `forceHoist: false`
            // so `replaceHoistedWithLetted` lets `handleLetted` place it at the dominator
            // of its uses (right outside the loop/branch that uses it) instead of
            // forcing it to the global script root on every invocation.
            _modifyChildFromTo(
                parent,
                node,
                new IRHoisted( node, { forceHoist: false } )
            );
            changed = true;
        }
        else
        {
            // Loop/closure-invariant or multi-use partial application: bind via IRLetted.
            _modifyChildFromTo(
                parent,
                node,
                new IRLetted(
                    Symbol("partial_builtin"),
                    node,
                    { isClosed: false, forceHoist: true }
                )
            );
            changed = true;
        }
    }

    return changed;
}
