import { SourceRange } from "../../../ast/Source/SourceRange";
import { mergeSortedStrArrInplace } from "../../../utils/array/mergeSortedStrArrInplace";
import { TirExpr } from "../expressions/TirExpr";
import { ITirStmt, TirStmt } from "./TirStmt";

export class TirWhileStmt
    implements ITirStmt
{
    constructor(
        readonly condition: TirExpr,
        public body: TirStmt,
        readonly range: SourceRange,
    ) {}

    toString(): string
    {
        return (
            `while( ${this.condition.toString()} ) ` +
            this.body.toString()
        );
    }
    pretty( indent: number ): string
    {
        const singleIndent = "  ";
        const indent_base = singleIndent.repeat( indent );
        const indent_0 = "\n" + indent_base;
        const indent_1 = indent_0 + singleIndent;
        return (
            `while(` +
            indent_1 + this.condition.pretty( indent + 1 ) +
            `${indent_0}) ` +
            this.body.pretty( indent )
        );
    }

    definitelyTerminates(): boolean
    {
        return this.body.definitelyTerminates();
    }
    
    deps(): string[]
    {
        // sorted, each name once, as every `deps()` gives them: the block holding this
        // statement takes its own variables out of them by a binary search. Its condition's
        // names, then its body's, was out of order when the body read a name sorting before
        // one the condition read, and a variable of the block was taken for one read from
        // outside it (PEBBLE_BUGS 96)
        const deps = this.condition.deps().slice().sort();
        mergeSortedStrArrInplace( deps, this.body.deps().slice().sort() );
        return deps;
    }
}