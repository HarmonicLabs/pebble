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

/**
 * Lightweight pass that converts any remaining saturated/multi-arg calls of
 * 3 or more arguments (`(((f a1) a2) a3) ...` where `f` is not an `IRFunc`)
 * into `case (constr 0 a1 a2 a3 ...) [f]`, without disturbing binder ordering.
 */
export function groupMultiArgCallsAndReturnRoot( root: IRTerm ): IRTerm
{
    const stack: IRTerm[] = [ root ];
    let t: IRTerm;

    while( t = stack.pop()! )
    {
        if( t instanceof IRApp && !( t.fn instanceof IRFunc ) )
        {
            const appTerms = getApplicationTerms( t );
            if( appTerms && !( appTerms.func instanceof IRFunc ) && appTerms.args.length >= 3 )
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

                    stack.push( ...args, func );
                    continue;
                }
            }
        }
        stack.push( ...t.children() );
    }

    return root;
}

// type StackEntry = [ term: IRTerm, dbn: number ];
type StackEntry = IRTerm;

export function performUplcOptimizationsAndReturnRoot(
    root: IRTerm,
    options: CompilerOptions
): IRTerm
{
    // const opts = options.uplcOptimizations;
    // if( isDebugUplcOptimizations( opts ) ) return root;

    // const {
    //     groupApplications,
    //     inlineSingleUse: shouldInlineSingleUse,
    //     simplifyWrappedPartialFuncApps,
    //     removeForceDelay
    // } = opts;

    root = expandFuncsAndReturnRoot( root );
    const stack: StackEntry[] = [ root ];
    let t: IRTerm = root

    while( t = stack.pop()! )
    {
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
            stack.push( arg );
            continue;
        }

        const indepApps = groupIndependentApplications( t );
        if( indepApps ) {
            const { newRoot, args, nextBody } = indepApps;
            if( newRoot ) root = newRoot;
            stack.push( ...args );
            stack.push( nextBody );
            continue;
        }

        // group 3 or more consecutive applications into a case
        const consecutiveAppTerms = getApplicationTerms( t );
        if( consecutiveAppTerms )
        {
            const { func, args } = consecutiveAppTerms;

            if( args.length > 2 ) {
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

                stack.push( ...args, func );
                continue;
            }

            // else normal application traversing
            stack.push( ...args, func );
            continue;
        }

        if(
            t instanceof IRRecursive ||
            t instanceof IRHoisted ||
            t instanceof IRLetted ||
            t instanceof IRSelfCall
        ) throw new Error("Unexpected term while performing uplc optimizations");

        stack.push( ...t.children() );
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
function groupIndependentApplications( root: IRTerm ): { newRoot: IRTerm | undefined, args: IRTerm[], nextBody: IRTerm } | undefined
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
        if( finalArgs.length <= 2 ) {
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
        // For 1 or 2 bindings, nested `App(Lam)` takes the exact same number of
        // CEK steps (2 or 4) as `Case(Constr 0)` while saving ~13 flat bits for k=2.
        // Only use `Case(Constr 0)` for k >= 3 (k + 2 steps vs 2k steps).
        if( group.length <= 2 ) {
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