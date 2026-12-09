import { Cloneable } from "@harmoniclabs/cbor/dist/utils/Cloneable";
import { BasePlutsError } from "../../utils/BasePlutsError";
import { ToJson } from "../../utils/ToJson";
import { IHash } from "../interfaces/IHash";
import { IIRParent } from "../interfaces/IIRParent";
import { concatUint8Arr } from "../utils/concatUint8Arr";
import { positiveIntAsBytes } from "../utils/positiveIntAsBytes";
import { IRParentTerm, isIRParentTerm } from "../utils/isIRParentTerm";
import { _modifyChildFromTo } from "../toUPLC/_internal/_modifyChildFromTo";
import { BaseIRMetadata } from "./BaseIRMetadata";
import { hashIrData, IRHash, isIRHash } from "../IRHash";
import { IRNodeKind } from "../IRNodeKind";
import { IIRTerm, IRTerm } from "../IRTerm";
import { fromUtf8 } from "@harmoniclabs/uint8array-utils";
import { hashVarSym } from "./utils/hashVarSym";
import { UPLCTerm, UPLCVar } from "@harmoniclabs/uplc";
import { ToUplcCtx } from "../toUPLC/ctx/ToUplcCtx";
import { debugCreationStack } from "../../utils/debugCreationStack";
import { invalidateHashesFrom } from "./utils/invalidateHashes";

export interface IRVarMetadata extends BaseIRMetadata {}

export class IRVar
    implements IIRTerm, Cloneable<IRVar>, IIRParent, ToJson
{
    private readonly _creationStack: string | undefined;
    readonly meta: IRVarMetadata
    readonly name: symbol;

    constructor(
        name: symbol,
        _unsafeHash?: IRHash | undefined
    ) {
        if(!(
            typeof name === "symbol"
            && typeof name.description === "string"
            && name.description.length > 0
        )) throw new BasePlutsError("invalid name for IRVar");
        this.name = name;
        this._parent = undefined;

        this.meta = {};
        this._hash = isIRHash( _unsafeHash ) ? _unsafeHash : undefined;

        this._creationStack = debugCreationStack();
    }

    toUPLC( ctx: ToUplcCtx ): UPLCVar
    {
        try {
            return new UPLCVar( ctx.getVarAccessDbn( this.name ) );
        } catch (e) {
            // scope-chain failures here are always compiler bugs; dump the
            // IR ancestry so the mis-placed binding is identifiable
            // without a debugger (GravityDex BUG 13 class)
            const chain: string[] = [];
            let t: { parent?: unknown, constructor: { name: string }, params?: symbol[] } | undefined = this as any;
            while( t && chain.length < 40 ) {
                let d = t.constructor?.name ?? "?";
                if( Array.isArray( t.params ) ) d += "(" + t.params.map( p => String(p.description) ).join(",") + ")";
                chain.push( d );
                t = t.parent as any;
            }
            console.error( "[IRVar.toUPLC] unresolved:", String( this.name.description ), "\n  ancestry:", chain.join(" < ") );
            throw e;
        }
    }

    private _hash: IRHash | undefined;
    get hash(): IRHash {
        if( isIRHash( this._hash ) ) return this._hash;
        
        this._hash = hashIrData(
            concatUint8Arr(
                IRVar.tag,
                hashVarSym( this.name )
            )
        );

        return this._hash;
    }
    isHashPresent(): boolean { return isIRHash( this._hash ); }
    markHashAsInvalid(): void { invalidateHashesFrom( this ); }
    
    static get kind(): IRNodeKind.Var { return IRNodeKind.Var; }
    get kind(): IRNodeKind.Var { return IRVar.kind; }
    static get tag(): Uint8Array { return new Uint8Array([ IRVar.kind ]); }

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
        
        // change parent
        this._parent = newParent;
    }

    children(): IRTerm[] { return []; }

    /** a leaf has no children: its copy (see `cloneIR`) */
    cloneWith( _children: unknown[] ): IRVar { return this.clone(); }
    clone(): IRVar
    {
        const cloned = new IRVar(
            this.name,
            this._hash
        );
        Object.assign( cloned.meta, this.meta );
        return cloned;
    }

    toJSON() { return this.toJson(); }
    toJson(): any
    {
        return {
            type: "IRVar",
            name: this.name
        }
    }
}