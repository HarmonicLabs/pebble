import { Identifier } from "../../../ast/nodes/common/Identifier";
import { TirType } from "../../tir/types/TirType";
import { SourceRange } from "../../../ast/Source/SourceRange";
import { keepSortedStrArrInplace } from "../../../utils/array/keepSortedArrInplace";
import { getUniqueInternalName } from "../../internalVar";
import { TirLitNamedObjExpr } from "../../tir/expressions/litteral/TirLitNamedObjExpr";
import { TirExpr } from "../../tir/expressions/TirExpr";
import { TirVariableAccessExpr } from "../../tir/expressions/TirVariableAccessExpr";
import { TirAssertStmt } from "../../tir/statements/TirAssertStmt";
import { TirAssignmentStmt } from "../../tir/statements/TirAssignmentStmt";
import { TirBlockStmt } from "../../tir/statements/TirBlockStmt";
import { TirBreakStmt } from "../../tir/statements/TirBreakStmt";
import { TirContinueStmt } from "../../tir/statements/TirContinueStmt";
import { TirFailStmt } from "../../tir/statements/TirFailStmt";
import { TirTraceStmt } from "../../tir/statements/TirTraceStmt";
import { TirVoidStmt } from "../../tir/statements/TirVoidStmt";
import { TirFailExpr } from "../../tir/expressions/TirFailExpr";
import { TirForOfStmt } from "../../tir/statements/TirForOfStmt";
import { TirForStmt } from "../../tir/statements/TirForStmt";
import { TirIfStmt } from "../../tir/statements/TirIfStmt";
import { TirMatchStmt } from "../../tir/statements/TirMatchStmt";
import { TirReturnStmt } from "../../tir/statements/TirReturnStmt";
import { ITirStmt, TirStmt } from "../../tir/statements/TirStmt";
import { TirNamedDeconstructVarDecl } from "../../tir/statements/TirVarDecl/TirNamedDeconstructVarDecl";
import { isTirVarDecl } from "../../tir/statements/TirVarDecl/TirVarDecl";
import { TirWhileStmt } from "../../tir/statements/TirWhileStmt";
import { TirSoPStructType, TirStructConstr, TirStructField } from "../../tir/types/TirStructType";
import { ExpressifyCtx, isExpressifyFuncParam } from "./ExpressifyCtx";

export interface ReassignedVariablesAndReturn {
    reassigned: string[];
    returns: boolean;
    // TODO: introduce hidden variables for list iteration optimizations?
}

/* TODO:

list iteration optimization

would see something like:
```
for( let i = 0; i < arr.length(); i++ ) {
   const elem = arr[i];
   // do stuff with elem
}
```

or even just
```
for( let i = 0; i < arr.length; i++ ) {
   // do stuff with arr[i]
}
```
(ie. `arr[i]` is used directly)

and turn it in
```
for(
    let partialList = arr; 
    !partialList.isEmpty(); 
    partialList = partialList.tail()
) {
    const elem = partialList.head();
    // do stuff with elem
}
```

and would work for potentially multiple list in the same loop
eg, given:
```
for(
    let i = 0;
    i < arr1.length();
    i++
) {
    const elem1 = arr1[i];
    const elem2 = arr2[i];
}
```
would turn it into
```
for(
    let partialList1 = arr1,
        partialList2 = arr2;
    !partialList1.isEmpty();
    partialList1 = partialList1.tail(),
    partialList2 = partialList2.tail()
) {
    const elem1 = partialList1.head();
    const elem2 = partialList2.head();
}
```
*/

export interface ReassignedVariablesAndFlowInfos extends ReassignedVariablesAndReturn {
    canContinue: boolean;
    canBreak: boolean;
}

export function determineReassignedVariablesAndReturn(
    stmt: TirStmt 
): ReassignedVariablesAndReturn
{
    // `keepSortedStrArrInplace` (used below) requires BOTH inputs sorted. Every
    // `deps()` gives its names sorted (a `while` statement's were not, before
    // PEBBLE_BUGS 96); sorting a copy here keeps that true whatever a statement
    // gives. Unsorted, reassigned variables got spuriously dropped from the threaded
    // loop/branch state — e.g. a `for` loop reassigning two accumulators would freeze
    // all but one.
    const originalStmtDeps = stmt.deps().slice().sort();
    const stack: TirStmt[] = [ stmt ];

    const reassignedSet: Set<string> = new Set();
    let returns = false;

    while( stmt = stack.pop()! )
    {
        if(
            stmt instanceof TirFailStmt
            || stmt instanceof TirTraceStmt
            || stmt instanceof TirVoidStmt
            || isTirVarDecl( stmt )
            || stmt instanceof TirBreakStmt
            || stmt instanceof TirContinueStmt
            || stmt instanceof TirAssertStmt
        ) continue;

        if( stmt instanceof TirReturnStmt ) {
            returns = true;
            continue;
        }

        // TODO: can optimize list iterations
        if( stmt instanceof TirAssignmentStmt )
        {
            reassignedSet.add( stmt.varIdentifier.varName );
            continue;
        }
        
        if( stmt instanceof TirBlockStmt ) {
            stack.push( ...stmt.stmts );
            continue;
        }

        if( stmt instanceof TirIfStmt ) {
            stack.push( stmt.thenBranch );
            if( stmt.elseBranch ) stack.push( stmt.elseBranch );
            continue;
        }
        if( stmt instanceof TirMatchStmt ) {
            // the `else` arm reassigns and returns like any other arm
            for( const arm of stmt.arms() ) {
                stack.push( arm.body );
            }
            continue;
        }
        if( stmt instanceof TirForStmt )
        {
            stack.push( stmt.body );
            if( stmt.update ) stack.push( ...stmt.update );
            continue;
        }
        if(
            stmt instanceof TirForOfStmt
            || stmt instanceof TirWhileStmt
        ) {
            stack.push( stmt.body );
            continue;
        }

        const tsEnsureExsaustiveCheck: never = stmt;
    }

    let reassigned = [ ...reassignedSet ].sort();
    reassigned = keepSortedStrArrInplace( reassigned, originalStmtDeps );
    return {
        reassigned,
        returns
    };
}

export function determineReassignedVariablesAndFlowInfos(
    stmt: TirStmt 
): ReassignedVariablesAndFlowInfos
{
    // `keepSortedStrArrInplace` (used below) requires BOTH inputs sorted. Every
    // `deps()` gives its names sorted (a `while` statement's were not, before
    // PEBBLE_BUGS 96); sorting a copy here keeps that true whatever a statement
    // gives. Unsorted, reassigned variables got spuriously dropped from the threaded
    // loop/branch state — e.g. a `for` loop reassigning two accumulators would freeze
    // all but one.
    const originalStmtDeps = stmt.deps().slice().sort();
    const stack: TirStmt[] = [ stmt ];

    const reassignedSet: Set<string> = new Set();
    let returns = false;
    let canBreak = false;
    let canContinue = false;

    while( stmt = stack.pop()! )
    {
        if(
            stmt instanceof TirFailStmt
            || stmt instanceof TirTraceStmt
            || stmt instanceof TirVoidStmt
            || isTirVarDecl( stmt )
            || stmt instanceof TirAssertStmt
        ) continue;

        if( stmt instanceof TirBreakStmt ) {
            canBreak = true;
            continue;
        }
        if( stmt instanceof TirContinueStmt ) {
            canContinue = true;
            continue;
        }

        if( stmt instanceof TirReturnStmt ) {
            returns = true;
            continue;
        }

        if( stmt instanceof TirAssignmentStmt )
        {
            reassignedSet.add( stmt.varIdentifier.varName );
            continue;
        }

        if( stmt instanceof TirBlockStmt ) {
            stack.push( ...stmt.stmts );
            continue;
        }

        if( stmt instanceof TirIfStmt ) {
            stack.push( stmt.thenBranch );
            if( stmt.elseBranch ) stack.push( stmt.elseBranch );
            continue;
        }
        if( stmt instanceof TirMatchStmt ) {
            // the `else` arm reassigns and returns like any other arm
            for( const arm of stmt.arms() ) {
                stack.push( arm.body );
            }
            continue;
        }

        // for loop statements
        // we are only intersted in eventual reassignments and returns
        // 
        // if conitnue or break statements are present there
        // they refer to the inner loop itself, not to this outer loop
        if( stmt instanceof TirForStmt )
        {
            const reassignedAndReturn = determineReassignedVariablesAndReturn( stmt.body );
            for( const varName of reassignedAndReturn.reassigned ) {
                reassignedSet.add( varName );
            }
            if( reassignedAndReturn.returns ) returns = true;
            if( stmt.update ) stack.push( ...stmt.update );
            continue;
        }
        if(
            stmt instanceof TirForOfStmt
            || stmt instanceof TirWhileStmt
        ) {
            const reassignedAndReturn = determineReassignedVariablesAndReturn( stmt.body );
            for( const varName of reassignedAndReturn.reassigned ) {
                reassignedSet.add( varName );
            }
            if( reassignedAndReturn.returns ) returns = true;
            continue;
        }

        const tsEnsureExsaustiveCheck: never = stmt;
        console.error("unexpected", stmt);
        throw new Error("unexpected statement type");
    }

    
    let reassigned = [ ...reassignedSet ].sort();
    reassigned = keepSortedStrArrInplace( reassigned, originalStmtDeps );
    return {
        reassigned,
        returns,
        canBreak,
        canContinue
    };
}

export function definitelyFails( stmt: TirStmt | TirBlockStmt ): boolean
{
    const stack: (TirStmt | TirBlockStmt)[] = [ stmt ];
    while( stmt = stack.pop()! )
    {
        if( stmt instanceof TirFailStmt ) return true;

        if( stmt instanceof TirBlockStmt ) {
            stack.push( ...stmt.stmts );
            continue;
        }

        if( isTirVarDecl( stmt ) ) continue;
        if( stmt instanceof TirIfStmt ) {
            stack.push( stmt.thenBranch );
            if( stmt.elseBranch ) stack.push( stmt.elseBranch );
            continue;
        }
        if( stmt instanceof TirMatchStmt ) {
            if( stmt.arms().every(({ body }) => definitelyFails( body )) ) return true;
            continue;
        }
        if(
            stmt instanceof TirForStmt
            || stmt instanceof TirForOfStmt
            || stmt instanceof TirWhileStmt
        ) {
            stack.push( stmt.body );
            continue;
        }
        if( stmt instanceof TirVoidStmt )
        {
            if( stmt.expr instanceof TirFailExpr ) return true;
            continue;
        }
        if(
            stmt instanceof TirReturnStmt
            || stmt instanceof TirBlockStmt
            || stmt instanceof TirBreakStmt
            || stmt instanceof TirContinueStmt
            || stmt instanceof TirAssertStmt
            || stmt instanceof TirAssignmentStmt
            || stmt instanceof TirTraceStmt
        ) continue;

        // const tsEnsureExsaustiveCheck: never = stmt;
    }

    return false;
}

export interface BranchStmtSopAndInitState {
    sop: TirSoPStructType;
    initState: TirLitNamedObjExpr;
}

/** first constructor of every branch-state sop: the reassigned variables */
export const REASSIGNS_CONSTR_NAME = "Reassigns";
/** carries a user `return`'s value up through the state layers */
export const EARLY_RETURN_CONSTR_NAME = "EarlyReturn";
/**
 * carries a `break`/`continue` RESULT (a value of the enclosing LOOP's
 * return type) up through intermediate branch-state layers — without it a
 * `break`/`continue` nested two or more `if`/`match` levels deep inside a
 * loop body had no way to skip the enclosing layers' continuations
 * (GravityDex BUG 6: runtime "constructor tag out of range", compiler
 * hangs, silently dropped returns).
 */
export const LOOP_ESCAPE_CONSTR_NAME = "LoopEscape";

const BRANCH_STATE_SOP_PREFIX = "__StmtSideEffects";

/**
 * `true` for the synthetic state sops built by `getBranchStmtReturnType`
 * (branch layers AND loop return states) — the only types the
 * return/break/continue wrapping machinery may target.
 */
export function isBranchStateSop( t: unknown ): t is TirSoPStructType
{
    return (
        t instanceof TirSoPStructType
        && t.name.includes( BRANCH_STATE_SOP_PREFIX )
    );
}

export function getBranchStmtReturnType(
    { reassigned, returns, canBreak, canContinue }: ReassignedVariablesAndReturn & Partial<ReassignedVariablesAndFlowInfos>,
    ctx: ExpressifyCtx,
    stmtRange: SourceRange,
    /**
     * The enclosing LOOP's result type. Pass it (from
     * `loopReplacements.loopResultType`) when building a BRANCH-layer state
     * inside a loop body: if the branch can `break`/`continue`, the sop
     * gains a `LoopEscape` constructor carrying that type. NEVER passed
     * when building the loop's own return state.
     */
    loopEscapeType: TirType | undefined = undefined
): BranchStmtSopAndInitState
{
    const uniqueName = getUniqueInternalName(BRANCH_STATE_SOP_PREFIX);
    const reassignsConstrName = REASSIGNS_CONSTR_NAME;
    const earlyReturnConstrName = EARLY_RETURN_CONSTR_NAME;

    const initVars = reassigned.map( varName => {
        const varExpr = ctx.getVariable( varName );
        if( isExpressifyFuncParam( varExpr ) )
        return new TirVariableAccessExpr(
            {
                variableInfos: {
                    // `varExpr.name`, NOT `varName`: when the variable was threaded
                    // through a previous non-terminating statement's continuation
                    // pattern, the current binding is a func param with a fresh
                    // SSA name; the original name is not bound at IR level.
                    name: varExpr.name,
                    type: varExpr.type,
                    isConstant: false
                },
                isDefinedOutsideFuncScope: false,
                        crossesFunctionBoundary: false
            },
            stmtRange
        );
        return varExpr;
    });

    const constrs: TirStructConstr[] = [
        new TirStructConstr(
            reassignsConstrName,
            reassigned.map(( varName, i ) => new TirStructField(
                    varName,
                    initVars[i].type
                )
            )
        )
    ];
    if( returns ) {
        constrs.push(
            new TirStructConstr(
                earlyReturnConstrName,
                [
                    new TirStructField(
                        "returnValue",
                        ctx.functionReturnType ?? ctx.returnType
                    )
                ]
            )
        );
    }
    if( loopEscapeType && ( canBreak || canContinue ) ) {
        constrs.push(
            new TirStructConstr(
                LOOP_ESCAPE_CONSTR_NAME,
                [
                    new TirStructField(
                        "escapeValue",
                        loopEscapeType
                    )
                ]
            )
        );
    }
    const sop = new TirSoPStructType(
        uniqueName,
        "", // file uid 
        constrs,
        new Map(), // no methods
    );
    return {
        sop,
        initState: new TirLitNamedObjExpr(
            new Identifier( reassignsConstrName, stmtRange ),
            reassigned.map( varName => new Identifier( varName, stmtRange ) ),
            initVars,
            sop,
            stmtRange
        )
    };
}

export function getBodyStateType(
    { sop, initState }: BranchStmtSopAndInitState,
    stmt: TirForStmt
): {
    bodyStateType: TirSoPStructType,
    initState: TirLitNamedObjExpr,
}
{
    // build an EXPLICIT copy: struct `clone()` returns `this` since 0.4.3
    // (interning, required for recursive struct types), so truncating
    // `constructors` / pushing fields on a "clone" would MUTATE the shared
    // loop-state sop — deleting its `EarlyReturn` constructor and breaking
    // every loop containing a `return` (backend crash reading '.fields')
    // or a deeply nested `break` ("constructor tag 1 out of range").
    const baseConstr = sop.constructors[0];
    const bodyStateConstr = new TirStructConstr(
        baseConstr.name,
        baseConstr.fields.slice()
    );
    const bodyStateType = new TirSoPStructType(
        sop.name,
        sop.fileUid,
        [ bodyStateConstr ],
        new Map(), // no methods
    );

    for( const { name, type, range, initExpr, isConst } of stmt.init )
    {
        if( !initExpr )
        throw new Error("loop init variable requires initialization expression");

        // using `getUniqueInternalName` here messes up variable access later
        // due to how for statements are expressified (see piece of code from expressifyForStmt)
        // ```
        // // define loop function parameters
        // for( const { name, type } of bodyStateType.constructors[0].fields ) {
        //     loopCompilationCtx.setFuncParam( name, type );
        // }
        // ```
        // the introduced vars are taken from the bodyStateType that we derive here
        const uniqueFieldName = name; // getUniqueInternalName( name );
        bodyStateConstr.fields.push(
            new TirStructField(
                uniqueFieldName,
                type
            )
        );
        initState.fieldNames.push( new Identifier( uniqueFieldName, range ) );
        initState.values.push( initExpr );
    }

    return {
        bodyStateType,
        initState,
    };
}