import { SourceRange } from "../../Source/SourceRange";
import { VarDecl } from "../statements/declarations/VarDecl/VarDecl";
import { HasSourceRange } from "../HasSourceRange";
import { PebbleExpr } from "./PebbleExpr";
import { LitIntExpr } from "./litteral/LitIntExpr";

export class CaseExpr
    implements HasSourceRange
{
    constructor(
        public matchExpr: PebbleExpr,
        public cases: CaseExprMatcher[],
        public wildcardCase: CaseWildcardMatcher | undefined,
        readonly range: SourceRange,
    ) {}
}

/**
 * what an `is` arm matches: a deconstruction (`is Some{ value } =>`, `is Apple =>`)
 * or, on an `int`, an integer literal (`is 3 =>`)
 */
export type CaseExprPattern = VarDecl | LitIntExpr;

export class CaseExprMatcher
    implements HasSourceRange
{
    constructor(
        readonly pattern: CaseExprPattern,
        public body: PebbleExpr,
        readonly range: SourceRange,
    ) {}
}

export class CaseWildcardMatcher
    implements HasSourceRange
{
    constructor(
        public body: PebbleExpr,
        readonly range: SourceRange,
    ) {}
}