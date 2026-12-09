import { IRHash, irHashToHex } from "../../IRHash";
import { currentCompilationCtx } from "../../CompilationCtx";
import { IRFunc } from "../../IRNodes";
import { IRHoisted } from "../../IRNodes/IRHoisted";
import { IRLetted } from "../../IRNodes/IRLetted";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRTerm } from "../../IRTerm";
import { getChildren } from "../../tree_utils/getChildren";
import { _modifyChildFromTo } from "../_internal/_modifyChildFromTo";
import { findAll } from "../_internal/findAll";
import { sanifyTree } from "./sanifyTree";

export function replaceHoistedWithLetted( root: IRTerm ): void
{
    // per-compilation cache: maps a hoisted term's content hash to the
    // letted node it lowers to, so repeated occurrences share one binder
    // without re-traversing already-converted subtrees; iterative stack
    // avoids call-stack overflow on very deep terms (PEBBLE_BUGS 95).
    const hoistedCache = currentCompilationCtx().hoistedCache as Map<IRHash, WeakRef<IRLetted>>;
    const terms: IRTerm[] = [ root ];
    const entered: boolean[] = [ false ];
    const origHashes: (IRHash | undefined)[] = [ undefined ];

    while( terms.length > 0 )
    {
        const top = terms.length - 1;
        const term = terms[ top ];
        if( !entered[ top ] )
        {
            if( term instanceof IRHoisted )
            {
                const parent = term.parent!;
                if( !parent ) throw new Error("hoisted node has no parent");

                const origHash = term.hash;
                const origCached = hoistedCache.get( origHash )?.deref();
                if( origCached && ( !term.meta.forceHoist || origCached.meta.forceHoist ) )
                {
                    _modifyChildFromTo( parent, term, origCached.clone() );
                    terms.pop();
                    entered.pop();
                    origHashes.pop();
                    continue;
                }

                entered[ top ] = true;
                origHashes[ top ] = origHash;
                terms.push( term.hoisted );
                entered.push( false );
                origHashes.push( undefined );
                continue;
            }

            entered[ top ] = true;
            const children = term.children();
            for( let i = children.length - 1; i >= 0; i-- )
            {
                terms.push( children[i] );
                entered.push( false );
                origHashes.push( undefined );
            }
            continue;
        }

        const origHash = origHashes[ top ];
        terms.pop();
        entered.pop();
        origHashes.pop();

        if( term instanceof IRHoisted )
        {
            const parent = term.parent!;
            if( !parent ) throw new Error("hoisted node has no parent");

            const postHash = term.hash;
            const postCachedRaw = hoistedCache.get( postHash )?.deref();
            const postCached = postCachedRaw && ( !term.meta.forceHoist || postCachedRaw.meta.forceHoist )
                ? postCachedRaw
                : undefined;
            const letted = (
                postCached ??
                new IRLetted(
                    term.name,
                    term.hoisted,
                    { isClosed: true, forceHoist: Boolean( term.meta.forceHoist ) }
                )
            ).clone();
            if( !postCached )
            {
                hoistedCache.set( postHash, new WeakRef( letted ) );
                if( origHash ) hoistedCache.set( origHash, new WeakRef( letted ) );
            }
            _modifyChildFromTo( parent, term, letted );
        }
    }
}