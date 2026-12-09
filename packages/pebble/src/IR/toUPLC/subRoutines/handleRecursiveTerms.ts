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
import { substituteInTracePoints } from "../../sourceMap/irTraces";

/**
 * `λ recBody. recBody recBody`: what a recursive function is applied through.
 *
 * ONE variable for all of them: with a variable of its own, each recursive function of a
 * program would get a term of its own, equal to the others in everything but that name, and
 * `handleHoisted` — which binds once the terms with the same hash — would see as many
 * different terms as there are recursive functions.
 */
const recBody = Symbol("recBody");

interface SelfCallSite {
    readonly selfCall: IRSelfCall;
    readonly callNode: IRApp;
    readonly args: readonly IRTerm[];
    readonly depth: number;
}

function collectMatchingSelfCalls(
    root: IRTerm,
    selfSym: symbol,
    arity: number
): SelfCallSite[] | undefined
{
    const sites: SelfCallSite[] = [];
    const stack: Array<{ node: IRTerm; depth: number }> = [ { node: root, depth: 0 } ];

    while( stack.length > 0 )
    {
        const { node, depth } = stack.pop()!;
        if( node instanceof IRRecursive && node.name === selfSym ) continue;
        if( node instanceof IRFunc && node.params.includes( selfSym ) ) continue;

        if( node instanceof IRVar && node.name === selfSym )
        {
            // Unexpected bare reference to `selfSym`: abort SAT defensively.
            return undefined;
        }

        if( node instanceof IRSelfCall && node.name === selfSym )
        {
            if( hasTracePoints( node ) ) return undefined;
            const args: IRTerm[] = [];
            let cur: IRTerm = node;
            for( let i = 0; i < arity; i++ )
            {
                const p: IRTerm | undefined = cur.parent;
                if( !( p instanceof IRApp ) || p.fn !== cur || hasTracePoints( p ) )
                {
                    return undefined;
                }
                args.push( p.arg );
                cur = p;
            }
            sites.push({
                selfCall: node,
                callNode: cur as IRApp,
                args,
                depth,
            });
            continue;
        }

        for( const c of getChildren( node ) )
        {
            stack.push({ node: c, depth: depth + 1 });
        }
    }

    return sites;
}

function renameFreeVars( root: IRTerm, renameMap: ReadonlyMap<symbol, symbol> ): void
{
    if( renameMap.size === 0 ) return;

    function walk( node: IRTerm, shadowed: ReadonlySet<symbol> ): void
    {
        if( node instanceof IRVar )
        {
            const next = renameMap.get( node.name );
            if( next && !shadowed.has( node.name ) )
            {
                ( node as { name: symbol } ).name = next;
                node.markHashAsInvalid();
            }
            return;
        }

        if( node instanceof IRFunc )
        {
            let nextShadowed: ReadonlySet<symbol> = shadowed;
            let copied: Set<symbol> | undefined = undefined;
            for( const p of node.params )
            {
                if( renameMap.has( p ) )
                {
                    if( !copied ) { copied = new Set( shadowed ); nextShadowed = copied; }
                    copied.add( p );
                }
            }
            walk( node.body, nextShadowed );
            return;
        }

        if( node instanceof IRRecursive )
        {
            let nextShadowed: ReadonlySet<symbol> = shadowed;
            if( renameMap.has( node.name ) )
            {
                const copied = new Set( shadowed );
                copied.add( node.name );
                nextShadowed = copied;
            }
            walk( node.body, nextShadowed );
            return;
        }

        for( const c of getChildren( node ) )
        {
            walk( c, shadowed );
        }
    }

    walk( root, new Set<symbol>() );
    for( const [ oldSym, newSym ] of renameMap )
    {
        substituteInTracePoints( root, oldSym, new IRVar( newSym ) );
    }
}

/**
 * Static-Argument Transformation (SAT) + Direct-Entry Z-Lowering for `IRRecursive`:
 *
 * When a multi-parameter recursive function `IRRecursive(self, λ p0..pk-1. body)`
 * passes one or more parameters unchanged to EVERY `IRSelfCall(self)` in `body`:
 *
 *   λ p0..pk-1. (λ rec. rec rec dyn0..dynm) (λ self dyn0'..dynm'. body')
 *
 * Benefits:
 *  - Preserves exact external signature `λ p0..pk-1`.
 *  - Eliminates passing loop-invariant arguments on every recursive step.
 *  - Exposes static parameters strictly outside the inner recursive lambda so
 *    downstream `hoistLoopInvariantPartialBuiltinsAndReturnRoot` hoists
 *    `indexByteString(h0)`, `sliceByteString(buf)`, etc. ONCE outside the loop.
 *  - Uses direct-entry `(λ rec. rec rec ...)` without an outer `(\r. r r)` thunk.
 */
function tryStaticArgumentTransform( term: IRRecursive ): IRTerm | undefined
{
    if( hasTracePoints( term ) ) return undefined;
    if( !( term.body instanceof IRFunc ) ) return undefined;
    const fn = term.body;
    if( hasTracePoints( fn ) ) return undefined;
    const arity = fn.params.length;
    if( arity < 2 ) return undefined;

    const selfSym = term.name;
    const sites = collectMatchingSelfCalls( fn.body, selfSym, arity );
    if( !sites || sites.length === 0 ) return undefined;

    const isStatic: boolean[] = new Array( arity ).fill( true );
    for( const site of sites )
    {
        for( let j = 0; j < arity; j++ )
        {
            if( !isStatic[j] ) continue;
            const a = site.args[j];
            if( !( a instanceof IRVar ) || a.name !== fn.params[j] || hasTracePoints( a ) )
            {
                isStatic[j] = false;
            }
        }
    }

    const dynamicIndices: number[] = [];
    let staticCount = 0;
    for( let j = 0; j < arity; j++ )
    {
        if( isStatic[j] ) staticCount++;
        else dynamicIndices.push( j );
    }

    if( staticCount === 0 || dynamicIndices.length === 0 ) return undefined;

    // Create fresh symbols for the dynamic parameters of the inner recursive worker
    const renameMap = new Map<symbol, symbol>();
    const dynSyms: symbol[] = [];
    for( const j of dynamicIndices )
    {
        const orig = fn.params[j];
        const fresh = Symbol( ( orig.description ?? "arg" ) + "_d" );
        renameMap.set( orig, fresh );
        dynSyms.push( fresh );
    }

    renameFreeVars( fn.body, renameMap );

    // Rewrite every saturated self-call innermost-first (deepest first so nested self-calls
    // inside dynamic arguments are already rewritten before their enclosing self-call reads them)
    sites.sort( ( a, b ) => b.depth - a.depth );
    for( const site of sites )
    {
        // Re-extract current argument children along the k-app spine of `site.callNode`
        const curArgs: IRTerm[] = new Array( arity );
        let cur: IRApp = site.callNode;
        for( let i = arity - 1; i >= 0; i-- )
        {
            curArgs[i] = cur.arg;
            if( i > 0 ) cur = cur.fn as IRApp;
        }
        const dynArgs = dynamicIndices.map( j => curArgs[j] );
        const repl = _ir_apps( new IRVar( selfSym ), new IRVar( selfSym ), ...dynArgs );
        _modifyChildFromTo( site.callNode.parent!, site.callNode, repl );
    }

    const bodyPtr = fn.body;
    const g = Symbol("rec");
    const innerWorker = new IRFunc( [ selfSym, ...dynSyms ], bodyPtr );
    const initCall = _ir_apps(
        new IRVar( g ),
        new IRVar( g ),
        ...dynamicIndices.map( j => new IRVar( fn.params[j] ) )
    );
    const innerLoop = new IRApp( new IRFunc( [ g ], initCall ), innerWorker );
    const replacement = new IRFunc( [ ...fn.params ], innerLoop );

    if( term.parent )
    {
        _modifyChildFromTo( term.parent, term, replacement );
    }

    handleRecursiveTerms( bodyPtr );
    return replacement;
}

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

    // If SAT applies to `func`, transform `func` first and keep the application spine
    // (downstream beta-reduction / inlining will substitute the static args directly!).
    if( tryStaticArgumentTransform( func ) !== undefined )
    {
        for( const a of args ) handleRecursiveTerms( a );
        return term;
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

export function handleRecursiveTerms( root: IRTerm ): void
{
    // a term before the terms it holds, in order, as the recursion this replaces; with a
    // stack of its own (a term can be thousands of terms deep: PEBBLE_BUGS 95)
    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const term = stack.pop()!;
        if( term instanceof IRApp )
        {
            if( tryDirectEntryRecursiveApp( term ) !== undefined ) continue;
        }
        if( term instanceof IRRecursive )
        {
            if( tryStaticArgumentTransform( term ) !== undefined ) continue;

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
            stack.push( bodyPtr );
            continue;
        }
        if( term instanceof IRSelfCall )
        {
            _modifyChildFromTo(
                term.parent!,
                term,
                new IRApp( new IRVar( term.name ), new IRVar( term.name ) )
            );
            continue;
        }
        const children = getChildren( term );
        for( let i = children.length - 1; i >= 0; i-- ) stack.push( children[i] );
    }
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
        const sat = tryStaticArgumentTransform( term );
        if( sat !== undefined ) return sat;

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
