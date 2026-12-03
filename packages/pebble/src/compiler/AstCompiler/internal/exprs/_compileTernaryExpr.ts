import { TernaryExpr } from "../../../../ast/nodes/expr/TernaryExpr";
import { DiagnosticCode } from "../../../../diagnostics/diagnosticMessages.generated";
import { TirFailExpr } from "../../../tir/expressions/TirFailExpr";
import { TirLitFailExpr } from "../../../tir/expressions/litteral/TirLitFailExpr";
import { TirTernaryExpr } from "../../../tir/expressions/TirTernaryExpr";
import { TirType } from "../../../tir/types/TirType";
import { canAssignTo } from "../../../tir/types/utils/canAssignTo";
import { fitToType } from "../../utils/fitToType";
import { AstCompilationCtx } from "../../AstCompilationCtx";
import { applyNarrowingsToScope, extractIsNarrowings } from "../../utils/extractIsNarrowings";
import { _compileExpr } from "./_compileExpr";

export function _compileTernaryExpr(
    ctx: AstCompilationCtx,
    expr: TernaryExpr,
    typeHint: TirType | undefined
): TirTernaryExpr | undefined
{
    const bool_t = ctx.program.stdTypes.bool;

    const cond = _compileExpr( ctx, expr.condition, bool_t );
    if( !cond ) return undefined;
    if( !canAssignTo( cond.type, bool_t ) ) return ctx.error(
        DiagnosticCode.Type_0_is_not_assignable_to_type_1,
        expr.condition.range, cond.type.toString(), bool_t.toString()
    );

    const thenCtx = ctx.newBranchChildScope();
    applyNarrowingsToScope( thenCtx.scope, extractIsNarrowings( cond, true ) );
    const compiledThen = _compileExpr( thenCtx, expr.ifTrue, typeHint );
    if( !compiledThen ) return undefined;

    // an arm that is `fail` has no value: the expression is of the type of the other arm
    // (of the hint, when both fail), and the arm is a failure of that type
    const thenFails = compiledThen instanceof TirLitFailExpr;

    const elseCtx = ctx.newBranchChildScope();
    applyNarrowingsToScope( elseCtx.scope, extractIsNarrowings( cond, false ) );
    const compiledElse = _compileExpr( elseCtx, expr.ifFalse, thenFails ? typeHint : compiledThen.type );
    if( !compiledElse ) return undefined;
    const elseFails = compiledElse instanceof TirLitFailExpr;

    const returnType = !thenFails ? compiledThen.type : !elseFails ? compiledElse.type : typeHint;
    if( !returnType ) return ctx.error(
        DiagnosticCode.Cannot_infer_return_type_Try_to_make_the_type_explicit,
        expr.range
    );

    const thenExpr = thenFails ? new TirFailExpr( undefined, returnType, compiledThen.range ) : compiledThen;

    // both arms are one type: the first's
    const elseExpr = elseFails ? new TirFailExpr( undefined, returnType, compiledElse.range ) : fitToType( compiledElse, returnType );
    if( !elseExpr ) return ctx.error(
        DiagnosticCode.Type_0_is_not_assignable_to_type_1,
        expr.ifFalse.range, compiledElse.type.toString(), returnType.toString()
    );

    return new TirTernaryExpr(
        cond,
        thenExpr,
        elseExpr,
        returnType,
        expr.range
    );
}