import { IRNativeTag } from "../../../IR/IRNodes/IRNative/IRNativeTag";
import { TirExpr } from "../../tir/expressions/TirExpr";
import {
    TirBinaryExpr,
    isTirBinaryExpr,
    TirAddExpr,
    TirSubExpr,
    TirMultExpr,
    TirEqualExpr,
    TirNotEqualExpr,
    TirLessThanExpr,
    TirLessThanEqualExpr,
    TirGreaterThanExpr,
    TirGreaterThanEqualExpr,
    TirLogicalAndExpr,
    TirLogicalOrExpr,
} from "../../tir/expressions/binary/TirBinaryExpr";
import { TirUnaryExclamation } from "../../tir/expressions/unary/TirUnaryExclamation";
import { TirUnaryMinus } from "../../tir/expressions/unary/TirUnaryMinus";
import { TirUnaryPlus } from "../../tir/expressions/unary/TirUnaryPlus";
import { TirUnaryTilde } from "../../tir/expressions/unary/TirUnaryTilde";
import { TirParentesizedExpr } from "../../tir/expressions/TirParentesizedExpr";
import { TirLitArrExpr } from "../../tir/expressions/litteral/TirLitArrExpr";
import { TirLitEnumMemberExpr } from "../../tir/expressions/litteral/TirLitEnumMemberExpr";
import { TirLitFalseExpr } from "../../tir/expressions/litteral/TirLitFalseExpr";
import { TirLitHexBytesExpr } from "../../tir/expressions/litteral/TirLitHexBytesExpr";
import { TirLitIntExpr } from "../../tir/expressions/litteral/TirLitIntExpr";
import { TirLitNamedObjExpr } from "../../tir/expressions/litteral/TirLitNamedObjExpr";
import { TirLitObjExpr } from "../../tir/expressions/litteral/TirLitObjExpr";
import { TirLitStrExpr } from "../../tir/expressions/litteral/TirLitStrExpr";
import { TirLitTrueExpr } from "../../tir/expressions/litteral/TirLitTrueExpr";
import { TirLitUndefExpr } from "../../tir/expressions/litteral/TirLitUndefExpr";
import { TirLitVoidExpr } from "../../tir/expressions/litteral/TirLitVoidExpr";
import { TirFuncExpr } from "../../tir/expressions/TirFuncExpr";
import { TirCallExpr } from "../../tir/expressions/TirCallExpr";
import { TirPropAccessExpr } from "../../tir/expressions/TirPropAccessExpr";
import { TirTernaryExpr } from "../../tir/expressions/TirTernaryExpr";
import { TirToDataExpr, isTirDataEncodedType } from "../../tir/expressions/TirToDataExpr";
import { TirFromDataExpr } from "../../tir/expressions/TirFromDataExpr";
import { TirVariableAccessExpr } from "../../tir/expressions/TirVariableAccessExpr";
import { TirLettedExpr } from "../../tir/expressions/TirLettedExpr";
import { TirHoistedExpr } from "../../tir/expressions/TirHoistedExpr";
import { TirTraceExpr } from "../../tir/expressions/TirTraceExpr";
import { TirTraceIfFalseExpr } from "../../tir/expressions/TirTraceIfFalseExpr";
import { TirAssertAndContinueExpr } from "../../tir/expressions/TirAssertAndContinueExpr";
import { TirVoidSeqExpr } from "../../tir/expressions/TirVoidSeqExpr";
import { TirNativeFunc } from "../../tir/expressions/TirNativeFunc";
import { TypedProgram } from "../../tir/program/TypedProgram";
import { getUnaliased } from "../../tir/types/utils/getUnaliased";
import { TirIntT } from "../../tir/types/TirNativeType/native/int";
import { TirBytesT } from "../../tir/types/TirNativeType/native/bytes";
import { TirBoolT } from "../../tir/types/TirNativeType/native/bool";
import { TirStringT } from "../../tir/types/TirNativeType/native/string";
import { TirListT } from "../../tir/types/TirNativeType/native/list";
import { TirLinearMapT } from "../../tir/types/TirNativeType/native/linearMap";
import { exprCannotFail } from "./loopResultIsForced";

/**
 * Total builtins that never fail and never trace on well-typed arguments,
 * so a `void builtin(a, b)` statement only needs to keep the effects of `a` and `b`.
 */
const VOID_SHELL_TOTAL_BUILTINS: ReadonlySet<IRNativeTag> = new Set([
    IRNativeTag.addInteger,
    IRNativeTag.subtractInteger,
    IRNativeTag.multiplyInteger,
    IRNativeTag.equalsInteger,
    IRNativeTag.lessThanInteger,
    IRNativeTag.lessThanEqualInteger,
    IRNativeTag.appendByteString,
    IRNativeTag.sliceByteString,
    IRNativeTag.lengthOfByteString,
    IRNativeTag.equalsByteString,
    IRNativeTag.lessThanByteString,
    IRNativeTag.lessThanEqualsByteString,
    IRNativeTag.andByteString,
    IRNativeTag.orByteString,
    IRNativeTag.xorByteString,
    IRNativeTag.complementByteString,
    IRNativeTag.shiftByteString,
    IRNativeTag.rotateByteString,
    IRNativeTag.countSetBits,
    IRNativeTag.findFirstSetBit,
    IRNativeTag.byteStringToInteger,
    IRNativeTag.sha2_256,
    IRNativeTag.sha3_256,
    IRNativeTag.blake2b_256,
    IRNativeTag.blake2b_224,
    IRNativeTag.keccak_256,
    IRNativeTag.appendString,
    IRNativeTag.equalsString,
    IRNativeTag.encodeUtf8,
    IRNativeTag.mkCons,
    IRNativeTag.nullList,
    IRNativeTag.constrData,
    IRNativeTag.mapData,
    IRNativeTag.listData,
    IRNativeTag.iData,
    IRNativeTag.bData,
    IRNativeTag.equalsData,
    IRNativeTag.mkPairData,
    IRNativeTag.mkNilData,
    IRNativeTag.mkNilPairData,
    IRNativeTag.serialiseData,
    IRNativeTag.dropList,
    IRNativeTag.valueData,
    IRNativeTag.valueContains,
]);

function isImmediateLiteralOrClosure( expr: TirExpr ): boolean
{
    return (
        expr instanceof TirLitIntExpr
        || expr instanceof TirLitTrueExpr
        || expr instanceof TirLitFalseExpr
        || expr instanceof TirLitHexBytesExpr
        || expr instanceof TirLitStrExpr
        || expr instanceof TirLitVoidExpr
        || expr instanceof TirLitUndefExpr
        || expr instanceof TirLitEnumMemberExpr
        || expr instanceof TirFuncExpr
        || expr instanceof TirNativeFunc
    );
}

function isStrictTotalBinaryOp( expr: TirBinaryExpr ): boolean
{
    const operandType = getUnaliased( expr.left.type );
    const isInt = operandType instanceof TirIntT;
    const isBytes = operandType instanceof TirBytesT;
    const isPrimitiveEq = (
        isInt
        || isBytes
        || operandType instanceof TirBoolT
        || operandType instanceof TirStringT
        || isTirDataEncodedType( operandType )
    );
    if( expr instanceof TirEqualExpr || expr instanceof TirNotEqualExpr )
    {
        return isPrimitiveEq;
    }
    if(
        expr instanceof TirAddExpr
        || expr instanceof TirLessThanExpr
        || expr instanceof TirLessThanEqualExpr
        || expr instanceof TirGreaterThanExpr
        || expr instanceof TirGreaterThanEqualExpr
    ) {
        return isInt || isBytes;
    }
    if( expr instanceof TirSubExpr || expr instanceof TirMultExpr )
    {
        return isInt;
    }
    return false;
}

function builtinTagOfCall( call: TirCallExpr, program: TypedProgram ): IRNativeTag | undefined
{
    let fn: TirExpr = call.func;
    while( fn instanceof TirParentesizedExpr ) fn = fn.expr;
    if( fn instanceof TirNativeFunc ) return fn.tag;
    if( fn instanceof TirVariableAccessExpr )
    {
        const entry = program.functions.get( fn.varName );
        if( entry && "ir" in entry )
        {
            const inner = ( entry as any ).ir;
            if( inner && typeof inner.tag === "number" ) return inner.tag as IRNativeTag;
        }
    }
    return undefined;
}

function totalBuiltinMethodReceiver( call: TirCallExpr ): TirExpr | undefined
{
    let fn: TirExpr = call.func;
    while( fn instanceof TirParentesizedExpr ) fn = fn.expr;
    if( !( fn instanceof TirPropAccessExpr ) ) return undefined;
    const method = fn.prop.text;
    const receiverType = getUnaliased( fn.object.type );
    const isList = receiverType instanceof TirListT || receiverType instanceof TirLinearMapT;
    if(
        ( isList && ( method === "prepend" || method === "length" || method === "isEmpty" ) )
        || ( receiverType instanceof TirBytesT && method === "length" )
    ) {
        return fn.object;
    }
    return undefined;
}

/**
 * Returns `true` if `expr` (or any subexpression reachable synchronously without
 * entering an uncalled `TirFuncExpr`) contains a `TirTraceExpr` or `TirTraceIfFalseExpr`.
 */
export function exprContainsTrace( expr: TirExpr, _seen: Set<TirExpr> = new Set() ): boolean
{
    if( _seen.has( expr ) ) return false;
    _seen.add( expr );
    if( expr instanceof TirTraceExpr || expr instanceof TirTraceIfFalseExpr ) return true;
    // Uncalled closure values do not execute their body when evaluated.
    if( expr instanceof TirFuncExpr ) return false;
    if( expr instanceof TirLettedExpr ) return exprContainsTrace( expr.expr, _seen );
    if( expr instanceof TirHoistedExpr ) return exprContainsTrace( expr.expr, _seen );
    if( expr instanceof TirParentesizedExpr ) return exprContainsTrace( expr.expr, _seen );
    if( expr instanceof TirAssertAndContinueExpr )
    {
        return (
            expr.conditions.some( c => exprContainsTrace( c, _seen ) )
            || exprContainsTrace( expr.continuation, _seen )
        );
    }
    if( expr instanceof TirVoidSeqExpr )
    {
        return exprContainsTrace( expr.effectExpr, _seen ) || exprContainsTrace( expr.continuation, _seen );
    }
    if( expr instanceof TirCallExpr )
    {
        return exprContainsTrace( expr.func, _seen ) || expr.args.some( a => exprContainsTrace( a, _seen ) );
    }
    if( expr instanceof TirTernaryExpr )
    {
        return (
            exprContainsTrace( expr.condition, _seen )
            || exprContainsTrace( expr.ifTrue, _seen )
            || exprContainsTrace( expr.ifFalse, _seen )
        );
    }
    if( expr instanceof TirLitNamedObjExpr || expr instanceof TirLitObjExpr )
    {
        return expr.values.some( v => exprContainsTrace( v, _seen ) );
    }
    if( expr instanceof TirLitArrExpr )
    {
        return expr.elems.some( e => exprContainsTrace( e, _seen ) );
    }
    if( isTirBinaryExpr( expr ) )
    {
        return exprContainsTrace( expr.left, _seen ) || exprContainsTrace( expr.right, _seen );
    }
    if(
        expr instanceof TirUnaryExclamation
        || expr instanceof TirUnaryMinus
        || expr instanceof TirUnaryPlus
        || expr instanceof TirUnaryTilde
    ) {
        return exprContainsTrace( expr.operand, _seen );
    }
    if( expr instanceof TirToDataExpr ) return exprContainsTrace( expr.expr, _seen );
    if( expr instanceof TirFromDataExpr ) return exprContainsTrace( expr.dataExpr, _seen );
    return false;
}

/**
 * Peels provably total, strict outer expression shells (struct literals, array
 * literals, `toData`, no-op data casts, strict total arithmetic/comparison ops,
 * total builtins) out of a `void <expr>;` statement, returning the ordered list
 * of remaining subexpressions whose effects must still be evaluated.
 *
 * When `postExpressify === false` (before `expressify` runs), bare
 * `TirVariableAccessExpr` nodes are NEVER dropped because they may refer to
 * lazy `const` bindings (`TirLettedExpr`) whose initializers can fail or trace.
 *
 * When `postExpressify === true` (after `expressifyVars` has substituted local
 * `const`s with `TirLettedExpr`s), any subexpression proven total and trace-free
 * by `exprCannotFail && !exprContainsTrace` is dropped completely (zero runtime cost).
 */
export function extractVoidEffects(
    expr: TirExpr,
    program: TypedProgram,
    postExpressify: boolean
): TirExpr[]
{
    if( postExpressify )
    {
        if( exprCannotFail( expr, program ) && !exprContainsTrace( expr ) )
        {
            return [];
        }
    }
    else
    {
        if( isImmediateLiteralOrClosure( expr ) ) return [];
    }

    if( expr instanceof TirParentesizedExpr )
    {
        return extractVoidEffects( expr.expr, program, postExpressify );
    }

    // Never unwrap TirLettedExpr / TirHoistedExpr into sub-effects (could duplicate
    // side-effecting subexpressions if the letted binding is shared elsewhere).
    if( expr instanceof TirLettedExpr || expr instanceof TirHoistedExpr )
    {
        return [ expr ];
    }

    if( expr instanceof TirVariableAccessExpr )
    {
        // Post-expressify variable access is a function parameter (already evaluated);
        // handled by `exprCannotFail` above. Pre-expressify it may be a lazy const.
        return postExpressify ? [] : [ expr ];
    }

    if( expr instanceof TirLitNamedObjExpr || expr instanceof TirLitObjExpr )
    {
        const out: TirExpr[] = [];
        for( const v of expr.values )
        {
            out.push( ...extractVoidEffects( v, program, postExpressify ) );
        }
        return out;
    }

    if( expr instanceof TirLitArrExpr )
    {
        const out: TirExpr[] = [];
        for( const elem of expr.elems )
        {
            out.push( ...extractVoidEffects( elem, program, postExpressify ) );
        }
        return out;
    }

    if( expr instanceof TirToDataExpr )
    {
        return extractVoidEffects( expr.expr, program, postExpressify );
    }

    if( expr instanceof TirFromDataExpr && isTirDataEncodedType( expr.type ) )
    {
        return extractVoidEffects( expr.dataExpr, program, postExpressify );
    }

    if(
        expr instanceof TirUnaryExclamation
        || expr instanceof TirUnaryMinus
        || expr instanceof TirUnaryPlus
        || expr instanceof TirUnaryTilde
    ) {
        return extractVoidEffects( expr.operand, program, postExpressify );
    }

    if( isTirBinaryExpr( expr ) )
    {
        if( isStrictTotalBinaryOp( expr ) )
        {
            return [
                ...extractVoidEffects( expr.left, program, postExpressify ),
                ...extractVoidEffects( expr.right, program, postExpressify ),
            ];
        }
        if( expr instanceof TirLogicalAndExpr || expr instanceof TirLogicalOrExpr )
        {
            // Right-hand side is lazy: only drop it if it is provably effect-free.
            const rightEffects = extractVoidEffects( expr.right, program, postExpressify );
            if( rightEffects.length === 0 )
            {
                return extractVoidEffects( expr.left, program, postExpressify );
            }
            return [ expr ];
        }
        return [ expr ];
    }

    if( expr instanceof TirTernaryExpr )
    {
        const trueEffects = extractVoidEffects( expr.ifTrue, program, postExpressify );
        const falseEffects = extractVoidEffects( expr.ifFalse, program, postExpressify );
        if( trueEffects.length === 0 && falseEffects.length === 0 )
        {
            return extractVoidEffects( expr.condition, program, postExpressify );
        }
        return [ expr ];
    }

    if( expr instanceof TirCallExpr )
    {
        const tag = builtinTagOfCall( expr, program );
        if( tag !== undefined && VOID_SHELL_TOTAL_BUILTINS.has( tag ) )
        {
            const out: TirExpr[] = [];
            for( const arg of expr.args )
            {
                out.push( ...extractVoidEffects( arg, program, postExpressify ) );
            }
            return out;
        }
        const receiver = totalBuiltinMethodReceiver( expr );
        if( receiver !== undefined )
        {
            const out = extractVoidEffects( receiver, program, postExpressify );
            for( const arg of expr.args )
            {
                out.push( ...extractVoidEffects( arg, program, postExpressify ) );
            }
            return out;
        }
    }

    return [ expr ];
}
