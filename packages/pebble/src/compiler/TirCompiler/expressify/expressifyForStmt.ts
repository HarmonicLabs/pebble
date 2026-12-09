import { Identifier } from "../../../ast/nodes/common/Identifier";
import { SourceRange } from "../../../ast/Source/SourceRange";
import { getUniqueInternalName, isInternalName } from "../../internalVar";
import { TirLitNamedObjExpr } from "../../tir/expressions/litteral/TirLitNamedObjExpr";
import { TirCallExpr } from "../../tir/expressions/TirCallExpr";
import { TirExpr } from "../../tir/expressions/TirExpr";
import { TirFuncExpr } from "../../tir/expressions/TirFuncExpr";
import { TirPropAccessExpr } from "../../tir/expressions/TirPropAccessExpr";
import { TirVariableAccessExpr } from "../../tir/expressions/TirVariableAccessExpr";
import { TirUnaryExclamation } from "../../tir/expressions/unary/TirUnaryExclamation";
import { TirAssignmentStmt } from "../../tir/statements/TirAssignmentStmt";
import { TirBlockStmt } from "../../tir/statements/TirBlockStmt";
import { TirBreakStmt } from "../../tir/statements/TirBreakStmt";
import { TirContinueStmt } from "../../tir/statements/TirContinueStmt";
import { TirForOfStmt } from "../../tir/statements/TirForOfStmt";
import { TirForStmt } from "../../tir/statements/TirForStmt";
import { TirIfStmt } from "../../tir/statements/TirIfStmt";
import { TirReturnStmt } from "../../tir/statements/TirReturnStmt";
import { TirSimpleVarDecl } from "../../tir/statements/TirVarDecl/TirSimpleVarDecl";
import { TirWhileStmt } from "../../tir/statements/TirWhileStmt";
import { TirStmt } from "../../tir/statements/TirStmt";
import { TirMatchStmt } from "../../tir/statements/TirMatchStmt";
import { TirBoolT } from "../../tir/types/TirNativeType";
import { TirFuncT } from "../../tir/types/TirNativeType/native/function";
import { TirSoPStructType } from "../../tir/types/TirStructType";
import { TirType } from "../../tir/types/TirType";
import { getListTypeArg } from "../../tir/types/utils/getListTypeArg";
import { expressifyFuncBody, LoopReplacements } from "./expressify";
import { ExpressifyCtx, isExpressifyFuncParam } from "./ExpressifyCtx";
import { expressifyVars } from "./expressifyVars";
import { debugLinkDecl, debugLinkLoopFunction, debugLoopBinding } from "../../debug/debugHooks";

export function loopToForStmt( stmt: TirWhileStmt | TirForOfStmt | TirForStmt ): TirForStmt
{
    if(  stmt instanceof TirForStmt ) return stmt;

    if( stmt instanceof TirForOfStmt ) {
        // convert for of to for
        const partialListName = getUniqueInternalName("for_of_partial_list");
        const iterElemType = getListTypeArg( stmt.iterable.type );
        if( !iterElemType ) throw new Error("Iterable type is not a list");

        const varRange = stmt.elemDeclaration.range;

        const partialListVar = new TirSimpleVarDecl(
            partialListName, // name
            stmt.iterable.type, // type
            stmt.iterable, // initial value
            false, // is constant
            varRange // range
        );

        const partialListVarAccess = new TirVariableAccessExpr(
            {
                isDefinedOutsideFuncScope: false,
                variableInfos: {
                    name: partialListVar.name,
                    type: partialListVar.type,
                    isConstant: false,
                },
            },
            varRange
        );

        // `!partialList.isEmpty()`
        const runCondition = new TirUnaryExclamation(
            new TirCallExpr(
                new TirPropAccessExpr(
                    partialListVarAccess.clone(),
                    new Identifier("isEmpty", varRange ),
                    new TirFuncT( [], new TirBoolT() ),
                    varRange
                ),
                [], // args
                new TirBoolT(),
                varRange
            ),
            new TirBoolT(),
            varRange
        );

        const updatePartialList = new TirAssignmentStmt(
            partialListVarAccess.clone() as TirVariableAccessExpr,
            new TirCallExpr(
                new TirPropAccessExpr(
                    partialListVarAccess.clone(),
                    new Identifier("tail", varRange ),
                    new TirFuncT( [], stmt.iterable.type ),
                    varRange
                ),
                [], // args
                stmt.iterable.type,
                varRange
            ),
            varRange
        );

        let body = stmt.body instanceof TirBlockStmt ? stmt.body : new TirBlockStmt( [ stmt.body ], stmt.range );
        const elemDecl = stmt.elemDeclaration;
        elemDecl.initExpr = new TirCallExpr(
            new TirPropAccessExpr(
                partialListVarAccess.clone(),
                new Identifier("head", varRange ),
                new TirFuncT( [], iterElemType ),
                varRange
            ),
            [], // args
            iterElemType,
            varRange
        );
        body.stmts.unshift(
            elemDecl
        );

        return new TirForStmt(
            [ partialListVar ], // init
            runCondition, // condition
            [ updatePartialList ], // update
            body, // loopBody
            stmt.range, // range
        );
    }

    // convert while to for
    return new TirForStmt(
        [], // no init
        stmt.condition, // condition
        [], // no update
        stmt.body, // loopBody
        stmt.range, // range
    );
}

export function expressifyForStmt(
    ctx: ExpressifyCtx,
    stmt: TirForStmt,
    returnType: TirSoPStructType,
    bodyStateType: TirSoPStructType,
    initState: TirLitNamedObjExpr,
    // Optimization: when the loop has exactly one reassigned variable
    // and no user-written `return` inside its body, the SoP wrap
    // (`Reassigns{var}`) on every iteration is unnecessary. The caller
    // can opt into a bare-value lowering by passing the variable's type
    // here; the loop function then returns that type directly, and the
    // call site is expected to bind the result without a case-match.
    bareReturnType?: TirType,
): TirCallExpr
{
    const effectiveReturnType: TirSoPStructType | TirType = bareReturnType ?? returnType;
    const isBareMode = bareReturnType !== undefined;
    let loopBody = stmt.body instanceof TirBlockStmt ? stmt.body : new TirBlockStmt( [ stmt.body ], stmt.range );
    loopBody = new TirBlockStmt(
        loopBody.stmts.slice(),
        loopBody.range
    );

    // A USER-written `continue` recurses with the CURRENT variable values —
    // skipping the update statements below (appended only at the body END),
    // which for a `for`/`for-of` means the induction variable / partial
    // list never advances and the loop re-runs the SAME iteration forever.
    // Prepend a copy of the updates to every user `continue` (not those of
    // nested loops, which own their own updates).
    if( Array.isArray( stmt.update ) && stmt.update.length > 0 ) {
        prependUpdatesToUserContinues( loopBody.stmts, stmt.update );
    }

    // add final loop updates
    if( Array.isArray( stmt.update ) ) for( const updateStmt of stmt.update ) {
        loopBody.stmts.push( updateStmt );
    }

    // ALWAYS add a final `continue;` to the end of the loop body
    loopBody.stmts.push(
        new TirContinueStmt( loopBody.range.atEnd() )
    );

    if( stmt.condition ) {
        loopBody = new TirBlockStmt(
            [
                new TirIfStmt(
                    stmt.condition,
                    // then
                    loopBody,
                    // else
                    new TirBlockStmt([ new TirBreakStmt( stmt.condition.range ) ], stmt.condition.range ),
                    stmt.condition.range
                )
            ],
            loopBody.range
        );
    }

    const loopFuncName = getUniqueInternalName("loop");

    const loopFuncType = new TirFuncT(
        bodyStateType.constructors[0].fields.map( f => f.type ),
        effectiveReturnType
    );

    const loopReplacements: LoopReplacements = {
        loopResultType: effectiveReturnType,
        // user returns in the loop-body tail wrap into the loop state's
        // `EarlyReturn`; bare mode excludes returns by construction
        loopStateSop: isBareMode ? undefined : returnType,
        compileBreak( ctx, stmt ) {
            if( isBareMode )
            {
                // Bare-value mode: the loop's return type IS the single
                // user variable's type. `break` yields that var's current
                // value directly, no SoP construction.
                const userVarField = bodyStateType.constructors[0].fields[0];
                const resolved = ctx.getVariable( userVarField.name );
                if( isExpressifyFuncParam( resolved ) ) {
                    return new TirVariableAccessExpr(
                        {
                            variableInfos: {
                                name: resolved.name,
                                type: resolved.type,
                                isConstant: false
                            },
                            isDefinedOutsideFuncScope: false
                        },
                        stmt.range
                    );
                }
                return resolved;
            }
            // return first constructor of the return type
            const ctor = returnType.constructors[0];
            return new TirLitNamedObjExpr(
                new Identifier( ctor.name, stmt.range ),
                ctor.fields.map( f => new Identifier( f.name, stmt.range ) ),
                bodyStateType.constructors[0].fields
                .slice(0, ctor.fields.length)
                .map( f => {
                    const resolved = ctx.getVariable( f.name );
                    if( isExpressifyFuncParam( resolved ) ) {
                        return new TirVariableAccessExpr(
                            {
                                variableInfos: {
                                    name: resolved.name,
                                    type: resolved.type,
                                    isConstant: false
                                },
                                isDefinedOutsideFuncScope: false
                            },
                            stmt.range
                        )
                    }
                    return resolved;
                }),
                returnType,
                stmt.range
            )
        },
        compileContinue( ctx, stmt ) {
            // return recursive call
            const resolvedSelfResult = ctx.getVariable( loopFuncName );
            let resolvedSelf: TirExpr;
            if( isExpressifyFuncParam( resolvedSelfResult ) ) {
                resolvedSelf = new TirVariableAccessExpr(
                    {
                        variableInfos: {
                            name: resolvedSelfResult.name,
                            type: resolvedSelfResult.type,
                            isConstant: false
                        },
                        isDefinedOutsideFuncScope: false
                    },
                    stmt.range
                );
            } else {
                resolvedSelf = resolvedSelfResult;
            }
            return new TirCallExpr(
                resolvedSelf,
                bodyStateType.constructors[0].fields
                .map( f => {
                    const resolved = ctx.getVariable( f.name );
                    if( isExpressifyFuncParam( resolved ) ) {
                        return new TirVariableAccessExpr(
                            {
                                variableInfos: {
                                    name: resolved.name,
                                    type: resolved.type,
                                    isConstant: false
                                },
                                isDefinedOutsideFuncScope: false
                            },
                            stmt.range
                        )
                    }
                    return resolved;
                }),
                effectiveReturnType,
                stmt.range
            );
        },
    };

    const loopCompilationCtx = ctx.newChild();

    // define loop function for recursion
    loopCompilationCtx.setFuncParam( loopFuncName, loopFuncType );

    // define loop function parameters: one per variable the loop carries, under a name
    // of its own. The variable's name already stands for its value BEFORE the loop
    // (a parameter of the enclosing function, of an enclosing loop's function), and the
    // values made before the loop are read inside it by their expressions, which name
    // it: a parameter of the same name took those reads over. In
    // `const b = rest.head(); while( rest.head() == b ) { rest = rest.tail(); }`
    // the loop compared `rest.head()` with itself (PEBBLE_BUGS 93). The state's fields
    // keep the variables' names: they are what `ctx.getVariable` is asked for.
    const stateFields = bodyStateType.constructors[0].fields;
    const paramNames = stateFields.map( f => getUniqueInternalName( f.name ) );
    for( let i = 0; i < stateFields.length; i++ ) {
        loopCompilationCtx.setFuncParamFor( stateFields[i].name, paramNames[i], stateFields[i].type );
    }

    const loopFuncExpr = new TirFuncExpr(
        loopFuncName, // func name
        // func params
        stateFields.map(( f, i ) => {
            const param = new TirSimpleVarDecl(
                paramNames[i],
                f.type,
                undefined, // no initial value
                false, // is constant
                stmt.range,
                undefined, // no type annotation
                // the variable's name, for whoever shows the parameter (as it was named)
                isInternalName( f.name ) ? undefined : f.name
            );
            // debug information: the value the variable starts an iteration with
            debugLinkDecl( param, debugLoopBinding( stmt, f.name ) );
            return param;
        }),
        // func return type
        effectiveReturnType,
        // func body
        new TirBlockStmt([
            new TirReturnStmt(
                expressifyFuncBody(
                    loopCompilationCtx,
                    loopBody.stmts,
                    loopReplacements,
                    [] // assertions
                ),
                stmt.range
            )
        ], stmt.range
        ),
        // func range
        stmt.range,
        true // is loop
    );
    debugLinkLoopFunction( loopFuncExpr, stmt );
    // what the loop starts from: first the values the variables it reassigns hold
    // here, already resolved (`getBranchStmtReturnType` read them from `ctx`), then
    // the initializers of the `for` statement's own declarations (`getBodyStateType`
    // appends them as written), resolved here, before the loop. Only those are
    // source expressions: resolving the others again recomputed them from the
    // variables' latest values (PEBBLE_BUGS 92).
    const nResolved = returnType.constructors[0].fields.length;
    return new TirCallExpr(
        loopFuncExpr,
        // loop call init args
        initState.values.map(( v, i ) => i < nResolved ? v.clone() : expressifyVars( ctx, v.clone() ) ),
        effectiveReturnType,
        stmt.range
    );
}
/**
 * Splice a fresh copy of the loop's update statements in front of every
 * USER-written `continue` in the body (skipping nested loops, whose
 * `continue` belongs to them). Without this a `continue` recursed with the
 * un-advanced induction state and the loop re-ran the same iteration
 * forever at runtime.
 */
// loop updates are assignments/expressions — every concrete kind clones;
// the TirStmt union is just too wide to see it
const cloneUpdateStmt = ( u: TirStmt ): TirStmt =>
    typeof ( u as { clone?(): TirStmt } ).clone === "function"
        ? ( u as { clone(): TirStmt } ).clone()
        : u;

function prependUpdatesToUserContinues( stmts: TirStmt[], update: TirStmt[] ): void
{
    for( let i = 0; i < stmts.length; i++ )
    {
        const stmt = stmts[i];
        if( stmt instanceof TirContinueStmt )
        {
            stmts.splice( i, 0, ...update.map( cloneUpdateStmt ) );
            i += update.length;
            continue;
        }
        if( stmt instanceof TirBlockStmt )
        {
            prependUpdatesToUserContinues( stmt.stmts, update );
            continue;
        }
        if( stmt instanceof TirIfStmt )
        {
            if( stmt.thenBranch instanceof TirContinueStmt )
                stmt.thenBranch = new TirBlockStmt(
                    [ ...update.map( cloneUpdateStmt ), stmt.thenBranch ],
                    stmt.thenBranch.range
                );
            else if( stmt.thenBranch instanceof TirBlockStmt )
                prependUpdatesToUserContinues( stmt.thenBranch.stmts, update );

            if( stmt.elseBranch instanceof TirContinueStmt )
                stmt.elseBranch = new TirBlockStmt(
                    [ ...update.map( cloneUpdateStmt ), stmt.elseBranch ],
                    stmt.elseBranch.range
                );
            else if( stmt.elseBranch instanceof TirBlockStmt )
                prependUpdatesToUserContinues( stmt.elseBranch.stmts, update );
            continue;
        }
        if( stmt instanceof TirMatchStmt )
        {
            // the `else` arm included: a `continue` there skips the update too
            for( const matchCase of stmt.arms() )
            {
                if( matchCase.body instanceof TirContinueStmt )
                    matchCase.body = new TirBlockStmt(
                        [ ...update.map( cloneUpdateStmt ), matchCase.body ],
                        matchCase.body.range
                    );
                else if( matchCase.body instanceof TirBlockStmt )
                    prependUpdatesToUserContinues( matchCase.body.stmts, update );
            }
            continue;
        }
        // nested For/ForOf/While: their `continue` is theirs — skip
    }
}
