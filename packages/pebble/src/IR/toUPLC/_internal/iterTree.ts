import { IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConstr } from "../../IRNodes/IRConstr";
import { IRDelayed } from "../../IRNodes/IRDelayed";
import { IRForced } from "../../IRNodes/IRForced";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRHoisted } from "../../IRNodes/IRHoisted";
import { IRLetted } from "../../IRNodes/IRLetted";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRTerm } from "../../IRTerm";
import { sanifyTree } from "../subRoutines/sanifyTree";

/**
 * Visits every term of `_term`, a term before the terms it holds.
 *
 * `fn` may replace the term it is given in its parent, and must then return `true`: the
 * parent holds other terms than the ones this walk was about to visit, so those are
 * forgotten and the parent is visited again, with what it holds now.
 *
 * ONLY those: the terms still to visit that the PARENT holds. Whatever else is waiting
 * belongs to a term further up — the other branches of a `case` the replaced term is deep
 * inside of, the other fields of a `constr` — and is still to be visited. (This used to
 * forget every waiting term marked as "a later child of its parent", whoever the parent: a
 * term replaced anywhere inside the last branch of a `case` made the walk skip all the
 * other branches, so that a pass replacing something everywhere did it in one branch of
 * the program and left the rest as it was.)
 */
export function iterTree(
    _term: IRTerm,
    fn: ( elem: IRTerm, dbn: number ) => (boolean | undefined | void),
    // necessary for letted hash calculation (exclude hoisted)
    shouldSkipNode?: ( elem: IRTerm, dbn: number ) => boolean,
    shouldExit?: ( elem: IRTerm, dbn: number ) => boolean
): void
{
    const has_shouldSkipNode = typeof shouldSkipNode === "function";
    const has_shouldExit = typeof shouldExit === "function";
    /**
     * `heldBy`: the term that was holding this one when it was added (none for the root);
     * `skip`: when the term is visited again because a term it holds was replaced, the terms
     * it holds that the walk has just been all through (see below)
     */
    const stack: { term: IRTerm, dbn: number, heldBy?: IRTerm, skip?: Set<IRTerm> }[] = [{ term: _term, dbn: 0 }];
    /**
     * each term visited, as last visited: its depth (where to visit it again from) and the
     * terms it held, in the order they were added to the stack
     */
    const visitOf = new Map<IRTerm, { dbn: number, held: IRTerm[] }>();

    while( stack.length > 0 )
    {
        const { term: t, dbn, skip } = stack.pop()!;

        if( has_shouldSkipNode && shouldSkipNode( t, dbn ) ) continue;

        const termParent = t.parent;
        const negDbn = t instanceof IRFunc || t instanceof IRRecursive ? t.arity : 0;

        const modifiedParent = fn( t, dbn ) === true;

        if( has_shouldExit && shouldExit( t, dbn ) ) return;

        if( modifiedParent && termParent !== undefined )
        {
            // what the parent was holding and is still waiting: not what it holds any more
            const waiting = new Set<IRTerm>();
            while( stack.length > 0 && stack[ stack.length - 1 ].heldBy === termParent ) waiting.add( stack.pop()!.term );
            // the parent is visited again, with what it holds now; NOT the terms it held that
            // the walk has been all through since the parent was visited (those after `t`, the
            // order being last first): nothing in them changed, and every `fn` given here does
            // nothing more to a term it has done its work on. Going all through them again
            // made the walk quadratic in the depth of a term: the builtin of an application
            // is visited after its argument, and an expression thousands of applications
            // deep (a chain of `const`s each read by the next) was walked again from each one
            // whose builtin was replaced (PEBBLE_BUGS 95)
            const parentVisit = visitOf.get( termParent );
            const walked = new Set<IRTerm>();
            if( parentVisit !== undefined )
            {
                for( const held of parentVisit.held )
                {
                    if( held !== t && !waiting.has( held ) ) walked.add( held );
                }
            }
            // restart from the parent
            stack.push({ term: termParent, dbn: parentVisit?.dbn ?? dbn - negDbn, heldBy: termParent.parent, skip: walked });
            continue;
        }

        // what `t` holds, in the order to add to the stack, and their depth
        let held: IRTerm[];
        let heldDbn = dbn;
        if( t instanceof IRApp ) held = [ t.fn, t.arg ];
        else if( t instanceof IRCase )
        {
            held = [ t.constrTerm ];
            for( let i = 0; i < t.continuations.length; i++ ) held.push( t.continuations[i] );
        }
        else if( t instanceof IRConstr ) held = Array.from( t.fields );
        else if( t instanceof IRDelayed ) held = [ t.delayed ];
        else if( t instanceof IRForced ) held = [ t.forced ];
        else if( t instanceof IRFunc || t instanceof IRRecursive )
        {
            held = [ t.body ];
            heldDbn = dbn + t.arity;
        }
        else if( t instanceof IRHoisted )
        {
            // 0 because hoisted are closed
            // for hoisted we keep track of the depth inside the term
            held = [ t.hoisted ];
            heldDbn = 0;
        }
        // same stuff as the hoisted terms
        // the only difference is that depth is then incremented
        // once the letted term reaches its final position
        else if( t instanceof IRLetted ) held = [ t.value ];
        else held = t.children();

        visitOf.set( t, { dbn, held } );
        for( let i = 0; i < held.length; i++ )
        {
            if( skip !== undefined && skip.has( held[i] ) ) continue;
            stack.push({ term: held[i], dbn: heldDbn, heldBy: t });
        }
    }
    sanifyTree( _term );
}
