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

export function replaceHoistedWithLetted( term: IRTerm ): void
{
    if( term instanceof IRHoisted )
    {
        const parent = term.parent!;
        if( !parent ) throw new Error("hoisted node has no parent");

        // per-compilation cache: maps a hoisted term's content hash to the
        // letted node it lowers to, so repeated occurrences share one binder
        // without re-traversing already-converted subtrees.
        const hoistedCache = currentCompilationCtx().hoistedCache as Map<IRHash, WeakRef<IRLetted>>;
        const origHash = term.hash;
        const origCached = hoistedCache.get( origHash )?.deref();
        if( origCached && ( !term.meta.forceHoist || origCached.meta.forceHoist ) )
        {
            _modifyChildFromTo( parent, term, origCached.clone() );
            return;
        }

        replaceHoistedWithLetted( term.hoisted );

        const postHash = term.hash;
        const postCached = hoistedCache.get( postHash )?.deref();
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
            hoistedCache.set( origHash, new WeakRef( letted ) );
        }
        _modifyChildFromTo( parent, term, letted );
        return;
    }

    const children = term.children();
    for( const c of children ) replaceHoistedWithLetted( c );
}