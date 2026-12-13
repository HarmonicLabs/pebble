import { VoidStmt } from "../../../../ast/nodes/statements/VoidStmt";
import { TirVoidStmt } from "../../../tir/statements/TirVoidStmt";
import { AstCompilationCtx } from "../../AstCompilationCtx";
import { _compileExpr } from "../exprs/_compileExpr";

export function _compileVoidStmt(
    ctx: AstCompilationCtx,
    stmt: VoidStmt
): [ TirVoidStmt ] | undefined
{
    const expr = _compileExpr( ctx, stmt.expr, undefined );
    if( !expr ) return undefined;

    return [ new TirVoidStmt( expr, stmt.range ) ];
}
