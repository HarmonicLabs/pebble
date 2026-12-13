import {
    Application,
    Builtin,
    Case,
    Constr,
    Delay,
    ErrorUPLC,
    Force,
    Lambda,
    UPLCConst,
    UPLCEncoder,
    UPLCTerm,
    UPLCVar,
} from "@harmoniclabs/uplc";
import {
    CEKConst,
    CEKConstr,
    CEKError,
    CEKValueObj,
    dischargeCEKValue,
    ExBudget,
    Machine,
} from "@harmoniclabs/plutus-machine";

import type { UplcMark, UplcMarks } from "../../sourceMap/uplcMarks";

export interface FoldClosedConstantsOptions {
    /** Total extra bytes allowed beyond original term sizes across greedy folds (default 0: never grow). */
    extraByteBudget?: number;
    /** Optional source-map marks recorded by `ToUplcCtx`; preserved on replacements and used to protect stripped trace anchors. */
    marks?: UplcMarks;
}

const EVAL_BUDGET = new ExBudget({
    cpu: BigInt( 2_000_000_000 ),
    mem: BigInt( 10_000_000 ),
});

/** Exact encoded bit-length of a UPLC subterm (flat-encoded without header/padding). */
export function encodedUplcBitLength( term: UPLCTerm ): number
{
    try {
        const enc = new UPLCEncoder();
        enc.encodeTerm( term );
        return ( ( enc as any ).bufferLen as number ) * 8 + ( ( enc as any ).bitIndex as number );
    }
    catch {
        return Number.POSITIVE_INFINITY;
    }
}

function containsErrorTerm( term: UPLCTerm ): boolean
{
    const stack: UPLCTerm[] = [ term ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( t instanceof ErrorUPLC ) return true;
        if( t instanceof Delay ) stack.push( t.delayedTerm );
        else if( t instanceof Lambda ) stack.push( t.body );
        else if( t instanceof Force ) stack.push( t.forced );
        else if( t instanceof Application ) stack.push( t.func, t.arg );
        else if( t instanceof Constr ) for( const c of t.terms ) stack.push( c );
        else if( t instanceof Case )
        {
            stack.push( t.constrTerm );
            for( const c of t.continuations ) stack.push( c );
        }
    }
    return false;
}

/**
 * True iff `sub` (sitting under `localDepth` runtime lambdas below the current top-level spine)
 * references NO runtime `localDepth` variables and every free variable into `topValues` is bound
 * to a known evaluated `CEKValueObj`.
 */
function canCloseWithTopValues(
    sub: UPLCTerm,
    localDepth: number,
    topValues: readonly ( CEKValueObj | undefined )[],
): boolean
{
    const stack: Array<{ node: UPLCTerm; inner: number }> = [{ node: sub, inner: 0 }];
    while( stack.length > 0 )
    {
        const { node, inner } = stack.pop()!;
        if( node instanceof UPLCVar )
        {
            const dbn = Number( node.deBruijn );
            if( dbn < inner ) continue;
            const outerDbn = dbn - inner;
            if( outerDbn < localDepth ) return false;
            const topDbn = outerDbn - localDepth;
            if( topDbn >= topValues.length ) return false;
            const idx = topValues.length - 1 - topDbn;
            if( topValues[idx] === undefined ) return false;
        }
        else if( node instanceof Lambda ) stack.push({ node: node.body, inner: inner + 1 });
        else if( node instanceof Delay ) stack.push({ node: node.delayedTerm, inner });
        else if( node instanceof Force ) stack.push({ node: node.forced, inner });
        else if( node instanceof Application )
        {
            stack.push({ node: node.func, inner }, { node: node.arg, inner });
        }
        else if( node instanceof Constr )
        {
            for( const c of node.terms ) stack.push({ node: c, inner });
        }
        else if( node instanceof Case )
        {
            stack.push({ node: node.constrTerm, inner });
            for( const c of node.continuations ) stack.push({ node: c, inner });
        }
    }
    return true;
}

/** Clone `sub` replacing free references into `topValues` with their closed discharged UPLC terms. */
function substituteTopValues(
    node: UPLCTerm,
    inner: number,
    localDepth: number,
    dischargedTop: readonly ( UPLCTerm | undefined )[],
): UPLCTerm
{
    if( node instanceof UPLCVar )
    {
        const dbn = Number( node.deBruijn );
        if( dbn < inner ) return new UPLCVar( dbn );
        const topDbn = dbn - inner - localDepth;
        const idx = dischargedTop.length - 1 - topDbn;
        return dischargedTop[idx]!.clone();
    }
    if( node instanceof Lambda )
        return new Lambda( substituteTopValues( node.body, inner + 1, localDepth, dischargedTop ) );
    if( node instanceof Delay )
        return new Delay( substituteTopValues( node.delayedTerm, inner, localDepth, dischargedTop ) );
    if( node instanceof Force )
        return new Force( substituteTopValues( node.forced, inner, localDepth, dischargedTop ) );
    if( node instanceof Application )
        return new Application(
            substituteTopValues( node.func, inner, localDepth, dischargedTop ),
            substituteTopValues( node.arg, inner, localDepth, dischargedTop ),
        );
    if( node instanceof Constr )
        return new Constr( node.index, node.terms.map( t => substituteTopValues( t, inner, localDepth, dischargedTop ) ) );
    if( node instanceof Case )
        return new Case(
            substituteTopValues( node.constrTerm, inner, localDepth, dischargedTop ),
            node.continuations.map( k => substituteTopValues( k, inner, localDepth, dischargedTop ) ),
        );
    return node.clone();
}

function tryEvalClosed(
    closedTerm: UPLCTerm,
): { value: CEKValueObj; discharged: UPLCTerm; cpu: bigint; mem: bigint } | undefined
{
    try {
        const machine = new Machine( undefined, EVAL_BUDGET.clone() );
        const res = machine.eval( closedTerm );
        if( res.logs.length > 0 ) return undefined;
        if( res.result instanceof CEKError || res.result.tag === 5 ) return undefined;
        const discharged = dischargeCEKValue( res.result ) as UPLCTerm;
        if( containsErrorTerm( discharged ) ) return undefined;
        return {
            value: res.result,
            discharged,
            cpu: res.budgetSpent.cpu,
            mem: res.budgetSpent.mem,
        };
    }
    catch {
        return undefined;
    }
}

function bytesEqual( a: Uint8Array, b: Uint8Array ): boolean
{
    if( a.length !== b.length ) return false;
    for( let i = 0; i < a.length; i++ ) if( a[i] !== b[i] ) return false;
    return true;
}

function bytesComplementEqual( a: Uint8Array, b: Uint8Array ): boolean
{
    if( a.length !== b.length ) return false;
    for( let i = 0; i < a.length; i++ ) if( a[i] !== ( b[i] ^ 0xff ) ) return false;
    return true;
}

function findBytesSubarray( haystack: Uint8Array, needle: Uint8Array ): number
{
    const nLen = needle.length;
    const limit = haystack.length - nLen;
    if( limit < 0 || nLen === 0 ) return -1;
    const first = needle[0];
    const last = needle[ nLen - 1 ];
    outer: for( let i = 0; i <= limit; i++ )
    {
        if( haystack[i] !== first || haystack[ i + nLen - 1 ] !== last ) continue;
        for( let j = 1; j < nLen - 1; j++ )
        {
            if( haystack[ i + j ] !== needle[j] ) continue outer;
        }
        return i;
    }
    return -1;
}

const STEP_FEE_LOVELACE = 6.92;
const BYTE_FEE_LOVELACE = 15.0;

/**
 * Given a closed term `origTerm` at `localDepth` below `topValues` that
 * evaluated to `evaluated` (`CEKConst`), check if an already-evaluated binding
 * in `topValues` can derive the exact same constant more cheaply via:
 *  1. Direct variable reference (`UPLCVar`, exact semantic CSE for bytes/bigint)
 *  2. `complementByteString(var)` (for byte strings >= 16 bytes)
 *  3. `sliceByteString(at, len, var)` (for byte strings >= 16 bytes)
 *
 * Returns a replacement term only when total estimated fee strictly decreases
 * AND encoded flat size does not grow.
 */
function tryDeriveFromTopScope(
    origTerm: UPLCTerm,
    localDepth: number,
    evaluated: { value: CEKValueObj; discharged: UPLCTerm; cpu: bigint; mem: bigint },
    topValues: readonly ( CEKValueObj | undefined )[],
    origBits: number,
): UPLCTerm | undefined
{
    if( origTerm instanceof UPLCVar ) return undefined;
    if( !( evaluated.value instanceof CEKConst ) && evaluated.value.tag !== 0 ) return undefined;

    const targetVal = ( evaluated.value as CEKConst ).value;
    const isBytes = targetVal instanceof Uint8Array;
    const isInt = typeof targetVal === "bigint";
    if( !isBytes && !isInt ) return undefined;

    const origFee =
        Number( evaluated.cpu ) * 0.0000721
        + Number( evaluated.mem ) * 0.0577
        + ( origBits / 8 ) * BYTE_FEE_LOVELACE;

    const isRedex = isFoldableRedex( origTerm );
    // For already-constant literals, never increase flat size; for evaluated redexes
    // (like helper calls constructing a slice), allow up to 5 extra bytes when total
    // mainnet fee (including ref-script bytes) drops by >= 50 lovelace.
    const maxBits = isRedex ? origBits + 40 : origBits;
    const minFeeDrop = isRedex ? 50 : 15;

    let bestTerm: UPLCTerm | undefined;
    let bestFee = origFee - minFeeDrop;

    // Scan from innermost binding outward (smallest de Bruijn index first)
    for( let idx = topValues.length - 1; idx >= 0; idx-- )
    {
        const tv = topValues[idx];
        if( !tv || ( !( tv instanceof CEKConst ) && tv.tag !== 0 ) ) continue;
        const prevVal = ( tv as CEKConst ).value;
        const dbn = localDepth + ( topValues.length - 1 - idx );

        if( isInt && typeof prevVal === "bigint" )
        {
            if( prevVal === targetVal )
            {
                const cand = new UPLCVar( dbn );
                const candBits = encodedUplcBitLength( cand );
                if( candBits <= origBits )
                {
                    const candFee = STEP_FEE_LOVELACE + ( candBits / 8 ) * BYTE_FEE_LOVELACE;
                    if( candFee < bestFee )
                    {
                        bestFee = candFee;
                        bestTerm = cand;
                        if( dbn <= 127 ) break; // optimal exact 1-byte var
                    }
                }
            }
            continue;
        }

        if( isBytes && prevVal instanceof Uint8Array )
        {
            const target = targetVal as Uint8Array;
            if( prevVal.length < target.length ) continue;

            // 1. Exact byte-string match
            if( bytesEqual( prevVal, target ) )
            {
                const cand = new UPLCVar( dbn );
                const candBits = encodedUplcBitLength( cand );
                if( candBits <= origBits )
                {
                    const candFee = STEP_FEE_LOVELACE + ( candBits / 8 ) * BYTE_FEE_LOVELACE;
                    if( candFee < bestFee )
                    {
                        bestFee = candFee;
                        bestTerm = cand;
                        if( dbn <= 127 ) break;
                    }
                }
                continue;
            }

            if( target.length < 16 ) continue;

            // 2. Bitwise complement match
            if( bytesComplementEqual( prevVal, target ) )
            {
                const cand = new Application( Builtin.complementByteString, new UPLCVar( dbn ) );
                const candBits = encodedUplcBitLength( cand );
                if( candBits <= maxBits )
                {
                    const words = Math.ceil( target.length / 8 );
                    const cfee = ( 107878 + 680 * words ) * 0.0000721 + words * 0.0577;
                    const candFee = 3 * STEP_FEE_LOVELACE + cfee + ( candBits / 8 ) * BYTE_FEE_LOVELACE;
                    if( candFee < bestFee )
                    {
                        bestFee = candFee;
                        bestTerm = cand;
                    }
                }
                continue;
            }

            // 3. Contiguous slice match (only search reasonably bounded haystacks <= 8KB)
            if( prevVal.length <= 8192 )
            {
                const at = findBytesSubarray( prevVal, target );
                if( at >= 0 )
                {
                    // Inside a runtime lambda (`localDepth > 0`), pack the 3-arg call as
                    // `Case(Constr 0)` to save 1 CEK step per call; at top-level startup
                    // (`localDepth === 0`, runs once), `Application` is 10 bits smaller.
                    const candSlice = localDepth > 0
                        ? new Case(
                            new Constr( 0, [ UPLCConst.int( at ), UPLCConst.int( target.length ), new UPLCVar( dbn ) ] ),
                            [ Builtin.sliceByteString ]
                        )
                        : new Application(
                            new Application(
                                new Application( Builtin.sliceByteString, UPLCConst.int( at ) ),
                                UPLCConst.int( target.length )
                            ),
                            new UPLCVar( dbn )
                        );
                    const candBits = encodedUplcBitLength( candSlice );
                    if( candBits <= maxBits )
                    {
                        // sliceByteString is O(1): ~23K CPU, 4 mem -> ~1.9 lovelace
                        const steps = localDepth > 0 ? 6 : 7;
                        const candFee = steps * STEP_FEE_LOVELACE + 1.9 + ( candBits / 8 ) * BYTE_FEE_LOVELACE;
                        if( candFee < bestFee )
                        {
                            bestFee = candFee;
                            bestTerm = candSlice;
                        }
                    }
                }
            }
        }
    }

    return bestTerm;
}

function isPureConstantValue( v: CEKValueObj ): boolean
{
    if( v instanceof CEKConst || v.tag === 0 ) return true;
    if( v instanceof CEKConstr || v.tag === 3 ) return ( v as CEKConstr ).values.every( isPureConstantValue );
    return false;
}

function isFoldableRedex( t: UPLCTerm ): boolean
{
    return (
        t instanceof Application
        || t instanceof Force
        || t instanceof Case
    );
}

function countDbnUses( node: UPLCTerm, targetDbn: number ): number
{
    let count = 0;
    const stack: Array<{ t: UPLCTerm; depth: number }> = [{ t: node, depth: 0 }];
    while( stack.length > 0 )
    {
        const { t, depth } = stack.pop()!;
        if( t instanceof UPLCVar )
        {
            if( Number( t.deBruijn ) === targetDbn + depth ) count++;
        }
        else if( t instanceof Lambda ) stack.push({ t: t.body, depth: depth + 1 });
        else if( t instanceof Delay ) stack.push({ t: t.delayedTerm, depth });
        else if( t instanceof Force ) stack.push({ t: t.forced, depth });
        else if( t instanceof Application ) stack.push({ t: t.func, depth }, { t: t.arg, depth });
        else if( t instanceof Constr ) for( const c of t.terms ) stack.push({ t: c, depth });
        else if( t instanceof Case )
        {
            stack.push({ t: t.constrTerm, depth });
            for( const c of t.continuations ) stack.push({ t: c, depth });
        }
    }
    return count;
}

function subtreeHasTracePoints( term: UPLCTerm, marks: UplcMarks | undefined ): boolean
{
    if( marks === undefined || marks.size === 0 ) return false;
    const stack: UPLCTerm[] = [ term ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        const m = marks.get( t );
        if( m?.tracePoints !== undefined && m.tracePoints.length > 0 ) return true;
        if( t instanceof Delay ) stack.push( t.delayedTerm );
        else if( t instanceof Lambda ) stack.push( t.body );
        else if( t instanceof Force ) stack.push( t.forced );
        else if( t instanceof Application ) stack.push( t.func, t.arg );
        else if( t instanceof Constr ) for( const c of t.terms ) stack.push( c );
        else if( t instanceof Case )
        {
            stack.push( t.constrTerm );
            for( const c of t.continuations ) stack.push( c );
        }
    }
    return false;
}

function findFirstMarkRange( term: UPLCTerm, marks: UplcMarks ): UplcMark | undefined
{
    const stack: UPLCTerm[] = [ term ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        const m = marks.get( t );
        if( m?.range ) return m;
        if( t instanceof Delay ) stack.push( t.delayedTerm );
        else if( t instanceof Lambda ) stack.push( t.body );
        else if( t instanceof Force ) stack.push( t.forced );
        else if( t instanceof Application ) stack.push( t.arg, t.func );
        else if( t instanceof Constr ) for( let i = t.terms.length - 1; i >= 0; i-- ) stack.push( t.terms[i] );
        else if( t instanceof Case )
        {
            for( let i = t.continuations.length - 1; i >= 0; i-- ) stack.push( t.continuations[i] );
            stack.push( t.constrTerm );
        }
    }
    return undefined;
}

function copyMarkToReplacement(
    orig: UPLCTerm,
    replacement: UPLCTerm,
    marks: UplcMarks | undefined,
    fallbackMark?: UplcMark,
): void
{
    if( marks === undefined ) return;
    if( marks.has( replacement ) ) return;
    const origMark = fallbackMark ?? marks.get( orig ) ?? findFirstMarkRange( orig, marks );
    if( origMark !== undefined )
    {
        marks.set( replacement, { range: origMark.range } );
    }
}

function shiftFreeVars( node: UPLCTerm, delta: number, cutoff: number, marks?: UplcMarks ): UPLCTerm
{
    if( node instanceof UPLCVar )
    {
        const dbn = Number( node.deBruijn );
        if( dbn >= cutoff )
        {
            const next = new UPLCVar( dbn + delta );
            const m = marks?.get( node );
            if( m !== undefined ) marks!.set( next, m );
            return next;
        }
        return node;
    }
    if( node instanceof Lambda )
    {
        node.body = shiftFreeVars( node.body, delta, cutoff + 1, marks );
        return node;
    }
    if( node instanceof Delay )
    {
        node.delayedTerm = shiftFreeVars( node.delayedTerm, delta, cutoff, marks );
        return node;
    }
    if( node instanceof Force )
    {
        node.forced = shiftFreeVars( node.forced, delta, cutoff, marks );
        return node;
    }
    if( node instanceof Application )
    {
        node.func = shiftFreeVars( node.func, delta, cutoff, marks );
        node.arg = shiftFreeVars( node.arg, delta, cutoff, marks );
        return node;
    }
    if( node instanceof Constr )
    {
        for( let i = 0; i < node.terms.length; i++ ) node.terms[i] = shiftFreeVars( node.terms[i], delta, cutoff, marks );
        return node;
    }
    if( node instanceof Case )
    {
        node.constrTerm = shiftFreeVars( node.constrTerm, delta, cutoff, marks );
        for( let i = 0; i < node.continuations.length; i++ ) node.continuations[i] = shiftFreeVars( node.continuations[i], delta, cutoff, marks );
        return node;
    }
    return node;
}

function replaceVarZeroWithConstAndUnshift(
    node: UPLCTerm,
    constVal: UPLCConst,
    depth: number,
    marks?: UplcMarks,
    constMark?: UplcMark,
): UPLCTerm
{
    if( node instanceof UPLCVar )
    {
        const dbn = Number( node.deBruijn );
        if( dbn === depth )
        {
            const cloned = constVal.clone();
            if( marks !== undefined )
            {
                const m = constMark ?? marks.get( node );
                if( m !== undefined ) marks.set( cloned, { range: m.range } );
            }
            return cloned;
        }
        if( dbn > depth )
        {
            const next = new UPLCVar( dbn - 1 );
            const m = marks?.get( node );
            if( m !== undefined ) marks!.set( next, m );
            return next;
        }
        return node;
    }
    if( node instanceof Lambda )
    {
        node.body = replaceVarZeroWithConstAndUnshift( node.body, constVal, depth + 1, marks, constMark );
        return node;
    }
    if( node instanceof Delay )
    {
        node.delayedTerm = replaceVarZeroWithConstAndUnshift( node.delayedTerm, constVal, depth, marks, constMark );
        return node;
    }
    if( node instanceof Force )
    {
        node.forced = replaceVarZeroWithConstAndUnshift( node.forced, constVal, depth, marks, constMark );
        return node;
    }
    if( node instanceof Application )
    {
        node.func = replaceVarZeroWithConstAndUnshift( node.func, constVal, depth, marks, constMark );
        node.arg = replaceVarZeroWithConstAndUnshift( node.arg, constVal, depth, marks, constMark );
        return node;
    }
    if( node instanceof Constr )
    {
        for( let i = 0; i < node.terms.length; i++ ) node.terms[i] = replaceVarZeroWithConstAndUnshift( node.terms[i], constVal, depth, marks, constMark );
        return node;
    }
    if( node instanceof Case )
    {
        node.constrTerm = replaceVarZeroWithConstAndUnshift( node.constrTerm, constVal, depth, marks, constMark );
        for( let i = 0; i < node.continuations.length; i++ ) node.continuations[i] = replaceVarZeroWithConstAndUnshift( node.continuations[i], constVal, depth, marks, constMark );
        return node;
    }
    return node;
}

/**
 * Fold closed compile-time redexes at the UPLC level (both bottom-up closed
 * subterms and redexes along the top-level hoisted/let-bound spine).
 *
 * By default (`extraByteBudget = 0`), a subterm is only replaced when its
 * evaluated constant form is strictly smaller or equal in flat bit-length
 * (`newBits <= origBits`), eliminating runtime CEK steps and builtins without
 * increasing script size.
 */
export function foldClosedConstantsAndReturnRoot(
    root: UPLCTerm,
    options?: FoldClosedConstantsOptions,
): UPLCTerm
{
    const extraByteBudget = options?.extraByteBudget ?? 0;
    const marks = options?.marks;
    const unlimitedSize = extraByteBudget === Number.POSITIVE_INFINITY;
    let remainingExtraBits = unlimitedSize
        ? Number.POSITIVE_INFINITY
        : Math.max( 0, extraByteBudget ) * 8;

    const topValues: ( CEKValueObj | undefined )[] = [];
    const dischargedTop: ( UPLCTerm | undefined )[] = [];
    const topMarks: ( UplcMark | undefined )[] = [];

    function findExactTopVar(
        evaluated: { value: CEKValueObj },
        localDepth: number,
    ): UPLCVar | undefined
    {
        if( !( evaluated.value instanceof CEKConst ) && evaluated.value.tag !== 0 ) return undefined;
        const targetVal = ( evaluated.value as CEKConst ).value;
        const isBytes = targetVal instanceof Uint8Array;
        const isInt = typeof targetVal === "bigint";
        if( !isBytes && !isInt ) return undefined;

        for( let idx = topValues.length - 1; idx >= 0; idx-- )
        {
            const tv = topValues[idx];
            if( !tv || ( !( tv instanceof CEKConst ) && tv.tag !== 0 ) ) continue;
            const prevVal = ( tv as CEKConst ).value;
            const dbn = localDepth + ( topValues.length - 1 - idx );
            if( isInt && typeof prevVal === "bigint" && prevVal === targetVal )
            {
                return new UPLCVar( dbn );
            }
            if( isBytes && prevVal instanceof Uint8Array && bytesEqual( prevVal, targetVal as Uint8Array ) )
            {
                return new UPLCVar( dbn );
            }
        }
        return undefined;
    }

    function pickFoldedReplacement(
        origTerm: UPLCTerm,
        localDepth: number,
        evaluated: { value: CEKValueObj; discharged: UPLCTerm; cpu: bigint; mem: bigint },
    ): UPLCTerm | undefined
    {
        if( unlimitedSize )
        {
            // Never introduce runtime complement/slice derivations in unlimited-size mode,
            // but DO reuse an identical constant already in scope (same 1 CEK step, 0 extra bytes).
            const exactVar = findExactTopVar( evaluated, localDepth );
            if( exactVar ) return exactVar;
            return evaluated.discharged;
        }
        const oldBits = encodedUplcBitLength( origTerm );
        const derived = tryDeriveFromTopScope( origTerm, localDepth, evaluated, topValues, oldBits );
        const newBits = encodedUplcBitLength( evaluated.discharged );
        if( newBits <= oldBits )
        {
            if( derived && encodedUplcBitLength( derived ) < newBits )
            {
                return derived;
            }
            return evaluated.discharged;
        }
        if( remainingExtraBits > 0 && newBits <= oldBits + remainingExtraBits )
        {
            // Prefer exact zero-cost variable sharing over duplicating a literal when available
            const exactVar = findExactTopVar( evaluated, localDepth );
            if( exactVar && encodedUplcBitLength( exactVar ) <= oldBits )
            {
                return exactVar;
            }
            // Under a finite byte budget, spend bytes only on high-ROI constants
            // (skip multi-kilobyte `rep` masks that save very little runtime MEM per byte).
            const extraBytes = ( newBits - oldBits ) / 8;
            if( extraBytes <= 1024 && ( Number( evaluated.mem ) + 200 ) / Math.max( 1, extraBytes ) >= 4 )
            {
                remainingExtraBits -= ( newBits - oldBits );
                return evaluated.discharged;
            }
        }
        return derived;
    }

    function foldBottomUp( term: UPLCTerm, localDepth: number ): UPLCTerm
    {
        if( term instanceof Lambda )
        {
            term.body = foldBottomUp( term.body, localDepth + 1 );
            return term;
        }
        if( term instanceof Delay )
        {
            term.delayedTerm = foldBottomUp( term.delayedTerm, localDepth );
            return term;
        }
        if( term instanceof Force )
        {
            term.forced = foldBottomUp( term.forced, localDepth );
        }
        else if( term instanceof Application )
        {
            term.func = foldBottomUp( term.func, localDepth );
            term.arg = foldBottomUp( term.arg, localDepth );
        }
        else if( term instanceof Constr )
        {
            for( let i = 0; i < term.terms.length; i++ )
            {
                term.terms[i] = foldBottomUp( term.terms[i], localDepth );
            }
        }
        else if( term instanceof Case )
        {
            term.constrTerm = foldBottomUp( term.constrTerm, localDepth );
            for( let i = 0; i < term.continuations.length; i++ )
            {
                term.continuations[i] = foldBottomUp( term.continuations[i], localDepth );
            }
        }
        else
        {
            return term;
        }

        if(
            isFoldableRedex( term )
            && !subtreeHasTracePoints( term, marks )
            && canCloseWithTopValues( term, localDepth, topValues )
        ) {
            const closed = localDepth === 0 && topValues.length === 0
                ? term
                : substituteTopValues( term, 0, localDepth, dischargedTop );
            const evaluated = tryEvalClosed( closed );
            if( evaluated && isPureConstantValue( evaluated.value ) )
            {
                const replacement = pickFoldedReplacement( term, localDepth, evaluated );
                if( replacement )
                {
                    let fallbackMark: UplcMark | undefined;
                    if( marks !== undefined && term instanceof Force )
                    {
                        if( term.forced instanceof UPLCVar )
                        {
                            const dbn = Number( term.forced.deBruijn );
                            const topDbn = dbn - localDepth;
                            if( topDbn >= 0 && topDbn < topMarks.length )
                            {
                                fallbackMark = topMarks[ topMarks.length - 1 - topDbn ];
                            }
                        }
                        else if( term.forced instanceof Delay )
                        {
                            fallbackMark =
                                marks.get( term.forced.delayedTerm )
                                ?? findFirstMarkRange( term.forced.delayedTerm, marks )
                                ?? marks.get( term.forced );
                        }
                    }
                    copyMarkToReplacement( term, replacement, marks, fallbackMark );
                    return replacement;
                }
            }
        }

        return term;
    }

    function walkTopSpine( node: UPLCTerm ): UPLCTerm
    {
        // Descend through outer entry parameter lambdas (e.g. `\pk msg sig -> ...`
        // when `delayHoists: true` places hoisted constants inside the validator lambda)
        if( node instanceof Lambda )
        {
            topValues.push( undefined );
            dischargedTop.push( undefined );
            topMarks.push( undefined );
            node.body = walkTopSpine( node.body );
            topValues.pop();
            dischargedTop.pop();
            topMarks.pop();
            return node;
        }

        // Pattern 1: ((λ. body) arg)
        if(
            node instanceof Application
            && node.func instanceof Lambda
        ) {
            const lam = node.func;
            node.arg = extraByteBudget > 0 ? walkTopSpine( node.arg ) : foldBottomUp( node.arg, 0 );
            const argMark = marks !== undefined
                ? ( marks.get( node.arg ) ?? findFirstMarkRange( node.arg, marks ) )
                : undefined;
            const argHasTraces = subtreeHasTracePoints( node.arg, marks );

            let valObj: CEKValueObj | undefined;
            let disTerm: UPLCTerm | undefined;
            if( !argHasTraces && canCloseWithTopValues( node.arg, 0, topValues ) )
            {
                const closedArg = topValues.length === 0
                    ? node.arg
                    : substituteTopValues( node.arg, 0, 0, dischargedTop );
                const evaluated = tryEvalClosed( closedArg );
                if( evaluated )
                {
                    valObj = evaluated.value;
                    disTerm = evaluated.discharged;
                    if( isPureConstantValue( evaluated.value ) && !( node.arg instanceof UPLCConst ) )
                    {
                        const replacement = pickFoldedReplacement( node.arg, 0, evaluated );
                        if( replacement )
                        {
                            copyMarkToReplacement( node.arg, replacement, marks, argMark );
                            node.arg = replacement;
                        }
                    }
                }
            }

            topValues.push( valObj );
            dischargedTop.push( disTerm );
            topMarks.push( argMark );
            lam.body = walkTopSpine( lam.body );
            topValues.pop();
            dischargedTop.pop();
            topMarks.pop();

            if( valObj !== undefined && !argHasTraces )
            {
                const uses = countDbnUses( lam.body, 0 );
                if( uses === 0 )
                {
                    return shiftFreeVars( lam.body, -1, 1, marks );
                }
                if( uses === 1 && node.arg instanceof UPLCConst )
                {
                    return replaceVarZeroWithConstAndUnshift( lam.body, node.arg, 0, marks, argMark );
                }
            }
            return node;
        }

        // Pattern 2: case (constr 0 args) [λ...λ body] (or 0-arg addMarker wrapper)
        if(
            node instanceof Case
            && node.continuations.length >= 1
            && node.constrTerm instanceof Constr
            && node.constrTerm.index === BigInt( 0 )
        ) {
            const constr = node.constrTerm;
            if( constr.terms.length === 0 )
            {
                node.continuations[0] = walkTopSpine( node.continuations[0] );
                return node;
            }
            if( node.continuations.length !== 1 ) return foldBottomUp( node, 0 );
            let cont: UPLCTerm = node.continuations[0];
            let nLams = 0;
            while( cont instanceof Lambda && nLams < constr.terms.length )
            {
                nLams++;
                cont = cont.body;
            }
            if( nLams === constr.terms.length && nLams > 0 )
            {
                const evals: Array<{ val: CEKValueObj | undefined; dis: UPLCTerm | undefined; mark: UplcMark | undefined; hasTraces: boolean }> = [];
                for( let i = 0; i < constr.terms.length; i++ )
                {
                    constr.terms[i] = extraByteBudget > 0 ? walkTopSpine( constr.terms[i] ) : foldBottomUp( constr.terms[i], 0 );
                    const argMark = marks !== undefined
                        ? ( marks.get( constr.terms[i] ) ?? findFirstMarkRange( constr.terms[i], marks ) )
                        : undefined;
                    const argHasTraces = subtreeHasTracePoints( constr.terms[i], marks );
                    let valObj: CEKValueObj | undefined;
                    let disTerm: UPLCTerm | undefined;
                    if( !argHasTraces && canCloseWithTopValues( constr.terms[i], 0, topValues ) )
                    {
                        const closedArg = topValues.length === 0
                            ? constr.terms[i]
                            : substituteTopValues( constr.terms[i], 0, 0, dischargedTop );
                        const evaluated = tryEvalClosed( closedArg );
                        if( evaluated )
                        {
                            valObj = evaluated.value;
                            disTerm = evaluated.discharged;
                            if( isPureConstantValue( evaluated.value ) && !( constr.terms[i] instanceof UPLCConst ) )
                            {
                                const replacement = pickFoldedReplacement( constr.terms[i], 0, evaluated );
                                if( replacement )
                                {
                                    copyMarkToReplacement( constr.terms[i], replacement, marks, argMark );
                                    constr.terms[i] = replacement;
                                }
                            }
                        }
                    }
                    evals.push({ val: valObj, dis: disTerm, mark: argMark, hasTraces: argHasTraces });
                }

                for( const e of evals )
                {
                    topValues.push( e.val );
                    dischargedTop.push( e.dis );
                    topMarks.push( e.mark );
                }
                let deepestLam = node.continuations[0] as Lambda;
                for( let i = 1; i < nLams; i++ ) deepestLam = deepestLam.body as Lambda;
                deepestLam.body = walkTopSpine( deepestLam.body );
                for( let i = 0; i < nLams; i++ )
                {
                    topValues.pop();
                    dischargedTop.pop();
                    topMarks.pop();
                }

                // Prune any pure closed fields that became dead after folding/sharing
                let body = deepestLam.body;
                const keptTerms: UPLCTerm[] = [];
                // Remove dead fields from innermost (`i = nLams - 1`, dbn 0) to outermost
                // so unshifting indices stays straightforward:
                const alive: boolean[] = new Array( nLams ).fill( true );
                let deadCount = 0;
                for( let i = 0; i < nLams; i++ )
                {
                    const dbn = nLams - 1 - i;
                    if( evals[i].val !== undefined && !evals[i].hasTraces && countDbnUses( body, dbn ) === 0 )
                    {
                        alive[i] = false;
                        deadCount++;
                    }
                }
                if( deadCount > 0 )
                {
                    // Remove dead lambdas from innermost (`i = nLams - 1`) downward;
                    // at step `i`, the current dbn of original slot `i` is `curLiveBelow`!
                    let liveBelow = 0;
                    for( let i = nLams - 1; i >= 0; i-- )
                    {
                        if( alive[i] )
                        {
                            keptTerms.unshift( constr.terms[i] );
                            liveBelow++;
                        }
                        else
                        {
                            // Slot `i` sits at dbn = liveBelow (0 uses); unshift all dbn > liveBelow by -1
                            body = shiftFreeVars( body, -1, liveBelow + 1, marks );
                        }
                    }
                    if( keptTerms.length === 0 ) return body;
                    if( keptTerms.length === 1 ) return new Application( new Lambda( body ), keptTerms[0] );
                    if( keptTerms.length === 2 )
                    {
                        return new Application(
                            new Lambda(
                                new Application(
                                    new Lambda( body ),
                                    shiftFreeVars( keptTerms[1], 1, 0, marks )
                                )
                            ),
                            keptTerms[0]
                        );
                    }
                    let wrappedCont: UPLCTerm = body;
                    for( let i = 0; i < keptTerms.length; i++ ) wrappedCont = new Lambda( wrappedCont );
                    return new Case( new Constr( 0, keptTerms ), [ wrappedCont ] );
                }

                return node;
            }
        }

        // Pattern 3: multi-branch `case scrut [b0, b1, ...]` (e.g. `if (cond) return false; else <delayed setup>`)
        // Descend into each branch while keeping outer `topValues` visible and isolating branch-local bindings!
        if( node instanceof Case && node.continuations.length >= 2 )
        {
            node.constrTerm = foldBottomUp( node.constrTerm, 0 );
            for( let i = 0; i < node.continuations.length; i++ )
            {
                const savedLen = topValues.length;
                node.continuations[i] = walkTopSpine( node.continuations[i] );
                topValues.length = savedLen;
                dischargedTop.length = savedLen;
                topMarks.length = savedLen;
            }
            return node;
        }

        // Remainder of body (usually the validator lambda or function body itself)
        return foldBottomUp( node, 0 );
    }

    return walkTopSpine( root );
}
