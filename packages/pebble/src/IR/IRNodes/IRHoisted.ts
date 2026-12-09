import { cloneIR, hashDescendants } from "../utils/iterativeTree";
import { IRDelayed } from "./IRDelayed";
import { IRMetadata } from "../interfaces/IRMetadata";
import { BaseIRMetadata } from "./BaseIRMetadata";
import { mergeRanges } from "../sourceMap/irRanges";
import { Cloneable } from "@harmoniclabs/cbor/dist/utils/Cloneable";
import { freezeAll } from "@harmoniclabs/obj-utils";
import { BasePlutsError } from "../../utils/BasePlutsError";
import { ToJson } from "../../utils/ToJson";
import { IIRTerm, IRTerm } from "../IRTerm";
import { IHash, IIRParent } from "../interfaces";
import { concatUint8Arr } from "../utils/concatUint8Arr";
import { isClosedIRTerm } from "../utils/isClosedIRTerm";
import { IRApp } from "./IRApp";
import { IRForced } from "./IRForced";
import { IRFunc } from "./IRFunc";
import { IRLetted } from "./IRLetted";
import { IRParentTerm, isIRParentTerm } from "../utils/isIRParentTerm";
import { _modifyChildFromTo } from "../toUPLC/_internal/_modifyChildFromTo";
import { IRConstr } from "./IRConstr";
import { IRCase } from "./IRCase";
import { IRNodeKind } from "../IRNodeKind";
import { IRRecursive } from "./IRRecursive";
import { IRHash, isIRHash, hashIrData, irHashToBytes, equalIrHash, irHashToHex } from "../IRHash";
import { currentCompilationCtx } from "../CompilationCtx";
import { UPLCTerm } from "@harmoniclabs/uplc";
import { ToUplcCtx } from "../toUPLC/ctx/ToUplcCtx";
import { IRNative } from "./IRNative";
import { IRNativeTag, nativeTagToString } from "./IRNative/IRNativeTag";
import { invalidateHashesFrom } from "./utils/invalidateHashes";


export type HoistedSetEntry = {
    hoisted: IRHoisted,
    nReferences: number
}

export interface IRHoistedMeta extends BaseIRMetadata {
    /**
     * force hoisting even if only a single reference is found
     *
     * useful to hoist terms used once in recursive expressions
    **/
    forceHoist?: boolean,
    name?: string | undefined
    handled?: boolean
}

export interface IRHoistedMetadata extends IRMetadata {
    meta: IRHoistedMeta
}

const defaultHoistedMeta: IRHoistedMeta = freezeAll({
    forceHoist: false
});

export class IRHoisted
    implements IIRTerm, Cloneable<IRHoisted>, IIRParent, ToJson, IRHoistedMetadata
{
    readonly meta!: IRHoistedMeta
    get name(): symbol
    {
        const hash = this.hash;
        const hashToSymbol = currentCompilationCtx().hoistedHashToSymbol;
        const cached = hashToSymbol.get( hash )?.deref();

        if( typeof cached === "symbol" ) return cached;

        const sym = Symbol( tryInferName( this.hoisted ) ?? "hoisted_" + irHashToHex( hash ) );

        /// @ts-ignore Argument of type 'WeakRef<object>' is not assignable to parameter of type 'WeakRef<Symbol>'
        hashToSymbol.set( hash, new WeakRef( sym ) );

        return sym;
    }

    constructor(
        hoisted: IRTerm, 
        metadata: Partial<IRHoistedMeta> = {},
        _unsafeHash?: IRHash | undefined
    ) {
        // unwrap
        // !!! IMPORTANT !!!
        while( hoisted instanceof IRHoisted ) hoisted = hoisted.hoisted;

        if( !isClosedIRTerm( hoisted ) ) {
            throw new BasePlutsError(
                "only closed terms can be hoisted"
            );
        }

        this._parent = undefined;
        
        // initialize without calling "set"
        this._hoisted = hoisted;
        this._hoisted.parent = this;
        
        this._deps = undefined;


        this.meta = {
            ...defaultHoistedMeta,
            ...metadata,
            name: this._hoisted.meta?.name ?? metadata.name
        };
                
        this._hash = isIRHash( _unsafeHash ) ? _unsafeHash : undefined;
    }

    toUPLC(): UPLCTerm {
        throw new Error(
            "Can't convert 'IRHoisted' to valid UPLC;"
        );
    }

    private _hash: IRHash | undefined;
    get hash(): IRHash
    {
        if( isIRHash( this._hash ) ) return this._hash;
        hashDescendants( this );

        this._hash = hashIrData(
            concatUint8Arr(
                IRHoisted.tag,
                irHashToBytes( this.hoisted.hash )
            )
        );

        return this._hash;
    }
    isHashPresent(): boolean { return isIRHash( this._hash ); }
    markHashAsInvalid(): void
    { invalidateHashesFrom( this ); }

    children(): IRTerm[] {
        return [ this.hoisted ];
    }

    static get kind(): IRNodeKind.Hoisted { return IRNodeKind.Hoisted; }
    get kind(): IRNodeKind.Hoisted { return IRHoisted.kind; }
    static get tag(): Uint8Array { return new Uint8Array([ IRHoisted.kind ]); }

    private _hoisted!: IRTerm;
    get value(): IRTerm { return this._hoisted; }
    get hoisted(): IRTerm { return this._hoisted; }
    set hoisted( newHoisted: IRTerm )
    {
        // unwrap, as the constructor does: a hoisted term never holds a hoisted term.
        // Otherwise a node and its copy differ — `clone` goes through the constructor, which
        // unwraps — and the copy, which remembers the hash its original remembers, would
        // remember the hash of a term it is not
        while( newHoisted instanceof IRHoisted )
        {
            // what the wrapper said of the term, this node says from now on
            if( newHoisted.meta.forceHoist === true ) this.meta.forceHoist = true;
            if( this.meta.name === undefined ) this.meta.name = newHoisted.meta.name;
            newHoisted = newHoisted.hoisted;
        }

        if( !isClosedIRTerm( newHoisted ) )
        throw new BasePlutsError(
            "only closed terms can be hoisted"
        );
        
        // dependencies need to be updated EVEN if hash is the same
        // since the terms might be the same but maybe cloned
        this._deps = undefined;

        // keep the parent reference in the old child, useful for compilation
        // _hoisted.parent = undefined;
        this._hoisted = newHoisted;
        this._hoisted.parent = this;
        this.markHashAsInvalid();
    }
    
    private _deps: HoistedSetEntry[] | undefined;
    get dependencies(): HoistedSetEntry[]
    {
        if( this._deps === undefined )
        this._deps = getSortedHoistedSet( getHoistedTerms( this._hoisted ) );
        return this._deps;
    }

    private _parent: IRParentTerm | undefined;
    get parent(): IRParentTerm | undefined { return this._parent; }
    set parent( newParent: IRParentTerm | undefined )
    {
        if(!( // assert
            // new parent value is different than current
            this._parent !== newParent && (
                // and the new parent value is valid
                newParent === undefined || 
                isIRParentTerm( newParent )
            )
        )) return;
        
        this._parent = newParent;
    }

    clone(): IRHoisted
    {
        // copies its terms without going down them by recursion (see `cloneIR`)
        return cloneIR( this );
    }
    /** a copy of this node holding `children` (copies of its own, in the order of `children()`) */
    cloneWith( children: IRTerm[] ): IRHoisted
    {
        return new IRHoisted(
            children[0],
            { ...this.meta },
            this._hash
        );
    }
    toJSON() { return this.toJson(); }
    toJson(): any
    {
        return {
            type: "IRHoisted",
            hoisted: this.hoisted.toJson()
        }
    }
}


/**
 * basically an insertion sort;
 * 
 * @param {HoistedSetEntry[]} hoistedTerms
 * @returns {HoistedSetEntry[]} a **new** array with ```IRHoisted```s with no dependencies first, followed by the dependents
 */
export function getSortedHoistedSet( hoistedTerms: HoistedSetEntry[] ): HoistedSetEntry[]
{
    const set: HoistedSetEntry[] = [];
    /** hash -> index in `set` (a linear search for it made this quadratic in the occurrences) */
    const idxOfHash = new Map<IRHash, number>();
     
    /**
     * **O(m * d)**
     * 
     * where
     * 
     *      m = number of terms passed
     *      d = number of unique dependencies among the passed terms
     *
     * Each term not in the set yet is added after its dependencies, with a stack of its own
     * (a recursion one call deeper per dependency, and the terms spread as arguments, which
     * a few hundred thousand of overflow: PEBBLE_BUGS 95). The order is the recursion's.
     */
    function addToSet( _terms: HoistedSetEntry[] ): void
    {
        const stack: { terms: HoistedSetEntry[], i: number, adding?: HoistedSetEntry, addingHash?: IRHash }[] = [
            { terms: _terms, i: 0 }
        ];
        while( stack.length > 0 )
        {
            const top = stack[ stack.length - 1 ];
            if( top.adding !== undefined )
            {
                // its dependencies are in the set: the term after them
                idxOfHash.set( top.addingHash!, set.length );
                set.push( top.adding );
                top.adding = undefined;
                top.addingHash = undefined;
                top.i++;
                continue;
            }
            if( top.i >= top.terms.length ) { stack.pop(); continue; }

            const thisHoistedEntry = top.terms[ top.i ]; 
            const thisHash = thisHoistedEntry.hoisted.hash;

            const idxInSet = idxOfHash.get( thisHash ) ?? -1;

            if( idxInSet < 0 ) // not present
            {
                // add dependencies first
                top.adding = thisHoistedEntry;
                top.addingHash = thisHash;
                stack.push({ terms: thisHoistedEntry.hoisted.dependencies, i: 0 });
            }
            else
            {
                const entry = set[ idxInSet ];
                entry.nReferences += thisHoistedEntry.nReferences;
                entry.hoisted.meta.forceHoist =
                    entry.hoisted.meta.forceHoist ||
                    thisHoistedEntry.hoisted.meta.forceHoist;
                // the bound value stands for both (the references keep their own ranges)
                mergeRanges( entry.hoisted.hoisted, thisHoistedEntry.hoisted.hoisted );
                top.i++;
            }
        }
    }

    addToSet( hoistedTerms );

    return set;
}
export function getHoistedTerms( irTerm: IRTerm ): HoistedSetEntry[]
{
    const hoisteds: HoistedSetEntry[] = [];

    // a term before the terms it holds, in order (the hoisted terms in that order), with a
    // stack of its own: the recursion this replaces went one call deeper per term
    // (PEBBLE_BUGS 95)
    const stack: IRTerm[] = [ irTerm ];
    while( stack.length > 0 )
    {
        const term = stack.pop()!;

        if( term instanceof IRHoisted )
        {
            // only push direct hoisteds
            // dependencies are counted calling `getSortedHoistedSet`
            hoisteds.push({ hoisted: term, nReferences: 1 });
            continue;
        }

        if( term instanceof IRApp )
        {
            stack.push( term.arg, term.fn );
            continue;
        }

        if( term instanceof IRConstr )
        {
            for( let i = term.fields.length - 1; i >= 0; i-- ) stack.push( term.fields[i] );
            continue;
        }
        if( term instanceof IRCase )
        {
            for( let i = term.continuations.length - 1; i >= 0; i-- ) stack.push( term.continuations[i] );
            stack.push( term.constrTerm );
            continue;
        }

        if( term instanceof IRFunc )
        {
            stack.push( term.body );
            continue;
        }
        
        if( term instanceof IRRecursive )
        {
            stack.push( term.body );
            continue;
        }

        if( term instanceof IRLetted )
        {
            // useless
            // term.dependencies.forEach( searchIn )
            // dependecies are still in the body anyway (hoisted are closed)

            stack.push( term.value );
            continue;
        }

        if( term instanceof IRForced )
        {
            stack.push( term.forced );
            continue;
        }

        if( term instanceof IRDelayed )
        {
            stack.push( term.delayed );
            continue;
        }

        // if( term instanceof IRNative ) return;
        // if( term instanceof IRVar ) return;
        // if( term instanceof IRConst ) return;
        // if( term instanceof IRError ) return;
    }

    return hoisteds;
}

export function cloneHoistedSetEntry({hoisted, nReferences}: HoistedSetEntry ): HoistedSetEntry
{
    return {
        hoisted: hoisted.clone(),
        nReferences
    };
}

export function tryInferName( value: IRTerm ): string | undefined
{
    if( value instanceof IRNative ) return nativeTagToString( value.tag );

    return undefined;
}