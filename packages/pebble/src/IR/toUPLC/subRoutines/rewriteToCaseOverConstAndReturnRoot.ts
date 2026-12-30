/**
 * Case-over-Const lowering pass.
 *
 * The UPLC `Case` term accepts a constant scrutinee and reinterprets it
 * as a tag-untagged constructor (bool → 0/1, int N → N, unit → 0,
 * pair → constr 0 [fst, snd], list → constr 1 [] for `[]` or
 * constr 0 [head, tail] for cons).
 *
 * This pass replaces canonical `strictIfThenElse(cond, then, else)`
 * sequences with the equivalent `IRCase(cond, [else, then])` form. The
 * machine resolves bool=false → constr 0, bool=true → constr 1.
 * This subsumes the strict boolean helpers (`_not`, `_strictAnd`,
 * `_strictOr`) whose hoisted bodies are themselves `strictIfThenElse`
 * triple-apps — they get lowered inside their hoisted definitions.
 *
 * It also replaces the LAZY pattern emitted by `_ir_lazyIfThenElse`:
 *
 *     IRForced( strictIfThenElse cond (delay t) (delay e) )
 *
 * — which is how `&&`, `||` and pebble `if/else` are encoded today —
 * with `IRCase(cond, [e, t])`. Branches under `Case` are naturally
 * lazy, so the surrounding `force`/`delay` indirection is dropped.
 *
 * It also prunes trailing IRError continuations: a missing branch is
 * semantically equivalent to an evaluation-failure branch, so dropping a
 * trailing `IRError` reduces script size while preserving meaning.
 *
 * NOTE: `getApplicationTerms` sees through both raw `IRApp` chains AND
 * the case-constr-app encoding produced earlier in `performUplc…`
 * (i.e. `IRCase(IRConstr(0, [args]), [func])`). We therefore check the
 * app-pattern *before* the IRCase trailing-error pruning so that a case
 * that's really a function call gets unwrapped first.
 */

import { _ir_apps, IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConst } from "../../IRNodes/IRConst";
import { IRConstr } from "../../IRNodes/IRConstr";
import { IRDelayed } from "../../IRNodes/IRDelayed";
import { IRError } from "../../IRNodes/IRError";
import { failRangeOfDropped, inheritRange, irMeta } from "../../sourceMap/irRanges";
import { prependTracePoints, tracePointsOfDropped } from "../../sourceMap/irTraces";
import { IRForced } from "../../IRNodes/IRForced";
import { IRHoisted } from "../../IRNodes/IRHoisted";
import { IRLetted } from "../../IRNodes/IRLetted";
import { IRNative } from "../../IRNodes/IRNative";
import { IRNativeTag } from "../../IRNodes/IRNative/IRNativeTag";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRVar } from "../../IRNodes/IRVar";
import { irHashToHex } from "../../IRHash";
import { IRTerm } from "../../IRTerm";
import { _modifyChildFromTo } from "../_internal/_modifyChildFromTo";
import { compileWork } from "../_internal/compileWorkCounters";
import { getApplicationTerms } from "../utils/getApplicationTerms";

/**
 * `_makeAllNegativeNativesHoisted` wraps every `IRNative` reference in
 * an `IRHoisted` (despite the name, it touches positive tags too), and
 * subsequent sharing passes may further wrap in `IRLetted`. Unwrap so
 * the pattern detector can see the underlying native tag.
 */
function unwrapToNative( t: IRTerm ): IRTerm
{
    while( t instanceof IRHoisted ) t = (t as IRHoisted).hoisted;
    while( t instanceof IRLetted )  t = (t as IRLetted).value;
    return t;
}

export function rewriteToCaseOverConstAndReturnRoot(
    term: IRTerm,
    lowerDenseEqIntChains: boolean = false
): IRTerm
{
    // same FIFO-queue-with-O(n)-insert problem as
    // `rewriteNativesAppliedToConstantsAndReturnRoot` — see the comment
    // there; identical visit order, O(1) per operation
    const queue: IRTerm[] = [ term ];
    let head = 0;
    function enqueueChildren( cs: IRTerm[] ): void {
        compileWork.worklistPushes += cs.length;
        for( let i = cs.length - 1; i >= 0; i-- ) queue.push( cs[i] );
    }

    function modifyTermAndPushToReprocess( current: IRTerm, newTerm: IRTerm ): void
    {
        const parent = current.parent;
        if( parent ) {
            _modifyChildFromTo( parent, current, newTerm );
        } else {
            term = newTerm;
            term.parent = undefined;
        }
        compileWork.worklistPushes++;
        queue.push( newTerm );
    }

    while( head < queue.length )
    {
        compileWork.nodeVisits++;
        const current = queue[ head++ ];

        // LAZY pattern emitted by `_ir_lazyIfThenElse`:
        //   force( strictIfThenElse cond (delay t) (delay e) )
        // Rewrite to a bare `case cond [e, t]` (Case branches are lazy).
        if( current instanceof IRForced )
        {
            const innerApp = getApplicationTerms( current.forced );
            const innerFunc = innerApp ? unwrapToNative( innerApp.func ) : undefined;
            if(
                innerApp
                && innerFunc instanceof IRNative
                && innerFunc.tag === IRNativeTag.strictIfThenElse
                && innerApp.args.length === 3
                && innerApp.args[1] instanceof IRDelayed
                && innerApp.args[2] instanceof IRDelayed
            ) {
                const cond     = innerApp.args[0]!;
                const tBranch  = ( innerApp.args[1] as IRDelayed ).delayed;
                const eBranch  = ( innerApp.args[2] as IRDelayed ).delayed;
                const newTerm  = new IRCase( cond, [ eBranch, tBranch ] );
                modifyTermAndPushToReprocess( current, newTerm );
                continue;
            }

            // `IRForced(IRCase(s, [b0, b1, …]))` where every branch is
            // either `IRDelayed(v)` or `IRFunc(params, IRDelayed(v))` can
            // be simplified by stripping the force/delay pair: case
            // branches are naturally lazy in UPLC `case`. The
            // wrap typically comes from `_ir_lazyIfThenElse` lowering an
            // `if/else` whose condition then got rewritten to a list-case
            // (e.g. `if(nullList(L)) ...`) — the outer force is left
            // dangling around the resulting IRCase.
            if( current.forced instanceof IRCase )
            {
                const caseTerm = current.forced;
                const conts = caseTerm.continuations;
                const stripped: ( IRTerm | undefined )[] = [];
                let allOk = true;
                for( let i = 0; i < conts.length; i++ )
                {
                    const c = conts[ i ]!;
                    if( c instanceof IRDelayed )
                    {
                        stripped.push( c.delayed );
                    }
                    else if(
                        c instanceof IRFunc
                        && c.body instanceof IRDelayed
                    ) {
                        stripped.push(
                            new IRFunc( c.params.slice(), c.body.delayed )
                        );
                    }
                    else
                    {
                        allOk = false;
                        break;
                    }
                }
                if( allOk )
                {
                    const newCase = new IRCase(
                        caseTerm.constrTerm.clone(),
                        stripped as IRTerm[],
                    );
                    modifyTermAndPushToReprocess( current, newCase );
                    continue;
                }
            }

            enqueueChildren( current.children() );
            continue;
        }

        // Application-pattern rewrites (raw IRApp chain OR case-constr-app
        // encoding produced by `performUplcOptimizationsAndReturnRoot`).
        const appTerms = getApplicationTerms( current );
        if( appTerms )
        {
            const { func, args } = appTerms;
            const unwrappedFunc = unwrapToNative( func );

            // strictIfThenElse cond then else  →  case cond [else, then]
            if(
                unwrappedFunc instanceof IRNative
                && unwrappedFunc.tag === IRNativeTag.strictIfThenElse
                && args.length === 3
            ) {
                const [ cond, thenBranch, elseBranch ] = args;
                const newTerm = new IRCase(
                    cond,
                    [ elseBranch, thenBranch ]
                );
                modifyTermAndPushToReprocess( current, newTerm );
                continue;
            }

            // No app-pattern match — but if the node is itself an IRCase
            // (a case-constr-app encoding), we still want trailing-error
            // pruning on the original case, so don't `continue` yet.
            if( !( current instanceof IRCase ) )
            {
                enqueueChildren( current.children() );
                continue;
            }
        }

        // Boolean case-of-case flattening & trailing-error pruning on any IRCase node.
        if( current instanceof IRCase )
        {
            // Flatten boolean case-of-case:
            //   case (case cond [False, True]) [b0, b1]  ->  case cond [b0, b1]
            //   case (case cond [True, False]) [b0, b1]  ->  case cond [b1, b0]
            if(
                current.constrTerm instanceof IRCase
                && current.constrTerm.continuations.length === 2
                && current.continuations.length >= 1
                && current.continuations.length <= 2
                && !( irMeta( current ).tracePoints?.length )
                && !( irMeta( current.constrTerm ).tracePoints?.length )
            ) {
                const inner = current.constrTerm;
                const ic0 = inner.continuations[0];
                const ic1 = inner.continuations[1];
                if(
                    ic0 instanceof IRConst
                    && ic1 instanceof IRConst
                    && typeof ic0.value === "boolean"
                    && typeof ic1.value === "boolean"
                    && ic0.value !== ic1.value
                ) {
                    const b0 = current.continuations[0]!.clone();
                    const b1 = current.continuations.length === 2
                        ? current.continuations[1]!.clone()
                        : new IRError();
                    const newConts = ic0.value === false
                        ? ( current.continuations.length === 1 ? [ b0 ] : [ b0, b1 ] )
                        : [ b1, b0 ];
                    const flattened = new IRCase( inner.constrTerm.clone(), newConts );
                    modifyTermAndPushToReprocess( current, flattened );
                    continue;
                }
            }

            const conts = current.continuations;
            let lastNonError = conts.length;
            while( lastNonError > 0 && conts[ lastNonError - 1 ] instanceof IRError ) {
                lastNonError--;
            }
            if( lastNonError < conts.length && lastNonError > 0 )
            {
                const pruned = new IRCase(
                    current.constrTerm.clone(),
                    Array.from(
                        { length: lastNonError },
                        ( _, i ) => conts[ i ]!.clone()
                    )
                );
                // sourcemaps: a value with no branch now fails here, as the dropped errors did
                const dropped = Array.from( { length: conts.length - lastNonError }, ( _, k ) => conts[ lastNonError + k ]! );
                const failRange = failRangeOfDropped( dropped );
                if( failRange !== undefined && irMeta( pruned ).failRange === undefined ) irMeta( pruned ).failRange = failRange;
                // and the traces removed from them (`removeTraces`) run when it fails for them
                prependTracePoints( pruned, tracePointsOfDropped( dropped.map( ( term, k ) => ({ term, branch: lastNonError + k }) ) ) );
                modifyTermAndPushToReprocess( current, pruned );
                continue;
            }
            enqueueChildren( current.children() );
            continue;
        }

        enqueueChildren( current.children() );
    }

    return simplifyCaseChainsAndReturnRoot( term, lowerDenseEqIntChains );
}

function unwrapConstOrLetted( t: IRTerm ): IRTerm
{
    while( t instanceof IRHoisted ) t = ( t as IRHoisted ).hoisted;
    return t;
}

function scrutKeyAndTerm( t: IRTerm ): { key: string; term: IRTerm } | undefined
{
    const u = unwrapConstOrLetted( t );
    if( u instanceof IRVar ) return { key: `V:${u.name.toString()}`, term: u };
    if( u instanceof IRLetted ) return { key: `L:${irHashToHex( u.hash )}`, term: u };
    return undefined;
}

function matchEqIntCase(
    node: IRTerm
): { scrutKey: string; scrutTerm: IRTerm; value: bigint; thenBranch: IRTerm; elseBranch: IRTerm } | undefined
{
    if( !( node instanceof IRCase ) ) return undefined;
    if( node.continuations.length !== 2 ) return undefined;
    if( irMeta( node ).tracePoints?.length ) return undefined;

    const app = getApplicationTerms( node.constrTerm );
    if( !app || app.args.length !== 2 ) return undefined;
    const fn = unwrapToNative( app.func );
    if( !( fn instanceof IRNative ) || fn.tag !== IRNativeTag.equalsInteger ) return undefined;

    const raw0 = unwrapConstOrLetted( app.args[0]! );
    const raw1 = unwrapConstOrLetted( app.args[1]! );
    const c0 = unwrapToNative( raw0 );
    const c1 = unwrapToNative( raw1 );
    let scrut: { key: string; term: IRTerm } | undefined;
    let value: bigint | undefined;
    if( c1 instanceof IRConst && typeof c1.value === "bigint" )
    {
        scrut = scrutKeyAndTerm( raw0 );
        value = c1.value;
    }
    else if( c0 instanceof IRConst && typeof c0.value === "bigint" )
    {
        scrut = scrutKeyAndTerm( raw1 );
        value = c0.value;
    }
    if( !scrut || value === undefined || value < 0n || value > 16n ) return undefined;

    return {
        scrutKey: scrut.key,
        scrutTerm: scrut.term,
        value,
        elseBranch: node.continuations[0]!,
        thenBranch: node.continuations[1]!,
    };
}

function isTinyPureAtom( t: IRTerm ): boolean
{
    if( irMeta( t ).tracePoints?.length ) return false;
    if( t instanceof IRError ) return true;
    if( t instanceof IRVar ) return true;
    if( t instanceof IRConst && typeof t.value === "boolean" ) return true;
    return false;
}

/**
 * Post-lowering pass over `IRCase` nodes (once all `strictIfThenElse` nodes are `IRCase`):
 * 1. Short-circuit boolean case-of-case flattening when the repeated branch is a tiny atom
 *    (`bool` literal, `IRVar`, or `IRError`):
 *      `case (case a [False, b]) [e, t]  ->  case a [e, case b [e, t]]`
 *      `case (case a [b, True])  [e, t]  ->  case a [case b [e, t], t]`
 * 2. Exhaustive dense integer equality chain ending in `IRError` -> Plutus V3 `case int`:
 *      `case (x == 0) [case (x == 1) [... case (x == k) [error, b_k] ..., b_1], b_0]`
 *      `-> case x [b_0, b_1, ..., b_k]`
 *    (100% semantically identical for all `x in Z`, since any `x < 0` or `x > k` fails in both).
 */
function simplifyCaseChainsAndReturnRoot(
    root: IRTerm,
    lowerDenseEqIntChains: boolean = false
): IRTerm
{
    const queue: IRTerm[] = [ root ];
    let head = 0;

    function replaceNode( current: IRTerm, next: IRTerm ): void
    {
        const parent = current.parent;
        if( parent ) _modifyChildFromTo( parent, current, next );
        else { root = next; root.parent = undefined; }
        queue.push( next );
    }

    while( head < queue.length )
    {
        const current = queue[ head++ ];
        if( current instanceof IRCase && !( irMeta( current ).tracePoints?.length ) )
        {
            // 1. Short-circuit `&&` / `||` case-of-case flattening
            if(
                current.constrTerm instanceof IRCase
                && current.constrTerm.continuations.length === 2
                && current.continuations.length === 2
                && !( irMeta( current.constrTerm ).tracePoints?.length )
            ) {
                const inner = current.constrTerm;
                const ic0 = inner.continuations[0]!;
                const ic1 = inner.continuations[1]!;
                const e = current.continuations[0]!;
                const t = current.continuations[1]!;

                // `case (case a [False, b]) [e, t]` -> `case a [e, case b [e, t]]` (when `e` is tiny)
                if( ic0 instanceof IRConst && ic0.value === false && isTinyPureAtom( e ) )
                {
                    const next = new IRCase(
                        inner.constrTerm.clone(),
                        [ e.clone(), new IRCase( ic1.clone(), [ e.clone(), t.clone() ] ) ]
                    );
                    replaceNode( current, next );
                    continue;
                }
                // `case (case a [b, True]) [e, t]` -> `case a [case b [e, t], t]` (when `t` is tiny)
                if( ic1 instanceof IRConst && ic1.value === true && isTinyPureAtom( t ) )
                {
                    const next = new IRCase(
                        inner.constrTerm.clone(),
                        [ new IRCase( ic0.clone(), [ e.clone(), t.clone() ] ), t.clone() ]
                    );
                    replaceNode( current, next );
                    continue;
                }
                // `case (case a [True, False]) [e, t]` -> `case a [t, e]`
                if(
                    ic0 instanceof IRConst && ic1 instanceof IRConst
                    && typeof ic0.value === "boolean" && typeof ic1.value === "boolean"
                    && ic0.value !== ic1.value
                ) {
                    const next = new IRCase(
                        inner.constrTerm.clone(),
                        ic0.value === false ? [ e.clone(), t.clone() ] : [ t.clone(), e.clone() ]
                    );
                    replaceNode( current, next );
                    continue;
                }
            }

            // 2. Dense `equalsInteger` chain ending in `IRError` -> Plutus V3 `IRCase(int)`
            //    (opt-in via `lowerDenseEqIntChains` so explicit `if (n == k)` chains
            //    retain their comparison-chain lowering under default options).
            const first = lowerDenseEqIntChains ? matchEqIntCase( current ) : undefined;
            if( first )
            {
                const branches = new Map<number, IRTerm>();
                branches.set( Number( first.value ), first.thenBranch );
                let tail: IRTerm = first.elseBranch;
                let ok = true;
                while( true )
                {
                    if( tail instanceof IRError && !( irMeta( tail ).tracePoints?.length ) ) break;
                    const nxt = matchEqIntCase( tail );
                    if( nxt && nxt.scrutKey === first.scrutKey )
                    {
                        const idx = Number( nxt.value );
                        if( !branches.has( idx ) ) branches.set( idx, nxt.thenBranch );
                        tail = nxt.elseBranch;
                        continue;
                    }
                    // Also merge into an already-lowered `IRCase(scrut, [...])` on the same
                    // integer scrutinee (e.g. when an inner `x == 1` branch lowered first).
                    if(
                        tail instanceof IRCase
                        && !( irMeta( tail ).tracePoints?.length )
                        && tail.continuations.length > 0
                    ) {
                        const tailScrut = scrutKeyAndTerm( tail.constrTerm );
                        if( tailScrut && tailScrut.key === first.scrutKey )
                        {
                            for( let i = 0; i < tail.continuations.length; i++ )
                            {
                                const br = tail.continuations[i]!;
                                if( br instanceof IRError && !( irMeta( br ).tracePoints?.length ) ) continue;
                                if( !branches.has( i ) ) branches.set( i, br );
                            }
                            break;
                        }
                    }
                    ok = false;
                    break;
                }
                if( ok && branches.size >= 2 )
                {
                    const k = branches.size;
                    let dense = true;
                    const ordered: IRTerm[] = [];
                    for( let i = 0; i < k; i++ )
                    {
                        const b = branches.get( i );
                        if( !b ) { dense = false; break; }
                        ordered.push( b.clone() );
                    }
                    if( dense )
                    {
                        const intCase = new IRCase( first.scrutTerm.clone(), ordered );
                        replaceNode( current, intCase );
                        continue;
                    }
                }
                else if( ok && branches.size === 1 )
                {
                    const b0 = branches.get( 0 );
                    const b1 = branches.get( 1 );
                    if( b0 )
                    {
                        const intCase = new IRCase( first.scrutTerm.clone(), [ b0.clone() ] );
                        replaceNode( current, intCase );
                        continue;
                    }
                    if( b1 )
                    {
                        const intCase = new IRCase( first.scrutTerm.clone(), [ new IRError(), b1.clone() ] );
                        replaceNode( current, intCase );
                        continue;
                    }
                }
            }

            // 3. Void `case scrut [unit]` leaf pushdown:
            //    When every non-error return leaf of `scrut` (through `IRCase` and `let`
            //    spines) is a trace-free `IRConstr(0, [])`, replace each `IRConstr(0, [])`
            //    leaf with `(con unit ())` and eliminate the outer `case ... [unit]`.
            if(
                current.continuations.length === 1
                && current.continuations[0] instanceof IRConst
                && current.continuations[0].value === undefined
                && !( irMeta( current ).tracePoints?.length )
                && !( irMeta( current.continuations[0] ).tracePoints?.length )
                && canPushUnitIntoConstr0Leaves( current.constrTerm )
            ) {
                const pushed = pushUnitIntoConstr0Leaves( current.constrTerm );
                replaceNode( current, pushed );
                continue;
            }
        }

        const cs = current.children();
        for( let i = cs.length - 1; i >= 0; i-- ) queue.push( cs[i] );
    }

    return root;
}

function canPushUnitIntoConstr0Leaves( term: IRTerm ): boolean
{
    let hasLeaf = false;
    const stack: IRTerm[] = [ term ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( t instanceof IRError ) continue;
        if( t instanceof IRConstr )
        {
            if( Number( t.index ) !== 0 || t.fields.length !== 0 || irMeta( t ).tracePoints?.length )
            {
                return false;
            }
            hasLeaf = true;
            continue;
        }
        if( t instanceof IRCase )
        {
            if( t.continuations.length === 0 ) return false;
            for( let i = 0; i < t.continuations.length; i++ )
            {
                const c = t.continuations[i];
                if( c instanceof IRFunc ) stack.push( c.body );
                else stack.push( c );
            }
            continue;
        }
        if( t instanceof IRApp && t.fn instanceof IRFunc && t.fn.params.length === 1 )
        {
            stack.push( t.fn.body );
            continue;
        }
        return false;
    }
    return hasLeaf;
}

function pushUnitIntoConstr0Leaves( root: IRTerm ): IRTerm
{
    let out = root;
    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( t instanceof IRError ) continue;
        if( t instanceof IRConstr )
        {
            const unitLeaf = IRConst.unit;
            inheritRange( unitLeaf, t );
            if( t === out ) out = unitLeaf;
            else if( t.parent ) _modifyChildFromTo( t.parent, t, unitLeaf );
            continue;
        }
        if( t instanceof IRCase )
        {
            for( let i = 0; i < t.continuations.length; i++ )
            {
                const c = t.continuations[i];
                if( c instanceof IRFunc ) stack.push( c.body );
                else stack.push( c );
            }
            continue;
        }
        if( t instanceof IRApp && t.fn instanceof IRFunc && t.fn.params.length === 1 )
        {
            stack.push( t.fn.body );
            continue;
        }
    }
    return out;
}
