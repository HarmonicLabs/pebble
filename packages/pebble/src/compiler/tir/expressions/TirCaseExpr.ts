import { HasSourceRange } from "../../../ast/nodes/HasSourceRange";
import { SourceRange } from "../../../ast/Source/SourceRange";
import { prettyIRInline, prettyIRText } from "../../../IR";
import { IRApp, _ir_apps } from "../../../IR/IRNodes/IRApp";
import { IRCase } from "../../../IR/IRNodes/IRCase";
import { IRConst } from "../../../IR/IRNodes/IRConst";
import { IRDelayed } from "../../../IR/IRNodes/IRDelayed";
import { IRError } from "../../../IR/IRNodes/IRError";
import { IRForced } from "../../../IR/IRNodes/IRForced";
import { IRFunc } from "../../../IR/IRNodes/IRFunc";
import { IRLetted } from "../../../IR/IRNodes/IRLetted";
import { IRNative } from "../../../IR/IRNodes/IRNative";
import { IRVar } from "../../../IR/IRNodes/IRVar";
import type { IRTerm } from "../../../IR/IRTerm";
import { failRangeOfDropped, irMeta } from "../../../IR/sourceMap/irRanges";
import { prependTracePoints, tracePointsOfDropped } from "../../../IR/sourceMap/irTraces";
import { _ir_lazyIfThenElse } from "../../../IR/tree_utils/_ir_lazyIfThenElse";
import { _ir_let, _ir_let_sym } from "../../../IR/tree_utils/_ir_let";
import { filterSortedStrArrInplace } from "../../../utils/array/filterSortedStrArrInplace";
import { mergeSortedStrArrInplace } from "../../../utils/array/mergeSortedStrArrInplace";
import { TirNamedDeconstructVarDecl } from "../statements/TirVarDecl/TirNamedDeconstructVarDecl";
import { TirSimpleVarDecl } from "../statements/TirVarDecl/TirSimpleVarDecl";
import { TirDataOptT } from "../types/TirNativeType/native/Optional/data";
import { TirSopOptT } from "../types/TirNativeType/native/Optional/sop";
import { TirDataStructType, TirSoPStructType } from "../types/TirStructType";
import { TirEnumType } from "../types/TirEnumType";
import { TirIntT } from "../types/TirNativeType/native/int";
import { TirType } from "../types/TirType";
import { getUnaliased } from "../types/utils/getUnaliased";
import { ITirExpr } from "./ITirExpr";
import { TirExpr } from "./TirExpr";
import { _inlineFromData } from "./TirFromDataExpr";
import { ToIRTermCtx } from "./ToIRTermCtx";

export class TirCaseExpr
    implements ITirExpr
{
    private readonly _creationStack: string | undefined;
    constructor(
        public matchExpr: TirExpr,
        readonly cases: TirCaseMatcher[],
        readonly wildcardCase: TirWildcardCaseMatcher | undefined,
        readonly type: TirType,
        readonly range: SourceRange,
    ) {
        // this._creationStack = (new Error()).stack;
    }

    toString(): string
    {
        const casesStr = this.cases.map( c =>
            `is ${c.pattern.toString()} => ${c.body.toString()}`
        ).join(" ");

        const wildcardStr = this.wildcardCase
            ? `else ${this.wildcardCase.body.toString()}`
            : "";

        return `(case ${this.matchExpr.toString()} ${casesStr} ${wildcardStr})`;
    }

    pretty( indent: number ): string
    {
        const singleIndent = "  ";
        const indent_base = singleIndent.repeat(indent);
        const indent_0 = "\n" + indent_base;
        const indent_1 = indent_0 + singleIndent;

        const casesPart = this.cases.map(
            c => `${indent_1}is ${c.pattern.pretty(indent + 1)} => ${c.body.pretty(indent + 1)}`
        ).join("");

        const wildcardPart = this.wildcardCase
            ? `${indent_1}else ${this.wildcardCase.body.pretty(indent + 1)}`
            : "";

        return (
            `(case ${this.matchExpr.pretty(indent + 1)}` +
            casesPart +
            wildcardPart +
            `${indent_0})`
        );
    }

    /// @ts-ignore Return type annotation circularly references itself.
    clone(): TirExpr
    {
        return new TirCaseExpr(
            this.matchExpr.clone(),
            this.cases.map( c => new TirCaseMatcher(
                c.pattern, c.body.clone(), c.range.clone()
            )),
            this.wildcardCase ? new TirWildcardCaseMatcher(
                this.wildcardCase.body.clone(),
                this.wildcardCase.range.clone()
            ) : undefined,
            this.type.clone(),
            this.range.clone()
        );
    }

    deps(): string[]
    {
        const deps: string[] = this.matchExpr.deps();
        for( const matcher of this.cases ) {
            mergeSortedStrArrInplace( deps, matcher.deps() );
        }
        if( this.wildcardCase ) mergeSortedStrArrInplace( deps, this.wildcardCase.deps() );
        return deps;
    }

    get isConstant(): boolean { return false }

    toIR( ctx: ToIRTermCtx ): IRTerm
    {
        // console.log( this.pretty(2) );
        const matchExprType = getUnaliased( this.matchExpr.type );
        if(
            matchExprType instanceof TirSoPStructType
            || matchExprType instanceof TirSopOptT
        ) return this._sopStructToIR( matchExprType, ctx );

        if(
            matchExprType instanceof TirDataStructType
            && matchExprType.untagged
        ) return this._untaggedDataStructToIR( matchExprType, ctx );

        if(
            matchExprType instanceof TirDataStructType
            || matchExprType instanceof TirDataOptT
        ) return this._dataStructToIR( matchExprType, ctx );

        if( matchExprType instanceof TirEnumType )
        return this._enumToIR( matchExprType, ctx );

        if( matchExprType instanceof TirIntT )
        return this._intToIR( ctx );

        console.error( this );
        throw new Error(
            "`case` expressions are only supported on Sum-of-Products or Data Struct types; got: "
            + this.matchExpr.type.toString()
        );
    }

    /**
     * Lowers a `case` over an untagged data struct (single constructor;
     * runtime form is `listData(fields)`). No constructor dispatch is
     * needed — there's only one possible ctor — so the lowering is just
     * "find the matching arm (or wildcard), extract any bound fields, run
     * the body".
     */
    /**
     * sourcemaps: `caseIR` lost the failing branches `dropped` (a value with no branch fails
     * just the same): failing there is the failure they stood for, or else no arm matching
     */
    private _withFailRange( caseIR: IRTerm, dropped: IRTerm[] ): IRTerm
    {
        if( dropped.length === 0 ) return caseIR;
        const failRange = failRangeOfDropped( dropped, this.range );
        if( failRange !== undefined ) irMeta( caseIR ).failRange = failRange;
        // the traces removed from the dropped branches (`removeTraces`) run when the case fails
        // for them; `dropped` lists them from the last branch back
        const kept = caseIR instanceof IRCase ? caseIR.continuations.length : -1;
        prependTracePoints( caseIR, tracePointsOfDropped( dropped.map( ( term, k ) => ({
            term,
            branch: kept < 0 ? -1 : kept + dropped.length - 1 - k
        }))));
        return caseIR;
    }

    private _untaggedDataStructToIR(
        matchExprType: TirDataStructType,
        ctx: ToIRTermCtx
    ): IRTerm
    {
        if( matchExprType.constructors.length !== 1 ) {
            throw new Error(
                "untagged data struct must have exactly one constructor"
            );
        }
        const ctor = matchExprType.constructors[0];

        const wildcardBodyIR = this.wildcardCase?.body.toIR( ctx ) ?? new IRError();

        const matchedArm = this.cases.find(
            c => c.pattern.constrName === ctor.name
        );
        if( !matchedArm ) {
            // no matching arm: just run the wildcard body (the scrutinee is
            // evaluated for side-effects via `unListData` only if any field
            // would have been bound; here, nothing).
            return wildcardBodyIR;
        }

        const pattern = matchedArm.pattern;
        const usedFields = ctor.fields
            .map( ( f, idx ) => ({ name: f.name, type: f.type, idx }))
            .filter( f => pattern.fields.has( f.name ));

        // 0 bound fields → just run the body; no extraction.
        if( usedFields.length === 0 ) return matchedArm.body.toIR( ctx );

        // fields-list = unListData(scrutinee), bound once and reused via
        // IRLetted so the let-handling pass elides or shares as appropriate.
        const fieldsListLetted = new IRLetted(
            Symbol("untaggedFields"),
            _ir_apps(
                IRNative.unListData,
                this.matchExpr.toIR( ctx )
            )
        );

        const branchCtx = ctx.newChild();

        // bind each used field with a let in declaration order.
        // sort by ctor field index and step incrementally along a shared
        // tailList spine so multi-field extraction takes O(maxIdx) tailLists
        // instead of O(sum(idx)).
        usedFields.sort( ( a, b ) => a.idx - b.idx );

        const bindings: { sym: symbol, extract: IRTerm }[] = [];
        let curListExpr: () => IRTerm = () => fieldsListLetted.clone();
        let curIdx = 0;
        for( let k = 0; k < usedFields.length; k++ ) {
            const f = usedFields[k];
            const varDecl = pattern.fields.get( f.name );
            if(!( varDecl instanceof TirSimpleVarDecl ))
                throw new Error("case pattern not expressified.");
            const sym = branchCtx.defineVar( varDecl.name, varDecl );
            const delta = f.idx - curIdx;
            const hasMoreFields = k + 1 < usedFields.length;
            let listAtField: IRTerm;
            if( delta === 0 ) {
                listAtField = curListExpr();
            } else {
                const dropped = _ir_apps(
                    IRNative.dropList,
                    IRConst.int( delta ),
                    curListExpr()
                );
                if( hasMoreFields ) {
                    const tailSym = Symbol(`fields_t${f.idx}`);
                    bindings.push({ sym: tailSym, extract: dropped });
                    curListExpr = () => new IRVar( tailSym );
                    curIdx = f.idx;
                    listAtField = new IRVar( tailSym );
                } else {
                    listAtField = dropped;
                }
            }
            bindings.push({
                sym,
                extract: _inlineFromData(
                    f.type,
                    _ir_apps( IRNative.headList, listAtField )
                )
            });
        }

        // build nested let-bindings around the body
        let result: IRTerm = matchedArm.body.toIR( branchCtx );
        for( let i = bindings.length - 1; i >= 0; i-- ) {
            const { sym, extract } = bindings[i];
            result = _ir_let_sym( sym, extract, result );
        }
        return result;
    }

    private _enumToIR(
        enumType: TirEnumType,
        ctx: ToIRTermCtx
    ): IRTerm
    {
        const wildcardBodyIR = this.wildcardCase?.body.toIR( ctx ) ?? new IRError();
        const branches: IRTerm[] = enumType.members.map( memberName => {
            const branch = this.cases.find(
                c => c.pattern.constrName === memberName
            );
            // CLONE per slot: IR nodes are single-parent (in-place mutation)
            return branch ? branch.body.toIR( ctx ) : wildcardBodyIR.clone();
        });

        const dropped: IRTerm[] = [];
        while( branches.length > 0 && branches[ branches.length - 1 ] instanceof IRError )
            dropped.push( branches.pop()! );

        return branches.length > 0
            ? this._withFailRange( new IRCase( this.matchExpr.toIR( ctx ), branches ), dropped )
            : new IRError();
    }

    /**
     * `case` / `match` over an `int`: the arms are integer literals, the `else` arm takes every
     * other integer.
     *
     * UPLC's `case` takes the integer `n` as it takes the constructor of index `n` with no
     * fields. So arms on integers close to each other are the branches of one table,
     *
     *     case n [ body_0, body_1, ..., body_highest ]
     *
     * which is one step whatever `n` is, where comparing takes one `equalsInteger` per arm:
     *
     * - an integer in the table that no arm names runs the `else` arm;
     * - `case` fails for an `n` that is negative or past the last branch. When the `else` arm
     *   does nothing but fail, that is the `else` arm, and the table is all there is. When it
     *   does something, `n` is checked to be in the table first, and the `else` arm takes the
     *   rest;
     * - a table that would not start near 0 (`is 48 => ... is 57 =>`), or with negative
     *   integers, is indexed by the distance from the lowest of them;
     * - integers too far apart for a table (`maxIntCaseTableLength`) are compared one by one, in
     *   the order of the arms; and so are one or two arms with an `else` arm that does
     *   something, which the check of the range would cost more than (`MIN_ARMS_OF_CHECKED_TABLE`).
     */
    private _intToIR( ctx: ToIRTermCtx ): IRTerm
    {
        const elseIR: IRTerm = this.wildcardCase?.body.toIR( ctx ) ?? new IRError();
        const arms = this.cases.map( ({ pattern, body }) => ({
            value: intOfCasePattern( pattern ),
            ir: body.toIR( ctx )
        }));
        const scrutinee = this.matchExpr.toIR( ctx );

        if( arms.length === 0 ) return elseIR;

        let lowest = arms[0].value;
        let highest = arms[0].value;
        for( const { value } of arms )
        {
            if( value < lowest ) lowest = value;
            if( value > highest ) highest = value;
        }

        const maxLength = BigInt( maxIntCaseTableLength( arms.length ) );
        // indexing by the integer itself costs nothing: by its distance from the lowest only
        // when the table would not fit otherwise
        const base = lowest >= 0n && highest < maxLength ? 0n : lowest;
        const length = highest - base + 1n;

        // the `else` arm only fails, and so does `case` for an integer with no branch
        const elseOnlyFails = elseIR instanceof IRError;

        if(
            length > maxLength
            || ( !elseOnlyFails && arms.length < MIN_ARMS_OF_CHECKED_TABLE )
        ) return this._intChainToIR( scrutinee, arms, elseIR );

        const index: IRTerm = base === 0n
            ? scrutinee
            : _ir_apps( IRNative.subtractInteger, scrutinee, IRConst.int( base ) );

        const armOfSlot = new Map<number, IRTerm>();
        for( const { value, ir } of arms ) armOfSlot.set( Number( value - base ), ir );
        const nSlots = Number( length );
        const nGaps = nSlots - arms.length;

        // no check of the range: the table is all there is. Every arm keeps its branch, also
        // one that only fails, so that a missing branch is always the `else` arm
        if( elseOnlyFails )
        {
            const branches: IRTerm[] = new Array( nSlots );
            // CLONE per slot: IR nodes are single-parent (in-place mutation)
            for( let i = 0; i < nSlots; i++ ) branches[i] = armOfSlot.get( i ) ?? elseIR.clone();

            const caseIR = new IRCase( index, branches );
            // sourcemaps: failing there is the `else` arm failing, with the trace removed from it
            const failRange = failRangeOfDropped( [ elseIR ], this.range );
            if( failRange !== undefined ) irMeta( caseIR ).failRange = failRange;
            prependTracePoints( caseIR, tracePointsOfDropped([{ term: elseIR, branch: -1 }]) );
            return caseIR;
        }

        // the `else` arm is written once for what is out of the table, and once per integer in
        // the table with no arm: more than once, it is one delayed term, forced where it runs
        const shareElse = nGaps > 0 && !( elseIR instanceof IRConst || elseIR instanceof IRVar );
        const elseSym = Symbol("caseElse");
        let elseWritten = false;
        const elseArm = (): IRTerm => {
            if( shareElse ) return new IRForced( new IRVar( elseSym ) );
            if( !elseWritten ) { elseWritten = true; return elseIR; }
            return elseIR.clone();
        };

        // the index is read three times
        const bindIndex = !( index instanceof IRVar );
        const indexSym = Symbol("caseIndex");
        const indexVar = (): IRTerm => bindIndex ? new IRVar( indexSym ) : index.clone();

        const branches: IRTerm[] = new Array( nSlots );
        for( let i = 0; i < nSlots; i++ ) branches[i] = armOfSlot.get( i ) ?? elseArm();

        const inTable = _ir_lazyIfThenElse(
            _ir_apps( IRNative.lessThanEqualInteger, IRConst.int( 0 ), indexVar() ),
            _ir_apps( IRNative.lessThanInteger, indexVar(), IRConst.int( nSlots ) ),
            IRConst.bool( false )
        );

        let result: IRTerm = _ir_lazyIfThenElse(
            inTable,
            new IRCase( indexVar(), branches ),
            elseArm()
        );
        if( bindIndex ) result = _ir_let_sym( indexSym, index, result );
        if( shareElse ) result = _ir_let_sym( elseSym, new IRDelayed( elseIR ), result );
        return result;
    }

    /** `_intToIR` for integers too far apart for a table: `n == a ? body_a : n == b ? body_b : ... : else` */
    private _intChainToIR(
        scrutinee: IRTerm,
        arms: { value: bigint, ir: IRTerm }[],
        elseIR: IRTerm
    ): IRTerm
    {
        const bindScrutinee = !( scrutinee instanceof IRVar );
        const scrutineeSym = Symbol("caseInt");
        const scrutineeVar = (): IRTerm => bindScrutinee ? new IRVar( scrutineeSym ) : scrutinee.clone();

        let result: IRTerm = elseIR;
        for( let i = arms.length - 1; i >= 0; i-- )
        {
            result = _ir_lazyIfThenElse(
                _ir_apps( IRNative.equalsInteger, scrutineeVar(), IRConst.int( arms[i].value ) ),
                arms[i].ir,
                result
            );
        }
        return bindScrutinee ? _ir_let_sym( scrutineeSym, scrutinee, result ) : result;
    }

    private _sopStructToIR(
        matchExprType: TirSoPStructType | TirSopOptT,
        ctx: ToIRTermCtx
    ): IRTerm
    {
        if( matchExprType instanceof TirSopOptT )
        {
            const wildcardBodyIR = this.wildcardCase?.body.toIR( ctx ) ?? new IRError();

            const someBranchCtx = ctx.newChild();
            const someBranch = this.cases.find(
                c => c.pattern.constrName === "Some"
            );
            let someBranchVarSym: symbol = Symbol("some_value_unused");
            let someValueType: TirType | undefined = undefined;
            if( someBranch ) {
                const varDecl = someBranch.pattern.fields.values().next().value;
                if( varDecl === undefined ) {
                    // `Some{}`: the arm matches the constructor and binds
                    // nothing. The payload is still the handler's argument,
                    // so the arm's scope introduces it, unused — as a struct
                    // arm does for the fields its pattern leaves out.
                    someBranchVarSym = someBranchCtx.pushUnusedVar();
                }
                else {
                    if(!( varDecl instanceof TirSimpleVarDecl ))
                    throw new Error("case pattern not expressified.");
                    someBranchVarSym = someBranchCtx.defineVar( varDecl.name, varDecl );
                    someValueType = varDecl.type;
                }
            }
            const someBranchIR = someBranch?.body.toIR( someBranchCtx ) ?? wildcardBodyIR.clone();

            const noneBranchIR = this.cases.find(
                c => c.pattern.constrName === "None"
            )?.body.toIR( ctx ) ?? wildcardBodyIR.clone();

            // The SoP Optional wraps raw data values from lookups;
            // apply _inlineFromData to convert to the expected native type
            // (e.g., unMapData for LinearMap values)
            const rawValueSym = Symbol("sop_opt_raw_value");
            const someHandler: IRTerm = someValueType
                ? new IRFunc([ rawValueSym ],
                    new IRApp(
                        new IRFunc([ someBranchVarSym ], someBranchIR ),
                        _inlineFromData( someValueType, new IRVar( rawValueSym ) )
                    )
                )
                : new IRFunc([ someBranchVarSym ], someBranchIR );

            return new IRCase(
                this.matchExpr.toIR( ctx ), [
                    // Some{ value }
                    someHandler,
                    // None
                    noneBranchIR
                ]
            );
        }

        // TirSopStructType
        const wildcardBodyIR = this.wildcardCase?.body.toIR( ctx ) ?? new IRError();

        // For narrowed SoP types, `matchExprType.constructors` may be a strict
        // subset of the runtime universe. The IRCase branch array must be
        // indexed by runtime (parent) ctor index, so we build it sized to the
        // largest parent index we know about and fill missing slots with the
        // wildcard / IRError.
        const sopType = matchExprType instanceof TirSopOptT ? undefined : matchExprType;
        const sopParentIdxs = sopType?.narrowedFromParentCtorIdxs;
        const localBranches: IRTerm[] = matchExprType.constructors.map(
            (ctor, ctorIdx) => {

                const nFields = ctor.fields.length;

                const branchCtx = ctx.newChild();
                const branch = this.cases.find(
                    c => c.pattern.constrName === ctor.name
                );

                if( !branch ) {
                    // CLONE per slot: IR nodes are single-parent (in-place mutation)
                    if( nFields <= 0 ) return wildcardBodyIR.clone();

                    const introducedVars = Array( nFields ).fill(0).map(() => branchCtx.pushUnusedVar() );
                    return new IRFunc( introducedVars, wildcardBodyIR.clone() );
                }

                const pattern = branch.pattern;
                const introducedVars: symbol[] = new Array( nFields );
                for( let i = 0; i < nFields; i++ ) {
                    const field = ctor.fields[i];
                    const varDecl = pattern.fields.get( field.name );
                    if( !varDecl ) {
                        // increment debrujin
                        // variable is still introduced, even if unused
                        introducedVars[i] = branchCtx.pushUnusedVar();
                        continue;
                    }
                    if(!(varDecl instanceof TirSimpleVarDecl ))
                    throw new Error("case pattern not expressified.");

                    introducedVars[i] = branchCtx.defineVar( varDecl.name, varDecl );
                }

                // console.log( nFields, introducedVars, branchCtx.allVariables() );

                if( nFields <= 0 ) return branch.body.toIR( branchCtx );

                return new IRFunc( introducedVars, branch.body.toIR( branchCtx ) );
            }
        );

        // Map local branches into runtime-indexed slots. For un-narrowed types
        // this is identity.
        let branches: IRTerm[];
        if( sopParentIdxs )
        {
            const maxParent = sopParentIdxs.reduce( ( m, x ) => x > m ? x : m, -1 );
            branches = new Array( maxParent + 1 );
            for( let i = 0; i < branches.length; i++ ) branches[i] = wildcardBodyIR.clone();
            for( let localIdx = 0; localIdx < localBranches.length; localIdx++ )
            {
                branches[ sopParentIdxs[localIdx] ] = localBranches[localIdx];
            }
        }
        else
        {
            branches = localBranches;
        }

        // branches at the end that are supposed to "just fail"
        // can be omitted, as the CEK machine will fail if no branch for
        // a given constructor is found
        const dropped: IRTerm[] = [];
        while(
            branches[ branches.length - 1 ] instanceof IRError
        ) dropped.push( branches.pop()! );

        return branches.length > 0 ? this._withFailRange( new IRCase(
            this.matchExpr.toIR( ctx ),
            branches
        ), dropped ) : this._failingWhole( dropped ); // all branches fail, so the whole expression fails
    }

    /** every branch fails: so does the expression, with the traces removed from the branches */
    private _failingWhole( dropped: IRTerm[] ): IRTerm
    {
        const err = new IRError();
        prependTracePoints( err, tracePointsOfDropped( dropped.map( term => ({ term, branch: -1 }) ) ) );
        return err;
    }

    private _dataStructToIR(
        matchExprType: TirDataStructType | TirDataOptT,
        ctx: ToIRTermCtx
    ): IRTerm
    {
        // TirDataOptT extends TirDataStructType (constructors Some{value}, None{}),
        // so the same logic handles it.
        //
        // Lowering structure (UPLC `Case` accepts pair / int scrutinees
        // as untagged constructors):
        //
        //   Case (unConstrData scrutinee) [
        //       \idxSym fieldsSym ->
        //           Case idxSym [body_0, body_1, ..., body_(maxParent)]
        //   ]
        //
        // - The outer `Case` over the `pair(int, list<data>)` returned by
        //   `unConstrData` extracts both halves via a single 2-arg branch
        //   (pair is treated as `constr 0 [fst, snd]`).
        // - The inner `Case` over `idxSym` dispatches by tag in O(1) —
        //   no `equalsInteger` chain, no `lazyIfThenElse`.
        // - Each inner branch takes 0 args (an int N is treated as
        //   `constr N []`). The branch body extracts fields lazily from
        //   `fieldsSym` via deferred access on `thenCtx`, wrapped in
        //   `IRLetted` so the letted-handling pass dedups, inlines or
        //   elides as appropriate.

        if(
            this.cases.some(({ pattern }) =>
                matchExprType.constructors.findIndex( ctor => ctor.name === pattern.constrName ) < 0
            )
        ) throw new Error("case expression includes unknown constructor.");

        const stmtCtx = ctx.newChild();
        const wildcardBodyIR = this.wildcardCase?.body.toIR( stmtCtx ) ?? new IRError();

        // outer destructuring binders — symbols allocated up-front so
        // per-arm deferred accesses (closures) reference the same syms
        const idxSym = Symbol("ctorIdx");
        const fieldsListSym = Symbol("fieldsList");

        // The runtime value's ctor tag spans all parent indices known to
        // this type — not just the indices that appear as arm patterns.
        // Size the inner-Case branch array to cover all of them and fill
        // missing slots with the wildcard.
        const armsByParentIdx = new Map<number, IRTerm>();
        // TirDataOptT extends TirDataStructType, so both have parentCtorIdx
        const allParentIdxs: number[] = matchExprType.constructors.map(
            ( _, i ) => matchExprType.parentCtorIdx( i )
        );
        let maxParentIdx = allParentIdxs.reduce( ( m, x ) => x > m ? x : m, -1 );

        for( const matchCase of this.cases ) {
            const { pattern, body } = matchCase;
            const ctorIdx = matchExprType.constructors.findIndex(
                ctor => ctor.name === pattern.constrName
            );
            const ctor = matchExprType.constructors[ ctorIdx ];

            const parentCtorIdx =
                matchExprType instanceof TirDataStructType
                    ? matchExprType.parentCtorIdx( ctorIdx )
                    : ctorIdx;

            // bind each pattern-named field as a deferred access on
            // `fieldsListSym`. Each access produces an `IRLetted`
            // wrapping `_inlineFromData(type, headList(_dropList(idx, fields)))`.
            const armCtx = stmtCtx.newChild();
            const usedFieldsCtorNames = ctor.fields
                .map( f => f.name )
                .filter( fName => pattern.fields.has( fName ) );

            // Build a shared `IRLetted` tailList chain so accessing multiple
            // fields in the same arm walks `fieldsListSym` once in O(maxIdx)
            // instead of O(sum(fieldIdx)). Unused tails are DCE'd and single-ref
            // tails inline automatically in `handleLetted`.
            const maxUsedIdx = usedFieldsCtorNames.reduce( ( m, fName ) => {
                const idx = ctor.fields.findIndex( f => f.name === fName );
                return idx > m ? idx : m;
            }, -1 );
            const tailMakers: Array<() => IRTerm> = [];
            if( maxUsedIdx >= 0 ) {
                tailMakers[0] = () => new IRVar( fieldsListSym );
                for( let idx = 1; idx <= maxUsedIdx; idx++ ) {
                    const prevMaker = tailMakers[idx - 1];
                    const tailSym = Symbol(`${ctor.name}_tail_${idx}`);
                    tailMakers[idx] = () => new IRLetted(
                        tailSym,
                        _ir_apps( IRNative.tailList, prevMaker() )
                    );
                }
            }

            for( const fName of usedFieldsCtorNames ) {
                const patternVarDecl = pattern.fields.get( fName );
                if(!( patternVarDecl instanceof TirSimpleVarDecl ))
                    throw new Error("case pattern not expressified.");
                const fieldIdx = ctor.fields.findIndex( f => f.name === fName );
                if( fieldIdx < 0 ) throw new Error("case pattern not expressified.");
                const fieldType = patternVarDecl.type;
                const makeTail = tailMakers[ fieldIdx ];
                armCtx.defineDeferredAccess( patternVarDecl.name, () =>
                    new IRLetted(
                        Symbol(`${ctor.name}_${fName}`),
                        _inlineFromData(
                            fieldType,
                            _ir_apps(
                                IRNative.headList,
                                makeTail()
                            )
                        )
                    ),
                    patternVarDecl
                );
            }

            armsByParentIdx.set( parentCtorIdx, body.toIR( armCtx ) );
        }

        // build inner-Case branches sized to `maxParentIdx + 1`, filling
        // missing slots with the wildcard body
        const innerBranches: IRTerm[] = new Array( maxParentIdx + 1 );
        for( let i = 0; i < innerBranches.length; i++ ) {
            // CLONE per slot: IR nodes are single-parent (in-place mutation);
            // sharing one wildcard node across slots corrupts the tree and
            // collapsed every match-with-else on 3+-constructor structs
            innerBranches[i] = armsByParentIdx.get( i ) ?? wildcardBodyIR.clone();
        }

        // trailing `IRError` branches can be omitted — the CEK machine
        // fails naturally if no branch exists for the runtime tag
        const dropped: IRTerm[] = [];
        while(
            innerBranches.length > 0
            && innerBranches[ innerBranches.length - 1 ] instanceof IRError
        ) dropped.push( innerBranches.pop()! );

        const innerCase: IRTerm = innerBranches.length > 0
            ? this._withFailRange( new IRCase( new IRVar( idxSym ), innerBranches ), dropped )
            : new IRError();

        // outer Case over the pair: single branch destructures (idx, fields)
        return new IRCase(
            _ir_apps( IRNative.unConstrData, this.matchExpr.toIR( ctx ) ),
            [
                new IRFunc(
                    [ idxSym, fieldsListSym ],
                    innerCase
                )
            ]
        );
    }
}

export type TirCasePattern
    = TirNamedDeconstructVarDecl
    // | TirSingleDeconstructVarDecl
    // | TirArrayLikeDeconstr
    ;

/**
 * The pattern of an arm that matches one integer (`when 3:`, `is 3 =>`).
 *
 * As the member of an enum is the constructor of its name, with no fields, an integer is the
 * constructor named by its decimal digits: every pass that walks patterns takes it as it is.
 */
export function tirIntCasePattern( value: bigint, type: TirType, range: SourceRange ): TirNamedDeconstructVarDecl
{
    return new TirNamedDeconstructVarDecl(
        value.toString(),
        new Map(),
        undefined,
        type,
        undefined,
        true,
        range
        // no `constrNameRange`: tools take what is there for the name of a type
    );
}

/** the integer a `tirIntCasePattern` matches */
function intOfCasePattern( pattern: TirCasePattern ): bigint
{
    return BigInt( pattern.constrName );
}

/**
 * A table of branches over an `int` has one slot for every integer from the lowest to the
 * highest that an arm names: past this many slots for `arms` arms, the integers are too far
 * apart, and are compared one by one.
 */
function maxIntCaseTableLength( arms: number ): number
{
    return 4 * arms + 4;
}

/**
 * With an `else` arm that does something, a table is behind a check of the range: two
 * comparisons, whatever the integer. Fewer arms than this cost less compared one by one.
 */
const MIN_ARMS_OF_CHECKED_TABLE = 3;

export class TirCaseMatcher
    implements HasSourceRange
{
    constructor(
        readonly pattern: TirCasePattern,
        public body: TirExpr,
        readonly range: SourceRange,
    ) {}

    deps(): string[]
    {
        const nonDeps = this.pattern.introducedVars();
        const deps: string[] = this.body.deps();
        filterSortedStrArrInplace( deps, nonDeps );
        return deps;
    }

    pretty(indent: number): string
    {
        const singleIndent = "  ";
        const indent_base = singleIndent.repeat(indent);
        return `is ${this.pattern.pretty(indent)} => ${this.body.pretty(indent)}`;
    }
}

export class TirWildcardCaseMatcher
    implements HasSourceRange
{
    constructor(
        public body: TirExpr,
        readonly range: SourceRange,
    ) {}

    deps(): string[]
    {
        return this.body.deps();
    }

    pretty(indent: number): string
    {
        const singleIndent = "  ";
        const indent_base = singleIndent.repeat(indent);
        return `else ${this.body.pretty(indent)}`;
    }
}