import {
    Application,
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

export interface FoldClosedConstantsOptions {
    /** Total extra bytes allowed beyond original term sizes across greedy folds (default 0: never grow). */
    extraByteBudget?: number;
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

function shiftFreeVars( node: UPLCTerm, delta: number, cutoff: number ): UPLCTerm
{
    if( node instanceof UPLCVar )
    {
        const dbn = Number( node.deBruijn );
        return dbn >= cutoff ? new UPLCVar( dbn + delta ) : node;
    }
    if( node instanceof Lambda )
    {
        node.body = shiftFreeVars( node.body, delta, cutoff + 1 );
        return node;
    }
    if( node instanceof Delay )
    {
        node.delayedTerm = shiftFreeVars( node.delayedTerm, delta, cutoff );
        return node;
    }
    if( node instanceof Force )
    {
        node.forced = shiftFreeVars( node.forced, delta, cutoff );
        return node;
    }
    if( node instanceof Application )
    {
        node.func = shiftFreeVars( node.func, delta, cutoff );
        node.arg = shiftFreeVars( node.arg, delta, cutoff );
        return node;
    }
    if( node instanceof Constr )
    {
        for( let i = 0; i < node.terms.length; i++ ) node.terms[i] = shiftFreeVars( node.terms[i], delta, cutoff );
        return node;
    }
    if( node instanceof Case )
    {
        node.constrTerm = shiftFreeVars( node.constrTerm, delta, cutoff );
        for( let i = 0; i < node.continuations.length; i++ ) node.continuations[i] = shiftFreeVars( node.continuations[i], delta, cutoff );
        return node;
    }
    return node;
}

function replaceVarZeroWithConstAndUnshift( node: UPLCTerm, constVal: UPLCConst, depth: number ): UPLCTerm
{
    if( node instanceof UPLCVar )
    {
        const dbn = Number( node.deBruijn );
        if( dbn === depth ) return constVal.clone();
        if( dbn > depth ) return new UPLCVar( dbn - 1 );
        return node;
    }
    if( node instanceof Lambda )
    {
        node.body = replaceVarZeroWithConstAndUnshift( node.body, constVal, depth + 1 );
        return node;
    }
    if( node instanceof Delay )
    {
        node.delayedTerm = replaceVarZeroWithConstAndUnshift( node.delayedTerm, constVal, depth );
        return node;
    }
    if( node instanceof Force )
    {
        node.forced = replaceVarZeroWithConstAndUnshift( node.forced, constVal, depth );
        return node;
    }
    if( node instanceof Application )
    {
        node.func = replaceVarZeroWithConstAndUnshift( node.func, constVal, depth );
        node.arg = replaceVarZeroWithConstAndUnshift( node.arg, constVal, depth );
        return node;
    }
    if( node instanceof Constr )
    {
        for( let i = 0; i < node.terms.length; i++ ) node.terms[i] = replaceVarZeroWithConstAndUnshift( node.terms[i], constVal, depth );
        return node;
    }
    if( node instanceof Case )
    {
        node.constrTerm = replaceVarZeroWithConstAndUnshift( node.constrTerm, constVal, depth );
        for( let i = 0; i < node.continuations.length; i++ ) node.continuations[i] = replaceVarZeroWithConstAndUnshift( node.continuations[i], constVal, depth );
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
    _options?: FoldClosedConstantsOptions,
): UPLCTerm
{
    const topValues: ( CEKValueObj | undefined )[] = [];
    const dischargedTop: ( UPLCTerm | undefined )[] = [];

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
            && canCloseWithTopValues( term, localDepth, topValues )
        ) {
            const closed = localDepth === 0 && topValues.length === 0
                ? term
                : substituteTopValues( term, 0, localDepth, dischargedTop );
            const evaluated = tryEvalClosed( closed );
            if( evaluated && isPureConstantValue( evaluated.value ) )
            {
                const oldBits = encodedUplcBitLength( term );
                const newBits = encodedUplcBitLength( evaluated.discharged );
                if( newBits <= oldBits )
                {
                    return evaluated.discharged;
                }
            }
        }

        return term;
    }

    function walkTopSpine( node: UPLCTerm ): UPLCTerm
    {
        // Pattern 1: ((λ. body) arg)
        if(
            node instanceof Application
            && node.func instanceof Lambda
        ) {
            const lam = node.func;
            node.arg = foldBottomUp( node.arg, 0 );

            let valObj: CEKValueObj | undefined;
            let disTerm: UPLCTerm | undefined;
            if( canCloseWithTopValues( node.arg, 0, topValues ) )
            {
                const closedArg = topValues.length === 0
                    ? node.arg
                    : substituteTopValues( node.arg, 0, 0, dischargedTop );
                const evaluated = tryEvalClosed( closedArg );
                if( evaluated )
                {
                    valObj = evaluated.value;
                    disTerm = evaluated.discharged;
                }
            }

            topValues.push( valObj );
            dischargedTop.push( disTerm );
            lam.body = walkTopSpine( lam.body );
            topValues.pop();
            dischargedTop.pop();

            if( valObj !== undefined )
            {
                const uses = countDbnUses( lam.body, 0 );
                if( uses === 0 )
                {
                    return shiftFreeVars( lam.body, -1, 1 );
                }
                if( uses === 1 && node.arg instanceof UPLCConst )
                {
                    return replaceVarZeroWithConstAndUnshift( lam.body, node.arg, 0 );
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
                const evals: Array<{ val: CEKValueObj | undefined; dis: UPLCTerm | undefined }> = [];
                for( let i = 0; i < constr.terms.length; i++ )
                {
                    constr.terms[i] = foldBottomUp( constr.terms[i], 0 );
                    let valObj: CEKValueObj | undefined;
                    let disTerm: UPLCTerm | undefined;
                    if( canCloseWithTopValues( constr.terms[i], 0, topValues ) )
                    {
                        const closedArg = topValues.length === 0
                            ? constr.terms[i]
                            : substituteTopValues( constr.terms[i], 0, 0, dischargedTop );
                        const evaluated = tryEvalClosed( closedArg );
                        if( evaluated )
                        {
                            valObj = evaluated.value;
                            disTerm = evaluated.discharged;
                        }
                    }
                    evals.push({ val: valObj, dis: disTerm });
                }

                for( const e of evals )
                {
                    topValues.push( e.val );
                    dischargedTop.push( e.dis );
                }
                let deepestLam = node.continuations[0] as Lambda;
                for( let i = 1; i < nLams; i++ ) deepestLam = deepestLam.body as Lambda;
                deepestLam.body = walkTopSpine( deepestLam.body );
                for( let i = 0; i < nLams; i++ )
                {
                    topValues.pop();
                    dischargedTop.pop();
                }
                return node;
            }
        }

        // Remainder of body (usually the validator lambda or function body itself)
        return foldBottomUp( node, 0 );
    }

    return walkTopSpine( root );
}
