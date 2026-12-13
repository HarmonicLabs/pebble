import { SourceRange } from "../../../ast/Source/SourceRange";
import { debugCreationStack } from "../../../utils/debugCreationStack";
import { IRLetted } from "../../../IR/IRNodes/IRLetted";
import type { IRTerm } from "../../../IR/IRTerm";
import { TirType } from "../types/TirType";
import { ITirExpr } from "./ITirExpr";
import { TirExpr } from "./TirExpr";
import { ToIRTermCtx } from "./ToIRTermCtx";
import { currentDebug } from "../../debug/DebugCollector";
import { stampVarValue } from "../../../IR/sourceMap/irDebug";

export const MAX_TIR_EXPANDED_WEIGHT = 10_000;

/**
 * O(shallow syntax size) estimate of how many IR nodes `expr.toIR()` will
 * materialize if `expr` is substituted inline at use sites. Nested
 * `TirLettedExpr` nodes contribute their precomputed `expandedWeight` in O(1),
 * preventing exponential traversals on multi-use SSA DAGs.
 */
export function tirExpandedWeight( expr: TirExpr ): number
{
    if( expr instanceof TirLettedExpr ) return expr.expandedWeight;
    const ctorName = (expr as any)?.constructor?.name;
    if( ctorName === "TirHoistedExpr" ) return 1;
    if( ctorName === "TirTraceExpr" && (expr as any).expr ) return tirExpandedWeight( (expr as any).expr );
    let w = 1;
    // `TirFuncExpr.body` is a `TirBlockStmt` (no `.toIR`), and `TirCaseExpr.cases`
    // / `wildcardCase` wrap arm bodies in `TirCaseMatcher` / `TirWildcardCaseMatcher`.
    // Walk into them so local closures and `case` expressions report their true
    // expanded IR weight instead of `1` (which would bypass continuation-let
    // binding and cause exponential DAG-to-tree cloning during `toIR()`).
    if( ctorName === "TirFuncExpr" )
    {
        const stmts = (expr as any).body?.stmts;
        if( Array.isArray( stmts ) )
        {
            for( const stmt of stmts )
            {
                const bodyExpr = stmt?.value ?? stmt?.initExpr ?? stmt?.assignedExpr;
                if( bodyExpr && typeof bodyExpr.toIR === "function" )
                {
                    w += tirExpandedWeight( bodyExpr as TirExpr );
                    if( w >= MAX_TIR_EXPANDED_WEIGHT ) return MAX_TIR_EXPANDED_WEIGHT;
                }
            }
        }
        return w;
    }
    if( ctorName === "TirCaseExpr" )
    {
        const matchExpr = (expr as any).matchExpr;
        if( matchExpr && typeof matchExpr.toIR === "function" )
        {
            w += tirExpandedWeight( matchExpr as TirExpr );
            if( w >= MAX_TIR_EXPANDED_WEIGHT ) return MAX_TIR_EXPANDED_WEIGHT;
        }
        const cases = (expr as any).cases;
        if( Array.isArray( cases ) )
        {
            for( const c of cases )
            {
                if( c?.body && typeof c.body.toIR === "function" )
                {
                    w += tirExpandedWeight( c.body as TirExpr );
                    if( w >= MAX_TIR_EXPANDED_WEIGHT ) return MAX_TIR_EXPANDED_WEIGHT;
                }
            }
        }
        const wc = (expr as any).wildcardCase;
        if( wc?.body && typeof wc.body.toIR === "function" )
        {
            w += tirExpandedWeight( wc.body as TirExpr );
            if( w >= MAX_TIR_EXPANDED_WEIGHT ) return MAX_TIR_EXPANDED_WEIGHT;
        }
        return w;
    }
    for( const val of Object.values( expr ) )
    {
        if( val === null || typeof val !== "object" ) continue;
        if( Array.isArray( val ) )
        {
            for( const item of val )
            {
                if( item !== null && typeof item === "object" && typeof (item as any).toIR === "function" )
                {
                    w += tirExpandedWeight( item as TirExpr );
                    if( w >= MAX_TIR_EXPANDED_WEIGHT ) return MAX_TIR_EXPANDED_WEIGHT;
                }
            }
        }
        else if( typeof (val as any).toIR === "function" )
        {
            w += tirExpandedWeight( val as TirExpr );
            if( w >= MAX_TIR_EXPANDED_WEIGHT ) return MAX_TIR_EXPANDED_WEIGHT;
        }
    }
    return w;
}

export class TirLettedExpr
    implements ITirExpr
{
    private _creationStack: string | undefined = undefined;
    readonly expandedWeight: number;

    get type(): TirType {
        return this.expr.type;
    }

    private readonly _irVarSym: symbol;

    constructor(
        readonly varName: string,
        public expr: TirExpr,
        readonly range: SourceRange,
        _unsafeVarSym?: symbol | undefined,
        _creationStack?: string | undefined,
        /** see `IRLettedMeta.siteScoped` */
        readonly siteScoped: boolean = false,
        /** see `IRLettedMeta.eagerFnScope` */
        readonly eagerFnScope: boolean = false,
        _expandedWeight?: number | undefined,
        /** see `IRLettedMeta.declaringScope` */
        readonly declaringScope: symbol | undefined = undefined,
    ) {
        if(!(
            typeof varName === "string"
            && varName.length > 0
        )) throw new Error("TirLettedExpr: varName must be a non empty string");

        this._creationStack = _creationStack ?? debugCreationStack();

        this._irVarSym = (
            typeof _unsafeVarSym === "symbol"
            && _unsafeVarSym.description === varName
        ) ? _unsafeVarSym : Symbol( varName );

        this.expandedWeight = _expandedWeight ?? Math.min(
            MAX_TIR_EXPANDED_WEIGHT,
            1 + tirExpandedWeight( expr )
        );
    }

    toString(): string
    {
        return `/*letted '${this.varName}'*/(${this.expr.toString()})`;
    }
    pretty( indent: number ): string
    {
        const singleIndent = "  ";
        const indent_base = singleIndent.repeat(indent);
        const indent_0 = "\n" + indent_base;
        return `/*letted '${this.varName}'*/(${indent_0}${this.expr.pretty(indent)}${indent_0})`;
    }

    deps(): string[] {
        return this.expr.deps();
    }

    clone(): TirExpr
    {
        // Deliberately share `this.expr` (no deep clone), matching
        // `TirHoistedExpr.clone()` and `withUseRange`: deep-cloning on every
        // variable lookup turns a straight-line multi-use SSA chain of depth N
        // into an O(k^N) tree and OOMs compilation.
        return this.withUseRange( this.range.clone() );
    }

    /**
     * like `cloneAtUse`, but sharing the value's expression,
     * for the places that hand out this same object to every use
     */
    withUseRange( useRange: SourceRange ): TirLettedExpr
    {
        return new TirLettedExpr(
            this.varName,
            this.expr,
            useRange,
            this._irVarSym,
            this._creationStack,
            this.siteScoped,
            this.eagerFnScope,
            this.expandedWeight,
            this.declaringScope
        );
    }

    /** a clone standing for one use of the variable: its IR takes the use's range */
    cloneAtUse( useRange: SourceRange ): TirLettedExpr
    {
        return this.withUseRange( useRange.clone() );
    }
    
    get isConstant(): boolean { return this.expr.isConstant; }

    /** the symbol every use of this value shares (debug information keys variables by it) */
    get irVarSym(): symbol { return this._irVarSym; }

    toIR( ctx: ToIRTermCtx ): IRTerm
    {
        const letted = new IRLetted(
            this._irVarSym,
            this.expr.toIR( ctx ),
            {
                ...( this.siteScoped ? { siteScoped: true } : {} ),
                ...( this.eagerFnScope ? { eagerFnScope: true } : {} ),
                ...( this.declaringScope ? { declaringScope: this.declaringScope } : {} ),
            }
        );
        // debug information: wherever the value ends up (inlined, bound, hoisted), it is
        // the value of the variables this letted holds
        const bindings = currentDebug()?.bindingsOfSymbol( this._irVarSym );
        if( bindings !== undefined )
        {
            stampVarValue( letted, bindings );
            stampVarValue( letted.value, bindings );
        }
        return letted;
    }
}