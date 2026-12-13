import { SourceRange } from "../../../ast/Source/SourceRange";
import { IRApp } from "../../../IR/IRNodes/IRApp";
import { IRFunc } from "../../../IR/IRNodes/IRFunc";
import type { IRTerm } from "../../../IR/IRTerm";
import { mergeSortedStrArrInplace } from "../../../utils/array/mergeSortedStrArrInplace";
import { TirType } from "../types/TirType";
import { ITirExpr } from "./ITirExpr";
import { TirExpr } from "./TirExpr";
import { ToIRTermCtx } from "./ToIRTermCtx";

/**
 * Strictly sequences `effectExpr` before `continuation` via a CBV application
 * `((_void) => continuation)(effectExpr)`.
 *
 * Emitted by `expressify` for `TirVoidStmt` when `effectExpr` is not provably
 * pure/total and trace-free, so its failure/trace side effects execute before
 * `continuation` and its value is discarded without `chooseUnit` or `v == v`.
 */
export class TirVoidSeqExpr
    implements ITirExpr
{
    get type(): TirType { return this.continuation.type; }

    constructor(
        public effectExpr: TirExpr,
        public continuation: TirExpr,
        readonly range: SourceRange,
    ) {}

    toString(): string
    {
        return `(void ${this.effectExpr.toString()}; ${this.continuation.toString()})`;
    }
    pretty( indent: number ): string
    {
        const singleIndent = "  ";
        const indent_base = singleIndent.repeat( indent );
        const indent_1 = indent_base + singleIndent;

        return (
            `(void` +
            `\n${indent_1}${this.effectExpr.pretty( indent + 1 )}` +
            `\n${indent_1}${this.continuation.pretty( indent + 1 )}` +
            `\n${indent_base})`
        );
    }

    clone(): TirExpr
    {
        return new TirVoidSeqExpr(
            this.effectExpr.clone(),
            this.continuation.clone(),
            this.range.clone()
        );
    }

    deps(): string[]
    {
        return mergeSortedStrArrInplace(
            this.effectExpr.deps(),
            this.continuation.deps()
        );
    }

    get isConstant(): boolean { return this.effectExpr.isConstant && this.continuation.isConstant; }

    toIR( ctx: ToIRTermCtx ): IRTerm
    {
        const effectIR = this.effectExpr.toIR( ctx );
        const contIR = this.continuation.toIR( ctx );
        return new IRApp(
            new IRFunc( [ Symbol( "_void" ) ], contIR ),
            effectIR
        );
    }
}
