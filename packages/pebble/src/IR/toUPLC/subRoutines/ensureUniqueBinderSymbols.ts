import { IRFunc } from "../../IRNodes/IRFunc";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRVar } from "../../IRNodes/IRVar";
import { IRTerm } from "../../IRTerm";
import { irMeta } from "../../sourceMap/irRanges";
import { substituteInTracePoints } from "../../sourceMap/irTraces";

/**
 * Alpha-rename duplicate binder symbols so every `IRFunc` parameter (and
 * `IRRecursive` self-symbol) in the IR tree has a globally unique `symbol`.
 *
 * Cloned IR subtrees reuse binder symbols; downstream passes like
 * `groupIndependentApplications`, `scopeAndOrderBindings`, and
 * `hoistLoopInvariantPartialBuiltins` rely on symbol uniqueness so they never
 * have to bail on ambiguous binders or confuse shadowed variables.
 *
 * The FIRST occurrence of each symbol is preserved intact; only duplicate
 * binders receive fresh symbols, and any removed-trace recipes / `applied`
 * points inside the renamed scope are updated via `substituteInTracePoints`.
 */
export function ensureUniqueBinderSymbols( root: IRTerm ): void
{
    const seenBinders = new Set<symbol>();

    function renameInScope( node: IRTerm, map: ReadonlyMap<symbol, symbol> ): void
    {
        const stack: Array<{ term: IRTerm; env: ReadonlyMap<symbol, symbol> }> = [
            { term: node, env: map }
        ];

        while( stack.length > 0 )
        {
            const { term: t, env } = stack.pop()!;

            // Update `applied` parameter symbol in any attached tracePoints
            const tps = irMeta( t ).tracePoints;
            if( tps && env.size > 0 )
            {
                for( const p of tps )
                {
                    if( p.applied !== undefined )
                    {
                        const mapped = env.get( p.applied );
                        if( mapped !== undefined ) ( p as any ).applied = mapped;
                    }
                }
            }

            if( t instanceof IRVar )
            {
                const mapped = env.get( t.name );
                if( mapped !== undefined )
                {
                    ( t as { name: symbol } ).name = mapped;
                    t.markHashAsInvalid();
                }
                continue;
            }

            if( t instanceof IRFunc )
            {
                let nextEnv = env;
                let mutated = false;
                for( let i = 0; i < t.params.length; i++ )
                {
                    const p = t.params[i];
                    if( seenBinders.has( p ) )
                    {
                        const fresh = Symbol( p.description && p.description.length > 0 ? p.description : "v" );
                        seenBinders.add( fresh );
                        t.params[i] = fresh;
                        mutated = true;
                        if( nextEnv === env ) nextEnv = new Map( env );
                        ( nextEnv as Map<symbol, symbol> ).set( p, fresh );
                        substituteInTracePoints( t.body, p, new IRVar( fresh ) );
                    }
                    else
                    {
                        seenBinders.add( p );
                        if( nextEnv.has( p ) )
                        {
                            if( nextEnv === env ) nextEnv = new Map( env );
                            ( nextEnv as Map<symbol, symbol> ).delete( p );
                        }
                    }
                }
                if( mutated ) t.markHashAsInvalid();
                stack.push({ term: t.body, env: nextEnv });
                continue;
            }

            if( t instanceof IRRecursive )
            {
                let nextEnv = env;
                const p = t.name;
                if( seenBinders.has( p ) )
                {
                    const fresh = Symbol( p.description && p.description.length > 0 ? p.description : "rec" );
                    seenBinders.add( fresh );
                    ( t as { name: symbol } ).name = fresh;
                    t.markHashAsInvalid();
                    if( nextEnv === env ) nextEnv = new Map( env );
                    ( nextEnv as Map<symbol, symbol> ).set( p, fresh );
                    substituteInTracePoints( t.body, p, new IRVar( fresh ) );
                }
                else
                {
                    seenBinders.add( p );
                    if( nextEnv.has( p ) )
                    {
                        if( nextEnv === env ) nextEnv = new Map( env );
                        ( nextEnv as Map<symbol, symbol> ).delete( p );
                    }
                }
                stack.push({ term: t.body, env: nextEnv });
                continue;
            }

            const children = t.children();
            for( let i = children.length - 1; i >= 0; i-- )
            {
                stack.push({ term: children[i], env });
            }
        }
    }

    renameInScope( root, new Map() );
}
