import type { UPLCTerm } from "@harmoniclabs/uplc";
import type { IRTerm } from "../../IRTerm";
import type { BaseIRMetadata } from "../../IRNodes/BaseIRMetadata";
import { recordOwnTerms, UplcMarks } from "../../sourceMap/uplcMarks";

/** a node whose UPLC term is built from the conversions of terms it holds (see `ToUplcCtx.convert`) */
interface ConvertsFromChildren {
    uplcChildren( ctx: ToUplcCtx ): [ IRTerm, ToUplcCtx ][];
    uplcBuild( converted: UPLCTerm[], ctx: ToUplcCtx ): UPLCTerm;
}

export class ToUplcCtx
{
    readonly parent: ToUplcCtx | undefined;
    readonly ctxMap: Map<symbol, ToUplcCtx>;
    /** source information of the terms produced so far (sourcemaps); shared by the whole tree */
    readonly marks: UplcMarks | undefined;

    private readonly _variables: symbol[];

    private get _parentDbn(): number {
        return this.parent?.dbn ?? 0;
    }
    get dbn(): number {
        return this._variables.length + this._parentDbn;
    }

    private _frozen: boolean;

    constructor(
        parent: ToUplcCtx | undefined,
        variables: symbol[],
        marks?: UplcMarks
    ) {
        this.parent = parent;
        this.ctxMap = this.parent?.ctxMap ?? new Map();
        this.marks = this.parent?.marks ?? marks;
        this._variables = variables;
        for( const v of variables ) this.ctxMap.set( v, this );
    }

    static root( marks?: UplcMarks ): ToUplcCtx {
        return new ToUplcCtx( undefined, [], marks );
    }

    newChild( variables: symbol[] ): ToUplcCtx {
        return new ToUplcCtx( this, variables );
    }

    /**
     * `node.toUPLC( this )`, recording which terms the node created (sourcemaps).
     *
     * With a stack of its own: a node that holds others (`uplcChildren`) is built from their
     * conversions (`uplcBuild`), made first, in the order and the scopes it gives. The
     * recursion this replaces went one call deeper per term, and a term thousands of terms
     * deep overflowed the JavaScript stack (PEBBLE_BUGS 95). The terms are converted, and
     * their sources recorded, in the order the recursion did.
     */
    convert( root: IRTerm ): UPLCTerm {
        const converted: UPLCTerm[] = [];
        const stack: { node: IRTerm, ctx: ToUplcCtx, open: boolean, nChildren: number }[] = [
            { node: root, ctx: this, open: false, nChildren: 0 }
        ];
        while( stack.length > 0 )
        {
            const top = stack[ stack.length - 1 ];
            const node = top.node as IRTerm & Partial<ConvertsFromChildren>;
            if( !top.open )
            {
                if( typeof node.uplcChildren !== "function" )
                {
                    // a leaf (or a node that cannot be converted: it says so)
                    stack.pop();
                    converted.push( top.ctx._record( node, node.toUPLC( top.ctx ) ) );
                    continue;
                }
                top.open = true;
                const children = node.uplcChildren( top.ctx );
                top.nChildren = children.length;
                for( let i = children.length - 1; i >= 0; i-- )
                    stack.push({ node: children[i][0], ctx: children[i][1], open: false, nChildren: 0 });
                continue;
            }
            stack.pop();
            const start = converted.length - top.nChildren;
            const ofChildren = converted.slice( start );
            converted.length = start;
            converted.push( top.ctx._record( node, node.uplcBuild!( ofChildren, top.ctx ) ) );
        }
        return converted[0];
    }

    /** records which terms `node` created (sourcemaps); returns `uplc` */
    private _record( node: IRTerm, uplc: UPLCTerm ): UPLCTerm {
        if( this.marks !== undefined ) recordOwnTerms( uplc, node.meta as BaseIRMetadata, this.marks );
        return uplc;
    }

    getVarDeclDbn( sym: symbol ): number
    {
        const ctx = this.ctxMap.get( sym );
        const idx = ctx?._variables.indexOf( sym ) ?? -1;
        if( idx <= -1 ) {
            console.error( sym, ctx?.allVars() );
            throw new Error("Variable not found in its defining context");
        }
        return ctx!._parentDbn + idx + 1;
    }

    getVarAccessDbn( sym: symbol ): number
    {
        // Resolve the de Bruijn index LEXICALLY, against this access's own
        // scope chain — i.e. the number of binders between the access and the
        // NEAREST (innermost) enclosing binder of `sym`.
        //
        // The previous implementation looked `sym` up in a single tree-wide
        // `ctxMap` (last writer wins). That is incorrect whenever the same
        // binder symbol appears in sibling scopes — which happens routinely
        // because cloned IR reuses its binder symbols (e.g. the shared
        // `const { tx } = context` destructuring duplicated across a
        // contract's purpose-match cases). An access in one branch would then
        // resolve against another branch's binder, yielding a wrong and
        // sometimes NEGATIVE index ("invalid deBruijn index").
        let offset = 0;
        let ctx: ToUplcCtx | undefined = this;
        while( ctx )
        {
            const vars = ctx._variables;
            for( let i = vars.length - 1; i >= 0; i-- )
            {
                if( vars[i] === sym ) return offset + ( vars.length - 1 - i );
            }
            offset += vars.length;
            ctx = ctx.parent;
        }
        throw new Error("Variable not found in scope chain: " + String( sym.description ));
    }

    toJson(): any
    {
        let obj: any = {};
        let prevCtx: any | null = null;
        let ctx: ToUplcCtx | undefined = this;
        do {
            obj["parentDbn"] = ctx._parentDbn;
            obj["dbn"] = ctx.dbn;
            obj["vars"] = ctx._variables.slice();
            obj["next"] = prevCtx;
            prevCtx = obj;
            obj = {};
            ctx = ctx.parent;
        } while( ctx )
        return prevCtx;
    }

    allVars(): symbol[]
    {
        let vars: symbol[] = [];
        let ctx: ToUplcCtx = this;
        while( ctx = ctx.parent! ) {
            vars = ctx._variables.concat( vars );
        }
        return vars;
    }

    // for debugging purposes
    // "inefficient" but correct way to get expected de bruijn index
    expectedDbn( sym: symbol ): number
    {
        const vars = this.allVars();
        return vars.length - 1 - vars.lastIndexOf( sym );
    }

}
