import { IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConst } from "../../IRNodes/IRConst";
import { IRConstr } from "../../IRNodes/IRConstr";
import { IRDelayed } from "../../IRNodes/IRDelayed";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRHoisted } from "../../IRNodes/IRHoisted";
import { IRLetted } from "../../IRNodes/IRLetted";
import { IRNative } from "../../IRNodes/IRNative";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRVar } from "../../IRNodes/IRVar";
import { IRTerm } from "../../IRTerm";
import { irMeta } from "../../sourceMap/irRanges";
import { BUILTIN_ARITY, TOTAL_BUILTINS } from "./builtinInfo";

export interface EnvBuiltinInfo {
    readonly total: boolean;
    readonly remainingArity: number;
}

/**
 * Collects variables bound to builtins or under-saturated partial builtin
 * applications so `isEffectFree` can recognize pure calls through hoisted
 * or let-bound builtin aliases.
 */
export function collectEnvBuiltins( root: IRTerm ): Map<symbol, EnvBuiltinInfo>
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

export function resolveTermBuiltinInfo(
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

/**
 * Conservatively returns `true` only if evaluating `t` is guaranteed to
 * terminate without erroring, without emitting traces, and without carrying
 * stripped tracePoints. Used to guard dead-binding removal and reordering.
 */
export function isEffectFree( t: IRTerm, envBuiltins?: ReadonlyMap<symbol, EnvBuiltinInfo> ): boolean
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
        || t instanceof IRNative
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
