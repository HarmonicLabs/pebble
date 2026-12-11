import { IRApp, _ir_apps } from "../../IRNodes/IRApp";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRHoisted } from "../../IRNodes/IRHoisted";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRSelfCall } from "../../IRNodes/IRSelfCall";
import { IRVar } from "../../IRNodes/IRVar";
import { IRTerm } from "../../IRTerm";
import { getChildren } from "../../tree_utils/getChildren";
import { _modifyChildFromTo } from "../_internal/_modifyChildFromTo";
import { hasTracePoints } from "../_internal/builtinInfo";
import { getApplicationTerms } from "../utils/getApplicationTerms";

/**
 * `λ recBody. recBody recBody`: what a recursive function is applied through.
 *
 * ONE variable for all of them: with a variable of its own, each recursive function of a
 * program would get a term of its own, equal to the others in everything but that name, and
 * `handleHoisted` — which binds once the terms with the same hash — would see as many
 * different terms as there are recursive functions.
 */
const recBody = Symbol("recBody");

/**
 * Direct-entry Case-Z lowering for immediately-applied recursive loops:
 *
 *   ((IRRecursive self (λp1..pk. body)) init1 .. initk)   (k >= 2)
 *   ⟶ (λg. g g init1 .. initk) (λself p1..pk. body)
 *
 * Downstream `performUplcOptimizations` packs `g g init1 .. initk` (k+1 >= 3 args)
 * into `case (constr 0 g init1 .. initk) [g]`, avoiding the `(\r. r r)` wrapper
 * call and intermediate closure allocation on every loop entry.
 */
function tryDirectEntryRecursiveApp( term: IRTerm ): IRTerm | undefined
{
    if( !( term instanceof IRApp ) ) return undefined;
    if( hasTracePoints( term ) ) return undefined;

    const appTerms = getApplicationTerms( term );
    if( !appTerms ) return undefined;
    const { func, args } = appTerms;
    if( !( func instanceof IRRecursive ) ) return undefined;
    if( !( func.body instanceof IRFunc ) ) return undefined;
    if( args.length < 2 ) return undefined;
    if( hasTracePoints( func ) ) return undefined;

    // Make sure no intermediate IRApp along the spine has tracePoints
    let cur: IRTerm = term;
    while( cur instanceof IRApp )
    {
        if( hasTracePoints( cur ) ) return undefined;
        cur = cur.fn;
    }

    const bodyPtr = func.body;
    const self = func.name;
    const g = Symbol("rec");
    const directCall = _ir_apps( new IRVar( g ), new IRVar( g ), ...args );
    const replacement = new IRApp(
        new IRFunc( [ g ], directCall ),
        new IRFunc( [ self ], bodyPtr )
    );

    if( term.parent )
    {
        _modifyChildFromTo( term.parent, term, replacement );
    }

    handleRecursiveTerms( bodyPtr );
    for( const a of args ) handleRecursiveTerms( a );
    return replacement;
}

export function handleRecursiveTerms( term: IRTerm ): void
{
    if( term instanceof IRApp )
    {
        if( tryDirectEntryRecursiveApp( term ) !== undefined ) return;
    }

    if( term instanceof IRRecursive )
    {
        const bodyPtr = term.body;
        const self = term.name;
        _modifyChildFromTo(
            term.parent!,
            term,
            new IRApp(
                new IRHoisted(
                    new IRFunc( [ recBody ],
                        new IRApp( new IRVar( recBody ), new IRVar( recBody ) )
                    )
                ),
                new IRFunc( [ self ], bodyPtr )
            )
        );
        handleRecursiveTerms( bodyPtr );
        return;
    }
    if( term instanceof IRSelfCall )
    {
        _modifyChildFromTo(
            term.parent!,
            term,
            new IRApp( new IRVar( term.name ), new IRVar( term.name ) )
        );
        return;
    }
    getChildren( term ).forEach( handleRecursiveTerms );
}

export function handleRootRecursiveTerm( term: IRTerm ): IRTerm
{
    if( term instanceof IRApp )
    {
        const direct = tryDirectEntryRecursiveApp( term );
        if( direct !== undefined ) return direct;
    }

    if( term instanceof IRRecursive )
    {
        const bodyPtr = term.body;
        const self = term.name;
        const newRoot = new IRApp(
            new IRHoisted(
                new IRFunc( [ recBody ],
                    new IRApp( new IRVar( recBody ), new IRVar( recBody ) )
                )
            ),
            new IRFunc( [ self ], bodyPtr )
        );
        handleRecursiveTerms( bodyPtr );
        return newRoot;
    }
    // else
    handleRecursiveTerms( term );
    return term;
}
