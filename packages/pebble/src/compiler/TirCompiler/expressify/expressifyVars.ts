import { isUnaryPrefixExpr } from "../../../ast/nodes/expr/unary/UnaryPrefixExpr";
import { SourceRange } from "../../../ast/Source/SourceRange";
import { isTirBinaryExpr, TirExponentiationExpr } from "../../tir/expressions/binary/TirBinaryExpr";
import { TirLitArrExpr } from "../../tir/expressions/litteral/TirLitArrExpr";
import { TirLitFailExpr } from "../../tir/expressions/litteral/TirLitFailExpr";
import { TirLitFalseExpr } from "../../tir/expressions/litteral/TirLitFalseExpr";
import { TirLitHexBytesExpr } from "../../tir/expressions/litteral/TirLitHexBytesExpr";
import { TirLitIntExpr } from "../../tir/expressions/litteral/TirLitIntExpr";
import { TirLitEnumMemberExpr } from "../../tir/expressions/litteral/TirLitEnumMemberExpr";
import { TirLitNamedObjExpr } from "../../tir/expressions/litteral/TirLitNamedObjExpr";
import { TirLitObjExpr } from "../../tir/expressions/litteral/TirLitObjExpr";
import { TirLitStrExpr } from "../../tir/expressions/litteral/TirLitStrExpr";
import { isTirLitteralExpr } from "../../tir/expressions/litteral/TirLitteralExpr";
import { TirLitThisExpr } from "../../tir/expressions/litteral/TirLitThisExpr";
import { TirLitTrueExpr } from "../../tir/expressions/litteral/TirLitTrueExpr";
import { TirLitUndefExpr } from "../../tir/expressions/litteral/TirLitUndefExpr";
import { TirLitVoidExpr } from "../../tir/expressions/litteral/TirLitVoidExpr";
import { TirAssertAndContinueExpr } from "../../tir/expressions/TirAssertAndContinueExpr";
import { TirCallExpr } from "../../tir/expressions/TirCallExpr";
import { TirCaseExpr, TirCaseMatcher, TirWildcardCaseMatcher } from "../../tir/expressions/TirCaseExpr";
import { tirFindSopOptional } from "../../tir/expressions/findSopOptional";
import { tirReverseList } from "../../tir/expressions/reverseList";
import { TirIsExpr } from "../../tir/expressions/TirIsExpr";
import { TirElemAccessExpr } from "../../tir/expressions/TirElemAccessExpr";
import { TirExpr } from "../../tir/expressions/TirExpr";
import { TirType } from "../../tir/types/TirType";
import { TirFailExpr } from "../../tir/expressions/TirFailExpr";
import { TirFromDataExpr } from "../../tir/expressions/TirFromDataExpr";
import { TirFuncExpr } from "../../tir/expressions/TirFuncExpr";
import { TirHoistedExpr } from "../../tir/expressions/TirHoistedExpr";
import { TirInlineClosedIR } from "../../tir/expressions/TirInlineClosedIR";
import { TirLettedExpr } from "../../tir/expressions/TirLettedExpr";
import { TirNativeFunc } from "../../tir/expressions/TirNativeFunc";
import { TirParentesizedExpr } from "../../tir/expressions/TirParentesizedExpr";
import { TirPropAccessExpr } from "../../tir/expressions/TirPropAccessExpr";
import { TirTernaryExpr } from "../../tir/expressions/TirTernaryExpr";
import { TirToDataExpr } from "../../tir/expressions/TirToDataExpr";
import { TirTraceIfFalseExpr } from "../../tir/expressions/TirTraceIfFalseExpr";
import { TirTraceExpr } from "../../tir/expressions/TirTraceExpr";
import { TirVoidSeqExpr } from "../../tir/expressions/TirVoidSeqExpr";
import { TirShowExpr } from "../../tir/expressions/TirShowExpr";
import { TirTypeConversionExpr } from "../../tir/expressions/TirTypeConversionExpr";
import { TirVariableAccessExpr } from "../../tir/expressions/TirVariableAccessExpr";
import { TirUnaryExclamation } from "../../tir/expressions/unary/TirUnaryExclamation";
import { TirUnaryMinus } from "../../tir/expressions/unary/TirUnaryMinus";
import { TirUnaryPlus } from "../../tir/expressions/unary/TirUnaryPlus";
import { isTirUnaryPrefixExpr } from "../../tir/expressions/unary/TirUnaryPrefixExpr";
import { TirUnaryTilde } from "../../tir/expressions/unary/TirUnaryTilde";
import { bool_t, bytes_t, string_t, data_t, int_t, valueMapAmountOfName, valueAmountOfName } from "../../tir/program/stdScope/stdScope";
import { IRNativeTag } from "../../../IR/IRNodes/IRNative/IRNativeTag";
import { currentCompilationCtx } from "../../../IR/CompilationCtx";
import { TirBlockStmt } from "../../tir/statements/TirBlockStmt";
import { TirReturnStmt } from "../../tir/statements/TirReturnStmt";
import { TirStmt } from "../../tir/statements/TirStmt";
import { TirArrayLikeDeconstr } from "../../tir/statements/TirVarDecl/TirArrayLikeDeconstr";
import { TirNamedDeconstructVarDecl } from "../../tir/statements/TirVarDecl/TirNamedDeconstructVarDecl";
import { TirSimpleVarDecl } from "../../tir/statements/TirVarDecl/TirSimpleVarDecl";
import { TirAliasType } from "../../tir/types/TirAliasType";
import { TirBytesT } from "../../tir/types/TirNativeType/native/bytes";
import { TirStringT } from "../../tir/types/TirNativeType/native/string";
import { TirFuncT, TirListT, TirPairDataT } from "../../tir/types/TirNativeType";
import { TirLinearMapT } from "../../tir/types/TirNativeType/native/linearMap";
import { TirLinearMapEntryT } from "../../tir/types/TirNativeType/native/linearMapEntry";
import { TirDataStructType, TirSoPStructType } from "../../tir/types/TirStructType";
import { getListTypeArg } from "../../tir/types/utils/getListTypeArg";
import { getUnaliased } from "../../tir/types/utils/getUnaliased";
import { TirValueT } from "../../tir/types/TirNativeType/native/value";
import { TirUnConstrDataResultT } from "../../tir/types/TirNativeType";
import { expressify, expressifyFuncBody, LoopReplacements } from "./expressify";
import { ExpressifyCtx, isExpressifyFuncParam } from "./ExpressifyCtx";
import { flattenSopNamedDeconstructInplace_addTopDestructToCtx_getNestedDeconstruct } from "./flattenSopNamedDeconstructInplace_addTopDestructToCtx_getNestedDeconstruct";
import { isSingleConstrStruct } from "./isSingleConstrStruct";
import { toNamedDeconstructVarDecl } from "./toNamedDeconstructVarDecl";

/**
 * Side effect: modifies the expression in place if possible.
 * 
 * **ASSUME THE INPUT EXPRESSION IS INVALID AFTER THIS FUNCTION CALL.**
 * 
 * @returns a the modified expression
**/
export function expressifyVars(
    ctx: ExpressifyCtx,
    expr: TirExpr
): TirExpr
{
    if(
        // isTirLitteralExpr( expr )
        expr instanceof TirLitVoidExpr
        || expr instanceof TirLitFailExpr
        || expr instanceof TirLitUndefExpr
        || expr instanceof TirLitTrueExpr
        || expr instanceof TirLitFalseExpr
        || expr instanceof TirLitThisExpr
        || expr instanceof TirLitStrExpr
        || expr instanceof TirLitIntExpr
        || expr instanceof TirLitEnumMemberExpr
        || expr instanceof TirLitHexBytesExpr
        || expr instanceof TirNativeFunc
        // hoisted expressions are necessarily closed, so no external variables
        || expr instanceof TirHoistedExpr
    ) return expr;

    if(
        expr instanceof TirLitObjExpr
        || expr instanceof TirLitNamedObjExpr
    ) {
        for( let i = 0; i < expr.values.length; i++ ) {
            expr.values[i] = expressifyVars( ctx, expr.values[i] );
        }
        return expr;
    }

    if( expr instanceof TirLitArrExpr ) {
        for( let i = 0; i < expr.elems.length; i++ ) {
            expr.elems[i] = expressifyVars( ctx, expr.elems[i] );
        }
        return expr;
    }

    // every property access must be replaced with a variable access (or similar)
    // that is either letted/hoisted/nativeFunc/varAccess expression
    //
    // we don't have property access in TermIR (or UPLC)
    if( expr instanceof TirPropAccessExpr ) {
        const preExpressifyObjType = expr.object.type;
        const objectExpr = expressifyVars( ctx, expr.object );
        expr.object = objectExpr;
        return expressifyPropAccess( ctx, expr, preExpressifyObjType );
    }

    if( expr instanceof TirVariableAccessExpr ) {
        const originalVarName = expr.resolvedValue.variableInfos.name;
        const resolvedVariable = ctx.getVariable( originalVarName );
        
        if( !resolvedVariable ) return expr; // variable not found, keep the original expression
        
        // if variable was shadowed
        if( isExpressifyFuncParam( resolvedVariable ) ) {
            // !!! IMPORTANT !!!
            // we must clone the expression to avoid modifying other instances of it elsewhere
            // THIS IS CRUCIAL I SPENT A DAY DEBUGGING THIS
            expr = expr.clone() as TirVariableAccessExpr;
            expr.resolvedValue.variableInfos.name = resolvedVariable.name;
            return expr;
        }

        // resovledVariable instanceof TirVariableAccessExpr
        // the clone stands for this use: its IR takes the use's range (sourcemaps)
        if(
            resolvedVariable instanceof TirLettedExpr ||
            resolvedVariable instanceof TirHoistedExpr
        ) return resolvedVariable.cloneAtUse( expr.range );
        return resolvedVariable.clone() as TirNativeFunc;
    }

    if( isTirUnaryPrefixExpr( expr ) ) {
        const modifiedExpr = expressifyVars( ctx, expr.operand );
        expr.operand = modifiedExpr;
        return expr;
    }
    if(
        expr instanceof TirParentesizedExpr
        || expr instanceof TirTypeConversionExpr
    ) {
        const modifiedExpr = expressifyVars( ctx, expr.expr );
        expr.expr = modifiedExpr;
        return expr;
    }
    if( expr instanceof TirFuncExpr ) {
        expressify( expr, undefined, ctx.program, ctx );
        return expr;
    }
    if( expr instanceof TirCallExpr ) {
        while( expr.func instanceof TirParentesizedExpr ) expr.func = expr.func.expr;
        if( expr.func instanceof TirPropAccessExpr ) {
            for( let i = 0; i < expr.args.length; i++ ) {
                const arg = expressifyVars( ctx, expr.args[i] );
                expr.args[i] = arg;
            }
            return expressifyMethodCall( ctx, expr );
        }
        const func = expressifyVars( ctx, expr.func );
        expr.func = func;
        for( let i = 0; i < expr.args.length; i++ ) {
            const arg = expressifyVars( ctx, expr.args[i] );
            expr.args[i] = arg;
        }
        return expr;
    }
    if( expr instanceof TirCaseExpr ) {
        const matchExpr = expressifyVars( ctx, expr.matchExpr );
        expr.matchExpr = matchExpr;
        for( let i = 0; i < expr.cases.length; i++ ) {
            const c = expr.cases[i];
            const branchCtx = ctx.newChild();

            if( c.pattern instanceof TirArrayLikeDeconstr )
            throw new Error(
                "case expression not yet supported for array-like deconstruction"
            );

            const pattern = toNamedDeconstructVarDecl( c.pattern );

            const branchBodyStmts: TirStmt[] = flattenSopNamedDeconstructInplace_addTopDestructToCtx_getNestedDeconstruct(
                pattern,
                branchCtx,
                // user case-arm pattern: the body references each binding by its
                // OWN name (`is P{ field: alias } => …` uses `alias`), so the
                // rename must NOT be keyed by the struct field name (which could
                // shadow an outer variable of that name).
                false,
            );
            branchBodyStmts.push(
                new TirReturnStmt( c.body, c.body.range )
            );

            c.body = expressifyFuncBody( branchCtx, branchBodyStmts, undefined );
        }
        // the `else` arm binds nothing, but its body reads variables, calls
        // functions and methods like any other arm's: it goes through the
        // same pass, in a scope of its own. Left out, every name in it reached
        // the backend unresolved ("variable 'x' is missing", "missed
        // expressify").
        if( expr.wildcardCase ) {
            const wildcard = expr.wildcardCase;
            wildcard.body = expressifyFuncBody(
                ctx.newChild(),
                [ new TirReturnStmt( wildcard.body, wildcard.body.range ) ],
                undefined
            );
        }
        return expr;
    }
    if( expr instanceof TirElemAccessExpr ) {
        const arrExpr = expressifyVars( ctx, expr.arrLikeExpr );
        const indexExpr = expressifyVars( ctx, expr.indexExpr );
        expr.arrLikeExpr = arrExpr;
        expr.indexExpr = indexExpr;
        return expr;
    }
    if( expr instanceof TirTernaryExpr ) {
        const condition = expressifyVars( ctx, expr.condition );
        const ifTrue = expressifyVars( ctx, expr.ifTrue );
        const ifFalse = expressifyVars( ctx, expr.ifFalse );
        expr.condition = condition;
        expr.ifTrue = ifTrue;
        expr.ifFalse = ifFalse;
        return expr;
    }

    if( expr instanceof TirIsExpr ) {
        expr.instanceExpr = expressifyVars( ctx, expr.instanceExpr );
        return expr;
    }

    if( isTirBinaryExpr( expr ) ) {
        const left = expressifyVars( ctx, expr.left );
        const right = expressifyVars( ctx, expr.right );
        expr.left = left;
        expr.right = right;
        return expr;
    }

    // A letted value is resolved ONCE, where it is introduced: every letted is made
    // by this pass (`ExpressifyCtx.introduceLettedConstant`), from an expression this
    // function has already resolved. Resolving it again reads every variable it names
    // at the variable's LATEST value — `setNewVariableName` points every older name of
    // a variable to its newest one — corrupting lexical binding and introducing cycles
    // into shared exprs (PEBBLE_BUGS 92).
    if( expr instanceof TirLettedExpr ) return expr;

    if( expr instanceof TirFromDataExpr ) {
        const modifiedExpr = expressifyVars( ctx, expr.dataExpr );
        expr.dataExpr = modifiedExpr;
        return expr;
    }

    if( expr instanceof TirFailExpr ) {
        if( expr.failMsgExpr ) {
            const modifiedExpr = expressifyVars( ctx, expr.failMsgExpr );
            expr.failMsgExpr = modifiedExpr;
        }
        return expr;
    }

    //  TirInlineClosedIR
    if( expr instanceof TirToDataExpr ) {
        const modifiedExpr = expressifyVars( ctx, expr.expr );
        expr.expr = modifiedExpr;
        return expr;
    }

    if( expr instanceof TirAssertAndContinueExpr ) {
        expr.conditions;
        expr.continuation;
        const modifiedConditions = expr.conditions.map( c => expressifyVars( ctx, c ) );
        const modifiedContinuation = expressifyVars( ctx, expr.continuation );
        expr.conditions = modifiedConditions;
        expr.continuation = modifiedContinuation;
        return expr;
    }

    if( expr instanceof TirTraceIfFalseExpr ) {
        const modifiedCondition = expressifyVars( ctx, expr.condition );
        const modifiedTraceStrExpr = expressifyVars( ctx, expr.traceStrExpr );
        expr.condition = modifiedCondition;
        expr.traceStrExpr = modifiedTraceStrExpr;
        return expr;
    }

    if( expr instanceof TirTraceExpr ) {
        const modifiedTraceExpr = expressifyVars( ctx, expr.traceExpr );
        const modifiedContinuation = expressifyVars( ctx, expr.continuation );
        expr.traceExpr = modifiedTraceExpr;
        expr.continuation = modifiedContinuation;
        return expr;
    }

    if( expr instanceof TirVoidSeqExpr ) {
        const modifiedEffectExpr = expressifyVars( ctx, expr.effectExpr );
        const modifiedContinuation = expressifyVars( ctx, expr.continuation );
        expr.effectExpr = modifiedEffectExpr;
        expr.continuation = modifiedContinuation;
        return expr;
    }

    if( expr instanceof TirInlineClosedIR ) return expr;

    if( expr instanceof TirShowExpr ) {
        // recurse into inner so any nested variables / casts get expressified;
        // the show-bytes lowering happens at IR-emit time inside TirShowExpr.toIR.
        return new TirShowExpr(
            expressifyVars( ctx, expr.inner ),
            expr.range
        );
    }

    const tsEnsureExhautstiveCheck: never = expr;
    console.error( expr );
    throw new Error("unreachable::expressifyVars");
}

function expressifyPropAccess(
    ctx: ExpressifyCtx,
    propAccessExpr: TirPropAccessExpr,
    preExpressifyObjType?: TirType
): TirExpr
{
    let expr = propAccessExpr.object;
    const prop = propAccessExpr.prop.text;

    while( expr instanceof TirParentesizedExpr ) expr = expr.expr;

    if(
        expr instanceof TirLitVoidExpr
        || expr instanceof TirLitUndefExpr
        || expr instanceof TirLitFailExpr
        || expr instanceof TirLitTrueExpr
        || expr instanceof TirLitFalseExpr
        // methods on these should have already been converted to functions
        || expr instanceof TirLitArrExpr
        || expr instanceof TirLitStrExpr
        || expr instanceof TirLitIntExpr
        || expr instanceof TirLitEnumMemberExpr
        || expr instanceof TirLitHexBytesExpr
        || expr instanceof TirNativeFunc
        || expr instanceof TirPropAccessExpr // `expressifyVars` is called recursively on the object before this check
        // these result to native types
        || expr instanceof TirUnaryExclamation // boolean
        || expr instanceof TirIsExpr // boolean
        || expr instanceof TirUnaryPlus // int
        || expr instanceof TirUnaryMinus // int
        || expr instanceof TirUnaryTilde // bytes
        || expr instanceof TirFuncExpr // functions have no properties
        || expr instanceof TirParentesizedExpr // typescript being stupid
        || isTirBinaryExpr( expr ) // all of these return either int, bytes or boolean
        // TirAssertAndContinueExpr | TirTraceIfFalseExpr | TirTraceExpr | TirInlineClosedIR
        || expr instanceof TirAssertAndContinueExpr
        || expr instanceof TirTraceIfFalseExpr
        || expr instanceof TirTraceExpr
        || expr instanceof TirVoidSeqExpr
        || expr instanceof TirInlineClosedIR
        || expr instanceof TirShowExpr // result is bytes, properties already handled via .show() returning bytes_t
    ) throw new Error( "Invalid property access expression" );

    if( expr instanceof TirLitThisExpr ) {
        let varName = ctx.properties.get( "this" )?.get( prop );
        if( !varName ) throw new Error(
            `Property '${prop}' does not exist on 'this'`
        );
        varName = ctx.getVariableSSA( varName )?.latestName ?? varName;

        const expr = ctx.getVariable( varName );
        if( isExpressifyFuncParam( expr ) ) {
            return new TirVariableAccessExpr(
                {
                    variableInfos: {
                        name: expr.name,
                        type: expr.type,
                        isConstant: true,
                    },
                    isDefinedOutsideFuncScope: false,
                },
                propAccessExpr.range
            )
        }

        return atUse( expr, propAccessExpr.range );
    }

    // expressify as normal variable
    if( 
        expr instanceof TirLitObjExpr 
        || expr instanceof TirLitNamedObjExpr 
    ) {
        const valIdx = expr.fieldNames.findIndex( f => f.text === prop );
        if( valIdx < 0 ) throw new Error(
            `Property '${prop}' does not exist on object literal`
        );
        return expr.values[valIdx];
    }

    if(
        expr instanceof TirHoistedExpr
        || expr instanceof TirLettedExpr
        || expr instanceof TirVariableAccessExpr
        // all of these are valid property access expressions
        // and we need to inspect the return type to check if the property exists
        || expr instanceof TirCallExpr
        || expr instanceof TirCaseExpr
        || expr instanceof TirTypeConversionExpr 
        || expr instanceof TirElemAccessExpr
        || expr instanceof TirTernaryExpr 
        || expr instanceof TirFromDataExpr
        || expr instanceof TirFailExpr
        || expr instanceof TirToDataExpr
    ) {

        if(
            expr instanceof TirHoistedExpr
            || expr instanceof TirLettedExpr
            || expr instanceof TirVariableAccessExpr
        ) {
            const resolution = ctx.findPropResolution( expr.varName, prop );
            let varName = resolution.constName;

            // DECODE-ONCE: on a cache miss for a single-constructor
            // data-struct subject, register letted field extractors for ALL
            // its fields in the subject's DEFINING scope, then resolve the
            // property from the cache. Every later access to any field of
            // this subject (from any scope below) reuses the SAME letted —
            // sharing the `unConstrData`/fields decode instead of
            // rebuilding the whole chain per access site (2-3.5x the
            // `unConstrData` sites vs equivalent hand-shared code; see
            // the-cardano-masterpiece BENCHMARK_ANALYSIS.md). Placement /
            // evaluation position is unchanged in kind: the letted
            // machinery inlines single refs and places multi-refs at their
            // LCA with the usual case-branch barriers.
            //
            // Mutable subjects are excluded (a reassignment would make the
            // cached extraction stale); multi-constructor structs keep
            // the inline lowering below (they need a tag match).
            if( varName === undefined && resolution.definingCtx !== undefined )
            {
                const subjType = getUnaliased( expr.type );
                const isConstSubject =
                    !( expr instanceof TirVariableAccessExpr )
                    || expr.resolvedValue.variableInfos.isConstant === true;
                // The shared letteds are marked `siteScoped`: placement
                // in `handleLetted` shares a PARTIAL extractor only where
                // a spine witness proves evaluation-order neutrality, and
                // falls back to per-reference inlining (the exact pre-
                // decode-once code) otherwise.
                if(
                    isConstSubject
                    && subjType instanceof TirDataStructType
                    && subjType.constructors.length === 1
                    && subjType.constructors[0].fields.some( f => f.name === prop )
                ) {
                    resolution.definingCtx.introduceSingleConstrDataLettedFields(
                        expr.varName,
                        expr,
                        subjType,
                        true // siteScoped: per-use-site source semantics
                    );
                    varName = ctx.findPropResolution( expr.varName, prop ).constName;
                }
            }

            if( varName ) {
                varName = ctx.getVariableSSA( varName )?.latestName ?? varName;
    
                const result = ctx.getVariable( varName );
                if( isExpressifyFuncParam( result ) ) {
                    return new TirVariableAccessExpr(
                        {
                            variableInfos: {
                                name: result.name,
                                type: result.type,
                                isConstant: true,
                            },
                            isDefinedOutsideFuncScope: false,
                        },
                        propAccessExpr.range
                    )
                }

                return atUse( result, propAccessExpr.range );
            }

            // if there is no property in the context
            // we extract the property inplace below (outside this block)
        }

        const exprObjType = getUnaliased( expr.type );
        const narrowedObjType = preExpressifyObjType ? getUnaliased( preExpressifyObjType ) : exprObjType;
        const objType =
            !isSingleConstrStruct( exprObjType ) && isSingleConstrStruct( narrowedObjType )
                ? narrowedObjType
                : exprObjType;

        if( objType instanceof TirLinearMapEntryT ) {
            // LinearMapEntry<K,V> is Pair<Data,Data> at runtime
            // .key  => fstPair(expr) then decode from data to K
            // .value => sndPair(expr) then decode from data to V
            if( prop === "key" ) {
                return new TirFromDataExpr(
                    new TirCallExpr(
                        TirNativeFunc.fstPairData,
                        [ expr ],
                        data_t,
                        propAccessExpr.range
                    ),
                    objType.keyTypeArg,
                    propAccessExpr.range
                );
            }
            if( prop === "value" ) {
                return new TirFromDataExpr(
                    new TirCallExpr(
                        TirNativeFunc.sndPairData,
                        [ expr ],
                        data_t,
                        propAccessExpr.range
                    ),
                    objType.valTypeArg,
                    propAccessExpr.range
                );
            }
            throw new Error(`Property '${prop}' does not exist on LinearMapEntry`);
        }

        if( !isSingleConstrStruct( objType ) ) {
            // IMPORTANT: we only care about fields here
            // any methods should have already been converted to functions
            console.error( objType, expr.toString() );
            throw new Error(`cannot access property '${prop}' on non-struct type`);
        }

        const ctor = objType.constructors[0];
        const fIdx = ctor.fields.findIndex( f => f.name === prop );
        if( fIdx < 0 ) throw new Error(
            `Property '${prop}' does not exist on type '${objType.toString()}'`
        );

        const fName = ctor.fields[fIdx].name;
        const fType = ctor.fields[fIdx].type;

        // Untagged data structs encode as `listData(fields)` rather than
        // `constrData(0, fields)`. Field access lowers directly to
        // `unIData (or _inlineFromData) <$> headList (dropList idx (unListData v))`
        // — no case-rewrite needed, no constructor index to check.
        if(
            objType instanceof TirDataStructType
            && (objType as TirDataStructType).untagged
        ) {
            const fieldsListT = new TirListT( data_t );
            return new TirFromDataExpr(
                new TirCallExpr(
                    TirNativeFunc.headList( data_t ),
                    [
                        new TirCallExpr(
                            TirNativeFunc.dropList( data_t ),
                            [
                                new TirLitIntExpr( BigInt( fIdx ), propAccessExpr.range ),
                                new TirCallExpr(
                                    TirNativeFunc.unListData,
                                    [ expr ],
                                    fieldsListT,
                                    propAccessExpr.range
                                )
                            ],
                            fieldsListT,
                            propAccessExpr.range
                        )
                    ],
                    data_t,
                    propAccessExpr.range
                ),
                fType,
                propAccessExpr.range
            );
        }

        return new TirCaseExpr(
            expr,
            [
                new TirCaseMatcher(
                    new TirNamedDeconstructVarDecl(
                        ctor.name,
                        new Map([
                            [ fName, new TirSimpleVarDecl( fName, fType, undefined, true, propAccessExpr.range ) ]
                        ]),
                        undefined, // rest
                        expr.type,
                        undefined, // init expr
                        true, // isConst
                        propAccessExpr.range
                    ),
                    new TirVariableAccessExpr(
                        {
                            variableInfos: {
                                name: fName,
                                type: fType,
                                isConstant: true,
                            },
                            isDefinedOutsideFuncScope: false,
                        },
                        propAccessExpr.range
                    ),
                    propAccessExpr.range
                )
            ],
            undefined, // wildcard case
            fType,
            propAccessExpr.range
        );
    };

    const tsEnsureExhautstiveCheck: never = expr;
    throw new Error("Invalid property access expression");
}

function expressifyMethodCall(
    ctx: ExpressifyCtx,
    methodCall: TirCallExpr
): TirCallExpr | TirCaseExpr
{
    const methodPropAccess = methodCall.func;
    if(!( methodPropAccess instanceof TirPropAccessExpr ))
    throw new Error("Invalid method call expression");

    const methodIdentifierProp = methodPropAccess.prop;
    const methodName = methodIdentifierProp.text;

    // The method called is the one the receiver's STATIC type has: the type the source
    // gives the receiver, the one this call was typed with. It is read BEFORE the receiver
    // is expressified: `expressifyVars` replaces a variable with the expression it was
    // declared with, whose own type can be another one (`const a: Amount = n;` is `n`, an
    // `int`) that has none of the methods `Amount` declares.
    const staticObjectType = methodPropAccess.object.type;
    const objectExpr = expressifyVars( ctx, methodPropAccess.object );
    let objectType = staticObjectType;

    while( objectType instanceof TirAliasType ) {
        const aliasMethds = objectType.methodsNamesPtr;
        const tirMethodName = aliasMethds.get( methodName );
        if( !tirMethodName ) {
            objectType = objectType.aliased;
            continue;
        }

        const callRange = SourceRange.join( methodIdentifierProp.range, methodCall.range.atEnd() );

        // fast-path: `Value.amountOf(policy, name)` compiles directly to
        // `_amountOfValue(eqByteString(policy))(value)(eqByteString(name))`
        // skipping the wrapper function indirection.
        // for the NATIVE-Value amountOf, the fast-path only applies when
        // the object is a fresh fromData conversion whose RAW data we can
        // walk instead (see `amountSubject` below) — a native Value is not
        // caseable and must keep its `lookupCoin` wrapper.
        // NOTE: deliberately NOT extended to the inline case-extraction
        // shape (per-output predicate lookups): the walk's extra machine
        // steps raised MEMORY across the board (steps carry mem cost) for
        // a net-negative trade at the benchmark level.
        const amountConv =
            objectExpr instanceof TirLettedExpr
            && objectExpr.expr instanceof TirFromDataExpr
                ? objectExpr.expr
                : ( objectExpr instanceof TirFromDataExpr ? objectExpr : undefined );
        if(
            ( tirMethodName === valueMapAmountOfName
              || ( tirMethodName === valueAmountOfName
                   && amountConv !== undefined
                   && getUnaliased( objectExpr.type ) instanceof TirValueT ) )
            && methodCall.args.length === 2
        ) {
            const [ policyArg, nameArg ] = methodCall.args;
            const bytesToBoolT = new TirFuncT([ bytes_t ], bool_t );

            const isPolicy = new TirLettedExpr( "value_amountOf_isPolicy",
                new TirCallExpr(
                    TirNativeFunc.equalsByteString,
                    [ policyArg ],
                    bytesToBoolT,
                    policyArg.range
                ),
                policyArg.range
            );
            const isTokenName = new TirLettedExpr( "value_amountOf_isTokenName",
                new TirCallExpr(
                    TirNativeFunc.equalsByteString,
                    [ nameArg ],
                    bytesToBoolT,
                    nameArg.range
                ),
                nameArg.range
            );
            const amountOfValueNative = new TirNativeFunc(
                IRNativeTag._amountOfValue,
                new TirFuncT(
                    [ bytesToBoolT, objectExpr.type, bytesToBoolT ],
                    int_t
                )
            );

            // RAW-DATA walk: `_amountOfValue` cases over the value's
            // pair-list, so it works just as well on `unMapData( d )` as
            // on `unValueData( d )` — and skips unValueData's whole-map
            // validation/conversion cost (~7M per call on typical output
            // values, the top remaining benchmark line in several
            // scenarios). Ledger-provided values are canonical, and for
            // a LOOKUP canonicity does not affect the result the ledger
            // would compute anyway. Only applied when the object is a
            // fresh fromData conversion (shared converted values keep
            // their conversion for other uses; if this was the only use,
            // the conversion letted dies as unused).
            let amountSubject: TirExpr = objectExpr;
            if( amountConv !== undefined && getUnaliased( objectExpr.type ) instanceof TirValueT )
            {
                amountSubject = new TirCallExpr(
                    TirNativeFunc.unMapData,
                    [ amountConv.dataExpr.clone() ],
                    objectExpr.type, // runtime shape is the same pair-list
                    callRange
                );
            }

            return new TirCallExpr(
                amountOfValueNative,
                [ isPolicy, amountSubject, isTokenName ],
                int_t,
                callRange
            );
        }

        const funcExpr = ctx.program.functions.get( tirMethodName );
        if( !funcExpr ) throw new Error(`Definition of method '${methodName}' on type '${objectType.toString()}' is missing.`);

        return new TirCallExpr(
            funcExpr,
            [ objectExpr, ...methodCall.args ],
            methodCall.type,
            callRange
        );
    }

    if(
        objectType instanceof TirDataStructType
        || objectType instanceof TirSoPStructType
    ) {
        // constructor accessor methods for multi-constructor structs
        // e.g. ExtendedInteger.finite() asserts Finite and returns int
        if( objectType.constructors.length > 1 && methodCall.args.length === 0 )
        {
            const lowerMethodName = methodName.toLowerCase();
            const ctor = objectType.constructors.find(
                c => c.name.toLowerCase() === lowerMethodName
            );
            if( ctor && ctor.fields.length === 1 )
            {
                const fName = ctor.fields[0].name;
                const fType = ctor.fields[0].type;
                const exprRange = SourceRange.join( methodIdentifierProp.range, methodCall.range.atEnd() );

                return new TirCaseExpr(
                    objectExpr,
                    [
                        new TirCaseMatcher(
                            new TirNamedDeconstructVarDecl(
                                ctor.name,
                                new Map([
                                    [ fName, new TirSimpleVarDecl( fName, fType, undefined, true, exprRange ) ]
                                ]),
                                undefined,
                                objectExpr.type,
                                undefined,
                                true,
                                exprRange,
                            ),
                            new TirVariableAccessExpr(
                                {
                                    variableInfos: {
                                        name: fName,
                                        type: fType,
                                        isConstant: true,
                                    },
                                    isDefinedOutsideFuncScope: false,
                                },
                                exprRange
                            ),
                            exprRange
                        )
                    ],
                    new TirWildcardCaseMatcher(
                        new TirFailExpr( undefined, fType, exprRange ),
                        exprRange
                    ),
                    fType,
                    exprRange
                );
            }
        }

        const structMethods = objectType.methodNamesPtr;
        const tirMethodName = structMethods.get( methodName );
        if( tirMethodName )
        {
            const funcExpr = ctx.program.functions.get( tirMethodName );
            if( !funcExpr ) throw new Error(`Definition of method '${methodName}' on type '${objectType.toString()}' is missing.`);

            return new TirCallExpr(
                funcExpr,
                [ objectExpr, ...methodCall.args ],
                methodCall.type,
                SourceRange.join( methodIdentifierProp.range, methodCall.range.atEnd() )
            );
        }

        // Calling a function-valued struct field (`s.fn(x)`): resolve the
        // property access as the callee instead of treating it as a method.
        if(
            objectType.constructors.length === 1
            && objectType.constructors[0].fields.some( f => f.name === methodName )
        ) {
            methodPropAccess.object = objectExpr;
            methodCall.func = expressifyPropAccess( ctx, methodPropAccess );
            return methodCall;
        }
        // No user impl — fall through to the generic `.show()` fallback at the
        // end of expressifyMethodCall (which auto-derives via _showIR for
        // data-encoded structs).
    }

    if( objectType instanceof TirListT ) {
        const result = expressifyListMethodCall(
            ctx,
            objectExpr,
            methodCall,
            methodName,
            objectType,
            SourceRange.join( methodIdentifierProp.range, methodCall.range.atEnd() )
        );
        if( result ) return result;
    }

    if( objectType instanceof TirLinearMapT ) {
        const exprRange = SourceRange.join( methodIdentifierProp.range, methodCall.range.atEnd() );

        if( methodName === "lookup" ) {
            if( methodCall.args.length !== 1 ) throw new Error(
                `Method 'lookup' of type 'LinearMap' takes 1 argument, ${methodCall.args.length} provided`
            );
            // the native compares entry keys with `equalsData`: for a TYPED
            // map (`LinearMap<bytes, bytes>` struct fields etc.) the key must
            // be encoded to data first — otherwise the raw key reaches
            // `equalsData` on-chain (`equalsData :: not data`). identity when
            // the key type is already `data`.
            //
            // the RESULT stays a raw-data payload: by convention the `Some`
            // of a SoP optional wraps raw data, and every consumer
            // (destructure, `!`, `??`) applies `_inlineFromData` on
            // extraction — see `TirCaseExpr._sopStructToIR`.
            const keyData = new TirToDataExpr( methodCall.args[0], methodCall.args[0].range );
            return new TirCallExpr(
                TirNativeFunc._lookupLinearMap( objectType.keyTypeArg, objectType.valTypeArg ),
                [ keyData, objectExpr ],
                methodCall.type,
                exprRange
            );
        }

        if( methodName === "prepend" ) {
            if( methodCall.args.length !== 2 ) throw new Error(
                `Method 'prepend' of type 'LinearMap' takes 2 arguments (key, value), ${methodCall.args.length} provided`
            );
            // encode key and value to data, construct a Pair<Data,Data>, then mkCons
            const keyToData = new TirToDataExpr( methodCall.args[0], methodCall.args[0].range );
            const valToData = new TirToDataExpr( methodCall.args[1], methodCall.args[1].range );
            const mkPair = new TirCallExpr(
                new TirNativeFunc(
                    IRNativeTag.mkPairData,
                    new TirFuncT([ data_t, data_t ], new TirPairDataT() )
                ),
                [ keyToData, valToData ],
                new TirPairDataT(),
                exprRange
            );
            return new TirCallExpr(
                TirNativeFunc.mkCons( new TirPairDataT() ),
                [ mkPair, objectExpr ],
                methodCall.type,
                exprRange
            );
        }

        // LinearMap is List<PairData> at UPLC level; delegate list methods
        const listType = new TirListT( new TirPairDataT() );
        const result = expressifyListMethodCall(
            ctx,
            objectExpr,
            methodCall,
            methodName,
            listType,
            exprRange
        );
        if( result ) return result;
    }

    if( objectType instanceof TirStringT ) {
        const exprRange = SourceRange.join( methodIdentifierProp.range, methodCall.range.atEnd() );
        // the one method of a string: its UTF-8 bytes
        if( methodName === "encodeUtf8" ) {
            return new TirCallExpr(
                TirNativeFunc.encodeUtf8,
                [ objectExpr ],
                bytes_t,
                exprRange
            );
        }
    }

    if( objectType instanceof TirBytesT ) {
        const exprRange = SourceRange.join( methodIdentifierProp.range, methodCall.range.atEnd() );

        if( methodName === "decodeUtf8" ) {
            return new TirCallExpr(
                TirNativeFunc.decodeUtf8,
                [ objectExpr ],
                string_t,
                exprRange
            );
        }

        if( methodName === "length" ) {
            return new TirCallExpr(
                TirNativeFunc.lengthOfByteString,
                [ objectExpr ],
                int_t,
                exprRange
            );
        }
        if( methodName === "subByteString" || methodName === "slice" ) {
            return new TirCallExpr(
                TirNativeFunc.sliceByteString,
                [ methodCall.args[0], methodCall.args[1], objectExpr ],
                bytes_t,
                exprRange
            );
        }
        if( methodName === "prepend" ) {
            return new TirCallExpr(
                TirNativeFunc.consByteString,
                [ methodCall.args[0], objectExpr ],
                bytes_t,
                exprRange
            );
        }
        // receiver-first byte ops: `a.op( b )` -> native( a, b )
        if( methodName === "concat" ) {
            return new TirCallExpr(
                TirNativeFunc.appendByteString,
                [ objectExpr, methodCall.args[0] ],
                bytes_t,
                exprRange
            );
        }
        if( methodName === "indexAt" ) {
            return new TirCallExpr(
                TirNativeFunc.indexByteString,
                [ objectExpr, methodCall.args[0] ],
                int_t,
                exprRange
            );
        }
        if( methodName === "equals" ) {
            return new TirCallExpr(
                TirNativeFunc.equalsByteString,
                [ objectExpr, methodCall.args[0] ],
                bool_t,
                exprRange
            );
        }
        if( methodName === "lessThan" ) {
            return new TirCallExpr(
                TirNativeFunc.lessThanByteString,
                [ objectExpr, methodCall.args[0] ],
                bool_t,
                exprRange
            );
        }
        if( methodName === "lessThanEquals" ) {
            return new TirCallExpr(
                TirNativeFunc.lessThanEqualsByteString,
                [ objectExpr, methodCall.args[0] ],
                bool_t,
                exprRange
            );
        }
        if( methodName === "greaterThan" ) {
            return new TirCallExpr(
                TirNativeFunc._gtBS,
                [ objectExpr, methodCall.args[0] ],
                bool_t,
                exprRange
            );
        }
        if( methodName === "greaterThanEquals" ) {
            return new TirCallExpr(
                TirNativeFunc._gtEqBS,
                [ objectExpr, methodCall.args[0] ],
                bool_t,
                exprRange
            );
        }
        if( methodName === "toInt" ) {
            return new TirCallExpr(
                TirNativeFunc._bytesToIntBE,
                [ objectExpr ],
                int_t,
                exprRange
            );
        }
    }

    // Generic `.show()` fallback: any value whose type has a built-in
    // `_showIR` impl can be shown by emitting a TirShowExpr. User types
    // override this by declaring `type X implements Show { show(self): bytes
    // { ... } }` — that path is taken earlier (alias/struct method-table
    // dispatch) and never reaches here.
    if( methodName === "show" && methodCall.args.length === 0 )
    {
        return new TirShowExpr(
            objectExpr,
            SourceRange.join( methodIdentifierProp.range, methodCall.range.atEnd() ),
        ) as any; // TirShowExpr is in TirExpr union, cast for return-type compat
    }

    // Generic `.toData()` fallback: any data-encodable value converts via
    // `TirToDataExpr` (identity for already-data-encoded types). User types
    // override by declaring `type X implements ToData { toData(self): data
    // { ... } }` — dispatched earlier via the alias/struct method tables.
    // This is also the concrete lowering a `<T implements ToData>` bound
    // resolves to after monomorphization.
    if( methodName === "toData" && methodCall.args.length === 0 )
    {
        return new TirToDataExpr(
            objectExpr,
            SourceRange.join( methodIdentifierProp.range, methodCall.range.atEnd() ),
        ) as any; // TirToDataExpr is in TirExpr union, cast for return-type compat
    }

    throw new Error(`not implemented::expressifyMethodCall for type '${objectType.toString()}' (method name: '${methodName}')`);

    // const tsEnsureExhautstiveCheck: never = objectType;
    throw new Error(`Cannot call method '${methodName}' on non-struct type '${objectType.toString()}'`);
}

function expressifyListMethodCall(
    ctx: ExpressifyCtx,
    objectExpr: TirExpr,
    methodCall: TirCallExpr,
    methodName: string,
    listType: TirListT,
    exprRange: SourceRange,
): TirCallExpr | undefined
{
    const elemsType = getUnaliased( getListTypeArg( listType )! );
    if( !elemsType ) throw new Error("Invalid list type");

    if( methodName === "length" ) {
        if( methodCall.args.length !== 0 ) throw new Error(
            `Method 'length' of type 'list' takes 0 arguments, ${methodCall.args.length} provided`
        );
        return new TirCallExpr(
            TirNativeFunc._length( elemsType ),
            [ objectExpr ],
            methodCall.type,
            exprRange
        );
    }
    if( methodName === "some" ) {
        if( methodCall.args.length !== 1 ) throw new Error(
            `Method 'includes' of type 'list' takes 1 argument, ${methodCall.args.length} provided`
        );
        return new TirCallExpr(
            TirNativeFunc._some( elemsType ),
            [ methodCall.args[0], objectExpr ],
            methodCall.type,
            exprRange
        );
    }
    if( methodName === "every" ) {
        if( methodCall.args.length !== 1 ) throw new Error(
            `Method 'every' of type 'list' takes 1 argument, ${methodCall.args.length} provided`
        );
        return new TirCallExpr(
            TirNativeFunc._every( elemsType ),
            [ methodCall.args[0], objectExpr ],
            methodCall.type,
            exprRange
        );
    }
    if( methodName === "includes" ) {
        if( methodCall.args.length !== 1 ) throw new Error(
            `Method 'includes' of type 'list' takes 1 argument, ${methodCall.args.length} provided`
        );
        return new TirCallExpr(
            TirNativeFunc._some( elemsType ),
            [
                new TirCallExpr(
                    TirNativeFunc._equals( elemsType ),
                    [ methodCall.args[0] ],
                    new TirFuncT([ elemsType ], bool_t ),
                    methodCall.args[0].range
                ),
                objectExpr
            ],
            methodCall.type,
            exprRange
        );
    }
    if( methodName === "head" ) {
        if( methodCall.args.length !== 0 ) throw new Error(
            `Method 'head' of type 'list' takes 0 arguments, ${methodCall.args.length} provided`
        );
        return new TirCallExpr(
            TirNativeFunc.headList( elemsType ),
            [ objectExpr ],
            methodCall.type,
            exprRange
        );
    }
    if( methodName === "tail" ) {
        if( methodCall.args.length !== 0 ) throw new Error(
            `Method 'tail' of type 'list' takes 0 arguments, ${methodCall.args.length} provided`
        );
        return new TirCallExpr(
            TirNativeFunc.tailList( elemsType ),
            [ objectExpr ],
            methodCall.type,
            exprRange
        );
    }
    if( methodName === "reverse" ) {
        if( methodCall.args.length !== 0 ) throw new Error(
            `Method 'reverse' of type 'list' takes 0 arguments, ${methodCall.args.length} provided`
        );
        // the type of the call is the receiver's: a list for a list, a map for a map
        return new TirCallExpr(
            tirReverseList( elemsType ),
            [ objectExpr ],
            methodCall.type,
            exprRange
        );
    }
    if( methodName === "isEmpty" ) {
        if( methodCall.args.length !== 0 ) throw new Error(
            `Method 'isEmpty' of type 'list' takes 0 arguments, ${methodCall.args.length} provided`
        );
        return new TirCallExpr(
            TirNativeFunc.nullList( elemsType ),
            [ objectExpr ],
            methodCall.type,
            exprRange
        );
    }

    if( methodName === "find" ) {
        if( methodCall.args.length !== 1 ) throw new Error(
            `Method 'find' of type 'list' takes 1 argument, ${methodCall.args.length} provided`
        );
        // const finalType = getUnaliased( methodCall.type );
        // console.log( finalType );
        return new TirCallExpr(
            // typed by the element: a native element is encoded before it
            // becomes the `Some` payload (see `_findSopOptionalIR`)
            tirFindSopOptional( elemsType ),
            [ methodCall.args[0], objectExpr ],
            methodCall.type,
            exprRange
        );
    }

    if( methodName === "filter" ) {
        if( methodCall.args.length !== 1 ) throw new Error(
            `Method 'filter' of type 'list' takes 1 argument, ${methodCall.args.length} provided`
        );

        return new TirCallExpr(
            TirNativeFunc._filter( elemsType ),
            [ methodCall.args[0], objectExpr ],
            methodCall.type,
            exprRange
        );
    }

    if( methodName === "prepend" ) {
        if( methodCall.args.length !== 1 ) throw new Error(
            `Method 'prepend' of type 'list' takes 1 argument, ${methodCall.args.length} provided`
        );

        return new TirCallExpr(
            TirNativeFunc.mkCons( elemsType ),
            [ methodCall.args[0], objectExpr ],
            methodCall.type,
            exprRange
        );
    }

    if( methodName === "map" ) {
        if( methodCall.args.length !== 1 ) throw new Error(
            `Method 'map' of type 'list' takes 1 argument, ${methodCall.args.length} provided`
        );

        const arg = methodCall.args[0];
        const argFuncType = getUnaliased( arg.type );
        if( !( argFuncType instanceof TirFuncT ) ) throw new Error(
            `Argument 1 of method 'map' of type 'list' must be a function, got '${arg.type.toString()}'`
        );
        const mapReturnT = argFuncType.returnType;

        const elemTypeTirName = elemsType.toTirTypeKey();
        const mapToTypeCache = currentCompilationCtx().mapToTypeCache as Map<string, TirHoistedExpr>;
        let base_mapToType = mapToTypeCache.get( elemTypeTirName )?.clone() as TirHoistedExpr;
        if( !base_mapToType ) {
            base_mapToType = new TirHoistedExpr(
                "_map_to_list_of_" + elemTypeTirName,
                new TirCallExpr(
                    TirNativeFunc._mkMap( elemsType, mapReturnT ),
                    [ new TirLitArrExpr([], new TirListT( mapReturnT ), SourceRange.unknown ) ],
                    new TirFuncT([
                        // mapping function
                        new TirFuncT([
                            elemsType
                        ], mapReturnT),
                        // list to map over
                        new TirListT(elemsType)
                    ], new TirListT(mapReturnT)),
                    SourceRange.unknown
                )
            );
            base_mapToType.varName; // precompute hash and symbol
            mapToTypeCache.set(
                elemTypeTirName,
                base_mapToType.clone() as TirHoistedExpr
            );
        }

        return new TirCallExpr(
            base_mapToType,
            [ methodCall.args[0], objectExpr ],
            methodCall.type,
            exprRange
        );
    }

    // `show` is not a list method of its own: the generic `.show()` of the caller takes it
    return undefined;
}


/**
 * a variable handed out for one use: locals and hoisted definitions take the use's range,
 * so that their IR points at the use (sourcemaps); the value is shared, as before
 */
function atUse<T>( variable: T, useRange: SourceRange ): T
{
    if( variable instanceof TirLettedExpr ) return variable.withUseRange( useRange ) as T;
    if( variable instanceof TirHoistedExpr ) return variable.cloneAtUse( useRange ) as T;
    return variable;
}
