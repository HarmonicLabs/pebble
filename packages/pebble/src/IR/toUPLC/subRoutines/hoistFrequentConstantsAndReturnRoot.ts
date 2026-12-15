import { IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConst } from "../../IRNodes/IRConst";
import { IRConstr } from "../../IRNodes/IRConstr";
import { IRDelayed } from "../../IRNodes/IRDelayed";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRNative } from "../../IRNodes/IRNative";
import { IRNativeTag } from "../../IRNodes/IRNative/IRNativeTag";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRVar } from "../../IRNodes/IRVar";
import { IRTerm } from "../../IRTerm";
import { _modifyChildFromTo } from "../_internal/_modifyChildFromTo";
import { hasTracePoints } from "../_internal/builtinInfo";
import { lowestCommonAncestor } from "../_internal/lowestCommonAncestor";

/**
 * Exact flat bit-length estimate for a UPLC integer or bytestring constant.
 * (4 bits `con` tag + 6 bits type-tag list `[0]`/`[1]` + payload bits.)
 */
function constBitLength( c: IRConst ): number | undefined
{
    const val = c.value;
    if( typeof val === "bigint" )
    {
        const zz = val >= 0n ? val * 2n : -val * 2n - 1n;
        let bits = 0;
        let tmp = zz;
        while( tmp > 0n ) { bits++; tmp >>= 1n; }
        const bytes = Math.max( 1, Math.ceil( bits / 7 ) );
        return 10 + bytes * 8;
    }
    if( val instanceof Uint8Array )
    {
        if( val.length < 2 ) return undefined;
        const nChunks = Math.max( 1, Math.ceil( val.length / 255 ) );
        return 14 + ( val.length + nChunks + 1 ) * 8;
    }
    return undefined;
}

function constKey( c: IRConst ): string | undefined
{
    const val = c.value;
    if( typeof val === "bigint" ) return "I:" + val.toString();
    if( val instanceof Uint8Array )
    {
        if( val.length < 2 ) return undefined;
        let hex = "B:";
        for( let i = 0; i < val.length; i++ )
        {
            hex += val[i].toString( 16 ).padStart( 2, "0" );
        }
        return hex;
    }
    return undefined;
}

function isDirectLetRhs( c: IRConst ): boolean
{
    const p = c.parent;
    if( p instanceof IRApp && p.arg === c && p.fn instanceof IRFunc ) return true;
    if(
        p instanceof IRConstr
        && Number( p.index ) === 0
        && p.parent instanceof IRCase
        && p.parent.continuations.length === 1
        && p.parent.continuations[0] instanceof IRFunc
    ) return true;
    return false;
}

/**
 * Local/region-scoped frequent constant hoisting (generalized from `lodl-try2/post.py`
 * and `colll78-v2`):
 *
 * 1. First hoists constants that occur repeatedly INSIDE individual top-level
 *    definitions (bound privately RIGHT OUTSIDE that definition so every
 *    reference is 1-byte `dbn < 128`, never pinned to `dbn > 300` by an early
 *    startup user!).
 * 2. Then hoists remaining multi-byte constants (`>= 25` bits — i.e., integers
 *    outside `[-64, 63]` or bytestrings `>= 2` bytes) that repeat across the
 *    whole program with >= 24 bits net flat savings (even at 2-byte vars for
 *    large constants; 1-byte ints `-64..63` are ONLY hoisted locally inside a
 *    region so they never suffer 20-bit var encoding!).
 */
const MIN_SAVING_BITS = 12;
const VAR_BITS_1B = 12;
const BIND_OVERHEAD_BITS = 8;

function isTraceMessageConst( c: IRConst ): boolean
{
    // Recognizes `trace(msg, body)` or `trace(decodeUtf8(msg), body)` where `msg`
    // is a cold error/trace literal.
    let cur: IRTerm = c;
    if(
        cur.parent instanceof IRApp
        && cur.parent.arg === cur
        && cur.parent.fn instanceof IRNative
        && cur.parent.fn.tag === IRNativeTag.decodeUtf8
    ) {
        cur = cur.parent;
    }
    const p = cur.parent;
    if( p instanceof IRApp && p.arg === cur )
    {
        if( p.fn instanceof IRNative && p.fn.tag === IRNativeTag.trace ) return true;
        // `trace` may already be bound to an outer forced-builtin var, e.g. `((v_trace msg) body)`
        // where `body` is `error` (or `delay error`).
        if(
            p.parent instanceof IRApp
            && p.parent.fn === p
            && p.fn instanceof IRVar
        ) {
            const sib = p.parent.arg;
            if( sib.constructor.name === "IRError" ) return true;
            if( sib instanceof IRDelayed && sib.delayed.constructor.name === "IRError" ) return true;
        }
    }
    return false;
}

/**
 * Find the deepest `IRCase` branch strictly inside `region` that dominates all
 * `nodes` without entering any `IRRecursive`, `IRDelayed`, or reusable `IRFunc`.
 * Returns `undefined` when `nodes` span the top of `region` itself (so `region`
 * is the placement root).
 */
function findDominatorBranch( region: IRTerm, nodes: readonly IRConst[] ): IRTerm | undefined
{
    if( nodes.length === 0 ) return undefined;
    let lca: IRTerm | undefined = nodes[0];
    for( let i = 1; i < nodes.length; i++ )
    {
        if( !lca || lca === region ) return undefined;
        lca = lowestCommonAncestor( lca, nodes[i], region );
    }
    if( !lca || lca === region ) return undefined;

    // Climb from `lca` up to `region`, recording the highest `IRCase` branch
    // whose ancestors up to `region` do NOT include any loop/reusable closure.
    const chain: IRTerm[] = [];
    let cur: IRTerm | undefined = lca;
    while( cur && cur !== region )
    {
        chain.push( cur );
        cur = cur.parent as IRTerm | undefined;
    }
    if( cur !== region ) return undefined;

    // Walk top-down from just below `region` towards `lca`. Stop before entering
    // any `IRRecursive`, `IRDelayed`, or non-single-shot `IRFunc` (other than the
    // outermost entry lambda chain).
    let bestBranch: IRTerm | undefined = undefined;
    let passedBranch = false;
    for( let i = chain.length - 1; i >= 0; i-- )
    {
        const n = chain[i];
        const p = n.parent;
        if( n instanceof IRRecursive || n instanceof IRDelayed ) break;
        if( n instanceof IRFunc )
        {
            const isSingleShotCaseCont = p instanceof IRCase && p.constrTerm !== n;
            const isImmediateLetLam = p instanceof IRApp && p.fn === n;
            const isEntryChain = !passedBranch && ( p === region || p instanceof IRFunc || isImmediateLetLam || isSingleShotCaseCont );
            if( !isEntryChain && !isSingleShotCaseCont && !isImmediateLetLam ) break;
        }
        if( p instanceof IRCase && p.constrTerm !== n && !( n instanceof IRFunc ) )
        {
            bestBranch = n;
            passedBranch = true;
        }
    }
    return bestBranch;
}

function hoistInRegion( region: IRTerm, mode: "local_small" | "global_all" ): IRTerm
{
    if( region instanceof IRConst || region instanceof IRVar ) return region;

    const groups = new Map<string, { sample: IRConst; bits: number; nodes: IRConst[] }>();
    const stack: IRTerm[] = [ region ];

    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( t instanceof IRConst )
        {
            if( hasTracePoints( t ) || isDirectLetRhs( t ) ) continue;
            const bits = constBitLength( t );
            const key = constKey( t );
            if( bits === undefined || key === undefined ) continue;
            if( mode === "local_small" && bits > 18 ) continue;
            let entry = groups.get( key );
            if( !entry )
            {
                entry = { sample: t, bits, nodes: [] };
                groups.set( key, entry );
            }
            entry.nodes.push( t );
            continue;
        }
        for( const c of t.children() ) stack.push( c );
    }

    const toHoist: Array<{ sym: symbol; val: IRConst; nodes: IRConst[]; saving: number; targetBranch: IRTerm | undefined }> = [];
    for( const { sample, bits, nodes } of groups.values() )
    {
        if( nodes.length < 2 ) continue;
        // 1-byte ints (18 bits inline) save 6 bits per 1-byte var and LOSE 2 bits at dbn >= 128!
        // Globally, only hoist frequent 1-byte ints (>= 12 uses) so we never bloat the spine
        // and push other variables across the 127 -> 128 De Bruijn cliff.
        if( bits <= 18 )
        {
            const minCount = mode === "local_small" ? 9 : 12;
            if( nodes.length < minCount ) continue;
        }
        const varBits = bits <= 18 ? VAR_BITS_1B : ( bits >= 26 ? 12 : 13 );
        const saving = ( bits - varBits ) * nodes.length - ( bits + BIND_OVERHEAD_BITS );
        const minSaving =
            bits <= 18
                ? ( mode === "local_small" ? 12 : 42 )
                : ( bits <= 26 ? 16 : MIN_SAVING_BITS );
        if( saving < minSaving ) continue;

        const targetBranch = mode === "global_all" ? findDominatorBranch( region, nodes ) : undefined;
        // Never hoist cold error-only trace strings to the global root when they
        // only appear twice: saving ~25 bytes at the cost of 3 CEK steps on every
        // accepting run is a bad trade (still hoist when >= 3 uses or inside a branch).
        if(
            targetBranch === undefined
            && nodes.length <= 2
            && nodes.every( isTraceMessageConst )
        ) continue;

        const sym = Symbol( typeof sample.value === "bigint" ? `c_${sample.value}` : "cbs" );
        toHoist.push({
            sym,
            val: sample.clone() as IRConst,
            nodes,
            saving,
            targetBranch
        });
    }

    if( toHoist.length === 0 ) return region;

    toHoist.sort( ( a, b ) => b.saving - a.saving );

    // Group branch-local hoists by their dominator branch so multiple constants
    // targeting the same branch wrap it cleanly in order.
    const rootHoists: typeof toHoist = [];
    const branchHoists = new Map<IRTerm, typeof toHoist>();
    for( const h of toHoist )
    {
        for( const n of h.nodes )
        {
            if( n.parent ) _modifyChildFromTo( n.parent, n, new IRVar( h.sym ) );
        }
        if( h.targetBranch && h.targetBranch.parent )
        {
            const arr = branchHoists.get( h.targetBranch ) ?? [];
            arr.push( h );
            branchHoists.set( h.targetBranch, arr );
        }
        else
        {
            rootHoists.push( h );
        }
    }

    for( const [ branch, list ] of branchHoists )
    {
        const parent = branch.parent;
        if( !parent ) continue;
        // Replace branch with a temporary placeholder-free wrapped chain
        let wrappedBranch: IRTerm = branch;
        for( let i = list.length - 1; i >= 0; i-- )
        {
            wrappedBranch = new IRApp(
                new IRFunc( [ list[i].sym ], wrappedBranch ),
                list[i].val
            );
        }
        _modifyChildFromTo( parent, branch, wrappedBranch );
    }

    let wrapped: IRTerm = region;
    for( let i = rootHoists.length - 1; i >= 0; i-- )
    {
        wrapped = new IRApp(
            new IRFunc( [ rootHoists[i].sym ], wrapped ),
            rootHoists[i].val
        );
    }
    return wrapped;
}

export function hoistFrequentConstantsAndReturnRoot( root: IRTerm ): IRTerm
{
    if( root instanceof IRConst || root instanceof IRVar ) return root;

    // Step 1: Hoist very-frequent 1-byte ints locally inside individual regions
    // (guaranteed 1-byte dbn < 128). Multi-byte constants are left to Step 2 so
    // they are deduplicated ONCE across all regions and then sunk to their exact
    // immediate dominator by downstream `scopeAndOrderBindingsAndReturnRoot`.
    let cur: IRTerm = root;
    while( true )
    {
        if( cur instanceof IRApp && cur.fn instanceof IRFunc && cur.fn.params.length === 1 )
        {
            const oldArg = cur.arg;
            const newArg = hoistInRegion( oldArg, "local_small" );
            if( newArg !== oldArg ) _modifyChildFromTo( cur, oldArg, newArg );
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
            const constr = cur.constrTerm;
            for( let i = 0; i < constr.fields.length; i++ )
            {
                const oldF = constr.fields[i];
                const newF = hoistInRegion( oldF, "local_small" );
                if( newF !== oldF ) _modifyChildFromTo( constr, oldF, newF );
            }
            cur = cur.continuations[0].body;
            continue;
        }
        break;
    }

    if( cur !== root )
    {
        const oldParent = cur.parent;
        if( oldParent )
        {
            const newBody = hoistInRegion( cur, "local_small" );
            if( newBody !== cur ) _modifyChildFromTo( oldParent, cur, newBody );
        }
    }

    // Step 2: Unified cross-region pass for all multi-byte constants (>= 25 bits)
    // and very-frequent 1-byte ints (>= 10 uses, placed at dbn < 128 by frequency order).
    return hoistInRegion( root, "global_all" );
}
