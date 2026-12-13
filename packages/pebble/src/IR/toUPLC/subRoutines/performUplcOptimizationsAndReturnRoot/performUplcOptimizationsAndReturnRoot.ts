import { get } from "http";
import { IRConst, IRConstr, IRError, IRNative } from "../../../IRNodes";
import { IRApp } from "../../../IRNodes/IRApp";
import { IRCase } from "../../../IRNodes/IRCase";
import { IRDelayed } from "../../../IRNodes/IRDelayed";
import { IRForced } from "../../../IRNodes/IRForced";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { IRHoisted } from "../../../IRNodes/IRHoisted";
import { IRLetted } from "../../../IRNodes/IRLetted";
import { IRRecursive } from "../../../IRNodes/IRRecursive";
import { IRSelfCall } from "../../../IRNodes/IRSelfCall";
import { IRVar } from "../../../IRNodes/IRVar";
import { mapArrayLike } from "../../../IRNodes/utils/mapArrayLike";
import { IRTerm } from "../../../IRTerm";
import { _modifyChildFromTo } from "../../_internal/_modifyChildFromTo";
import { CompilerOptions, CompilerUplcOptimizations, isDebugUplcOptimizations } from "../../CompilerOptions";
import { expandFuncsAndReturnRoot, getExpandedIRFunc } from "./expandFuncsAndReturnRoot";
import { getApplicationTerms } from "../../utils/getApplicationTerms";
import { inheritRange } from "../../../sourceMap/irRanges";
import { substituteInTracePoints } from "../../../sourceMap/irTraces";
import { getUnboundedVars } from "../handleLetted/groupByScope";
import { prettyIRInline } from "../../../utils";
import { hasTracePoints, subtreeHasTracePoints } from "../../_internal/builtinInfo";

function collectEntryLambdas( root: IRTerm ): Set<IRTerm>
{
    const entry = new Set<IRTerm>();
    let cur: IRTerm | undefined = root;
    while( cur )
    {
        if( cur instanceof IRFunc )
        {
            entry.add( cur );
            cur = cur.body;
            continue;
        }
        if( cur instanceof IRApp )
        {
            const appTerms = getApplicationTerms( cur );
            if( appTerms && appTerms.func instanceof IRFunc )
            {
                if( appTerms.args.length < appTerms.func.params.length )
                {
                    entry.add( appTerms.func );
                }
                cur = appTerms.func.body;
                continue;
            }
        }
        if(
            cur instanceof IRCase
            && cur.continuations.length === 1
            && cur.continuations[0] instanceof IRFunc
        ) {
            cur = cur.continuations[0].body;
            continue;
        }
        break;
    }
    return entry;
}

function countVarRefs( root: IRTerm ): Map<symbol, number>
{
    const counts = new Map<symbol, number>();
    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( t instanceof IRVar )
        {
            counts.set( t.name, ( counts.get( t.name ) ?? 0 ) + 1 );
            continue;
        }
        for( const c of t.children() ) stack.push( c );
    }
    return counts;
}

function findEnclosingLetBoundSymLocal( node: IRTerm ): symbol | undefined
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

function isNonEntryCallableLambda(
    t: IRTerm,
    entryLambdas: ReadonlySet<IRTerm>,
    varRefCounts: ReadonlyMap<symbol, number>,
    minCallCount: number = 2
): boolean
{
    if( !( t instanceof IRFunc ) ) return false;
    // Walk up any curried lambda chain (e.g. expanded multi-arg case continuation
    // `\f0 -> \f1 -> ... -> body` or entry lambda `\pk -> \msg -> \sig -> body`),
    // stopping before any enclosing `let`-binding lambda `((λv. ...) arg)` or case
    // continuation so a closure with a local `let`-preamble isn't misclassified as
    // a `let`-lambda itself.
    let top: IRFunc = t;
    while(
        top.parent instanceof IRFunc
        && !( top.parent.parent instanceof IRApp && top.parent.parent.fn === top.parent )
        && !( top.parent.parent instanceof IRCase && top.parent.parent.constrTerm !== top.parent )
    ) {
        top = top.parent;
    }
    if( top.parent === undefined || entryLambdas.has( top ) ) return false;
    if( top.parent instanceof IRApp && top.parent.fn === top ) return false;
    if( top.parent instanceof IRCase && top.parent.constrTerm !== top ) return false;
    // Also check if `top` is a `case` continuation wrapped inside a local let/case-constr preamble:
    // `case scrut of [ (λv. \fields -> body) rhs ]` is still a one-shot continuation, not a hot closure.
    {
        let cur: IRTerm = top;
        while( true )
        {
            const p: IRTerm | undefined = cur.parent;
            if( !p ) break;
            if( p instanceof IRCase && p.constrTerm !== cur ) return false;
            if( p instanceof IRFunc && p.body === cur )
            {
                const gp: IRTerm | undefined = p.parent;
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
            break;
        }
    }
    // A lambda bound to a low-use variable (even with a local let/case preamble)
    // executes fewer than `minCallCount` times unless its call site is already hot.
    // For 3-arg `Case(Constr 0)` call packing (+10 flat bits = 18.75 lv ref vs
    // 6.92 lv/call exec savings), breakeven is >= 3 calls.
    const boundSym = findEnclosingLetBoundSymLocal( top );
    if( boundSym !== undefined && ( varRefCounts.get( boundSym ) ?? 0 ) < minCallCount )
    {
        return false;
    }
    return true;
}

/**
 * Lightweight pass that converts any remaining saturated/multi-arg calls
 * (`(((f a1) a2) a3) ...` where `f` is not an `IRFunc`) into
 * `case (constr 0 a1 a2 a3 ...) [f]`, without disturbing binder ordering.
 *
 * For n = 3..4 arguments on cold 1-shot code, `case (constr 0)` costs more in
 * flat ref-script bytes (+10b/+7b) than it saves in CEK steps, so n = 3..4 is
 * packed only inside hot/repeated closures while n >= 5 is packed everywhere.
 */
export function groupMultiArgCallsAndReturnRoot( root: IRTerm ): IRTerm
{
    const entryLambdas = collectEntryLambdas( root );
    const varRefCounts = countVarRefs( root );
    const stack: Array<{ node: IRTerm; hot: boolean }> = [ { node: root, hot: false } ];

    while( stack.length > 0 )
    {
        const { node: t, hot } = stack.pop()!;
        const minArgs = hot ? 3 : 5;

        if( t instanceof IRApp && !( t.fn instanceof IRFunc ) )
        {
            const appTerms = getApplicationTerms( t );
            if( appTerms && !( appTerms.func instanceof IRFunc ) && appTerms.args.length >= minArgs )
            {
                const { func, args } = appTerms;
                let hasTrace = false;
                let cur: IRTerm = t;
                while( cur instanceof IRApp && cur !== func )
                {
                    if( hasTracePoints( cur ) ) { hasTrace = true; break; }
                    cur = cur.fn;
                }
                if( !hasTrace )
                {
                    const newTerm = new IRCase(
                        new IRConstr( 0, args ),
                        [ func ]
                    );
                    if( t === root ) root = newTerm;
                    else if( t.parent ) _modifyChildFromTo( t.parent, t, newTerm );
                    else continue;

                    for( const a of args ) stack.push({ node: a, hot });
                    stack.push({ node: func, hot });
                    continue;
                }
            }
        }
        const childHot = hot || isNonEntryCallableLambda( t, entryLambdas, varRefCounts, 3 );
        for( const c of t.children() ) stack.push({ node: c, hot: childHot });
    }

    return root;
}

type StackEntry = { node: IRTerm; hot: boolean };

export function performUplcOptimizationsAndReturnRoot(
    root: IRTerm,
    options: CompilerOptions,
    deferMultiArgPacking: boolean = false
): IRTerm
{
    root = expandFuncsAndReturnRoot( root );
    const entryLambdas = collectEntryLambdas( root );
    const varRefCounts = countVarRefs( root );
    const stack: StackEntry[] = [ { node: root, hot: false } ];

    while( stack.length > 0 )
    {
        const { node: t, hot } = stack.pop()!;
        const childHot = hot || isNonEntryCallableLambda( t, entryLambdas, varRefCounts );

        if(
            t instanceof IRApp
            && isIdLike( t.fn )
        ) {
            const arg = t.arg;
            const fn = t.fn as IRFunc;
            // the identity's body is a use of `arg`: what it stood for (its range, the removed
            // traces there, reading the parameter) goes to `arg`
            inheritRange( arg, fn.body );
            substituteInTracePoints( arg, fn.params[0], arg );
            if( t.parent ) _modifyChildFromTo( t.parent, t, arg );
            else root = arg;
            stack.push({ node: arg, hot });
            continue;
        }

        const indepApps = groupIndependentApplications( t, hot );
        if( indepApps ) {
            const { newRoot, args, nextBody } = indepApps;
            if( newRoot ) root = newRoot;
            for( const a of args ) stack.push({ node: a, hot });
            stack.push({ node: nextBody, hot });
            continue;
        }

        // group multi-arg consecutive applications into a case:
        // n >= 5 everywhere; n >= 3 inside callable/loop closures.
        // Deferred when called from `compileIRToUPLC` so `hoistFrequentConstants`,
        // `factorColdBuiltinArgs`, and `scopeAndOrderBindings` see raw `IRApp` chains
        // before the final `groupMultiArgCallsAndReturnRoot` pass packs them.
        const consecutiveAppTerms = getApplicationTerms( t );
        if( consecutiveAppTerms )
        {
            const { func, args } = consecutiveAppTerms;
            const minArgs = hot ? 3 : 5;

            if( !deferMultiArgPacking && args.length >= minArgs ) {
                const newTerm = new IRCase(
                    new IRConstr( 0, args ),
                    [ func ]
                );
                if( t.parent ) _modifyChildFromTo(
                    t.parent,
                    t,
                    newTerm
                );
                else root = newTerm;

                for( const a of args ) stack.push({ node: a, hot });
                stack.push({ node: func, hot: childHot });
                continue;
            }

            // else normal application traversing
            for( const a of args ) stack.push({ node: a, hot });
            stack.push({ node: func, hot: childHot });
            continue;
        }

        if(
            t instanceof IRRecursive ||
            t instanceof IRHoisted ||
            t instanceof IRLetted ||
            t instanceof IRSelfCall
        ) throw new Error("Unexpected term while performing uplc optimizations");

        for( const c of t.children() ) stack.push({ node: c, hot: childHot });
    }

    return root;
}

function isIdLike( term: IRTerm ): boolean
{
    return (
        term instanceof IRFunc &&
        term.params.length === 1 &&
        term.body instanceof IRVar &&
        term.body.name === term.params[0]
    );
}

/**
 * 
 * @returns either an object containing the new root, sorted args and next body
 *          or undefined if grouping wasnt possible (root is the same)
 */
function groupIndependentApplications( root: IRTerm, hot: boolean = true ): { newRoot: IRTerm | undefined, args: IRTerm[], nextBody: IRTerm } | undefined
{
    const parent = root.parent;

    let applicaitonTerms = getApplicationTerms( root );
    if( !applicaitonTerms ) return undefined;
    let { func, args } = applicaitonTerms;
    if(!( func instanceof IRFunc ) ) return undefined;

    const params: symbol[] = func.params.slice();

    // Separate excess outer args: getApplicationTerms may return more args
    // than func.params (e.g. `(λp. body)(arg1)(arg2)` → 2 args, 1 param).
    // Excess args are trailing applications applied after all param bindings.
    const trailingArgs: IRTerm[] = args.splice(params.length);

    while( true )
    {
        applicaitonTerms = getApplicationTerms( func.body );
        if( !applicaitonTerms ) break;
        if(!( applicaitonTerms.func instanceof IRFunc ) ) break;
        func = applicaitonTerms.func;

        const nNewParams = func.params.length;
        const innerArgs = applicaitonTerms.args;

        params.push( ...func.params );
        args.push( ...innerArgs.slice( 0, nNewParams ) );
        // Inner excess args are applied before outer excess args
        if( innerArgs.length > nNewParams ) {
            trailingArgs.unshift( ...innerArgs.slice( nNewParams ) );
        }

        if( params.length !== args.length ) break;
    }

    const len = Math.min( params.length, args.length );
    const finalParams = params.slice( len );
    const finalArgs = [ ...args.slice( len ), ...trailingArgs ];
    params.length = len;
    args.length = len;

    const paramToArg: Record<symbol, IRTerm> = {};
    for( let i = 0; i < len; i++ ) {
        const p = params[i];
        paramToArg[p] = args[i];
    }

    const globalUnbound = getUnboundedVars( root );

    // BAIL on ambiguous binder-symbol reuse: cloned IR reuses binder
    // symbols, so a collapsed chain can contain the SAME param symbol
    // twice (corrupting the symbol-keyed `paramToArg` map — one arg
    // silently lost) or a param symbol that ALSO occurs free at `root`
    // (masking real dependencies in the grouping analysis, since free
    // occurrences are subtracted). Either way regrouping would move
    // bindings across their references — surfacing at the final lowering
    // as "Variable not found in scope chain" on large validators
    // (GravityDex BUG 13 family). Keeping the original chain is always
    // sound.
    {
        const paramSet = new Set<symbol>( params );
        for( const p of finalParams ) paramSet.add( p );
        if(
            paramSet.size !== params.length + finalParams.length
            || params.some( p => globalUnbound.has( p ) )
            || finalParams.some( p => globalUnbound.has( p ) )
        ) return undefined;
    }
    const groups: symbol[][] = [[]];

    for( let i = 0; i < len; i++ )
    {
        const p = params[i];
        const arg = args[i];

        const unbound = getUnboundedVars( arg, globalUnbound );

        let highestIdx: number = -1;
        // Preserve evaluation order for arguments containing traces or `error`
        const mustStayOrdered = subtreeHasTracePoints( arg ) || containsErrorNode( arg );
        if( mustStayOrdered )
        {
            highestIdx = groups.length - 1;
        }
        else
        {
            for( let j = groups.length - 1; j >= 0; j-- )
            {
                const group = groups[j];
                if(
                    group.some( sym =>
                        unbound.has( sym )
                        || subtreeHasTracePoints( paramToArg[sym] )
                        || containsErrorNode( paramToArg[sym] )
                    )
                ) {
                    highestIdx = j;
                    break;
                }
            }
        }
        if( highestIdx === groups.length - 1 ) {
            groups.push( [ p ] );
            continue;
        }
        groups[ highestIdx + 1 ].push( p );
    }

    groups[ groups.length - 1 ].push( ...finalParams );

    const sortedArgs: IRTerm[] = new Array( len );
    const soretedParams = groups.flat();
    for( let i = 0; i < len; i++ ) {
        const p = soretedParams[i];
        sortedArgs[i] = paramToArg[p];
    }

    let nextBody = func.body;
    if( finalArgs.length > 0 ) {
        const minArgs = hot ? 3 : 5;
        if( finalArgs.length < minArgs ) {
            for( const a of finalArgs ) {
                nextBody = new IRApp( nextBody, a );
            }
        }
        else {
            nextBody = new IRCase(
                new IRConstr( 0, finalArgs ),
                [ nextBody ]
            );
        }
    }
    let newTerm = nextBody;
    for( let i = groups.length - 1; i >= 0; i-- )
    {
        const group = groups[i];
        if( group.length <= 0 ) continue;
        // On hot/repeated scopes pack k >= 3 (k + 2 steps vs 2k steps); on cold
        // 1-shot code only pack k >= 5 so k = 3, 4 don't pay net flat-size overhead.
        const minLetPack = hot ? 3 : 5;
        if( group.length < minLetPack ) {
            for( let k = group.length - 1; k >= 0; k-- ) {
                newTerm = new IRApp(
                    new IRFunc( [ group[k] ], newTerm ),
                    paramToArg[ group[k] ]
                );
            }
        }
        else {
            newTerm = new IRCase(
                new IRConstr( 0, group.map( p => paramToArg[p] ) ),
                [ new IRFunc( group, newTerm ) ]
            );
        }
    }

    if( parent ) _modifyChildFromTo( parent, root, newTerm );
    else root = newTerm;

    return {
        newRoot: !parent ? root : undefined,
        args: sortedArgs,
        nextBody
    };
}

function containsErrorNode( root: IRTerm ): boolean
{
    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( t instanceof IRError ) return true;
        for( const c of t.children() ) stack.push( c );
    }
    return false;
}