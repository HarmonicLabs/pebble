import { SourceRange } from "../../Source/SourceRange";
import { PebbleExpr } from "../expr/PebbleExpr";
import { HasSourceRange } from "../HasSourceRange";

export class VoidStmt
    implements HasSourceRange
{
    constructor(
        /** expression evaluated for side effects (errors/traces), result discarded */
        public expr: PebbleExpr,
        readonly range: SourceRange,
    ) {}
}
