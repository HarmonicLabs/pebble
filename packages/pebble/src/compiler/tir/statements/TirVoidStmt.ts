import { SourceRange } from "../../../ast/Source/SourceRange";
import { TirExpr } from "../expressions/TirExpr";
import { TirFailExpr } from "../expressions/TirFailExpr";
import { ITirStmt } from "./TirStmt";

export class TirVoidStmt
    implements ITirStmt
{
    constructor(
        public expr: TirExpr,
        readonly range: SourceRange,
    ) {}

    toString(): string
    {
        return `void ${this.expr.toString()}`;
    }
    pretty( indent: number ): string
    {
        return `void ${this.expr.pretty( indent )}`;
    }

    definitelyTerminates(): boolean
    {
        return this.expr instanceof TirFailExpr;
    }

    deps(): string[]
    {
        return this.expr.deps();
    }
}
