import { SourceRange } from "../../Source/SourceRange";
import { VarDecl } from "./declarations/VarDecl/VarDecl";
import { PebbleExpr } from "../expr/PebbleExpr";
import { LitIntExpr } from "../expr/litteral/LitIntExpr";
import { HasSourceRange } from "../HasSourceRange";
import { BodyStmt } from "./PebbleStmt";
import { BlockStmt } from "./BlockStmt";

export class MatchStmt
    implements HasSourceRange
{
    constructor(
        public matchExpr: PebbleExpr,
        public cases: MatchStmtCase[],
        public elseCase: MatchStmtElseCase | undefined,
        readonly range: SourceRange,
    ) {}
}

/**
 * what a `when` arm matches: a deconstruction (`when Some{ value }:`, `when Apple:`)
 * or, on an `int`, an integer literal (`when 3:`)
 */
export type MatchStmtPattern = VarDecl | LitIntExpr;

export class MatchStmtCase
    implements HasSourceRange
{
    constructor(
        readonly pattern: MatchStmtPattern,
        public body: BodyStmt,
        readonly range: SourceRange,
    ) {}

    bodyBlockStmt(): BlockStmt {
        if( this.body instanceof BlockStmt )
            return this.body;
        return new BlockStmt( [ this.body ], this.body.range );
    }
}

export class MatchStmtElseCase
    implements HasSourceRange
{
    constructor(
        public body: BodyStmt,
        readonly range: SourceRange,
    ) {}

    bodyBlockStmt(): BlockStmt {
        if( this.body instanceof BlockStmt )
            return this.body;
        return new BlockStmt( [ this.body ], this.body.range );
    }
}