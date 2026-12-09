import type { IRTerm } from "../IRTerm";

/*
 * Walks of a whole IR term that keep their own stack.
 *
 * An IR term is as deep as the expression it compiles: a chain of `const`s each read by the
 * next, once inlined, is thousands of applications deep. Every walk that went down a term
 * by calling itself — the hash of a node, its copy — overflowed the JavaScript stack there
 * ("Maximum call stack size exceeded", PEBBLE_BUGS 95).
 */

/** `true` while `hashDescendants` walks a term (see there) */
let hashingDescendants = false;

/**
 * Computes the hashes of the descendants of `root` that have none yet, each after its
 * children's: once it returns, `root`'s hash takes only its children's, already there.
 *
 * Called by every node's `hash` before it combines its children's. A term that remembers
 * its hash holds only terms that do (see `invalidateHashesFrom`), so a child with a hash is
 * not entered.
 *
 * The walk computes each hash by reading the node's `hash`, which calls this function again:
 * that call does nothing, the node's children having their hashes by then (a node's `hash`
 * reads only its children's).
 */
export function hashDescendants( root: IRTerm ): void
{
    if( hashingDescendants ) return;
    hashingDescendants = true;
    try
    {
        // the terms to hash, each above the terms it holds that have no hash yet; `entered[i]`
        // once those are on the stack (above `terms[i]`)
        const terms: IRTerm[] = [];
        const entered: boolean[] = [];
        pushUnhashedChildren( root, terms, entered );
        while( terms.length > 0 )
        {
            const top = terms.length - 1;
            const term = terms[ top ];
            if( !entered[ top ] )
            {
                entered[ top ] = true;
                pushUnhashedChildren( term, terms, entered );
                continue;
            }
            terms.pop();
            entered.pop();
            // every child of `term` has its hash: this computes the node's alone
            void term.hash;
        }
    }
    finally
    {
        hashingDescendants = false;
    }
}

/** the first child on top: the order of the recursion `hashDescendants` replaces */
function pushUnhashedChildren( term: IRTerm, terms: IRTerm[], entered: boolean[] ): void
{
    const children = term.children();
    for( let i = children.length - 1; i >= 0; i-- )
    {
        if( children[i].isHashPresent() ) continue;
        terms.push( children[i] );
        entered.push( false );
    }
}

/** a node that can be copied from copies of its children (see `cloneIR`) */
interface CloneableWith {
    /**
     * what the node's own `clone` read of it before copying its children (a letted's `name`,
     * which takes its hash: the copies of its children then remember theirs, as the copy of
     * a term that remembers its hash must); returned to `cloneWith`
     */
    beforeClone?(): unknown;
    /** a copy of this node whose children are `children`, given in the order of `children()` */
    cloneWith( children: IRTerm[], before?: unknown ): IRTerm;
}

/**
 * told of every node `cloneIR` copies, while set (see `setCloneObserver`): the conversion of
 * TIR to IR follows the copies of the terms it has not finished (`TirLettedExpr.toIR`)
 */
let cloneObserver: (( original: IRTerm, copy: IRTerm ) => void) | undefined = undefined;

/** sets the observer of the copies `cloneIR` makes; returns the one it replaces */
export function setCloneObserver(
    observer: (( original: IRTerm, copy: IRTerm ) => void) | undefined
): (( original: IRTerm, copy: IRTerm ) => void) | undefined
{
    const previous = cloneObserver;
    cloneObserver = observer;
    return previous;
}

/**
 * A copy of `root`: every node copied, each from the copies of its children (`cloneWith`).
 * A node held twice in the term is copied twice, as by the recursion this replaces.
 */
export function cloneIR<T extends IRTerm>( root: T ): T
{
    const copies: IRTerm[] = [];
    // the terms to copy, each above the terms it holds once entered: `nChildren[i]` is how
    // many it holds (-1 until it is entered), `before[i]` what its `beforeClone` returned
    const terms: IRTerm[] = [ root ];
    const nChildren: number[] = [ -1 ];
    const before: unknown[] = [ undefined ];
    while( terms.length > 0 )
    {
        const top = terms.length - 1;
        const term = terms[ top ];
        if( nChildren[ top ] < 0 )
        {
            before[ top ] = ( term as unknown as CloneableWith ).beforeClone?.();
            const children = term.children();
            nChildren[ top ] = children.length;
            for( let i = children.length - 1; i >= 0; i-- )
            {
                terms.push( children[i] );
                nChildren.push( -1 );
                before.push( undefined );
            }
            continue;
        }
        const n = nChildren[ top ];
        const termBefore = before[ top ];
        terms.pop();
        nChildren.pop();
        before.pop();
        // the copies of its children are the last ones made, in order
        const start = copies.length - n;
        const childCopies = copies.slice( start );
        copies.length = start;
        const copy = ( term as unknown as CloneableWith ).cloneWith( childCopies, termBefore );
        if( cloneObserver !== undefined ) cloneObserver( term, copy );
        copies.push( copy );
    }
    return copies[0] as T;
}

/**
 * Calls `visit` on every term of `root`, each after the terms it holds (in order); the terms
 * a term holds are the ones it holds when the walk enters it. With a stack of its own: the
 * post-order recursions this replaces went one call deeper per term (PEBBLE_BUGS 95).
 */
export function forEachPostOrder( root: IRTerm, visit: ( term: IRTerm ) => void ): void
{
    // the terms to visit, each above the terms it holds once `entered[i]`
    const terms: IRTerm[] = [ root ];
    const entered: boolean[] = [ false ];
    while( terms.length > 0 )
    {
        const top = terms.length - 1;
        const term = terms[ top ];
        if( !entered[ top ] )
        {
            entered[ top ] = true;
            const children = term.children();
            for( let i = children.length - 1; i >= 0; i-- )
            {
                terms.push( children[i] );
                entered.push( false );
            }
            continue;
        }
        terms.pop();
        entered.pop();
        visit( term );
    }
}
