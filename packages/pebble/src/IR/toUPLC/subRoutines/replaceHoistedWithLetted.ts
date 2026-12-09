import { forEachPostOrder } from "../../utils/iterativeTree";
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
    // children first (a walk of its own stack: PEBBLE_BUGS 95)
    forEachPostOrder( root, replaceIfHoisted );
}

function replaceIfHoisted( term: IRTerm ): void
{
    // then check if hoisted
    if(!( term instanceof IRHoisted )) return;

    const parent = term.parent!;
    if( !parent ) throw new Error("hoisted node has no parent");

    // per-compilation cache: maps a hoisted term's content hash to the
    // letted node it lowers to, so repeated occurrences share one binder.
    const hoistedCache = currentCompilationCtx().hoistedCache as Map<IRHash, WeakRef<IRLetted>>;
    const cached = hoistedCache.get( term.hash )?.deref();
    const letted = (
        cached ??
        new IRLetted(
            term.name,
            term.hoisted,
            { isClosed: true }
        )
    ).clone();
    if( !cached ) hoistedCache.set( term.hash, new WeakRef( letted ) );

    // replace hoisted with letted
    _modifyChildFromTo( parent, term, letted );
}