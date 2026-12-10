import { SourceRange } from "../../../ast/Source/SourceRange";
import { getUniqueInternalName } from "../../internalVar";
import { TirLitVoidExpr } from "../../tir/expressions/litteral/TirLitVoidExpr";
import { TirCaseExpr, TirCaseMatcher, TirWildcardCaseMatcher } from "../../tir/expressions/TirCaseExpr";
import { TirExpr } from "../../tir/expressions/TirExpr";
import { TirFailExpr } from "../../tir/expressions/TirFailExpr";
import { TirTraceExpr } from "../../tir/expressions/TirTraceExpr";
import { TirVoidSeqExpr } from "../../tir/expressions/TirVoidSeqExpr";
import { TirFuncExpr } from "../../tir/expressions/TirFuncExpr";
import { TirLettedExpr, tirExpandedWeight } from "../../tir/expressions/TirLettedExpr";
import { TirVariableAccessExpr } from "../../tir/expressions/TirVariableAccessExpr";
import { TirAssertStmt } from "../../tir/statements/TirAssertStmt";
import { TirAssignmentStmt } from "../../tir/statements/TirAssignmentStmt";
import { TirBlockStmt } from "../../tir/statements/TirBlockStmt";
import { TirBreakStmt } from "../../tir/statements/TirBreakStmt";
import { TirContinueStmt } from "../../tir/statements/TirContinueStmt";
import { TirFailStmt } from "../../tir/statements/TirFailStmt";
import { TirTraceStmt } from "../../tir/statements/TirTraceStmt";
import { TirVoidStmt } from "../../tir/statements/TirVoidStmt";
import { TirForOfStmt } from "../../tir/statements/TirForOfStmt";
import { TirForStmt } from "../../tir/statements/TirForStmt";
import { TirIfStmt } from "../../tir/statements/TirIfStmt";
import { TirMatchStmt } from "../../tir/statements/TirMatchStmt";
import { TirReturnStmt } from "../../tir/statements/TirReturnStmt";
import { TirStmt } from "../../tir/statements/TirStmt";
import { TirArrayLikeDeconstr } from "../../tir/statements/TirVarDecl/TirArrayLikeDeconstr";
import { TirNamedDeconstructVarDecl } from "../../tir/statements/TirVarDecl/TirNamedDeconstructVarDecl";
import { TirSimpleVarDecl } from "../../tir/statements/TirVarDecl/TirSimpleVarDecl";
import { TirSingleDeconstructVarDecl } from "../../tir/statements/TirVarDecl/TirSingleDeconstructVarDecl";
import { TirWhileStmt } from "../../tir/statements/TirWhileStmt";
import { TirFromDataExpr } from "../../tir/expressions/TirFromDataExpr";
import { data_t } from "../../tir/program/stdScope/stdScope";
import { TirDataStructType, TirSoPStructType } from "../../tir/types/TirStructType";
import { getUnaliased } from "../../tir/types/utils/getUnaliased";
import { pairConstructorOf } from "../../tir/types/utils/pairConstructorOf";
import { TirUnConstrDataResultT } from "../../tir/types/TirNativeType";
import { TirVoidT } from "../../tir/types/TirNativeType/native/void";
import { extractVoidEffects } from "./voidStmtUtils";
import { ExpressifyCtx, unwrapStructLiteral } from "./ExpressifyCtx";
import { expressifyVarAssignmentStmt } from "./expressifyVarAssignmentStmt";
import { isSingleConstrStruct } from "./isSingleConstrStruct";
import { expressifyVars } from "./expressifyVars";
import { toNamedDeconstructVarDecl } from "./toNamedDeconstructVarDecl";
import { flattenSopNamedDeconstructInplace_addTopDestructToCtx_getNestedDeconstruct } from "./flattenSopNamedDeconstructInplace_addTopDestructToCtx_getNestedDeconstruct";
import { TirAssertAndContinueExpr } from "../../tir/expressions/TirAssertAndContinueExpr";
import { expressifyTerminatingIfStmt } from "./expressifyTerminatingIfStmt";
import { determineReassignedVariablesAndFlowInfos, determineReassignedVariablesAndReturn, getBodyStateType, getBranchStmtReturnType, ReassignedVariablesAndReturn, isBranchStateSop, EARLY_RETURN_CONSTR_NAME, LOOP_ESCAPE_CONSTR_NAME } from "./determineReassignedVariablesAndReturn";
import { Identifier } from "../../../ast/nodes/common/Identifier";
import { TirLitNamedObjExpr } from "../../tir/expressions/litteral/TirLitNamedObjExpr";
import { TirTernaryExpr } from "../../tir/expressions/TirTernaryExpr";
import { isTirBinaryExpr, TirLogicalAndExpr, TirLogicalOrExpr } from "../../tir/expressions/binary/TirBinaryExpr";
import { isTirUnaryPrefixExpr } from "../../tir/expressions/unary/TirUnaryPrefixExpr";
import { TirParentesizedExpr } from "../../tir/expressions/TirParentesizedExpr";
import { TirTypeConversionExpr } from "../../tir/expressions/TirTypeConversionExpr";
import { TirToDataExpr } from "../../tir/expressions/TirToDataExpr";
import { TirIsExpr } from "../../tir/expressions/TirIsExpr";
import { TirPropAccessExpr } from "../../tir/expressions/TirPropAccessExpr";
import { TirLitArrExpr } from "../../tir/expressions/litteral/TirLitArrExpr";
import { TirLitObjExpr } from "../../tir/expressions/litteral/TirLitObjExpr";
import { expressifyIfBranch } from "./expressifyIfBranch";
import { expressifyForStmt, loopToForStmt } from "./expressifyForStmt";
import { exprCannotFail, loopCannotFail, loopResultIsForced } from "./loopResultIsForced";
import { getListTypeArg } from "../../tir/types/utils/getListTypeArg";
import { TirElemAccessExpr } from "../../tir/expressions/TirElemAccessExpr";
import { TirLitIntExpr } from "../../tir/expressions/litteral/TirLitIntExpr";
import { TirVarDecl } from "../../tir/statements/TirVarDecl/TirVarDecl";
import { TirCallExpr } from "../../tir/expressions/TirCallExpr";
import { TirNativeFunc } from "../../tir/expressions/TirNativeFunc";
import { TypedProgram } from "../../tir/program/TypedProgram";
import { TirType } from "../../tir/types/TirType";
import { debugAssignBinding, debugBindLetted, debugDeclBinding, debugLinkCopy, debugLinkDecl } from "../../debug/debugHooks";

export function expressify(
    func: TirFuncExpr,
    loopReplacements: LoopReplacements | undefined,
    program: TypedProgram,
    parentCtx: ExpressifyCtx | undefined = undefined,
): void
{
    const ctx = new ExpressifyCtx( parentCtx, func.returnType, program );
    ctx.fnScopeSym = func.scopeSym;
    if( func.isLoop ) ctx.underConditional = true;
    // a NEW user function re-anchors the stable return type (nested
    // functions inherit the parent's through the ctx chain otherwise) —
    // EXCEPT synthetic loop functions, whose bodies still belong to the
    // enclosing user function (their `return` statements are the USER's).
    if( !func.isLoop ) ctx.functionReturnType = func.returnType;

    // define in case of recursion
    ctx.setFuncParam( func.name, func.type  );
    ctx.introduceFuncParams( func.params );

    func.body.stmts = [
        new TirReturnStmt(
            expressifyFuncBody( ctx, func.body.stmts, loopReplacements ),
            func.body.range
        )
    ];
    func.invalidateDeps();
}

export interface LoopReplacements {
    readonly compileBreak    : ( ctx: ExpressifyCtx, stmt: TirBreakStmt      ) => TirExpr;
    readonly compileContinue : ( ctx: ExpressifyCtx, stmt: TirContinueStmt   ) => TirExpr;
    /**
     * The enclosing loop's RESULT type (its state sop, or the bare variable
     * type in bare-lowering mode). Branch layers inside the loop body use
     * it to type their `LoopEscape` constructor.
     */
    readonly loopResultType  : TirType;
    /**
     * The loop's own state sop (undefined in bare mode). A user `return`
     * in the loop-body TAIL wraps into ITS `EarlyReturn`.
     */
    readonly loopStateSop    : TirSoPStructType | undefined;
}

/**
 * Synthetic tail returns appended by the branch machinery
 * (`expressifyIfBranch`): their value is ALREADY the layer's state sop and
 * must never be re-wrapped by the return handling below.
 */
export const syntheticStateReturns = new WeakSet<TirReturnStmt>();

/**
 * Wrap `value` in the named single-field constructor of `stateType`, when
 * `stateType` is a synthetic branch-state sop that has that constructor.
 * Returns `undefined` (leave the value untouched) otherwise.
 */
function wrapInStateCtor(
    stateType: TirType | undefined,
    ctorName: string,
    value: TirExpr,
    range: SourceRange
): TirLitNamedObjExpr | undefined
{
    if( !isBranchStateSop( stateType ) ) return undefined;
    const ctor = stateType.constructors.find( c => c.name === ctorName );
    if( !ctor ) return undefined;
    return new TirLitNamedObjExpr(
        new Identifier( ctor.name, range ),
        [ new Identifier( ctor.fields[0].name, range ) ],
        [ value ],
        stateType,
        range
    );
}

export function expressifyFuncBody(
    ctx: ExpressifyCtx,
    bodyStmts: TirStmt[],
    // passed when compiling loops
    loopReplacements: LoopReplacements | undefined,
    assertions: TirAssertStmt[] = [],
): TirExpr
{
    bodyStmts = bodyStmts.slice();
    let stmt: TirStmt;
    while( stmt = bodyStmts.shift()! ) {

        // const isEdgeCase = stmt instanceof TirForStmt || stmt instanceof TirForOfStmt || stmt instanceof TirWhileStmt;
        // if( isEdgeCase ) console.log([stmt, ...bodyStmts].map(s => s.toString()));
        // if( isEdgeCase ) console.log( stmt );

        if( stmt instanceof TirBreakStmt ) {
            if( typeof loopReplacements?.compileBreak !== "function" ) throw new Error("break statement in function body.");

            // The break value has the LOOP's result type. Inside a nested
            // branch layer (`ctx.returnType` is a state sop) it must ride
            // the layer's `LoopEscape` constructor so the enclosing
            // continuations are skipped (GravityDex BUG 6); at loop-body
            // level it IS the loop function's result and stays bare.
            let breakExpr = loopReplacements.compileBreak( ctx, stmt );
            breakExpr = wrapInStateCtor( ctx.returnType, LOOP_ESCAPE_CONSTR_NAME, breakExpr, stmt.range ) ?? breakExpr;
            return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                assertions,
                breakExpr
            );
        }
        else if( stmt instanceof TirContinueStmt ) {
            if( typeof loopReplacements?.compileContinue !== "function" ) throw new Error("continue statement in function body.");

            // same escape-channel treatment as `break` above
            let continueExpr = loopReplacements.compileContinue( ctx, stmt );
            continueExpr = wrapInStateCtor( ctx.returnType, LOOP_ESCAPE_CONSTR_NAME, continueExpr, stmt.range ) ?? continueExpr;
            return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                assertions,
                continueExpr
            );
        }
        else if( stmt instanceof TirReturnStmt ) {
            // Ownership of `return` wrapping (single owner per statement):
            // - synthetic state-tail returns (branch machinery) are already
            //   the layer's sop value — untouched;
            // - inside a branch layer, the USER value wraps into THAT
            //   layer's `EarlyReturn` (bubbled one level at a time by the
            //   exit-case arms in `wrapNonTerminatingFinalStmtAsCaseExpr`);
            // - at loop-body level, into the LOOP state's `EarlyReturn`;
            // - in a plain function body, returned bare.
            const isSynthetic = syntheticStateReturns.has( stmt );
            let modifiedExpr: TirExpr = stmt.value
                ? expressifyVars( ctx, stmt.value )
                : new TirLitVoidExpr( stmt.range );
            if( !isSynthetic ) {
                modifiedExpr =
                    wrapInStateCtor( ctx.returnType, EARLY_RETURN_CONSTR_NAME, modifiedExpr, stmt.range )
                    ?? wrapInStateCtor( loopReplacements?.loopStateSop, EARLY_RETURN_CONSTR_NAME, modifiedExpr, stmt.range )
                    ?? modifiedExpr;
            }
            if( stmt.value ) stmt.value = modifiedExpr;

            return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                assertions,
                modifiedExpr
            );
        }
        // if( isTirVarDecl( stmt ) ) expressifyVarDecl( ctx, stmt );
        else if( stmt instanceof TirSimpleVarDecl ) {
            if( !stmt.initExpr ) throw new Error("simple var decl without init expr");
            const initExpr = expressifyVars( ctx, stmt.initExpr );
            stmt.initExpr = initExpr;

            if(
                !isSingleConstrStruct( stmt.type )
                && shouldBindContinuationLet( initExpr, stmt.name, false, bodyStmts, ctx.program )
            ) {
                const bindName = getUniqueInternalName( stmt.name );
                const letCtx = ctx.newChild( false );
                letCtx.setFuncParam( bindName, stmt.type );
                letCtx.setNewVariableName( stmt.name, bindName );
                return wrapContinuationLet(
                    bindName,
                    stmt.type,
                    initExpr,
                    stmt.range,
                    letCtx,
                    bodyStmts,
                    loopReplacements,
                    assertions
                );
            }

            // NOTE: the init may already BE a shared letted (a decode-once
            // field extractor, `const spentOut = spent.resolved;`) — the
            // declared name must still be introduced in THIS ctx (the
            // wrapper letted's value is the shared one, so the IR dedups
            // them); skipping the introduction leaves the name unresolvable.
            const initWasSharedExpr =
                initExpr instanceof TirVariableAccessExpr
                || initExpr instanceof TirLettedExpr;
            // a struct literal of a single-constructor data struct: its fields are its values,
            // shared before the variable is made of it (see `shareStructLiteralFields`)
            const literal = unwrapStructLiteral( initExpr );
            const literalFields = (
                literal
                && stmt.type instanceof TirDataStructType
                && stmt.type.constructors.length === 1
            ) ? ctx.shareStructLiteralFields( stmt.name, literal, stmt.type ) : undefined;
            const lettedExpr = ctx.introduceLettedConstant(
                stmt.name,
                initExpr,
                stmt.range
            );
            debugBindLetted( lettedExpr, debugDeclBinding( stmt ) );
            if( !stmt.isConst ) {
                ctx.setNewVariableName( stmt.name, lettedExpr.varName );
            }

            if( !isSingleConstrStruct( stmt.type ) ) continue;

            if( initWasSharedExpr && stmt.isConst )
            {
                // share the init's registered field map (if any) under the
                // declared name, so `alias.field` reuses the SAME field
                // letteds instead of re-registering (or re-extracting) them
                const srcName = ( initExpr as TirVariableAccessExpr | TirLettedExpr ).varName;
                const registeredFields = ctx.findPropResolution( srcName, "" ).definingCtx
                    ?.properties.get( srcName );
                if( registeredFields ) {
                    ctx.properties.set( stmt.name, registeredFields );
                    continue;
                }
            }
            
            if( stmt.type instanceof TirSoPStructType )
            {
                const pattern = getConstrDestructPattern(
                    stmt.type,
                    stmt.range,
                    undefined, // no init expr (pattern is used as case matcher)
                    0
                );
                ctx.introduceSopConstrFieldsAsProperties( stmt.name, pattern );
                // nested single constr structs
                // are added as destructed variables in the matcher body
                // using `getNestedDestructsInSingleSopDestructPattern`
                
                return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                    assertions,
                    new TirCaseExpr(
                        lettedExpr,
                        [ new TirCaseMatcher(
                            pattern,
                            expressifyFuncBody(
                                ctx,
                                (getNestedDestructsInSingleSopDestructPattern( pattern ) as TirStmt[])
                                .concat( bodyStmts ),
                                loopReplacements
                            ),
                            stmt.range
                        ) ],
                        undefined, // no wildcard case
                        ctx.returnType,
                        stmt.range
                    )
                );
            }
            else if( stmt.type instanceof TirDataStructType )
            {
                if( literalFields )
                {
                    ctx.properties.set( stmt.name, literalFields );
                    continue;
                }
                // the fields are read from the variable (`lettedExpr`), not from its initializer:
                // extractors built on a copy of the initializer evaluated it once for the fields and
                // once more wherever the variable itself is used (returned, passed, put in another
                // value), and a call there ran twice (PEBBLE_BUGS 97). Read once, the variable is
                // inlined into the extractor, as the initializer was.
                ctx.introduceSingleConstrDataLettedFields(
                    stmt.name,
                    lettedExpr,
                    stmt.type
                );
                continue;
            }
            continue;
        }
        else if(
            stmt instanceof TirSingleDeconstructVarDecl
            || stmt instanceof TirNamedDeconstructVarDecl
        ) {
            stmt = toNamedDeconstructVarDecl( stmt );

            // for some reason typescript goes crazy with types here
            if( stmt instanceof TirBreakStmt ) throw new Error("unreachable");
            else if( stmt instanceof TirContinueStmt ) throw new Error("unreachable");
            else if( stmt instanceof TirSingleDeconstructVarDecl ) throw new Error("unreachable");

            if( !stmt.initExpr ) throw new Error("simple var decl without init expr");
            const initExpr = expressifyVars( ctx, stmt.initExpr );
            stmt.initExpr = initExpr;

            const lettedName = getUniqueInternalName( stmt.type.toString().toLowerCase() );
            const lettedExpr = ctx.introduceLettedConstant(
                lettedName,
                initExpr,
                stmt.range
            );

            const stmtUnaliasedType = getUnaliased( stmt.type );
            // a builtin PAIR at runtime, destructured by its two properties (see
            // `pairConstructorOf`): each one is the pair's first or second
            const pairConstr = pairConstructorOf( stmtUnaliasedType );
            if( pairConstr )
            {
                const range = stmt.range;
                /** the property that is `pairConstr.fields[ idx ]`, read from the (letted) pair */
                const readProperty = ( idx: number ): TirExpr => {
                    // `RawConstr`: `( int, List<data> )`, both as they are
                    if( stmtUnaliasedType instanceof TirUnConstrDataResultT )
                    {
                        const accessor = idx === 0
                            ? TirNativeFunc.unConstrDataResultIndex
                            : TirNativeFunc.unConstrDataResultFields;
                        return new TirCallExpr( accessor, [ lettedExpr ], accessor.type.returnType, range );
                    }
                    // `LinearMapEntry<K, V>`: `( data, data )`, to decode as `K` and `V`
                    return new TirFromDataExpr(
                        new TirCallExpr(
                            idx === 0 ? TirNativeFunc.fstPairData : TirNativeFunc.sndPairData,
                            [ lettedExpr ],
                            data_t,
                            range
                        ),
                        pairConstr.fields[ idx ].type,
                        range
                    );
                };

                const nestedDeconstructs: TirVarDecl[] = [];
                for( let idx = 0; idx < pairConstr.fields.length; idx++ )
                {
                    const fieldName = pairConstr.fields[ idx ].name;
                    const varDecl = stmt.fields.get( fieldName );
                    if( !varDecl ) continue; // not asked for

                    const lettedField = ctx.introduceLettedConstant(
                        getUniqueInternalName(`${lettedExpr.varName}_${fieldName}`),
                        expressifyVars( ctx, readProperty( idx ) ),
                        range
                    );

                    if( varDecl instanceof TirSimpleVarDecl )
                    {
                        ctx.setNewVariableName( varDecl.name, lettedField.varName );
                        debugBindLetted( lettedField, debugDeclBinding( varDecl ) );
                    }
                    else
                    {
                        // a property destructured further: a declaration of its own,
                        // initialized with the property
                        varDecl.initExpr = lettedField;
                        nestedDeconstructs.push( varDecl );
                    }
                }
                bodyStmts.unshift( ...nestedDeconstructs );
                continue;
            }
            else if( stmtUnaliasedType instanceof TirSoPStructType )
            {
                const nestedDeconstructs = flattenSopNamedDeconstructInplace_addTopDestructToCtx_getNestedDeconstruct(
                    stmt,
                    ctx,
                    // user destructure statement (`const P{ field: alias } = ...`):
                    // the body references `alias`, NOT the struct field name.
                    // Keying the rename by field name corrupted UNRELATED
                    // variables via the SSA chain: two `Some{ value: x }`
                    // destructures in the same scope chained `value -> x1`,
                    // then `value -> x2` which recursively remapped `x1 -> x2`
                    // (masterpiece BUG 22).
                    false,
                );
                // nested single constr structs
                // are added as destructed variables in the matcher body
                // using `getNestedDestructsInSingleSopDestructPattern`

                return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                    assertions,
                    new TirCaseExpr(
                        lettedExpr,
                        [ new TirCaseMatcher(
                            stmt,
                            expressifyFuncBody(
                                ctx,
                                (nestedDeconstructs as TirStmt[])
                                .concat( bodyStmts ),
                                loopReplacements
                            ),
                            stmt.range
                        ) ],
                        new TirWildcardCaseMatcher(
                            new TirFailExpr( undefined, ctx.returnType, stmt.range ),
                            stmt.range
                        ),
                        ctx.returnType,
                        stmt.range
                    )
                );
            }
            // check the UNALIASED type: destructuring through an alias of
            // a data struct (e.g. the V4 prelude's `AccountId` = Credential)
            // must behave like destructuring the struct itself
            else if( stmtUnaliasedType instanceof TirDataStructType ) {
                const { implicitAssertions, nestedDeconstructs } = ctx.introduceDeconstrDataLettedFields( stmt, lettedExpr );
                assertions.push( ...implicitAssertions );
                bodyStmts.unshift( ...nestedDeconstructs );
                continue;
            }

            throw new Error("deconstruction of non-struct type" + stmt.type.toString() );
        }
        else if( stmt instanceof TirArrayLikeDeconstr ) {

            if( !stmt.initExpr ) throw new Error("array-like deconstruction with init expr is not supported");
            
            const listType = stmt.type;
            const elemType = getListTypeArg( stmt.type );
            if( !elemType ) throw new Error("array-like deconstruction without element type is not supported");

            const uniqueArrName = getUniqueInternalName("deconstructed_list_0");
            let lettedArr = ctx.introduceLettedConstant(
                uniqueArrName,
                expressifyVars( ctx, stmt.initExpr ),
                stmt.range
            );

            const modTails = 3;
            const nextDeclarations: TirVarDecl[] = [];

            for( let i = 0; i < stmt.elements.length; i++ )
            {
                const elem = stmt.elements[i];
                const uniqueVarName = getUniqueInternalName("elem_" + i.toString());

                const nTails = i % modTails; // every 3 we hoist the intermediate list

                let lettedElem: TirLettedExpr;
                if( nTails === 0 && i > 0 ) {
                    // hoist the list
                    lettedArr = ctx.introduceLettedConstant(
                        uniqueArrName,
                        new TirElemAccessExpr(
                            lettedArr,
                            new TirLitIntExpr( BigInt( modTails ), elem.range ),
                            listType,
                            elem.range
                        ),
                        stmt.range
                    );
                    lettedElem = ctx.introduceLettedConstant(
                        uniqueVarName,
                        new TirElemAccessExpr(
                            lettedArr,
                            new TirLitIntExpr( BigInt(0), elem.range ),
                            elemType,
                            elem.range
                        ),
                        elem.range
                    );
                }
                else {
                    lettedElem = ctx.introduceLettedConstant(
                        uniqueVarName,
                        new TirElemAccessExpr(
                            lettedArr,
                            new TirLitIntExpr( BigInt( nTails ), elem.range ),
                            elemType,
                            elem.range
                        ),
                        elem.range
                    );
                }

                if( elem instanceof TirSimpleVarDecl )
                {
                    ctx.setNewVariableName( elem.name, uniqueVarName );
                    debugBindLetted( lettedElem, debugDeclBinding( elem ) );
                }
                else {
                    elem.initExpr = lettedElem;
                    nextDeclarations.push( elem );
                }
            }

            if( stmt.rest ) {
                const uniqueRestName = getUniqueInternalName( stmt.rest );
                const restLetted = ctx.introduceLettedConstant(
                    uniqueRestName,
                    new TirCallExpr(
                        TirNativeFunc.dropList( elemType ),
                        [
                            new TirLitIntExpr( BigInt( stmt.elements.length % modTails ), stmt.range ),
                            lettedArr
                        ],
                        listType,
                        stmt.range
                    ),
                    stmt.range
                );
                ctx.setNewVariableName( stmt.rest, uniqueRestName );
            }

            bodyStmts.push( ...nextDeclarations );
            continue;
        }
        else if( stmt instanceof TirAssignmentStmt ) {
            const assignedExpr = expressifyVars( ctx, stmt.assignedExpr );
            const originalName = stmt.varIdentifier.resolvedValue.variableInfos.name;
            const varType = stmt.varIdentifier.resolvedValue.variableInfos.type;

            if( shouldBindContinuationLet( assignedExpr, originalName, true, bodyStmts, ctx.program ) ) {
                const latestVarNameSSA = ctx.getVariableSSA( originalName );
                if( !latestVarNameSSA ) {
                    throw new Error("re-assigning constant variable '" + originalName + "'");
                }
                const bindName = getUniqueInternalName( originalName );
                const letCtx = ctx.newChild( false );
                letCtx.setFuncParam( bindName, varType );
                letCtx.setNewVariableName( originalName, bindName );
                return wrapContinuationLet(
                    bindName,
                    varType,
                    assignedExpr,
                    stmt.range,
                    letCtx,
                    bodyStmts,
                    loopReplacements,
                    assertions
                );
            }

            void expressifyVarAssignmentStmt( ctx, stmt, assignedExpr );

            continue;
        }
        else if( stmt instanceof TirBlockStmt ) {
            // inline the block
            bodyStmts = stmt.stmts.concat( bodyStmts );
            continue;
        }
        else if( stmt instanceof TirFailStmt ) {
            if( stmt.failMsgExpr ) {
                const modifiedExpr = expressifyVars( ctx, stmt.failMsgExpr );
                stmt.failMsgExpr = modifiedExpr;

                
                return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                    assertions,
                    new TirFailExpr(
                        modifiedExpr,
                        ctx.returnType,
                        stmt.range
                    )
                );
            }
            else {
                
                return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                    assertions,
                    new TirFailExpr( undefined, ctx.returnType, stmt.range )
                );
            }
        }
        else if( stmt instanceof TirTraceStmt ) {
            const modifiedExpr = expressifyVars( ctx, stmt.expr );
            stmt.expr = modifiedExpr;

            const continuation = expressifyFuncBody( ctx, bodyStmts, loopReplacements );

            return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                assertions,
                new TirTraceExpr( modifiedExpr, continuation, stmt.range )
            );
        }
        else if( stmt instanceof TirVoidStmt ) {
            const modifiedExpr = expressifyVars( ctx, stmt.expr );
            stmt.expr = modifiedExpr;

            if( modifiedExpr instanceof TirFailExpr ) {
                return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                    assertions,
                    modifiedExpr
                );
            }

            const continuation = expressifyFuncBody( ctx, bodyStmts, loopReplacements );
            const effects = extractVoidEffects( modifiedExpr, ctx.program, true );
            if( effects.length === 0 ) {
                return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                    assertions,
                    continuation
                );
            }

            let res: TirExpr = continuation;
            for( let i = effects.length - 1; i >= 0; i-- ) {
                const eff = effects[ i ];
                if(
                    res instanceof TirLitVoidExpr
                    && getUnaliased( eff.type ) instanceof TirVoidT
                ) {
                    res = eff;
                }
                else {
                    res = new TirVoidSeqExpr( eff, res, stmt.range );
                }
            }
            return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                assertions,
                res
            );
        }
        else if( stmt instanceof TirAssertStmt ) {
            const condition = expressifyVars( ctx, stmt.condition );
            stmt.condition = condition;

            if( stmt.elseExpr ) {
                const elseExpr = expressifyVars( ctx, stmt.elseExpr );
                stmt.elseExpr = elseExpr;
            }

            assertions.push( stmt );
            continue;
        }
        else if( stmt instanceof TirIfStmt ) {
            if( stmt.thenBranch.definitelyTerminates() ) {
                const elseBranchStmts: TirStmt[] = [];
                if( stmt.elseBranch ) {
                    if( stmt.elseBranch instanceof TirBlockStmt ) {
                        elseBranchStmts.push( ...stmt.elseBranch.stmts );
                    }
                    else {
                        elseBranchStmts.push( stmt.elseBranch );
                    }
                }

                // move the rest of the body into the else branch
                elseBranchStmts.push(
                    ...bodyStmts
                );

                stmt.elseBranch = new TirBlockStmt(
                    elseBranchStmts,
                    stmt.elseBranch?.range ?? stmt.thenBranch.range
                );

                
                return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                    assertions,
                    expressifyTerminatingIfStmt( ctx, stmt, loopReplacements )
                );
            }
            else if( stmt.elseBranch && stmt.elseBranch.definitelyTerminates() ) {
                const thenBranchStmts: TirStmt[] = [];
                if( stmt.thenBranch instanceof TirBlockStmt ) {
                    thenBranchStmts.push( ...stmt.thenBranch.stmts );
                }
                else {
                    thenBranchStmts.push( stmt.thenBranch );
                }

                // move the rest of the body into the then branch
                thenBranchStmts.push(
                    ...bodyStmts
                );
                stmt.thenBranch = new TirBlockStmt(
                    thenBranchStmts,
                    stmt.thenBranch.range
                );

                
                return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                    assertions,
                    expressifyTerminatingIfStmt( ctx, stmt, loopReplacements )
                );
            }

            // determine affected variables, early returns AND loop escapes
            // (`break`/`continue` inside this statement escaping an
            // ENCLOSING loop — inner loops' own break/continue excluded)
            const reassignsAndReturns = determineReassignedVariablesAndFlowInfos( stmt );

            // build a SoP type to return
            const { sop, initState } = getBranchStmtReturnType(
                reassignsAndReturns,
                ctx,
                stmt.range,
                loopReplacements?.loopResultType
            );

            const condition = expressifyVars( ctx, stmt.condition );

            const stmtExpr = new TirTernaryExpr(
                condition,
                expressifyIfBranch(
                    ctx.newChild(),
                    stmt.thenBranch,
                    reassignsAndReturns.reassigned,
                    sop,
                    loopReplacements
                ),
                stmt.elseBranch ? expressifyIfBranch(
                    ctx.newChild(),
                    stmt.elseBranch,
                    reassignsAndReturns.reassigned,
                    sop,
                    loopReplacements
                ) : initState, // no else branch means the variables stay unchanged
                sop,
                stmt.range
            );

            // expressify as ternary that returns the SoP type
            
            return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                assertions,
                wrapNonTerminatingFinalStmtAsCaseExpr(
                    stmtExpr,
                    sop,
                    ctx,
                    stmt.range,
                    reassignsAndReturns,
                    bodyStmts,
                    loopReplacements
                )
            );
        }
        else if( stmt instanceof TirMatchStmt ) {

            /**
             * index of the **only** case that does not terminate
             * 
             * if it is undefined, then all cases terminate
             * if it is negative, then more than one case does not terminate
             * if it is positive, then only one case does not terminate and this is the index
            **/
            let doesNotTerminateIdx: number | undefined = undefined;
            // the `else` arm counts: when it is the one that goes on (or one
            // of several), the rest of the body belongs to it too. Counting
            // the named cases alone gave the continuation to a single named
            // arm and left the `else` arm returning nothing.
            const arms = stmt.arms();
            for( let i = 0; i < arms.length; i++ )
            {
                const _case = arms[i];
                if( _case.body.definitelyTerminates() ) continue;

                if( typeof doesNotTerminateIdx !== "number" )
                    doesNotTerminateIdx = i;
                else {
                    doesNotTerminateIdx = -1; // more than one case does not terminate
                    break;
                }
            }

            const onlyOneCaseDoesNotTerminate = typeof doesNotTerminateIdx === "number" && doesNotTerminateIdx >= 0;
            if( onlyOneCaseDoesNotTerminate )
            {
                const theDude = arms[doesNotTerminateIdx!];
                
                theDude.body = theDude.body instanceof TirBlockStmt ? theDude.body : new TirBlockStmt(
                    [ theDude.body ],
                    theDude.body.range
                );
                (theDude.body as TirBlockStmt).stmts.push(
                    ...bodyStmts
                );
            }
            
            const isDirectReturn =
                typeof doesNotTerminateIdx !== "number" // all cases terminate
                || onlyOneCaseDoesNotTerminate;

            const reassignsAndReturns = determineReassignedVariablesAndFlowInfos( stmt );

            if( isDirectReturn )
            {
                // build a SoP type to return
                // const { sop, initState } = getBranchStmtReturnType( reassignsAndReturns, ctx, stmt.range );

                const finalExpression = new TirCaseExpr(
                    expressifyVars( ctx, stmt.matchExpr ),
                    stmt.cases.map( _case => {
                        if( _case.pattern instanceof TirArrayLikeDeconstr )
                        throw new Error("array-like deconstruction in match statement is not supported");

                        _case.pattern = toNamedDeconstructVarDecl( _case.pattern );

                        const caseCtx = ctx.newChild();

                        flattenSopNamedDeconstructInplace_addTopDestructToCtx_getNestedDeconstruct(
                            _case.pattern,
                            caseCtx,
                            // user case-arm pattern: bindings are referenced by
                            // their own names; field-name keying shadows outer
                            // variables (see BUG 22 note above)
                            false,
                        );

                        const caseBody = expressifyFuncBody(
                            caseCtx,
                            _case.body instanceof TirBlockStmt
                                ? _case.body.stmts
                                : [ _case.body ],
                            loopReplacements,
                            [], // no assertions (checked before evaluating case expression))
                        );

                        return new TirCaseMatcher(
                            _case.pattern,
                            caseBody,
                            _case.range
                        );
                    }),
                    stmt.wildcardCase ? new TirWildcardCaseMatcher(
                        expressifyFuncBody(
                            ctx.newChild(),
                            stmt.wildcardCase.body instanceof TirBlockStmt
                                ? stmt.wildcardCase.body.stmts
                                : [ stmt.wildcardCase.body ],
                            loopReplacements,
                            [], // no assertions (checked before evaluating case expression))
                        ),
                        stmt.wildcardCase.range
                    ) : undefined,
                    ctx.returnType,
                    stmt.range
                );

                // expressify as ternary that returns the SoP type
                
                return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                    assertions,
                    // isDirectReturn === true, so we don't need to wrap
                    finalExpression
                    /*
                    true ? finalExpression : wrapNonTerminatingFinalStmtAsCaseExpr(
                        finalExpression,
                        sop,
                        ctx,
                        stmt.range,
                        reassignsAndReturns,
                        bodyStmts,
                        loopReplacements
                    )
                    //*/
                );
            }

            // more than one case does not terminate:
            // each non-terminating case must merge its reassigned variables
            // (and optional early return) into a common SoP state, then the
            // rest of the body continues from that merged state.
            // (mirrors the non-terminating `if` statement handling above)

            // build a SoP type to return from each branch
            const { sop } = getBranchStmtReturnType(
                reassignsAndReturns,
                ctx,
                stmt.range,
                loopReplacements?.loopResultType
            );
            const reassignedNames = reassignsAndReturns.reassigned;

            const finalExpression = new TirCaseExpr(
                expressifyVars( ctx, stmt.matchExpr ),
                stmt.cases.map( _case => {
                    if( _case.pattern instanceof TirArrayLikeDeconstr )
                    throw new Error("array-like deconstruction in match statement is not supported");

                    _case.pattern = toNamedDeconstructVarDecl( _case.pattern );

                    const caseCtx = ctx.newChild();

                    const nestedDeconstructs = flattenSopNamedDeconstructInplace_addTopDestructToCtx_getNestedDeconstruct(
                        _case.pattern,
                        caseCtx,
                        // user case-arm pattern: bindings are referenced by
                        // their own names; field-name keying shadows outer
                        // variables (see BUG 22 note above)
                        false,
                    );

                    const branchStmts = _case.body instanceof TirBlockStmt
                        ? _case.body.stmts
                        : [ _case.body ];

                    const branchBlock = new TirBlockStmt(
                        (nestedDeconstructs as TirStmt[]).concat( branchStmts ),
                        _case.body.range
                    );

                    // expressify the branch so it returns the merged SoP state
                    const caseBody = expressifyIfBranch(
                        caseCtx,
                        branchBlock,
                        reassignedNames,
                        sop,
                        loopReplacements
                    );

                    return new TirCaseMatcher(
                        _case.pattern,
                        caseBody,
                        _case.range
                    );
                }),
                stmt.wildcardCase ? new TirWildcardCaseMatcher(
                    expressifyIfBranch(
                        ctx.newChild(),
                        stmt.wildcardCase.body,
                        reassignedNames,
                        sop,
                        loopReplacements
                    ),
                    stmt.wildcardCase.range
                ) : undefined,
                sop,
                stmt.range
            );

            return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                assertions,
                wrapNonTerminatingFinalStmtAsCaseExpr(
                    finalExpression,
                    sop,
                    ctx,
                    stmt.range,
                    reassignsAndReturns,
                    bodyStmts,
                    loopReplacements
                )
            );
        }
        // else if( stmt instanceof TirForOfStmt ) {
        // 
        //     const definitelyTerminates = stmt.definitelyTerminates();
        // 
        //     // determine affected variables
        //     // determine if we may have an early return
        //     // determine if we can break or continue
        //     const reassignedAndFlow = determineReassignedVariablesAndFlowInfos( stmt );
        //     const {
        //         reassigned,
        //         returns,
        //         canBreak,
        //         canContinue
        //     } = reassignedAndFlow;
        //     const { sop, initState } = getBranchStmtReturnType( reassignedAndFlow, ctx, stmt.range );
        // 
        //     if(
        //         !returns
        //         && !canBreak
        //         // && !canContinue
        //     ) {
        //         // **only for...of** can be optimized as a simple `.reduce`
        //         // producing the new state in this case
        //         // (`.reduce` has no way to break or early return (efficiently))
        //         // continue is ok, because we only need to pass the state up to that point
        //     }
        // 
        // }
        else if(
            stmt instanceof TirForStmt
            || stmt instanceof TirWhileStmt
            || stmt instanceof TirForOfStmt
        )
        {
            const definitelyTerminates = stmt.definitelyTerminates();
            const reassignedAndFlow = determineReassignedVariablesAndFlowInfos( stmt );
            const returnTypeAndInvalidInit = getBranchStmtReturnType( reassignedAndFlow, ctx, stmt.range );
            const forStmt = loopToForStmt( stmt );
            debugLinkCopy( forStmt, stmt );
            const { bodyStateType, initState } = getBodyStateType(
                returnTypeAndInvalidInit,
                forStmt
            );

            // Optimization: when the loop reassigns exactly one variable
            // and has no user-written `return` inside, skip the SoP wrap
            // around the loop's result. The recursive loop function then
            // returns the bare variable's type, saving one `Reassigns{…}`
            // constructor build per iteration and one IRCase at the exit.
            // Requires the loop to be non-terminating (terminating loops
            // are tail-positioned and their value must match the outer
            // function's expected return type — we don't try to reconcile
            // that here).
            // ...and only when the statements after the loop CERTAINLY
            // compute the reassigned variable. If they do not, the bare
            // result is bound as a letted constant that may never be
            // referenced, and letteds only materialize at their
            // references — the binding, and with it the WHOLE LOOP
            // (including any `assert` in its body), was dropped from the
            // compiled script. That silently deleted an ownership-check
            // loop: masterpiece BUG 26 (result never read); a result read
            // only in one branch, only by an unused `const`, or
            // overwritten first did the same (see `loopResultIsForced`).
            // A loop that cannot fail may be dropped, so it needs neither.
            // Otherwise we keep the SoP path, where the loop call is the
            // scrutinee of an `IRCase` and therefore always evaluated.
            const bareVarName: string | undefined = reassignedAndFlow.reassigned[0];
            const bareVarIsReadAfterLoop = (
                typeof bareVarName === "string"
                && (
                    loopResultIsForced( bodyStmts, bareVarName, ctx.program )
                    || loopCannotFail( stmt, ctx.program )
                )
            );
            const canBareLower = (
                reassignedAndFlow.reassigned.length === 1
                && !reassignedAndFlow.returns
                && !definitelyTerminates
                && bareVarIsReadAfterLoop
            );

            const loopExprCtx = ctx.newChild();
            const bareReturnType = canBareLower
                ? bodyStateType.constructors[0].fields[0].type
                : undefined;
            const loopExpr = expressifyForStmt(
                loopExprCtx,
                forStmt,
                returnTypeAndInvalidInit.sop,
                bodyStateType,
                initState,
                bareReturnType,
            );

            if( canBareLower )
            {
                // Bind the loop's bare result as the variable's new SSA
                // name, then evaluate the rest of the body. No outer
                // case-match needed. Use a fresh internal name so the
                // existing `letted[varName] = initialValue` binding (from
                // the original `let varName = ...` statement) isn't
                // shadowed by a no-op `introduceLettedConstant` call.
                // Sound only because `canBareLower` requires the variable
                // to be certainly computed after the loop (see above).
                const [ varName ] = reassignedAndFlow.reassigned;
                const loopResultName = getUniqueInternalName( varName );
                const lettedExpr = ctx.introduceLettedConstant(
                    loopResultName,
                    loopExpr,
                    stmt.range
                );
                ctx.setNewVariableName( varName, lettedExpr.varName );
                debugBindLetted( lettedExpr, debugAssignBinding( stmt, varName ) );

                return TirAssertAndContinueExpr.fromStmtsAndContinuation(
                    assertions,
                    expressifyFuncBody( ctx, bodyStmts, loopReplacements )
                );
            }

            const result = TirAssertAndContinueExpr.fromStmtsAndContinuation(
                assertions,
                definitelyTerminates ? loopExpr : wrapNonTerminatingFinalStmtAsCaseExpr(
                    loopExpr,
                    returnTypeAndInvalidInit.sop,
                    ctx,
                    stmt.range,
                    reassignedAndFlow,
                    bodyStmts,
                    loopReplacements
                )
            );

            return result;
        }
        else {
            // const tsEnsureExhautstiveCheck: never = stmt;
            // console.error( stmt );
            // throw new Error("unreachable::expressify::stmt");
        }
        const tsEnsureExhautstiveCheck: never = stmt;
        console.error( stmt );
        throw new Error("unreachable::expressify::stmt");
    }

    return TirAssertAndContinueExpr.fromStmtsAndContinuation(
        assertions,
        new TirLitVoidExpr( SourceRange.mock )
    );
}

function getConstrDestructPattern(
    type: TirSoPStructType,
    range: SourceRange,
    initExpr: TirExpr | undefined,
    constrIndex: number
): TirNamedDeconstructVarDecl
{
    const constr = type.constructors[constrIndex];
    if( !constr ) throw new Error("no constructor in single constr struct type");

    const deconstructedFields: Map<string, TirSimpleVarDecl> = new Map();
    for( const field of constr.fields ) {
        const uniqueName = getUniqueInternalName( field.name );
        deconstructedFields.set(
            field.name,
            new TirSimpleVarDecl(
                uniqueName,
                field.type,
                // a field of a pattern is bound by the pattern: it has no
                // initializer of its own
                undefined,
                false, // not a constant (reassigned if deconstruction statement already exists later)
                range
            )
        );
    }

    // `initExpr` is what the PATTERN takes apart (PEBBLE_BUGS 84). It was
    // given to every field instead, and the declaration left without one: the
    // nested destructure of a single-constructor runtime struct held in a
    // field of another — the only caller that passes an initializer — failed
    // with "simple var decl without init expr" for any read of the outer one.
    return new TirNamedDeconstructVarDecl(
        constr.name,
        deconstructedFields,
        undefined,
        type,
        initExpr,
        false, // not a constant
        range
    );
}


function getNestedDestructsInSingleSopDestructPattern(
    pattern: TirNamedDeconstructVarDecl
): TirNamedDeconstructVarDecl[]
{
    const result : TirNamedDeconstructVarDecl[] = [];
    for( const [ fName, varDecl ] of pattern.fields )
    {
        if(!( varDecl instanceof TirSimpleVarDecl ))
        throw new Error("expected simple var decl in single destruct pattern");

        // only SINGLE-constructor SoP structs can be flattened eagerly.
        // NB: `TirSopOptT` EXTENDS `TirSoPStructType` — a bare instanceof
        // check dragged two-constructor OPTIONAL fields in here and
        // destructured them as constructor 0 (BUG 44). `isSingleConstrStruct`
        // checks the constructor count.
        if(
            !( varDecl.type instanceof TirSoPStructType )
            || !isSingleConstrStruct( varDecl.type )
        ) continue;

        result.push(
            getConstrDestructPattern(
                varDecl.type,
                varDecl.range,
                // init expr
                new TirVariableAccessExpr(
                    {
                        variableInfos: {
                            name: varDecl.name,
                            type: varDecl.type,
                            isConstant: true,
                        },
                        isDefinedOutsideFuncScope: false,
                    },
                    varDecl.range
                ),
                0
            )
        );
    }
    return result;
}

function wrapNonTerminatingFinalStmtAsCaseExpr(
    finalStmtExpr: TirExpr,
    sop: TirSoPStructType,
    ctx: ExpressifyCtx,
    stmtRange: SourceRange,
    reassignsAndReturns: ReassignedVariablesAndReturn,
    nextBodyStmts: TirStmt[],
    loopReplacements: LoopReplacements | undefined
): TirCaseExpr
{
    nextBodyStmts = nextBodyStmts.slice();
    const continuations: TirCaseMatcher[] = [];

    // the continuation after a NON-terminating branch statement runs on
    // EVERY path (all arms call it) — it stays as (un)conditional as the
    // region it belongs to
    const contBranchCtx = ctx.newChild( false );
    const contConstr = sop.constructors[0];
    const contFields = contConstr.fields;

    const contPattern = new TirNamedDeconstructVarDecl(
        sop.constructors[0].name,
        new Map(
            contFields.map(( f, i ) => {
                const decl = new TirSimpleVarDecl(
                    getUniqueInternalName( f.name ),
                    f.type,
                    undefined, // no init expr (pattern is used as case matcher)
                    false, // not a constant
                    stmtRange
                );
                // debug information: the value the variable holds after the statement
                debugLinkDecl( decl, debugAssignBinding( undefined, f.name, stmtRange ) );
                return [ f.name, decl ];
            })
        ),
        undefined, // no rest
        sop,
        undefined, // no init expr
        false, // not a constant
        stmtRange
    );

    const nestedDeconstructs = flattenSopNamedDeconstructInplace_addTopDestructToCtx_getNestedDeconstruct(
        contPattern,
        contBranchCtx
    );
    const mainContinuaiton = expressifyFuncBody(
        contBranchCtx,
        (nestedDeconstructs as TirStmt[])
        .concat( nextBodyStmts ),
        loopReplacements,
        [] // assertions are added before if statement exectution
    ); 

    continuations.push(
        new TirCaseMatcher(
            contPattern,
            mainContinuaiton,
            stmtRange
        )
    );


    // Escape arms: each carried value bubbles ONE level at a time — the
    // arm re-wraps it into the ENCLOSING layer's same-named constructor
    // when the enclosing expected type is itself a state sop; at the
    // outermost level (function body / loop body) the value is returned
    // bare, where its type already matches what the context expects
    // (the function's return type / the loop function's result type).
    const mkEscapeArm = ( ctorName: string, enclosingWrapTarget: TirType | undefined ): void => {
        const constr = sop.constructors.find( c => c.name === ctorName );
        if( !constr ) return;
        const field = constr.fields[0];
        const uniqueFieldName = getUniqueInternalName( field.name );
        const pattern = new TirNamedDeconstructVarDecl(
            constr.name,
            new Map([
                [
                    field.name,
                    new TirSimpleVarDecl(
                        uniqueFieldName,
                        field.type,
                        undefined, // no init expr (pattern is used as case matcher)
                        false, // not a constant
                        stmtRange
                    )
                ]
            ]),
            undefined, // no rest
            sop,
            undefined, // no init expr
            false, // not a constant
            stmtRange
        );
        let armBody: TirExpr = new TirVariableAccessExpr(
            {
                variableInfos: {
                    name: uniqueFieldName,
                    type: field.type,
                    isConstant: true,
                },
                isDefinedOutsideFuncScope: false,
            },
            stmtRange
        );
        armBody = wrapInStateCtor( enclosingWrapTarget, ctorName, armBody, stmtRange ) ?? armBody;
        continuations.push( new TirCaseMatcher( pattern, armBody, stmtRange ) );
    };

    if( reassignsAndReturns.returns ) {
        // an early return bubbles into the enclosing branch layer, or —
        // at loop-body level — into the LOOP's own state sop
        mkEscapeArm(
            EARLY_RETURN_CONSTR_NAME,
            isBranchStateSop( ctx.returnType )
                ? ctx.returnType
                : loopReplacements?.loopStateSop
        );
    }
    // a break/continue result bubbles only through branch layers; at
    // loop-body level it IS the loop function's result (bare)
    mkEscapeArm(
        LOOP_ESCAPE_CONSTR_NAME,
        isBranchStateSop( ctx.returnType ) ? ctx.returnType : undefined
    );

    // expressify as ternary that returns the SoP type
    return new TirCaseExpr(
        finalStmtExpr,
        continuations,
        undefined, // no wildcard case
        ctx.returnType,
        stmtRange
    );
}

/**
 * Thresholds for materializing a straight-line SSA `const`/`let`/reassignment
 * as an explicit continuation-let `((x) => <rest>)(rhs)` instead of a
 * substituted `TirLettedExpr`:
 * - Below `LET_EXPAND_THRESHOLD`, keep `TirLettedExpr` (preserves branch
 *   sinking, CSE, comptime int folding, and loop-invariant hoisting).
 * - Above `LET_EXPAND_THRESHOLD`, bind as continuation-let whenever `rhs` is
 *   total or `varName` is unconditionally read before any branch.
 * - Above `LET_OOM_THRESHOLD`, bind unconditionally to prevent exponential
 *   O(k^N) DAG-to-tree blowup during `toIR()`.
 */
const LET_EXPAND_THRESHOLD = 48;
const LET_OOM_THRESHOLD = 256;

function shouldBindContinuationLet(
    rhs: TirExpr,
    origVarName: string,
    isAssignment: boolean,
    bodyStmts: readonly TirStmt[],
    program: TypedProgram
): boolean
{
    if( bodyStmts.length === 0 ) return false;
    const weight = tirExpandedWeight( rhs );
    if( weight <= LET_EXPAND_THRESHOLD ) return false;
    if( weight >= LET_OOM_THRESHOLD ) return true;
    if( exprCannotFail( rhs, program ) ) return true;
    return readBeforeBranch( bodyStmts, origVarName, isAssignment );
}

function readBeforeBranch(
    stmts: readonly TirStmt[],
    varName: string,
    isAssignment: boolean
): boolean
{
    const tracked = new Set<string>([ varName ]);
    let reachesAssigned = isAssignment;
    const queue = stmts.slice();
    let stmt: TirStmt | undefined;
    while( ( stmt = queue.shift() ) !== undefined )
    {
        if( tracked.size === 0 ) return false;
        if( stmt instanceof TirBlockStmt )
        {
            queue.unshift( ...stmt.stmts );
            continue;
        }
        if( stmt instanceof TirTraceStmt ) continue;
        if( stmt instanceof TirVoidStmt )
        {
            if( exprReadsAnyUncond( stmt.expr, tracked ) ) return true;
            continue;
        }
        if( stmt instanceof TirReturnStmt ) return stmt.value !== undefined && exprReadsAnyUncond( stmt.value, tracked );
        if( stmt instanceof TirIfStmt ) return exprReadsAnyUncond( stmt.condition, tracked );
        if( stmt instanceof TirMatchStmt ) return exprReadsAnyUncond( stmt.matchExpr, tracked );
        if( stmt instanceof TirAssertStmt )
        {
            if( exprReadsAnyUncond( stmt.condition, tracked ) ) return true;
            continue;
        }
        if( stmt instanceof TirSimpleVarDecl )
        {
            if( stmt.initExpr !== undefined && exprReadsAnyUncond( stmt.initExpr, tracked ) )
            {
                tracked.add( stmt.name );
            }
            else
            {
                tracked.delete( stmt.name );
            }
            continue;
        }
        if( stmt instanceof TirAssignmentStmt )
        {
            const name = stmt.varIdentifier.varName;
            if( exprReadsAnyUncond( stmt.assignedExpr, tracked ) )
            {
                tracked.add( name );
                reachesAssigned = true;
            }
            else
            {
                tracked.delete( name );
            }
            continue;
        }
        if( stmt instanceof TirContinueStmt || stmt instanceof TirBreakStmt )
        {
            return reachesAssigned;
        }
        return false;
    }
    return false;
}

function exprReadsAnyUncond( expr: TirExpr, names: ReadonlySet<string> ): boolean
{
    if( expr instanceof TirVariableAccessExpr ) return names.has( expr.varName );
    if(
        expr instanceof TirParentesizedExpr
        || expr instanceof TirTypeConversionExpr
        || expr instanceof TirToDataExpr
    ) return exprReadsAnyUncond( expr.expr, names );
    if( expr instanceof TirFromDataExpr ) return exprReadsAnyUncond( expr.dataExpr, names );
    if( expr instanceof TirIsExpr ) return exprReadsAnyUncond( expr.instanceExpr, names );
    if( expr instanceof TirPropAccessExpr ) return exprReadsAnyUncond( expr.object, names );
    if( expr instanceof TirElemAccessExpr ) return exprReadsAnyUncond( expr.arrLikeExpr, names ) || exprReadsAnyUncond( expr.indexExpr, names );
    if( expr instanceof TirLogicalAndExpr || expr instanceof TirLogicalOrExpr ) return exprReadsAnyUncond( expr.left, names );
    if( isTirBinaryExpr( expr ) ) return exprReadsAnyUncond( expr.left, names ) || exprReadsAnyUncond( expr.right, names );
    if( isTirUnaryPrefixExpr( expr ) ) return exprReadsAnyUncond( expr.operand, names );
    if( expr instanceof TirTernaryExpr )
    {
        return exprReadsAnyUncond( expr.condition, names )
            || ( exprReadsAnyUncond( expr.ifTrue, names ) && exprReadsAnyUncond( expr.ifFalse, names ) );
    }
    if( expr instanceof TirCallExpr )
    {
        return exprReadsAnyUncond( expr.func, names )
            || expr.args.some( a => exprReadsAnyUncond( a, names ) );
    }
    if( expr instanceof TirLitObjExpr || expr instanceof TirLitNamedObjExpr )
    {
        return expr.values.some( v => exprReadsAnyUncond( v, names ) );
    }
    if( expr instanceof TirLitArrExpr )
    {
        return expr.elems.some( e => exprReadsAnyUncond( e, names ) );
    }
    return false;
}

function wrapContinuationLet(
    bindName: string,
    bindType: TirType,
    rhs: TirExpr,
    range: SourceRange,
    letCtx: ExpressifyCtx,
    bodyStmts: TirStmt[],
    loopReplacements: LoopReplacements | undefined,
    assertions: TirAssertStmt[]
): TirExpr
{
    const param = new TirSimpleVarDecl(
        bindName,
        bindType,
        undefined,
        true,
        range
    );
    const bodyExpr = expressifyFuncBody(
        letCtx,
        bodyStmts,
        loopReplacements
    );
    const fn = new TirFuncExpr(
        "",
        [ param ],
        letCtx.returnType,
        new TirBlockStmt(
            [ new TirReturnStmt( bodyExpr, range ) ],
            range
        ),
        range
    );
    return TirAssertAndContinueExpr.fromStmtsAndContinuation(
        assertions,
        new TirCallExpr(
            fn,
            [ rhs ],
            letCtx.returnType,
            range
        )
    );
}