/**
 * Inline single-use let-bindings of the shape `((λp. body) value)`:
 *
 *   - If `body` references `p` exactly once AND that reference is NOT
 *     trapped inside a nested closure (IRFunc/IRRecursive) within
 *     `body`, replace the entire app with `body[p := value]`. The
 *     nested-closure guard is critical: a use that's syntactically
 *     "once" inside a recursive body is actually evaluated once per
 *     iteration, and inlining there would move per-iteration work to a
 *     value the caller currently evaluates once.
 *   - If `body` references `p` zero times, drop the let and replace
 *     the app with `body`.
 *
 * IRCase continuations are themselves IRFunc nodes (case-cons branches
 * take h/t lambdas), but the case dispatches each continuation AT MOST
 * ONCE per case eval, so they don't count as "trapping" closures — we
 * treat IRFunc reached *as a direct case continuation* as transparent.
 *
 * If `body` uses `p` two or more times we don't inline either (would
 * duplicate the term in the output).
 */

import { IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConst } from "../../IRNodes/IRConst";
import { IRConstr } from "../../IRNodes/IRConstr";
import { IRDelayed } from "../../IRNodes/IRDelayed";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRHoisted } from "../../IRNodes/IRHoisted";
import { IRLetted } from "../../IRNodes/IRLetted";
import { IRNative } from "../../IRNodes/IRNative";
import { IRNativeTag } from "../../IRNodes/IRNative/IRNativeTag";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRTerm } from "../../IRTerm";
import { IRVar } from "../../IRNodes/IRVar";
import { _modifyChildFromTo } from "../_internal/_modifyChildFromTo";
import { BUILTIN_ARITY, TOTAL_BUILTINS } from "../_internal/builtinInfo";
import { irMeta } from "../../sourceMap/irRanges";
import { substituteInTracePoints } from "../../sourceMap/irTraces";

interface EnvBuiltinInfo {
    readonly total: boolean;
    readonly remainingArity: number;
}

function collectEnvBuiltins( root: IRTerm ): Map<symbol, EnvBuiltinInfo>
{
    const seen = new Set<symbol>();
    const ambiguous = new Set<symbol>();
    const bindings: Array<[ symbol, IRTerm ]> = [];

    const record = ( sym: symbol, rhs?: IRTerm ) => {
        if( seen.has( sym ) ) { ambiguous.add( sym ); return; }
        seen.add( sym );
        if( rhs ) bindings.push([ sym, rhs ]);
    };

    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if(
            t instanceof IRCase
            && t.constrTerm instanceof IRConstr
            && Number( t.constrTerm.index ) === 0
            && t.continuations.length === 1
            && t.continuations[0] instanceof IRFunc
        ) {
            const fn = t.continuations[0];
            const fields = t.constrTerm.fields;
            const n = Math.min( fn.params.length, fields.length );
            for( let i = 0; i < n; i++ ) record( fn.params[i], fields[i] );
            for( let i = n; i < fn.params.length; i++ ) record( fn.params[i] );
        }
        else if( t instanceof IRApp && t.fn instanceof IRFunc && t.fn.params.length === 1 )
        {
            record( t.fn.params[0], t.arg );
        }
        else if( t instanceof IRFunc )
        {
            // Only record params if not already recorded via parent let/case-constr
            const p = t.parent;
            const handledByParent =
                ( p instanceof IRApp && p.fn === t && t.params.length === 1 )
                || (
                    p instanceof IRCase
                    && p.constrTerm instanceof IRConstr
                    && Number( p.constrTerm.index ) === 0
                    && p.continuations.length === 1
                    && p.continuations[0] === t
                );
            if( !handledByParent )
            {
                for( const sym of t.params ) record( sym );
            }
        }
        for( const c of t.children() ) stack.push( c );
    }

    const env = new Map<symbol, EnvBuiltinInfo>();
    let progress = true;
    while( progress )
    {
        progress = false;
        for( const [ sym, rhs ] of bindings )
        {
            if( ambiguous.has( sym ) || env.has( sym ) ) continue;
            const info = resolveTermBuiltinInfo( rhs, env );
            if( info && info.remainingArity > 0 )
            {
                env.set( sym, info );
                progress = true;
            }
        }
    }
    return env;
}

function resolveTermBuiltinInfo(
    t: IRTerm,
    env: ReadonlyMap<symbol, EnvBuiltinInfo>
): EnvBuiltinInfo | undefined
{
    while( t instanceof IRHoisted ) t = t.hoisted;
    while( t instanceof IRLetted ) t = t.value;
    if( t instanceof IRNative )
    {
        const arity = BUILTIN_ARITY.get( t.tag );
        if( typeof arity !== "number" ) return undefined;
        return { total: TOTAL_BUILTINS.has( t.tag ), remainingArity: arity };
    }
    if( t instanceof IRVar )
    {
        return env.get( t.name );
    }
    if( t instanceof IRApp )
    {
        let cur: IRTerm = t;
        let argc = 0;
        while( cur instanceof IRApp )
        {
            argc++;
            cur = cur.fn instanceof IRHoisted ? cur.fn.hoisted : cur.fn;
        }
        const base = resolveTermBuiltinInfo( cur, env );
        if( !base || argc >= base.remainingArity ) return undefined;
        return { total: base.total, remainingArity: base.remainingArity - argc };
    }
    return undefined;
}

export function inlineSingleUseLetBindingsAndReturnRoot( term: IRTerm ): IRTerm
{
    // Iterate until a full pass finds nothing to rewrite. Each rewrite
    // restarts the walk from the (possibly new) root because the tree
    // shape near the rewrite changes and may expose further candidates.
    let didChange = true;
    while( didChange )
    {
        didChange = false;
        const envBuiltins = collectEnvBuiltins( term );
        const stack: IRTerm[] = [ term ];
        outer: while( stack.length > 0 )
        {
            const t = stack.pop()!;

            if(
                t instanceof IRApp
                && t.fn instanceof IRFunc
                && t.fn.params.length === 1
            ) {
                const fn = t.fn;
                const p = fn.params[0];
                const value = t.arg;

                // Beta-reduce when the argument is itself just a
                // variable access. Replacing every `IRVar(p)` with
                // `IRVar(x)` costs the same per access (a single env
                // lookup either way) and saves the surrounding
                // `(λp. …) x` lambda + application. Always safe,
                // regardless of how many times `p` is used and
                // regardless of whether the uses sit inside a recursive
                // body — there's no work to multiply.
                if( value instanceof IRVar && !( irMeta( value ).tracePoints?.length ) )
                {
                    // the binding goes: removed traces reading `p` read `value` (each case below)
                    substituteInTracePoints( fn.body, p, value );
                    const newBody = substituteAllVar( fn.body, p, value );
                    term = replaceWithBody( term, t, newBody );
                    didChange = true;
                    stack.push( newBody );
                    continue;
                }

                const pureVal = isEffectFree( value, envBuiltins );
                const stats = countVarUses( fn.body, p, pureVal );

                if( stats.count === 0 )
                {
                    // Dead let — replace with body, dropping the value.
                    substituteInTracePoints( fn.body, p, value );
                    term = replaceWithBody( term, t, fn.body );
                    didChange = true;
                    stack.push( fn.body );
                    continue;
                }
                if( stats.count === 1 && !stats.trapped )
                {
                    substituteInTracePoints( fn.body, p, value );
                    substituteVar( fn.body, p, value );
                    term = replaceWithBody( term, t, fn.body );
                    didChange = true;
                    stack.push( fn.body );
                    continue;
                }
                if(
                    stats.count === 1
                    && stats.trapped
                    && isSyntacticValue( value )
                    && !containsFreeVar( value, p )
                ) {
                    substituteInTracePoints( fn.body, p, value );
                    substituteVar( fn.body, p, value );
                    term = replaceWithBody( term, t, fn.body );
                    didChange = true;
                    stack.push( fn.body );
                    continue;
                }
                // count >= 2, or trapped-with-computational-value → leave alone
            }
            else if(
                t instanceof IRApp
                && t.fn instanceof IRFunc
                && t.fn.params.length > 1
            ) {
                const fn = t.fn;
                const p = fn.params[0];
                const value = t.arg;
                if( value instanceof IRVar && !( irMeta( value ).tracePoints?.length ) )
                {
                    if( !fn.params.includes( value.name ) )
                    {
                        substituteInTracePoints( fn.body, p, value );
                        fn.body = substituteAllVar( fn.body, p, value );
                        fn.body.parent = fn;
                        fn.params.shift();
                        fn.markHashAsInvalid();
                        term = replaceWithBody( term, t, fn );
                        didChange = true;
                        stack.push( fn );
                        continue;
                    }
                }
                else
                {
                    const stats = countVarUses( fn.body, p, false );
                    if(
                        (
                            ( stats.count === 0 && isEffectFree( value, envBuiltins ) )
                            || ( stats.count === 1 && isSyntacticValue( value ) )
                        )
                        && !containsAnyFreeVar( value, fn.params )
                    ) {
                        substituteInTracePoints( fn.body, p, value );
                        if( stats.count === 1 ) substituteVar( fn.body, p, value );
                        fn.params.shift();
                        fn.markHashAsInvalid();
                        term = replaceWithBody( term, t, fn );
                        didChange = true;
                        stack.push( fn );
                        continue;
                    }
                }
            }
            else if(
                t instanceof IRCase
                && t.continuations.length === 1
                && t.continuations[0] instanceof IRFunc
                && t.constrTerm instanceof IRConstr
                && Number( t.constrTerm.index ) === 0
            ) {
                const fn = t.continuations[0] as IRFunc;
                const fields = t.constrTerm.fields;
                const nApplied = Math.min( fn.params.length, fields.length );
                const isUnderOuterLambda = fn.params.length > fields.length;

                let reduced = false;
                for( let i = 0; i < nApplied; i++ )
                {
                    const p = fn.params[i];
                    const value = fields[i];

                    let canReduce = false;
                    let substAll = false;
                    let substSingle = false;

                    if( value instanceof IRVar && !( irMeta( value ).tracePoints?.length ) )
                    {
                        if( !fn.params.includes( value.name ) )
                        {
                            canReduce = true;
                            substAll = true;
                        }
                    }
                    else
                    {
                        const pureVal = isEffectFree( value, envBuiltins );
                        const stats = countVarUses( fn.body, p, pureVal && !isUnderOuterLambda );
                        if(
                            stats.count === 0
                            && ( fields.length === 1 || pureVal )
                            && !containsAnyFreeVar( value, fn.params )
                        ) {
                            canReduce = true;
                        }
                        else if(
                            stats.count === 1
                            && !stats.trapped
                            && !isUnderOuterLambda
                            && ( fields.length === 1 || pureVal )
                            && !containsAnyFreeVar( value, fn.params )
                        ) {
                            canReduce = true;
                            substSingle = true;
                        }
                        else if(
                            stats.count === 1
                            && ( stats.trapped || isUnderOuterLambda )
                            && isSyntacticValue( value )
                            && !containsAnyFreeVar( value, fn.params )
                        ) {
                            canReduce = true;
                            substSingle = true;
                        }
                    }

                    if( !canReduce ) continue;

                    substituteInTracePoints( fn.body, p, value );
                    if( substAll )
                    {
                        fn.body = substituteAllVar( fn.body, p, value );
                        fn.body.parent = fn;
                    }
                    else if( substSingle )
                    {
                        substituteVar( fn.body, p, value );
                    }

                    fn.params.splice( i, 1 );
                    fn.markHashAsInvalid();
                    const remainingArgs = Array.from( fields ).filter( ( _, j ) => j !== i );

                    let replacement: IRTerm;
                    if( remainingArgs.length === 0 )
                    {
                        replacement = fn.params.length === 0 ? fn.body : fn;
                    }
                    else if( remainingArgs.length === 1 )
                    {
                        replacement = new IRApp( fn, remainingArgs[0] );
                    }
                    else if( remainingArgs.length === 2 && fn.params.length === 2 )
                    {
                        replacement = new IRApp(
                            new IRFunc(
                                [ fn.params[0] ],
                                new IRApp(
                                    new IRFunc( [ fn.params[1] ], fn.body ),
                                    remainingArgs[1]
                                )
                            ),
                            remainingArgs[0]
                        );
                    }
                    else
                    {
                        replacement = new IRCase( new IRConstr( 0, remainingArgs ), [ fn ] );
                    }

                    term = replaceWithBody( term, t, replacement );
                    didChange = true;
                    stack.push( replacement );
                    reduced = true;
                    break;
                }
                if( reduced ) continue;
            }

            stack.push( ...t.children() );
        }
    }
    return term;
}

/** Returns true if `term` contains a free `IRVar(p)` reference. A
 * binding inside `term` that re-uses `p`'s symbol shadows it (these
 * are rare given fresh-symbol minting, but the check is cheap). */
function containsFreeVar( term: IRTerm, p: symbol ): boolean
{
    const stack: IRTerm[] = [ term ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( t instanceof IRVar && t.name === p ) return true;
        if( t instanceof IRFunc && t.params.includes( p ) ) continue;
        if( t instanceof IRRecursive && t.name === p ) continue;
        stack.push( ...t.children() );
    }
    return false;
}

function containsAnyFreeVar( term: IRTerm, params: readonly symbol[] ): boolean
{
    if( params.length === 0 ) return false;
    if( params.length === 1 ) return containsFreeVar( term, params[0] );
    const set = new Set<symbol>( params );
    const stack: IRTerm[] = [ term ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( t instanceof IRVar && set.has( t.name ) ) return true;
        if( t instanceof IRFunc && t.params.some( p => set.has( p ) ) )
        {
            const sub = params.filter( p => !t.params.includes( p ) );
            if( sub.some( p => containsFreeVar( t.body, p ) ) ) return true;
            continue;
        }
        if( t instanceof IRRecursive && set.has( t.name ) )
        {
            const sub = params.filter( p => p !== t.name );
            if( sub.some( p => containsFreeVar( t.body, p ) ) ) return true;
            continue;
        }
        stack.push( ...t.children() );
    }
    return false;
}

/**
 * A "syntactic value" is a term whose evaluation does no work beyond
 * binding/closure construction — duplicating it across a recursive
 * boundary doesn't multiply runtime cost. Specifically:
 *
 *   - `IRFunc` / `IRRecursive` — closure values; per-construction is
 *     ~zero cost, and the body only runs when the closure is applied
 *     (which happens at the use-site frequency either way).
 *   - `IRConst` — literal value.
 *   - `IRVar` — already just an environment lookup.
 *   - `IRDelayed` — produces a thunk; the inner term only runs on
 *     force, at the use-site frequency.
 *
 * NOTE: `IRNative` is deliberately NOT included. While a bare native
 * reference is itself cheap, in Pebble's pipeline `hoistForcedNatives`
 * specifically wraps each forced builtin (e.g. `headList`,
 * `tailList`, `ifThenElse`) once at the top via `(λvar. …) IRNative`,
 * so that the runtime `force` happens once and is shared. Inlining
 * the `IRNative` back into a recursive body undoes that sharing —
 * the resulting compiled UPLC re-issues the force per iteration.
 * `IRHoisted`/`IRLetted` are transparent wrappers: we unwrap to check
 * the inner term.
 */
function isEffectFree( t: IRTerm, envBuiltins?: ReadonlyMap<symbol, EnvBuiltinInfo> ): boolean
{
    if( irMeta( t ).tracePoints?.length ) return false;
    while( t instanceof IRHoisted )
    {
        t = t.hoisted;
        if( irMeta( t ).tracePoints?.length ) return false;
    }
    if(
        t instanceof IRFunc
        || t instanceof IRRecursive
        || t instanceof IRConst
        || t instanceof IRVar
        || t instanceof IRDelayed
    ) return true;
    if( t instanceof IRLetted ) return isEffectFree( t.value, envBuiltins );
    if( t instanceof IRConstr ) return Array.from( t.fields ).every( f => isEffectFree( f, envBuiltins ) );
    if( t instanceof IRApp )
    {
        const args: IRTerm[] = [];
        let cur: IRTerm = t;
        while( cur instanceof IRApp )
        {
            if( irMeta( cur ).tracePoints?.length ) return false;
            args.push( cur.arg );
            cur = cur.fn instanceof IRHoisted ? cur.fn.hoisted : cur.fn;
        }
        if( irMeta( cur ).tracePoints?.length ) return false;
        if( !args.every( a => isEffectFree( a, envBuiltins ) ) ) return false;
        if( cur instanceof IRNative )
        {
            const arity = BUILTIN_ARITY.get( cur.tag );
            if( typeof arity === "number" )
            {
                // Under-saturated partial app of ANY builtin is pure; saturated is pure if total
                if( args.length < arity ) return true;
                if( args.length === arity && TOTAL_BUILTINS.has( cur.tag ) ) return true;
            }
            if( args.length === 1 && TOTAL_BUILTINS.has( cur.tag ) ) return true;
        }
        else if( cur instanceof IRVar && envBuiltins )
        {
            const info = envBuiltins.get( cur.name );
            if( info )
            {
                if( args.length < info.remainingArity ) return true;
                if( args.length === info.remainingArity && info.total ) return true;
            }
        }
    }
    if(
        t instanceof IRCase
        && t.continuations.length === 1
        && t.constrTerm instanceof IRConstr
        && Number( t.constrTerm.index ) === 0
    ) {
        const fields = Array.from( t.constrTerm.fields );
        if( fields.every( f => isEffectFree( f, envBuiltins ) ) )
        {
            const head = t.continuations[0];
            if( !irMeta( head ).tracePoints?.length )
            {
                if( head instanceof IRNative )
                {
                    const arity = BUILTIN_ARITY.get( head.tag );
                    if( typeof arity === "number" )
                    {
                        if( fields.length < arity ) return true;
                        if( fields.length === arity && TOTAL_BUILTINS.has( head.tag ) ) return true;
                    }
                }
                else if( head instanceof IRVar && envBuiltins )
                {
                    const info = envBuiltins.get( head.name );
                    if( info )
                    {
                        if( fields.length < info.remainingArity ) return true;
                        if( fields.length === info.remainingArity && info.total ) return true;
                    }
                }
            }
        }
    }
    return false;
}

function isSyntacticValue( t: IRTerm ): boolean
{
    if( irMeta( t ).tracePoints?.length ) return false;
    while( t instanceof IRHoisted )
    {
        t = (t as IRHoisted).hoisted;
        if( irMeta( t ).tracePoints?.length ) return false;
    }
    while( t instanceof IRLetted )
    {
        t = (t as IRLetted).value;
        if( irMeta( t ).tracePoints?.length ) return false;
    }
    return (
        t instanceof IRFunc
        || t instanceof IRRecursive
        || t instanceof IRConst
        || t instanceof IRVar
        || t instanceof IRDelayed
    );
}

function replaceWithBody( root: IRTerm, app: IRTerm, body: IRTerm ): IRTerm
{
    const parent = app.parent;
    if( parent === undefined )
    {
        body.parent = undefined;
        return body;
    }
    _modifyChildFromTo( parent, app, body );
    return root;
}

type UseStats = {
    /** total syntactic uses (capped at 2). */
    count: 0 | 1 | 2;
    /** when count === 1, whether that use is trapped inside a nested
     *  closure (IRFunc-non-case-cont or IRRecursive) within `body`. */
    trapped: boolean;
};

/** Count IRVar(p) references in `body` accurately. Caps at 2 — we
 * only care about 0/1/many — but ALWAYS walks the whole tree, so we
 * correctly distinguish "1 trapped use" from "1 trapped + 1 more".
 */
function countVarUses( body: IRTerm, p: symbol, allowImmediateApp: boolean = false ): UseStats
{
    let count = 0;
    let firstUseTrapped = false;

    type Frame = { node: IRTerm; trapped: boolean };
    const stack: Frame[] = [ { node: body, trapped: false } ];

    while( stack.length > 0 )
    {
        const { node: t, trapped } = stack.pop()!;

        if( t instanceof IRVar )
        {
            if( t.name === p )
            {
                if( count === 0 ) firstUseTrapped = trapped;
                count++;
                if( count >= 2 ) return { count: 2, trapped: false };
            }
            continue;
        }

        // Symbols are minted fresh on each binder, so shadowing is rare,
        // but the guard is cheap and protects against any reuse.
        if( t instanceof IRFunc && t.params.includes( p ) ) continue;
        if( t instanceof IRRecursive && t.name === p ) continue;

        // Determine the trap state for descending into this node:
        //   - IRRecursive always traps (loop introduces multi-eval).
        //   - IRFunc traps EXCEPT when it's a direct case continuation
        //     (`IRCase(_, […, this IRFunc, …])`): the case dispatches
        //     it at most once per case eval, so it's transparent.
        let childTrapped = trapped;
        if( t instanceof IRRecursive ) childTrapped = true;
        else if( t instanceof IRFunc )
        {
            const parent = t.parent;
            const isCaseContinuation =
                parent instanceof IRCase
                && Array.from( parent.continuations ).includes( t );
            const isImmediateApp =
                allowImmediateApp
                && parent instanceof IRApp
                && parent.fn === t
                && t.params.length === 1;
            if( !isCaseContinuation && !isImmediateApp ) childTrapped = true;
        }

        for( const c of t.children() ) stack.push( { node: c, trapped: childTrapped } );
    }
    return { count: count as 0 | 1, trapped: firstUseTrapped };
}

/**
 * Replace EVERY `IRVar(p)` inside `body` with a fresh clone of
 * `replacement`. Used for the var-arg beta-reduction: substituting one
 * variable name for another anywhere it appears.
 *
 * Returns the (possibly new) body. If `body` itself is `IRVar(p)`,
 * returns a fresh clone of `replacement` — the caller is responsible
 * for wiring it into the parent.
 */
function substituteAllVar( body: IRTerm, p: symbol, replacement: IRTerm ): IRTerm
{
    if( body instanceof IRVar && body.name === p )
    {
        return replacement.clone();
    }

    const stack: IRTerm[] = [ body ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;

        // Don't descend into scopes that shadow p (unique-symbol
        // invariant makes this rare, but the guard is cheap).
        if( t instanceof IRFunc && t.params.includes( p ) ) continue;
        if( t instanceof IRRecursive && t.name === p ) continue;

        // Snapshot children before mutating (children() returns a fresh
        // array, so the loop is stable across modifications).
        const children = t.children();
        for( const child of children )
        {
            if( child instanceof IRVar && child.name === p )
            {
                // `t` must be a parent term because we got `child` from
                // `t.children()`. Cast to satisfy the type checker.
                _modifyChildFromTo( t as any, child, replacement.clone() );
            }
            else
            {
                stack.push( child );
            }
        }
    }
    return body;
}

/** Replace the (single) IRVar(p) inside `body` with `replacement`. */
function substituteVar( body: IRTerm, p: symbol, replacement: IRTerm ): void
{
    const stack: IRTerm[] = [ body ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;

        if( t instanceof IRVar && t.name === p )
        {
            const parent = t.parent;
            if( parent !== undefined ) _modifyChildFromTo( parent, t, replacement );
            return;
        }

        if( t instanceof IRFunc && t.params.includes( p ) ) continue;
        if( t instanceof IRRecursive && t.name === p ) continue;

        stack.push( ...t.children() );
    }
}
