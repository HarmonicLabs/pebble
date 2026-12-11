import { IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConst } from "../../IRNodes/IRConst";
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

    function isReusableLambda( node: IRTerm ): boolean
    {
        if( node instanceof IRRecursive ) return true;
        if( !( node instanceof IRFunc ) ) return false;
        if( node.parent === undefined ) return false;
        // Immediate let-redex `(\x -> body) rhs` or direct IRCase continuation runs once
        if( node.parent instanceof IRApp && node.parent.fn === node ) return false;
        if( node.parent instanceof IRCase && node.parent.constrTerm !== node ) return false;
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
            if( !inRepeatedScope && count < 2 ) continue;
        }

        if( isClosed && isClosedIRTerm( node ) )
        {
            _modifyChildFromTo(
                parent,
                node,
                new IRHoisted( node, { forceHoist: inRepeatedScope } )
            );
            changed = true;
        }
        else if( inRepeatedScope )
        {
            // Invariant over an enclosing loop/reusable function: bind once outside it.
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
