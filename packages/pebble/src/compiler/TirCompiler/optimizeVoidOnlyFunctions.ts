import { isSourceRange } from "../../IR/sourceMap/irRanges";
import { TirExpr } from "../tir/expressions/TirExpr";
import { TirFuncExpr } from "../tir/expressions/TirFuncExpr";
import { TirCallExpr } from "../tir/expressions/TirCallExpr";
import { TirCaseExpr } from "../tir/expressions/TirCaseExpr";
import { TirElemAccessExpr } from "../tir/expressions/TirElemAccessExpr";
import { TirParentesizedExpr } from "../tir/expressions/TirParentesizedExpr";
import { TirPropAccessExpr } from "../tir/expressions/TirPropAccessExpr";
import { TirTernaryExpr } from "../tir/expressions/TirTernaryExpr";
import { TirTypeConversionExpr } from "../tir/expressions/TirTypeConversionExpr";
import { TirIsExpr } from "../tir/expressions/TirIsExpr";
import { TirVariableAccessExpr } from "../tir/expressions/TirVariableAccessExpr";
import { TirLettedExpr } from "../tir/expressions/TirLettedExpr";
import { TirHoistedExpr } from "../tir/expressions/TirHoistedExpr";
import { TirFromDataExpr } from "../tir/expressions/TirFromDataExpr";
import { TirToDataExpr } from "../tir/expressions/TirToDataExpr";
import { TirAssertAndContinueExpr } from "../tir/expressions/TirAssertAndContinueExpr";
import { TirTraceIfFalseExpr } from "../tir/expressions/TirTraceIfFalseExpr";
import { TirTraceExpr } from "../tir/expressions/TirTraceExpr";
import { TirVoidSeqExpr } from "../tir/expressions/TirVoidSeqExpr";
import { TirShowExpr } from "../tir/expressions/TirShowExpr";
import { TirFailExpr } from "../tir/expressions/TirFailExpr";
import { TirLitArrExpr } from "../tir/expressions/litteral/TirLitArrExpr";
import { TirLitNamedObjExpr } from "../tir/expressions/litteral/TirLitNamedObjExpr";
import { TirLitObjExpr } from "../tir/expressions/litteral/TirLitObjExpr";
import { TirLitVoidExpr } from "../tir/expressions/litteral/TirLitVoidExpr";
import { isTirBinaryExpr } from "../tir/expressions/binary/TirBinaryExpr";
import { isTirUnaryPrefixExpr } from "../tir/expressions/unary/TirUnaryPrefixExpr";
import { TirStmt } from "../tir/statements/TirStmt";
import { TirBlockStmt } from "../tir/statements/TirBlockStmt";
import { TirIfStmt } from "../tir/statements/TirIfStmt";
import { TirMatchStmt } from "../tir/statements/TirMatchStmt";
import { TirForStmt } from "../tir/statements/TirForStmt";
import { TirForOfStmt } from "../tir/statements/TirForOfStmt";
import { TirWhileStmt } from "../tir/statements/TirWhileStmt";
import { TirReturnStmt } from "../tir/statements/TirReturnStmt";
import { TirAssertStmt } from "../tir/statements/TirAssertStmt";
import { TirFailStmt } from "../tir/statements/TirFailStmt";
import { TirTraceStmt } from "../tir/statements/TirTraceStmt";
import { TirVoidStmt } from "../tir/statements/TirVoidStmt";
import { TirAssignmentStmt } from "../tir/statements/TirAssignmentStmt";
import { TirSimpleVarDecl } from "../tir/statements/TirVarDecl/TirSimpleVarDecl";
import { TirNamedDeconstructVarDecl } from "../tir/statements/TirVarDecl/TirNamedDeconstructVarDecl";
import { TirSingleDeconstructVarDecl } from "../tir/statements/TirVarDecl/TirSingleDeconstructVarDecl";
import { TirArrayLikeDeconstr } from "../tir/statements/TirVarDecl/TirArrayLikeDeconstr";
import { TirVarDecl } from "../tir/statements/TirVarDecl/TirVarDecl";
import { TypedProgram } from "../tir/program/TypedProgram";
import { void_t } from "../tir/program/stdScope/stdScope";
import { TirVoidT } from "../tir/types/TirNativeType/native/void";
import { getUnaliased } from "../tir/types/utils/getUnaliased";
import { extractVoidEffects } from "./expressify/voidStmtUtils";

type ScopeMap = Map<string, TirFuncExpr | null>;

type CallContext =
    | { kind: "value" }
    | { kind: "void" }
    | { kind: "tailReturn"; caller: TirFuncExpr };

interface CallSite {
    call: TirCallExpr;
    /** Direct `TirVariableAccessExpr` callee (inside any parens) */
    calleeVar: TirVariableAccessExpr;
    /** Parent `TirParentesizedExpr` if `calleeVar` was wrapped, else `undefined` */
    calleeParentParen: TirParentesizedExpr | undefined;
}

interface TailReturnSite extends CallSite {
    caller: TirFuncExpr;
}

interface CandidateUsage {
    voidCalls: CallSite[];
    tailReturnCalls: TailReturnSite[];
    hasOtherUse: boolean;
}

/**
 * Interprocedural "void-only callee" optimization (TIR pass before `expressify`).
 *
 * A non-exported, non-entrypoint, non-method user function (or local `const`
 * function) is **void-only** iff every reference to it across the program is a
 * direct call inside a `TirVoidStmt` (or a direct tail-return call inside
 * another void-only function, including direct/mutual tail recursion) and it is
 * reachable from at least one `TirVoidStmt` call.
 *
 * For every void-only function `f` (iterated to a fixed point so transitive
 * callees also benefit):
 *   - `f.returnType` is rewritten to `void`;
 *   - every `return retExpr;` inside `f` (not descending into nested functions)
 *     is rewritten into `[...void subEffects(retExpr), return void;]`, so
 *     demand-driven DCE strips unobservable return-value construction while
 *     preserving assertions, fallible casts, errors, and traces;
 *   - every call site to `f` updates its `TirCallExpr.type` and callee type to
 *     the new `void`-returning signature.
 *
 * Functions called in BOTH `void f(x);` and value position `const r = f(y);`
 * (or passed/returned as first-class values, or exported) are left untouched.
 */
export function optimizeVoidOnlyFunctions( program: TypedProgram ): void
{
    // Build the set of protected top-level TIR function names that must never
    // have their signature altered.
    const protectedNames = new Set<string>();
    if( program.contractTirFuncName !== "" )
    {
        protectedNames.add( program.contractTirFuncName );
    }
    for( const exported of program.exportedFunctions )
    {
        protectedNames.add( exported );
    }
    for( const testStmt of program.tests )
    {
        protectedNames.add( testStmt.tirFuncName );
        for( const fi of testStmt.fuzzerInfos )
        {
            if( fi.kind === "via" ) protectedNames.add( fi.tirFuncName );
        }
    }
    for( const tirType of program.types.values() )
    {
        const methodMap = ( tirType as any ).methodNamesPtr ?? ( tirType as any ).methodsNamesPtr;
        if( methodMap instanceof Map )
        {
            for( const fnName of methodMap.values() )
            {
                if( typeof fnName === "string" ) protectedNames.add( fnName );
            }
        }
    }

    // Deduplicate top-level TirFuncExpr instances and collect all keys pointing to each.
    const topLevelFuncs = new Map<TirFuncExpr, Set<string>>();
    for( const [ key, entry ] of program.functions.entries() )
    {
        if( !( entry instanceof TirFuncExpr ) ) continue;
        let keys = topLevelFuncs.get( entry );
        if( !keys )
        {
            keys = new Set<string>();
            topLevelFuncs.set( entry, keys );
        }
        keys.add( key );
    }

    // Decompose pure outer shells in existing `void <expr>;` statements up front
    // so patterns like `void (helper(x) + 1);` immediately expose `void helper(x);`.
    for( const fn of topLevelFuncs.keys() )
    {
        decomposeVoidStmtsInBlock( fn.body, program );
    }

    // Iterate to a fixed point: voidifying an outer function turns its `return`
    // expressions into `TirVoidStmt`s (with pure shells peeled), which can make
    // transitive callees void-only in the next round.
    let changed = true;
    while( changed )
    {
        changed = false;

        // Build candidate set for this round (top-level + local const functions
        // whose return type is not already `void`).
        const candidates = new Set<TirFuncExpr>();
        const localFuncDecls = new Map<TirFuncExpr, TirSimpleVarDecl>();
        const rootScope: ScopeMap = new Map();

        for( const [ fn, keys ] of topLevelFuncs.entries() )
        {
            const isProtected =
                hasAnyProtectedKey( keys, protectedNames )
                || ( isSourceRange( fn.range ) && fn.range.source.isLibrary() )
                || getUnaliased( fn.returnType ) instanceof TirVoidT;
            if( !isProtected )
            {
                candidates.add( fn );
                for( const key of keys ) rootScope.set( key, fn );
            }
            else
            {
                for( const key of keys ) rootScope.set( key, null );
            }
        }

        const usage = new Map<TirFuncExpr, CandidateUsage>();
        const getUsage = ( fn: TirFuncExpr ): CandidateUsage => {
            let u = usage.get( fn );
            if( !u )
            {
                u = { voidCalls: [], tailReturnCalls: [], hasOtherUse: false };
                usage.set( fn, u );
            }
            return u;
        };

        // Walk all top-level constant initializers in value context.
        for( const constDecl of program.constants.values() )
        {
            if( constDecl.initExpr )
            {
                walkExpr(
                    constDecl.initExpr,
                    rootScope,
                    undefined,
                    { kind: "value" },
                    candidates,
                    localFuncDecls,
                    getUsage
                );
            }
        }

        // Walk all top-level function bodies (each unique TirFuncExpr once).
        for( const fn of topLevelFuncs.keys() )
        {
            const fnScope = childScopeWithParams( rootScope, fn );
            walkBlock(
                fn.body,
                fnScope,
                fn,
                candidates,
                localFuncDecls,
                getUsage
            );
        }

        // Greatest fixed point: start with all candidates, remove any that has
        // an `OTHER_USE` or a `TAIL_RETURN_CALL` from a non-voidOnly caller.
        const voidOnly = new Set<TirFuncExpr>( candidates );
        let pruning = true;
        while( pruning )
        {
            pruning = false;
            for( const fn of Array.from( voidOnly ) )
            {
                const u = usage.get( fn );
                if( !u || u.hasOtherUse )
                {
                    voidOnly.delete( fn );
                    pruning = true;
                    continue;
                }
                for( const site of u.tailReturnCalls )
                {
                    if( !voidOnly.has( site.caller ) )
                    {
                        voidOnly.delete( fn );
                        pruning = true;
                        break;
                    }
                }
            }
        }

        // Restrict to void-only functions actually reachable from at least one
        // `TirVoidStmt` call (so uncalled functions or isolated dead cycles are untouched).
        const reachable = new Set<TirFuncExpr>();
        const worklist: TirFuncExpr[] = [];
        for( const fn of voidOnly )
        {
            const u = usage.get( fn );
            if( u && u.voidCalls.length > 0 )
            {
                reachable.add( fn );
                worklist.push( fn );
            }
        }
        // Build reverse adjacency: caller -> callees tail-returned by caller.
        const tailCalleesOf = new Map<TirFuncExpr, TirFuncExpr[]>();
        for( const fn of voidOnly )
        {
            const u = usage.get( fn );
            if( !u ) continue;
            for( const site of u.tailReturnCalls )
            {
                let list = tailCalleesOf.get( site.caller );
                if( !list )
                {
                    list = [];
                    tailCalleesOf.set( site.caller, list );
                }
                list.push( fn );
            }
        }
        while( worklist.length > 0 )
        {
            const caller = worklist.pop()!;
            const callees = tailCalleesOf.get( caller );
            if( !callees ) continue;
            for( const callee of callees )
            {
                if( voidOnly.has( callee ) && !reachable.has( callee ) )
                {
                    reachable.add( callee );
                    worklist.push( callee );
                }
            }
        }

        if( reachable.size === 0 ) break;

        // Apply the voidification rewrite to every reachable void-only function.
        changed = true;
        for( const fn of reachable )
        {
            fn.returnType = void_t;
            const newSig = fn.sig();

            const localDecl = localFuncDecls.get( fn );
            if( localDecl )
            {
                ( localDecl as { type: typeof newSig } ).type = newSig;
            }

            // Rewrite all call sites (both direct void calls and tail-return calls).
            const u = usage.get( fn )!;
            for( const site of u.voidCalls )
            {
                updateCallSiteToVoid( site, newSig );
            }
            for( const site of u.tailReturnCalls )
            {
                updateCallSiteToVoid( site, newSig );
            }

            // Rewrite every `return retExpr;` inside `fn` (without entering nested
            // `TirFuncExpr`s) to `[...void subEffects(retExpr), return void;]`.
            rewriteReturnsToVoidInBlock( fn.body, program );
            fn.invalidateDeps();
        }
    }
}

function hasAnyProtectedKey( keys: Set<string>, protectedNames: Set<string> ): boolean
{
    for( const k of keys )
    {
        if( protectedNames.has( k ) ) return true;
    }
    return false;
}

function childScopeWithParams( parent: ScopeMap, fn: TirFuncExpr ): ScopeMap
{
    const child = new Map( parent );
    for( const p of fn.params )
    {
        child.set( p.name, null );
    }
    return child;
}

function updateCallSiteToVoid( site: CallSite, newSig: ReturnType<TirFuncExpr["sig"]> ): void
{
    site.call.type = void_t;
    const oldVar = site.calleeVar;
    const updatedVar = new TirVariableAccessExpr(
        {
            ...oldVar.resolvedValue,
            variableInfos: {
                ...oldVar.resolvedValue.variableInfos,
                type: newSig,
            },
        },
        oldVar.range
    );
    if( site.calleeParentParen )
    {
        site.calleeParentParen.expr = updatedVar;
    }
    else
    {
        site.call.func = updatedVar;
    }
}

function walkBlock(
    block: TirBlockStmt,
    parentScope: ScopeMap,
    currentFunc: TirFuncExpr | undefined,
    candidates: Set<TirFuncExpr>,
    localFuncDecls: Map<TirFuncExpr, TirSimpleVarDecl>,
    getUsage: ( fn: TirFuncExpr ) => CandidateUsage
): void
{
    const scope = new Map( parentScope );
    for( const stmt of block.stmts )
    {
        walkStmt( stmt, scope, currentFunc, candidates, localFuncDecls, getUsage );
    }
}

function walkStmt(
    stmt: TirStmt,
    scope: ScopeMap,
    currentFunc: TirFuncExpr | undefined,
    candidates: Set<TirFuncExpr>,
    localFuncDecls: Map<TirFuncExpr, TirSimpleVarDecl>,
    getUsage: ( fn: TirFuncExpr ) => CandidateUsage
): void
{
    if( stmt instanceof TirBlockStmt )
    {
        walkBlock( stmt, scope, currentFunc, candidates, localFuncDecls, getUsage );
        return;
    }
    if( stmt instanceof TirSimpleVarDecl )
    {
        if(
            stmt.isConst
            && stmt.initExpr instanceof TirFuncExpr
            && !( getUnaliased( stmt.initExpr.returnType ) instanceof TirVoidT )
        ) {
            const localFn = stmt.initExpr;
            candidates.add( localFn );
            localFuncDecls.set( localFn, stmt );
            // Bind before walking body so local self-recursion resolves to `localFn`.
            scope.set( stmt.name, localFn );
            const fnScope = childScopeWithParams( scope, localFn );
            walkBlock( localFn.body, fnScope, localFn, candidates, localFuncDecls, getUsage );
            return;
        }
        if( stmt.initExpr )
        {
            walkExpr( stmt.initExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        }
        scope.set( stmt.name, null );
        return;
    }
    if(
        stmt instanceof TirNamedDeconstructVarDecl
        || stmt instanceof TirSingleDeconstructVarDecl
        || stmt instanceof TirArrayLikeDeconstr
    ) {
        if( stmt.initExpr )
        {
            walkExpr( stmt.initExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        }
        for( const name of stmt.introducedVars() )
        {
            scope.set( name, null );
        }
        return;
    }
    if( stmt instanceof TirAssignmentStmt )
    {
        walkExpr( stmt.assignedExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        walkExpr( stmt.varIdentifier, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }
    if( stmt instanceof TirReturnStmt )
    {
        const ctx: CallContext = currentFunc && candidates.has( currentFunc )
            ? { kind: "tailReturn", caller: currentFunc }
            : { kind: "value" };
        walkExpr( stmt.value, scope, currentFunc, ctx, candidates, localFuncDecls, getUsage );
        return;
    }
    if( stmt instanceof TirVoidStmt )
    {
        walkExpr( stmt.expr, scope, currentFunc, { kind: "void" }, candidates, localFuncDecls, getUsage );
        return;
    }
    if( stmt instanceof TirAssertStmt )
    {
        walkExpr( stmt.condition, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        if( stmt.elseExpr )
        {
            walkExpr( stmt.elseExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        }
        return;
    }
    if( stmt instanceof TirFailStmt )
    {
        if( stmt.failMsgExpr )
        {
            walkExpr( stmt.failMsgExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        }
        return;
    }
    if( stmt instanceof TirTraceStmt )
    {
        walkExpr( stmt.expr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }
    if( stmt instanceof TirIfStmt )
    {
        walkExpr( stmt.condition, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        walkStmt( stmt.thenBranch, new Map( scope ), currentFunc, candidates, localFuncDecls, getUsage );
        if( stmt.elseBranch )
        {
            walkStmt( stmt.elseBranch, new Map( scope ), currentFunc, candidates, localFuncDecls, getUsage );
        }
        return;
    }
    if( stmt instanceof TirMatchStmt )
    {
        walkExpr( stmt.matchExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        for( const c of stmt.cases )
        {
            const armScope = new Map( scope );
            bindPatternVars( c.pattern, armScope );
            walkStmt( c.body, armScope, currentFunc, candidates, localFuncDecls, getUsage );
        }
        if( stmt.wildcardCase )
        {
            walkStmt( stmt.wildcardCase.body, new Map( scope ), currentFunc, candidates, localFuncDecls, getUsage );
        }
        return;
    }
    if( stmt instanceof TirForStmt )
    {
        const loopScope = new Map( scope );
        for( const init of stmt.init )
        {
            walkStmt( init, loopScope, currentFunc, candidates, localFuncDecls, getUsage );
        }
        if( stmt.condition )
        {
            walkExpr( stmt.condition, loopScope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        }
        if( stmt.update )
        {
            for( const upd of stmt.update )
            {
                walkStmt( upd, loopScope, currentFunc, candidates, localFuncDecls, getUsage );
            }
        }
        walkStmt( stmt.body, loopScope, currentFunc, candidates, localFuncDecls, getUsage );
        return;
    }
    if( stmt instanceof TirForOfStmt )
    {
        walkExpr( stmt.iterable, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        const loopScope = new Map( scope );
        bindPatternVars( stmt.elemDeclaration, loopScope );
        walkStmt( stmt.body, loopScope, currentFunc, candidates, localFuncDecls, getUsage );
        return;
    }
    if( stmt instanceof TirWhileStmt )
    {
        walkExpr( stmt.condition, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        walkStmt( stmt.body, new Map( scope ), currentFunc, candidates, localFuncDecls, getUsage );
        return;
    }
}

function bindPatternVars( decl: TirVarDecl, scope: ScopeMap ): void
{
    for( const name of decl.introducedVars() )
    {
        scope.set( name, null );
    }
}

function unwrapCalleeVar( expr: TirExpr ): { calleeVar: TirVariableAccessExpr; parentParen: TirParentesizedExpr | undefined } | undefined
{
    let parentParen: TirParentesizedExpr | undefined = undefined;
    let cur = expr;
    while( cur instanceof TirParentesizedExpr )
    {
        parentParen = cur;
        cur = cur.expr;
    }
    if( cur instanceof TirVariableAccessExpr )
    {
        return { calleeVar: cur, parentParen };
    }
    return undefined;
}

function walkExpr(
    expr: TirExpr,
    scope: ScopeMap,
    currentFunc: TirFuncExpr | undefined,
    ctx: CallContext,
    candidates: Set<TirFuncExpr>,
    localFuncDecls: Map<TirFuncExpr, TirSimpleVarDecl>,
    getUsage: ( fn: TirFuncExpr ) => CandidateUsage
): void
{
    if( expr instanceof TirParentesizedExpr )
    {
        walkExpr( expr.expr, scope, currentFunc, ctx, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirCallExpr )
    {
        const unwrapped = unwrapCalleeVar( expr.func );
        if( unwrapped )
        {
            const target = scope.get( unwrapped.calleeVar.varName );
            if( target && candidates.has( target ) )
            {
                const u = getUsage( target );
                if( ctx.kind === "void" )
                {
                    u.voidCalls.push({
                        call: expr,
                        calleeVar: unwrapped.calleeVar,
                        calleeParentParen: unwrapped.parentParen,
                    });
                }
                else if( ctx.kind === "tailReturn" )
                {
                    u.tailReturnCalls.push({
                        call: expr,
                        calleeVar: unwrapped.calleeVar,
                        calleeParentParen: unwrapped.parentParen,
                        caller: ctx.caller,
                    });
                }
                else
                {
                    u.hasOtherUse = true;
                }
                for( const arg of expr.args )
                {
                    walkExpr( arg, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
                }
                return;
            }
        }
        walkExpr( expr.func, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        for( const arg of expr.args )
        {
            walkExpr( arg, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        }
        return;
    }

    if( expr instanceof TirVariableAccessExpr )
    {
        const target = scope.get( expr.varName );
        if( target && candidates.has( target ) )
        {
            getUsage( target ).hasOtherUse = true;
        }
        return;
    }

    if( expr instanceof TirFuncExpr )
    {
        const fnScope = childScopeWithParams( scope, expr );
        walkBlock( expr.body, fnScope, expr, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirCaseExpr )
    {
        walkExpr( expr.matchExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        for( const c of expr.cases )
        {
            const armScope = new Map( scope );
            bindPatternVars( c.pattern, armScope );
            walkExpr( c.body, armScope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        }
        if( expr.wildcardCase )
        {
            walkExpr( expr.wildcardCase.body, new Map( scope ), currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        }
        return;
    }

    if( expr instanceof TirTernaryExpr )
    {
        walkExpr( expr.condition, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        walkExpr( expr.ifTrue, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        walkExpr( expr.ifFalse, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirElemAccessExpr )
    {
        walkExpr( expr.arrLikeExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        walkExpr( expr.indexExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirPropAccessExpr )
    {
        walkExpr( expr.object, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirTypeConversionExpr || expr instanceof TirToDataExpr )
    {
        walkExpr( expr.expr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirIsExpr )
    {
        walkExpr( expr.instanceExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirFromDataExpr )
    {
        walkExpr( expr.dataExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirShowExpr )
    {
        walkExpr( expr.inner, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirLitNamedObjExpr || expr instanceof TirLitObjExpr )
    {
        for( const v of expr.values )
        {
            walkExpr( v, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        }
        return;
    }

    if( expr instanceof TirLitArrExpr )
    {
        for( const elem of expr.elems )
        {
            walkExpr( elem, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        }
        return;
    }

    if( expr instanceof TirLettedExpr || expr instanceof TirHoistedExpr )
    {
        walkExpr( expr.expr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirAssertAndContinueExpr )
    {
        for( const c of expr.conditions )
        {
            walkExpr( c, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        }
        walkExpr( expr.continuation, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirTraceIfFalseExpr )
    {
        walkExpr( expr.condition, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        walkExpr( expr.traceStrExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirTraceExpr )
    {
        walkExpr( expr.traceExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        walkExpr( expr.continuation, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirVoidSeqExpr )
    {
        walkExpr( expr.effectExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        walkExpr( expr.continuation, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( expr instanceof TirFailExpr )
    {
        if( expr.failMsgExpr )
        {
            walkExpr( expr.failMsgExpr, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        }
        return;
    }

    if( isTirBinaryExpr( expr ) )
    {
        walkExpr( expr.left, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        walkExpr( expr.right, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }

    if( isTirUnaryPrefixExpr( expr ) )
    {
        walkExpr( expr.operand, scope, currentFunc, { kind: "value" }, candidates, localFuncDecls, getUsage );
        return;
    }
}

/**
 * Decomposes pure outer shells inside `TirVoidStmt` statements across a block
 * (including nested functions) so direct void calls inside shells such as
 * `void (helper(x) + 1);` become `void helper(x);`.
 */
function decomposeVoidStmtsInBlock( block: TirBlockStmt, program: TypedProgram ): void
{
    const next: TirStmt[] = [];
    for( const stmt of block.stmts )
    {
        if( stmt instanceof TirVoidStmt )
        {
            const effects = extractVoidEffects( stmt.expr, program, false );
            for( const eff of effects )
            {
                next.push( new TirVoidStmt( eff, stmt.range ) );
            }
            continue;
        }
        decomposeVoidStmtsInStmt( stmt, program );
        next.push( stmt );
    }
    block.stmts.splice( 0, block.stmts.length, ...next );
}

function decomposeVoidStmtsInStmt( stmt: TirStmt, program: TypedProgram ): void
{
    if( stmt instanceof TirBlockStmt )
    {
        decomposeVoidStmtsInBlock( stmt, program );
        return;
    }
    if( stmt instanceof TirIfStmt )
    {
        stmt.thenBranch = decomposeSingleStmt( stmt.thenBranch, program );
        if( stmt.elseBranch ) stmt.elseBranch = decomposeSingleStmt( stmt.elseBranch, program );
        return;
    }
    if( stmt instanceof TirMatchStmt )
    {
        for( const c of stmt.cases )
        {
            c.body = decomposeSingleStmt( c.body, program );
        }
        if( stmt.wildcardCase )
        {
            stmt.wildcardCase.body = decomposeSingleStmt( stmt.wildcardCase.body, program );
        }
        return;
    }
    if( stmt instanceof TirForStmt || stmt instanceof TirForOfStmt || stmt instanceof TirWhileStmt )
    {
        stmt.body = decomposeSingleStmt( stmt.body, program );
        return;
    }
    if( stmt instanceof TirSimpleVarDecl && stmt.initExpr instanceof TirFuncExpr )
    {
        decomposeVoidStmtsInBlock( stmt.initExpr.body, program );
    }
}

function decomposeSingleStmt( stmt: TirStmt, program: TypedProgram ): TirStmt
{
    if( stmt instanceof TirVoidStmt )
    {
        const effects = extractVoidEffects( stmt.expr, program, false );
        if( effects.length === 1 ) return new TirVoidStmt( effects[0], stmt.range );
        return new TirBlockStmt( effects.map( e => new TirVoidStmt( e, stmt.range ) ), stmt.range );
    }
    decomposeVoidStmtsInStmt( stmt, program );
    return stmt;
}

/**
 * Rewrites every `return retExpr;` belonging directly to the voidified function
 * (NOT descending into nested `TirFuncExpr`s) into
 * `[...void subEffects(retExpr), return void;]`.
 */
function rewriteReturnsToVoidInBlock( block: TirBlockStmt, program: TypedProgram ): void
{
    const next: TirStmt[] = [];
    for( const stmt of block.stmts )
    {
        if( stmt instanceof TirReturnStmt )
        {
            const effects = extractVoidEffects( stmt.value, program, false );
            for( const eff of effects )
            {
                next.push( new TirVoidStmt( eff, stmt.range ) );
            }
            next.push( new TirReturnStmt( new TirLitVoidExpr( stmt.range ), stmt.range ) );
            continue;
        }
        rewriteReturnsToVoidInStmt( stmt, program );
        next.push( stmt );
    }
    block.stmts.splice( 0, block.stmts.length, ...next );
}

function rewriteReturnsToVoidInStmt( stmt: TirStmt, program: TypedProgram ): void
{
    if( stmt instanceof TirBlockStmt )
    {
        rewriteReturnsToVoidInBlock( stmt, program );
        return;
    }
    if( stmt instanceof TirIfStmt )
    {
        stmt.thenBranch = rewriteSingleReturnStmt( stmt.thenBranch, program );
        if( stmt.elseBranch ) stmt.elseBranch = rewriteSingleReturnStmt( stmt.elseBranch, program );
        return;
    }
    if( stmt instanceof TirMatchStmt )
    {
        for( const c of stmt.cases )
        {
            c.body = rewriteSingleReturnStmt( c.body, program );
        }
        if( stmt.wildcardCase )
        {
            stmt.wildcardCase.body = rewriteSingleReturnStmt( stmt.wildcardCase.body, program );
        }
        return;
    }
    if( stmt instanceof TirForStmt || stmt instanceof TirForOfStmt || stmt instanceof TirWhileStmt )
    {
        stmt.body = rewriteSingleReturnStmt( stmt.body, program );
        return;
    }
    // Deliberately do NOT recurse into nested `TirFuncExpr` bodies: their
    // `return` statements belong to the inner function, not this one.
}

function rewriteSingleReturnStmt( stmt: TirStmt, program: TypedProgram ): TirStmt
{
    if( stmt instanceof TirReturnStmt )
    {
        const effects = extractVoidEffects( stmt.value, program, false );
        const stmts: TirStmt[] = effects.map( e => new TirVoidStmt( e, stmt.range ) );
        stmts.push( new TirReturnStmt( new TirLitVoidExpr( stmt.range ), stmt.range ) );
        return new TirBlockStmt( stmts, stmt.range );
    }
    rewriteReturnsToVoidInStmt( stmt, program );
    return stmt;
}
