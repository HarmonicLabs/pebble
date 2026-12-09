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
import { IRVar } from "../../../IR/IRNodes/IRVar";
import { cloneIR, setCloneObserver } from "../../../IR/utils/iterativeTree";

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
        /**
         * the value, resolved (see `expressifyVars`); never changed once the letted is made,
         * so that every use shares it (`cloneAtUse`)
         */
        readonly expr: TirExpr,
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

    /**
     * the variables the value reads; computed once per value (the value never changes,
     * and every use of it shares it). `ExpressifyCtx` asks it as each letted is made, so
     * the letted a value reads have theirs already: the computation does not go down a
     * chain of values (PEBBLE_BUGS 95)
     */
    deps(): string[] {
        let deps = depsOfValue.get( this.expr );
        if( deps === undefined ) {
            deps = this.expr.deps();
            depsOfValue.set( this.expr, deps );
        }
        return deps.slice();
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

    /**
     * a clone standing for one use of the variable: its IR takes the use's range.
     *
     * The value is shared, not copied: it is resolved once and never changed after
     * (`expr` is readonly). A copy per use copied, with it, the values of the letted it
     * reads, each with the values of theirs: a value read by two others was copied twice,
     * each level of reuse doubling the copies (a chain of `const`s each read by the next
     * two was exponential in its length), and a chain read once each was quadratic
     * (PEBBLE_BUGS 90, 95).
     */
    cloneAtUse( useRange: SourceRange ): TirLettedExpr
    {
        return this.withUseRange( useRange.clone() );
    }
    
    get isConstant(): boolean { return this.expr.isConstant; }

    /** the symbol every use of this value shares (debug information keys variables by it) */
    get irVarSym(): symbol { return this._irVarSym; }

    toIR( ctx: ToIRTermCtx ): IRTerm
    {
        // a letted read inside the value of another, in the same scope: its own value is
        // converted by the loop below, not by a recursion one level deeper per value read
        // (a chain of `const`s each read by the next was a recursion as deep as the chain,
        // and overflowed the stack: PEBBLE_BUGS 95). Only within one scope: a value read
        // inside a lambda or a `case` arm of another value is converted there, as before.
        if( pendingValues !== undefined && pendingValues.ctx === ctx )
        {
            const placeholder = new IRVar( Symbol( "pending letted value" ) );
            const letted = this._letted( placeholder );
            const pending: PendingValue = { letted: this, ctx, placeholder, copies: [], holder: undefined };
            pendingValues.queue.push( pending );
            pendingByPlaceholder.set( placeholder, pending );
            return letted;
        }

        const enclosing = pendingValues;
        const own: PendingValue[] = [];
        pendingValues = { ctx, queue: [] };
        const previousObserver = setCloneObserver( notePlaceholderCopy );
        try {
            const letted = this._letted( this.expr.toIR( ctx ) );
            // the values read by this one, and by those, in turn: the order they are
            // converted in does not matter, each lands where its placeholder is
            const queue = pendingValues.queue;
            while( queue.length > 0 )
            {
                const pending = queue.pop()!;
                own.push( pending );
                const value = pending.letted.expr.toIR( pending.ctx );
                pending.holder = fillPlaceholder( pending.placeholder, value );
            }
            // a placeholder copied meanwhile (the conversion of a `case` copies the IR of an
            // arm it uses twice): the copy gets a copy of what its original got, as when the
            // copy was made of the value converted in place. A copy can itself hold copies
            // of other placeholders, filled in turn.
            for( let filledOne = true; filledOne; )
            {
                filledOne = false;
                for( const pending of own )
                {
                    while( pending.copies.length > 0 )
                    {
                        const copy = pending.copies.shift()!;
                        // what the letted holds now: its value, with what was pending in it filled
                        fillPlaceholder( copy, cloneIR( pending.holder!.value ) );
                        filledOne = true;
                    }
                }
            }
            return letted;
        }
        finally {
            setCloneObserver( previousObserver );
            for( const pending of own ) pendingByPlaceholder.delete( pending.placeholder );
            pendingValues = enclosing;
        }
    }

    private _letted( value: IRTerm ): IRLetted
    {
        const letted = new IRLetted(
            this._irVarSym,
            value,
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

/** the variables a letted value reads (see `TirLettedExpr.deps`) */
const depsOfValue: WeakMap<TirExpr, string[]> = new WeakMap();

/** a letted value whose conversion waits, and the placeholder that stands for it */
interface PendingValue {
    letted: TirLettedExpr;
    ctx: ToIRTermCtx;
    placeholder: IRVar;
    /** the copies made of the placeholder before it was filled (see `notePlaceholderCopy`) */
    copies: IRVar[];
    /** the letted the placeholder was the value of, once filled */
    holder: IRLetted | undefined;
}

/**
 * the letted values read inside the value being converted, in its scope, whose own values
 * are still to convert (see `TirLettedExpr.toIR`)
 */
let pendingValues: {
    ctx: ToIRTermCtx,
    queue: PendingValue[]
} | undefined = undefined;

/** every placeholder not filled yet, and every copy of one, to what it stands for */
const pendingByPlaceholder: Map<IRTerm, PendingValue> = new Map();

/** a copy made of a placeholder (or of a copy) is filled as the placeholder is */
function notePlaceholderCopy( original: IRTerm, copy: IRTerm ): void
{
    const pending = pendingByPlaceholder.get( original );
    if( pending === undefined ) return;
    pending.copies.push( copy as IRVar );
    pendingByPlaceholder.set( copy, pending );
}

/** puts `value` where `placeholder` is (the value of a letted); returns that letted */
function fillPlaceholder( placeholder: IRVar, value: IRTerm ): IRLetted
{
    // what was stamped on the placeholder is said of the value (debug information)
    stampVarValue( value, ( placeholder.meta as { varValue?: any } ).varValue );
    // the placeholder is the value of a letted: of its own, or of the one that took
    // its own as value (`IRLetted` keeps the value of a letted it is given)
    const holder = placeholder.parent;
    if(!( holder instanceof IRLetted )) throw new Error( "a pending letted value is not held by a letted" );
    holder.value = value;
    pendingByPlaceholder.delete( placeholder );
    return holder;
}

/**
 * `expr` converted with nothing left pending in it: for the IR that is looked at as it is
 * converted (evaluated to a constant at compile time). The letted values read there are
 * converted before this returns, by a loop of their own, as at the top of a scope.
 */
export function toIRComplete( expr: { toIR( ctx: ToIRTermCtx ): IRTerm }, ctx: ToIRTermCtx ): IRTerm
{
    const enclosing = pendingValues;
    pendingValues = undefined;
    try { return expr.toIR( ctx ); }
    finally { pendingValues = enclosing; }
}
