import { isObject } from "@harmoniclabs/obj-utils";
import { Identifier } from "../../../../ast/nodes/common/Identifier";
import { isBinaryExpr } from "../../../../ast/nodes/expr/binary/BinaryExpr";
import { CaseExpr } from "../../../../ast/nodes/expr/CaseExpr";
import { ElemAccessExpr } from "../../../../ast/nodes/expr/ElemAccessExpr";
import { CallExpr } from "../../../../ast/nodes/expr/functions/CallExpr";
import { FuncExpr } from "../../../../ast/nodes/expr/functions/FuncExpr";
import { LitArrExpr } from "../../../../ast/nodes/expr/litteral/LitArrExpr";
import { LitContextExpr } from "../../../../ast/nodes/expr/litteral/LitContextExpr";
import { LitFailExpr } from "../../../../ast/nodes/expr/litteral/LitFailExpr";
import { LitFalseExpr } from "../../../../ast/nodes/expr/litteral/LitFalseExpr";
import { LitHexBytesExpr } from "../../../../ast/nodes/expr/litteral/LitHexBytesExpr";
import { LitIntExpr } from "../../../../ast/nodes/expr/litteral/LitIntExpr";
import { LitNamedObjExpr } from "../../../../ast/nodes/expr/litteral/LitNamedObjExpr";
import { LitObjExpr } from "../../../../ast/nodes/expr/litteral/LitObjExpr";
import { LitMapExpr } from "../../../../ast/nodes/expr/litteral/LitMapExpr";
import { LitStrExpr } from "../../../../ast/nodes/expr/litteral/LitStrExpr";
import { TemplateStrExpr } from "../../../../ast/nodes/expr/litteral/TemplateStrExpr";
import { isLitteralExpr } from "../../../../ast/nodes/expr/litteral/LitteralExpr";
import { LitThisExpr } from "../../../../ast/nodes/expr/litteral/LitThisExpr";
import { LitTrueExpr } from "../../../../ast/nodes/expr/litteral/LitTrueExpr";
import { LitUndefExpr } from "../../../../ast/nodes/expr/litteral/LitUndefExpr";
import { LitVoidExpr } from "../../../../ast/nodes/expr/litteral/LitVoidExpr";
import { IsExpr } from "../../../../ast/nodes/expr/IsExpr";
import { ParentesizedExpr } from "../../../../ast/nodes/expr/ParentesizedExpr";
import { PebbleExpr } from "../../../../ast/nodes/expr/PebbleExpr";
import { isPropAccessExpr } from "../../../../ast/nodes/expr/PropAccessExpr";
import { TernaryExpr } from "../../../../ast/nodes/expr/TernaryExpr";
import { TypeConversionExpr } from "../../../../ast/nodes/expr/TypeConversionExpr";
import { isUnaryPrefixExpr } from "../../../../ast/nodes/expr/unary/UnaryPrefixExpr";
import { AssertStmt } from "../../../../ast/nodes/statements/AssertStmt";
import { isAssignmentStmt, isExplicitAssignmentStmt, isImplicitAssignmentStmt } from "../../../../ast/nodes/statements/AssignmentStmt";
import { BlockStmt } from "../../../../ast/nodes/statements/BlockStmt";
import { BreakStmt } from "../../../../ast/nodes/statements/BreakStmt";
import { ContinueStmt } from "../../../../ast/nodes/statements/ContinueStmt";
import { ContractDecl } from "../../../../ast/nodes/statements/declarations/ContractDecl";
import { StateDecl } from "../../../../ast/nodes/statements/declarations/StateDecl";
import { ContractExecLevel, FuncDecl } from "../../../../ast/nodes/statements/declarations/FuncDecl";
import { ArrowKind } from "../../../../ast/nodes/expr/functions/ArrowKind";
import { AstBooleanType, AstFuncType, AstVoidType } from "../../../../ast/nodes/types/AstNativeTypeExpr";
import { LessThanExpr } from "../../../../ast/nodes/expr/binary/BinaryExpr";
import { DotPropAccessExpr } from "../../../../ast/nodes/expr/PropAccessExpr";
import { StructConstrDecl, StructDecl, StructDeclAstFlags } from "../../../../ast/nodes/statements/declarations/StructDecl";
import { NamedDeconstructVarDecl } from "../../../../ast/nodes/statements/declarations/VarDecl/NamedDeconstructVarDecl";
import { SimpleVarDecl } from "../../../../ast/nodes/statements/declarations/VarDecl/SimpleVarDecl";
import { SingleDeconstructVarDecl } from "../../../../ast/nodes/statements/declarations/VarDecl/SingleDeconstructVarDecl";
import { isVarDecl, VarDecl } from "../../../../ast/nodes/statements/declarations/VarDecl/VarDecl";
import { EmptyStmt } from "../../../../ast/nodes/statements/EmptyStmt";
import { FailStmt } from "../../../../ast/nodes/statements/FailStmt";
import { ForOfStmt } from "../../../../ast/nodes/statements/ForOfStmt";
import { ForStmt } from "../../../../ast/nodes/statements/ForStmt";
import { IfStmt } from "../../../../ast/nodes/statements/IfStmt";
import { MatchStmtCase, MatchStmt, MatchStmtElseCase } from "../../../../ast/nodes/statements/MatchStmt";
import { BodyStmt } from "../../../../ast/nodes/statements/PebbleStmt";
import { ReturnStmt } from "../../../../ast/nodes/statements/ReturnStmt";
import { TraceStmt } from "../../../../ast/nodes/statements/TraceStmt";
import { VoidStmt } from "../../../../ast/nodes/statements/VoidStmt";
import { UsingAliasStmt, UsingStmt } from "../../../../ast/nodes/statements/UsingStmt";
import { VarStmt } from "../../../../ast/nodes/statements/VarStmt";
import { WhileStmt } from "../../../../ast/nodes/statements/WhileStmt";
import { SourceRange } from "../../../../ast/Source/SourceRange";
import { CommonFlags } from "../../../../common";
import { DiagnosticCode } from "../../../../diagnostics/diagnosticMessages.generated";
import { getUniqueInternalName, isInternalName } from "../../../internalVar";
import { TirDataStructType, TirStructConstr, TirStructField } from "../../../tir/types/TirStructType";
import { AstCompiler } from "../../AstCompiler";
import { AstNamedTypeExpr } from "../../../../ast/nodes/types/AstNamedTypeExpr";
import { NonNullExpr } from "../../../../ast/nodes/expr/unary/NonNullExpr";
import { DerivedContractTypes } from "./_deriveContractTypes";
import { declareSymbol, referenceSymbol } from "../../utils/symbols";

/**
 * 
 * only returns the body of the main function
 * 
 * function arguments (parameters and script context) must be handled outside
 */
export function _deriveContractBody(
    compiler: AstCompiler,
    contractDecl: ContractDecl,
    paramsInternalNamesMap: Map<string, string>,
    scriptContextName: string
): BlockStmt | undefined
{
    const contractRange = contractDecl.range;

    // no methods is always fail
    if(
        contractDecl.spendMethods.length === 0
        && contractDecl.mintMethods.length === 0
        && contractDecl.certifyMethods.length === 0
        && contractDecl.withdrawMethods.length === 0
        && contractDecl.proposeMethods.length === 0
        && contractDecl.voteMethods.length === 0
        && contractDecl.guardMethods.length === 0
        && contractDecl.stateDecls.length === 0
    ) return new BlockStmt([
        new FailStmt( undefined, contractRange )
    ], contractRange);

    // derive (or reuse, if the contract is also exported) the type-level
    // symbols: datum union, merged direct redeemer union, per-state
    // redeemer unions. also validates method-name uniqueness.
    const derived = compiler.getOrDeriveContractTypes( contractDecl );
    if( !derived ) return undefined;

    // contract body alwyas looks like:
    //
    // ```
    // func main( ...params, ctx: ScriptContext ) : void {
    //     const { tx, purpose, redeemer } = ctx;
    // 
    //     match( purpose ) {
    //         when Spend{}: { ... }
    //         when Mint{}: { ... }
    //         when Withdraw{}: { ... }
    //         when Certify{}: { ... }
    //         when Propose{}: { ... }
    //         when Vote{}: { ... }
    //         else fail;
    //     }
    // 
    //     fail; // unreachable
    // }
    // ```
    // 
    // so we only have 3 statements in the body
    const bodyStmts: BodyStmt[] = [];

    // generated identifiers/declarations use mock ranges so they don't
    // produce SourceTypeMap entries (which would span the entire contract)
    const mockRange = SourceRange.mock;

    const txUniqueName = getUniqueInternalName("tx");
    const purposeUniqueName = getUniqueInternalName("purpose");
    const redeemerUniqueName = getUniqueInternalName("redeemer");

    bodyStmts.push(
        new VarStmt(
            [new SingleDeconstructVarDecl(
                // fields
                new Map<Identifier, VarDecl>([
                    [
                        new Identifier( "tx", mockRange ),
                        SimpleVarDecl.onlyNameConst( txUniqueName, mockRange )
                    ],
                    [
                        new Identifier( "purpose", mockRange ),
                        SimpleVarDecl.onlyNameConst( purposeUniqueName, mockRange )
                    ],
                    [
                        new Identifier( "redeemer", mockRange ),
                        SimpleVarDecl.onlyNameConst( redeemerUniqueName, mockRange )
                    ],
                ]),
                undefined, // rest
                undefined, // type (inferred from initExpr)
                new Identifier( scriptContextName, mockRange ), // initExpr
                CommonFlags.Const,
                contractRange
            )],
            contractRange
        )
    );

    /*
    const { data: scriptInfo_t } = defineMultiConstructorStruct(
        "ScriptInfo", {
            Mint: {
                policy: policyId_t
            },
            Spend: {
                ref: txOutRef_t,
                optionalDatum: opt_data_t
            },
            Withdraw: {
                credential: credential_t
            },
            Certificate: {
                certificateIndex: int_t,
                certificate: credential_t
            },
            Vote: {
                voter: voter_t
            },
            Propose: {
                proposalIndex: int_t,
                proposal: proposalProcedure_t
            }
        }, onlyData
    );
     */
    // ------------------------------------------------------------------
    // Execution level (Plutus V4 nested transactions, CIP-0118).
    //
    // Every contract method has an execution level — `top <purpose>` (the
    // default when no level keyword is written) or `nested <purpose>` —
    // and the derived body matches the transaction's `subTxIx` BEFORE the
    // purpose: `None` (top-level transaction) dispatches the top-level
    // methods, `Some{ value }` (sub-transaction) the nested ones. A level
    // with no methods is unconditionally `fail`, so a contract written
    // without any level keyword always fails when executed inside a
    // sub-transaction.
    //
    // Under the "v3" target there are no sub-transactions: `nested` is an
    // error and the body is exactly the plain purpose dispatch.
    // ------------------------------------------------------------------
    const target = compiler.program.targetPlutusVersion;
    const firstNested = _firstMethodAtLevel( contractDecl, "nested" );

    if( target === "v3" )
    {
        if( firstNested )
        return compiler.error(
            DiagnosticCode._nested_contract_methods_sub_transaction_execution_require_targetPlutusVersion_experimental_v4_or_newer_the_current_target_is_0,
            firstNested.expr.name.range,
            target
        );
        const purposeMatch = _buildPurposeMatchStmt(
            compiler, contractDecl, derived, paramsInternalNamesMap,
            txUniqueName, purposeUniqueName, redeemerUniqueName, contractRange
        );
        if( !purposeMatch ) return undefined;
        bodyStmts.push( purposeMatch );
        bodyStmts.push( new FailStmt( undefined, contractRange ) ); // unreachable in theory (else case)
        return new BlockStmt( bodyStmts, contractRange );
    }

    const levelBlock = ( level: ContractExecLevel ): BodyStmt[] | undefined => {
        const view = _contractViewAtLevel( contractDecl, level );
        if( !_hasAnyMethod( view ) ) return [ new FailStmt( undefined, contractRange ) ];
        const purposeMatch = _buildPurposeMatchStmt(
            compiler, view, derived, paramsInternalNamesMap,
            txUniqueName, purposeUniqueName, redeemerUniqueName, contractRange
        );
        if( !purposeMatch ) return undefined;
        return [ purposeMatch, new FailStmt( undefined, contractRange ) ];
    };
    const topBlock = levelBlock( "top" );
    if( !topBlock ) return undefined;
    const nestedBlock = levelBlock( "nested" );
    if( !nestedBlock ) return undefined;

    // const { subTxIx: <subTxIx> } = tx;
    const subTxIxUniqueName = getUniqueInternalName("subTxIx");
    bodyStmts.push(
        new VarStmt(
            [ new SingleDeconstructVarDecl(
                new Map<Identifier, VarDecl>([
                    [
                        new Identifier( "subTxIx", mockRange ),
                        SimpleVarDecl.onlyNameConst( subTxIxUniqueName, mockRange )
                    ],
                ]),
                undefined, // rest
                undefined, // type (inferred from initExpr)
                new Identifier( txUniqueName, mockRange ), // initExpr
                CommonFlags.Const,
                contractRange
            ) ],
            contractRange
        )
    );
    // match subTxIx { when None{}: <top>  when Some{ value }: <nested> }
    const nestedIxUniqueName = getUniqueInternalName("nestedTxIx");
    bodyStmts.push(
        new MatchStmt(
            new Identifier( subTxIxUniqueName, mockRange ),
            [
                new MatchStmtCase(
                    new NamedDeconstructVarDecl(
                        new Identifier( "None", mockRange ),
                        new Map(),
                        undefined, undefined, undefined,
                        CommonFlags.Const,
                        contractRange
                    ),
                    new BlockStmt( topBlock, contractRange ),
                    contractRange
                ),
                new MatchStmtCase(
                    new NamedDeconstructVarDecl(
                        new Identifier( "Some", mockRange ),
                        new Map<Identifier, SimpleVarDecl>([
                            [
                                new Identifier( "value", mockRange ),
                                SimpleVarDecl.onlyNameConst( nestedIxUniqueName, mockRange )
                            ],
                        ]),
                        undefined, undefined, undefined,
                        CommonFlags.Const,
                        contractRange
                    ),
                    new BlockStmt( nestedBlock, contractRange ),
                    contractRange
                ),
            ],
            undefined, // exhaustive: Some / None
            contractRange
        )
    );

    bodyStmts.push( new FailStmt( undefined, contractRange ) ); // unreachable in theory
    return new BlockStmt( bodyStmts, contractRange );
}

/** the purpose dispatch (`match purpose { when Spend{..}: ... else fail }`) for the given contract (view) */
function _buildPurposeMatchStmt(
    compiler: AstCompiler,
    contractDecl: ContractDecl,
    derived: DerivedContractTypes,
    paramsInternalNamesMap: Map<string, string>,
    txUniqueName: string,
    purposeUniqueName: string,
    redeemerUniqueName: string,
    contractRange: SourceRange,
): MatchStmt | undefined
{
    const mockRange = SourceRange.mock;
    const purposeMatchCases: MatchStmtCase[] = [];
    if(
        contractDecl.spendMethods.length > 0
        || contractDecl.stateDecls.length > 0
    ) {
        const spendingRefUniqueName = getUniqueInternalName("spendingRef");
        const optionalDatumUniqueName = getUniqueInternalName("optionalDatum");
        const fields: Map<Identifier, SimpleVarDecl> = new Map([
            [
                new Identifier( "ref", mockRange ),
                SimpleVarDecl.onlyNameConst( spendingRefUniqueName, mockRange )
            ],
            [
                new Identifier( "optionalDatum", mockRange ),
                SimpleVarDecl.onlyNameConst( optionalDatumUniqueName, mockRange )
            ],
        ]);

        const baseContextVars = Object.freeze({
            tx: txUniqueName,
            purposeData: purposeUniqueName,
            redeemerData: redeemerUniqueName,
            spendingRef: spendingRefUniqueName,
            optionalDatum: optionalDatumUniqueName,
        });

        const bodyStmts = _buildSpendCaseBlock(
            compiler,
            contractDecl,
            derived,
            paramsInternalNamesMap,
            baseContextVars,
            contractRange
        );
        if( !Array.isArray( bodyStmts ) ) return undefined;

        purposeMatchCases.push(
            new MatchStmtCase(
                new NamedDeconstructVarDecl(
                    new Identifier( "Spend", mockRange ),
                    fields,
                    undefined, // rest
                    undefined, // type (inferred from initExpr)
                    undefined, // initExpr
                    CommonFlags.Const,
                    contractRange
                ),
                new BlockStmt(
                    bodyStmts,
                    contractRange
                ),
                contractRange
            )
        );
    }
    if( contractDecl.mintMethods.length > 0 ) {
        const policyUniqueName = getUniqueInternalName("policy");
        const fields: Map<Identifier, SimpleVarDecl> = new Map([
            [
                new Identifier( "policy", mockRange ),
                SimpleVarDecl.onlyNameConst( policyUniqueName, mockRange )
            ],
        ]);

        const bodyStmts = _getMatchedPurposeBlockStatements(
            compiler,
            contractDecl.mintMethods,
            paramsInternalNamesMap,
            // contextVarsMapping
            Object.freeze({
                tx: txUniqueName,
                purposeData: purposeUniqueName,
                redeemerData: redeemerUniqueName,
                policy: policyUniqueName,
            }),
            derived.directRedeemerTypeDef!,
            contractRange,
        );
        if( !Array.isArray( bodyStmts ) ) return undefined;

        purposeMatchCases.push(
            new MatchStmtCase(
                new NamedDeconstructVarDecl(
                    new Identifier( "Mint", mockRange ),
                    fields,
                    undefined, // rest
                    undefined, // type (inferred from initExpr)
                    undefined, // initExpr
                    CommonFlags.Const,
                    contractRange
                ),
                new BlockStmt(
                    bodyStmts,
                    contractRange
                ),
                contractRange
            )
        )
    }
    if( contractDecl.withdrawMethods.length > 0 ) {
        const credentialUniqueName = getUniqueInternalName("credential");
        const fields: Map<Identifier, SimpleVarDecl> = new Map([
            [
                new Identifier( "credential", mockRange ),
                SimpleVarDecl.onlyNameConst( credentialUniqueName, mockRange )
            ],
        ]);

        const bodyStmts = _getMatchedPurposeBlockStatements(
            compiler,
            contractDecl.withdrawMethods,
            paramsInternalNamesMap,
            // contextVarsMapping
            Object.freeze({
                tx: txUniqueName,
                purposeData: purposeUniqueName,
                redeemerData: redeemerUniqueName,
                credential: credentialUniqueName,
                // the credential used to be exposed only under this name (a
                // copy of the mint branch); kept so existing code compiles
                policy: credentialUniqueName,
            }),
            derived.directRedeemerTypeDef!,
            contractRange,
        );
        if( !Array.isArray( bodyStmts ) ) return undefined;

        purposeMatchCases.push(
            new MatchStmtCase(
                new NamedDeconstructVarDecl(
                    new Identifier( "Withdraw", mockRange ),
                    fields,
                    undefined, // rest
                    undefined, // type (inferred from initExpr)
                    undefined, // initExpr
                    CommonFlags.Const,
                    contractRange
                ),
                new BlockStmt(
                    bodyStmts,
                    contractRange
                ),
                contractRange
            )
        )
    }
    if( contractDecl.certifyMethods.length > 0 ) {
        const indexUniqueName = getUniqueInternalName("certificateIndex");
        const certificateUniqueName = getUniqueInternalName("certificate");
        const fields: Map<Identifier, SimpleVarDecl> = new Map([
            [
                new Identifier( "certificateIndex", mockRange ),
                SimpleVarDecl.onlyNameConst( indexUniqueName, mockRange )
            ],
            [
                new Identifier( "certificate", mockRange ),
                SimpleVarDecl.onlyNameConst( certificateUniqueName, mockRange )
            ],
        ]);

        const bodyStmts = _getMatchedPurposeBlockStatements(
            compiler,
            contractDecl.certifyMethods,
            paramsInternalNamesMap,
            // contextVarsMapping
            Object.freeze({
                tx: txUniqueName,
                purposeData: purposeUniqueName,
                redeemerData: redeemerUniqueName,
                certificateIndex: indexUniqueName,
                certificate: certificateUniqueName,
            }),
            derived.directRedeemerTypeDef!,
            contractRange,
        );
        if( !Array.isArray( bodyStmts ) ) return undefined;

        purposeMatchCases.push(
            new MatchStmtCase(
                new NamedDeconstructVarDecl(
                    new Identifier( "Certificate", mockRange ),
                    fields,
                    undefined, // rest
                    undefined, // type (inferred from initExpr)
                    undefined, // initExpr
                    CommonFlags.Const,
                    contractRange
                ),
                new BlockStmt(
                    bodyStmts,
                    contractRange
                ),
                contractRange
            )
        );
    }
    if( contractDecl.proposeMethods.length > 0 ) {
        const indexUniqueName = getUniqueInternalName("proposalIndex");
        const proposalUniqueName = getUniqueInternalName("proposal");
        const fields: Map<Identifier, SimpleVarDecl> = new Map([
            [
                new Identifier( "proposalIndex", mockRange ),
                SimpleVarDecl.onlyNameConst( indexUniqueName, mockRange )
            ],
            [
                new Identifier( "proposal", mockRange ),
                SimpleVarDecl.onlyNameConst( proposalUniqueName, mockRange )
            ],
        ]);

        const bodyStmts = _getMatchedPurposeBlockStatements(
            compiler,
            contractDecl.proposeMethods,
            paramsInternalNamesMap,
            // contextVarsMapping
            Object.freeze({
                tx: txUniqueName,
                purposeData: purposeUniqueName,
                redeemerData: redeemerUniqueName,
                proposalIndex: indexUniqueName,
                proposal: proposalUniqueName,
            }),
            derived.directRedeemerTypeDef!,
            contractRange,
        );
        if( !Array.isArray( bodyStmts ) ) return undefined;

        purposeMatchCases.push(
            new MatchStmtCase(
                new NamedDeconstructVarDecl(
                    new Identifier( "Propose", mockRange ),
                    fields,
                    undefined, // rest
                    undefined, // type (inferred from initExpr)
                    undefined, // initExpr
                    CommonFlags.Const,
                    contractRange
                ),
                new BlockStmt(
                    bodyStmts,
                    contractRange
                ),
                contractRange
            )
        );
    }
    if( contractDecl.voteMethods.length > 0 ) {
        const voterUniqueName = getUniqueInternalName("voter");
        const fields: Map<Identifier, SimpleVarDecl> = new Map([
            [
                new Identifier( "voter", mockRange ),
                SimpleVarDecl.onlyNameConst( voterUniqueName, mockRange )
            ],
        ]);
        const bodyStmts = _getMatchedPurposeBlockStatements(
            compiler,
            contractDecl.voteMethods,
            paramsInternalNamesMap,
            // contextVarsMapping
            Object.freeze({
                tx: txUniqueName,
                purposeData: purposeUniqueName,
                redeemerData: redeemerUniqueName,
                voter: voterUniqueName,
            }),
            derived.directRedeemerTypeDef!,
            contractRange,
        );
        if( !Array.isArray( bodyStmts ) ) return undefined;

        purposeMatchCases.push(
            new MatchStmtCase(
                new NamedDeconstructVarDecl(
                    new Identifier( "Vote", mockRange ),
                    fields,
                    undefined, // rest
                    undefined, // type (inferred from initExpr)
                    undefined, // initExpr
                    CommonFlags.Const,
                    contractRange
                ),
                new BlockStmt(
                    bodyStmts,
                    contractRange
                ),
                contractRange
            )
        );
    }

    if( contractDecl.guardMethods.length > 0 ) {
        // the guarding purpose only exists in the Plutus V4 (Dijkstra) context
        if( compiler.program.targetPlutusVersion === "v3" )
        {
            return compiler.error(
                DiagnosticCode._guard_contract_methods_target_the_Plutus_V4_guarding_purpose_and_require_targetPlutusVersion_experimental_v4_or_newer_the_current_target_is_0,
                contractDecl.guardMethods[0].expr.name.range,
                compiler.program.targetPlutusVersion
            );
        }

        const guardIndexUniqueName = getUniqueInternalName("guardIndex");
        const topTxInfoUniqueName = getUniqueInternalName("topTxInfo");
        const fields: Map<Identifier, SimpleVarDecl> = new Map([
            [
                new Identifier( "guardIndex", mockRange ),
                SimpleVarDecl.onlyNameConst( guardIndexUniqueName, mockRange )
            ],
            [
                new Identifier( "topTxInfo", mockRange ),
                SimpleVarDecl.onlyNameConst( topTxInfoUniqueName, mockRange )
            ],
        ]);
        const bodyStmts = _getMatchedPurposeBlockStatements(
            compiler,
            contractDecl.guardMethods,
            paramsInternalNamesMap,
            // contextVarsMapping: `context.guardIndex` and
            // `context.topTxInfo` (`Some` = executing at the top level of a
            // nested-transaction batch, with the whole-batch view; `None` =
            // executing inside a sub-transaction)
            Object.freeze({
                tx: txUniqueName,
                purposeData: purposeUniqueName,
                redeemerData: redeemerUniqueName,
                guardIndex: guardIndexUniqueName,
                topTxInfo: topTxInfoUniqueName,
            }),
            derived.directRedeemerTypeDef!,
            contractRange,
        );
        if( !Array.isArray( bodyStmts ) ) return undefined;

        purposeMatchCases.push(
            new MatchStmtCase(
                new NamedDeconstructVarDecl(
                    new Identifier( "Guard", mockRange ),
                    fields,
                    undefined, // rest
                    undefined, // type (inferred from initExpr)
                    undefined, // initExpr
                    CommonFlags.Const,
                    contractRange
                ),
                new BlockStmt(
                    bodyStmts,
                    contractRange
                ),
                contractRange
            )
        );
    }

    return new MatchStmt(
        new Identifier( purposeUniqueName, mockRange ),
        purposeMatchCases,
        new MatchStmtElseCase(
            new FailStmt( undefined, contractRange ),
            contractRange
        ),
        contractRange
    );
}

/** a shallow copy of the contract keeping only the methods declared at `level`
 * (every state is kept — the datum union must not change — with its methods filtered) */
function _contractViewAtLevel( decl: ContractDecl, level: ContractExecLevel ): ContractDecl
{
    const at = ( ms: FuncDecl[] ) => ms.filter( m => m.execLevel === level );
    return new ContractDecl(
        decl.name,
        decl.params,
        at( decl.spendMethods ),
        at( decl.mintMethods ),
        at( decl.certifyMethods ),
        at( decl.withdrawMethods ),
        at( decl.proposeMethods ),
        at( decl.voteMethods ),
        at( decl.guardMethods ),
        decl.stateDecls.map( s => new StateDecl( s.name, s.fields, at( s.spendMethods ), s.range ) ),
        decl.range
    );
}

function _allMethods( decl: ContractDecl ): FuncDecl[]
{
    return [
        ...decl.spendMethods, ...decl.mintMethods, ...decl.certifyMethods,
        ...decl.withdrawMethods, ...decl.proposeMethods, ...decl.voteMethods,
        ...decl.guardMethods,
        ...decl.stateDecls.flatMap( s => s.spendMethods ),
    ];
}

function _hasAnyMethod( decl: ContractDecl ): boolean
{
    return _allMethods( decl ).length > 0;
}

function _firstMethodAtLevel( decl: ContractDecl, level: ContractExecLevel ): FuncDecl | undefined
{
    return _allMethods( decl ).find( m => m.execLevel === level );
}

function _getMatchedPurposeBlockStatements(
    compiler: AstCompiler,
    methods: FuncDecl[],
    paramsInternalNamesMap: Map<string, string>,
    contextVarsMapping: RenamedVariables,
    /**
     * pre-derived (and already registered) redeemer union for this
     * dispatch site: the contract's MERGED direct union for direct-purpose
     * arms (its constructors may be a superset of `methods`), or the
     * per-state union for state spend arms.
     */
    redeemerTypeDef: StructDecl,
    contractRange: SourceRange,
): BodyStmt[] | undefined
{
    // usually 0 methods is checked before calling
    // but just in case it is not, we handle it here
    if( methods.length === 0 ) return [
        new FailStmt( undefined, contractRange )
    ];

    // inline shortcut ONLY when the whole union has a single constructor:
    // with the merged direct union, an arm whose purpose has one method but
    // whose union has more constructors must still go through the redeemer
    // match so the constructor tag is actually checked.
    if( redeemerTypeDef.constrs.length === 1 && methods.length === 1 ) {
        const method = methods[0];
        const stmts = _getRedeemerMethodBlockStatemets(
            compiler,
            method,
            redeemerTypeDef,
            paramsInternalNamesMap,
            contextVarsMapping
        );
        if( !Array.isArray( stmts ) ) return undefined;
        
        return stmts;
    }

    // multiple methods, need to match redeemer
    const redeemerMatchCases: MatchStmtCase[] = [];
    for( const method of methods ) {
        const stmts = _getRedeemerMethodBlockStatemets(
            compiler,
            method,
            redeemerTypeDef,
            paramsInternalNamesMap,
            contextVarsMapping
        );
        if( !Array.isArray( stmts ) ) return undefined;

        redeemerMatchCases.push(
            new MatchStmtCase(
                new NamedDeconstructVarDecl(
                    new Identifier( method.expr.name.text, method.expr.name.range ),
                    new Map<Identifier, VarDecl>(
                        redeemerTypeDef.constrs.find( c => c.name.text === method.expr.name.text )!.fields.map(( fieldDef, i ) => {
                            const param = method.expr.signature.params[i];
                            const range = param.range;

                            return [
                                new Identifier( fieldDef.name.text, range ),
                                param
                            ];
                        })
                    ),
                    undefined, // rest
                    undefined, // type (inferred from initExpr)
                    undefined, // initExpr
                    CommonFlags.Const,
                    method.expr.name.range
                ),
                new BlockStmt(
                    stmts,
                    contractRange
                ),
                method.expr.range
            )
        );
    }

    return [
        new MatchStmt(
            new TypeConversionExpr(
                new Identifier( contextVarsMapping.redeemerData, SourceRange.mock ),
                new AstNamedTypeExpr(
                    new Identifier( redeemerTypeDef.name.text, SourceRange.mock ),
                    [], // typeArgs
                    contractRange
                ),
                SourceRange.mock // mock range: generated expression should not appear in SourceTypeMap
            ),
            redeemerMatchCases,
            new MatchStmtElseCase(
                new FailStmt( undefined, contractRange ),
                contractRange
            ),
            contractRange
        ),
        new FailStmt( undefined, contractRange ) // unreachable in theory (else case)
    ];
}

type RenamedVariables = Record<string, string>;

function _getRedeemerMethodBlockStatemets(
    compiler: AstCompiler,
    method: FuncDecl,
    redeemerTypeDef: StructDecl,
    paramsInternalNamesMap: Map<string, string>,
    contextVarsMapping: RenamedVariables,
    /**
     * remember destructured context fields that have been renamed
     */
    renamedVariables: RenamedVariables = {}
): BodyStmt[] | undefined
{
    const redeemerTypeName = redeemerTypeDef.name.text;
    const methodExpr = method.expr;

    const redeemerTypeConstr = redeemerTypeDef.constrs.find( constr => constr.name.text === method.expr.name.text );
    if( !redeemerTypeConstr )
    throw new Error(`unreachable Internal Error: missing redeemer constructor ${method.expr.name.text}`);

    if( redeemerTypeConstr.fields.length !== methodExpr.signature.params.length )
    throw new Error(`unreachable Internal Error: redeemer constructor ${method.expr.name.text} fields length missmatch with method parameters length`);

    const body = methodExpr.bodyBlockStmt();
    compiler.program.symbols?.registerContextFields( body.range, Object.keys( contextVarsMapping ) );
    const result = _getMatchedRedeemerBlockStatements(
        compiler,
        body.stmts,
        paramsInternalNamesMap,
        contextVarsMapping,
        renamedVariables,
        body.range.end
    );
    if( !Array.isArray( result ) ) return undefined;

    // prepend redeemer fields destructuring if single method for this purpose
    if(
        redeemerTypeDef.constrs.length === 1
        && methodExpr.signature.params.length > 0
    ) {
        const fields = new Map<Identifier, VarDecl>(
            redeemerTypeConstr.fields.map(( fieldDef, i ) => {
                const param = methodExpr.signature.params[i];
                const range = param.range;
    
                return [
                    new Identifier( fieldDef.name.text, range ),
                    param
                ];
            })
        );

        result.unshift(
            new NamedDeconstructVarDecl(
                method.expr.name,
                fields,
                undefined, // rest
                undefined, // type (inferred from initExpr)
                new TypeConversionExpr(
                    new Identifier( contextVarsMapping.redeemerData, method.range ),
                    new AstNamedTypeExpr(
                        new Identifier( redeemerTypeName, method.range ),
                        [], // typeArgs
                        method.range
                    )
                ), // initExpr
                CommonFlags.Const,
                method.range
            )
        );
    };

    // always add implicit return void (unit) at the end of a method
    result.push(
        new ReturnStmt(
            new LitVoidExpr( methodExpr.range.atEnd() ),
            methodExpr.range.atEnd()
        )
    );
    return result;
}

function _getMatchedRedeemerBlockStatements(
    compiler: AstCompiler,
    stmts: BodyStmt[],
    paramsInternalNamesMap: Map<string, string>,
    contextVarsMapping: RenamedVariables | undefined,
    renamedVariables: RenamedVariables,
    /** where the block of `stmts` ends (a method's body), for the names they declare */
    scopeEnd?: number
): BodyStmt[] | undefined
{
    const result = stmts.slice();

    for( let i = 0; i < result.length; i++ ) {
        let stmt = result[i];

        if( isVarDecl( stmt ) ) stmt = new VarStmt([ stmt ], stmt.range );
        if( stmt instanceof VarStmt ) {
            if( stmt.declarations.length !== 1 ) {
                for( const varDecl of stmt.declarations ) {
                    if( varDecl.initExpr ) varDecl.initExpr = _exprReplaceParamsAndAssertNoLitContext(
                        compiler,
                        varDecl.initExpr,
                        paramsInternalNamesMap,
                        renamedVariables
                    );
                }
                continue;
            } 
            const varDecl = stmt.declarations[0];

            if(!( varDecl.initExpr instanceof LitContextExpr )) {
                // normal var decl
                if( varDecl.initExpr ) varDecl.initExpr = _exprReplaceParamsAndAssertNoLitContext(
                    compiler,
                    varDecl.initExpr,
                    paramsInternalNamesMap,
                    renamedVariables
                );
                continue;
            }

            // varDecl.initExpr is a LitContextExpr
            // handle context destructuring

            if(!( varDecl instanceof SingleDeconstructVarDecl ))
            return compiler.error(
                DiagnosticCode._context_can_only_be_destructured_as_an_unnamed_object,
                varDecl.range
            );
            if( !varDecl.isConst() )
            return compiler.error(
                DiagnosticCode._context_can_only_be_destructured_in_a_constant_declaration,
                varDecl.range
            );

            /**
             * statements to push instead of the context destructuring
             * (nested fields destructured)
             **/
            const newStmts: BodyStmt[] = [];
            
            const destructuredFieldsIds: string[] = [];
            // introduce destructured variables as renamed variables
            for( let [ fieldIdentifier, fieldVarDecl ] of varDecl.fields ) {
                if(!( contextVarsMapping && isObject( contextVarsMapping ) ))
                {
                    return compiler.error(
                        DiagnosticCode._context_can_only_be_accessed_in_a_contract_method,
                        fieldIdentifier.range
                    );
                }
                const realVarName = contextVarsMapping[ fieldIdentifier.text ];
                if( !realVarName && typeof realVarName !== "string" ) {
                    return compiler.error(
                        DiagnosticCode._0_is_not_available_in_this_contract_method_context,
                        fieldIdentifier.range, fieldIdentifier.text
                    );
                }

                if( destructuredFieldsIds.includes( fieldIdentifier.text ) ) {
                    return compiler.error(
                        DiagnosticCode.Duplicate_identifier_0,
                        fieldVarDecl.range, fieldIdentifier.text
                    );
                }
                destructuredFieldsIds.push( fieldIdentifier.text );

                if(!( fieldVarDecl instanceof SimpleVarDecl ))
                {
                    const uniqueName = getUniqueInternalName( fieldIdentifier.text );
                    // move nested field destructuring outside of this destructuring
                    fieldVarDecl.initExpr = new Identifier( uniqueName, fieldIdentifier.range );
                    fieldVarDecl.flags |= CommonFlags.Const;
                    newStmts.push( fieldVarDecl );
                    // replace destructured field with a simple renaming of the field
                    fieldVarDecl = SimpleVarDecl.onlyNameConst( uniqueName, fieldIdentifier.range );
                }

                const introducedVarName = fieldVarDecl.name.text;

                if( renamedVariables[ introducedVarName ] )
                return compiler.error(
                    DiagnosticCode.Duplicate_identifier_0,
                    fieldVarDecl.range, fieldIdentifier.text
                );

                // when reading `introducedVarName`, it will be replaced with `realVarName`
                renamedVariables[ introducedVarName ] = realVarName;
                // so it is never declared: the symbol index has it all the same, visible from the
                // destructuring to the end of the block
                declareSymbol( compiler.program, undefined, {
                    name: introducedVarName,
                    kind: "constant",
                    nameRange: fieldVarDecl.name.range,
                    range: fieldVarDecl.range,
                    visibleIn: { start: stmt.range.end, end: scopeEnd ?? result[ result.length - 1 ].range.end },
                });
                // debug information: the source name of `realVarName` in this method
                if( !isInternalName( introducedVarName ) )
                compiler.program.debugAliases.push({ name: introducedVarName, tirName: realVarName, range: fieldVarDecl.range });
            }

            // remove the context destrucuturing statement from the result
            // push new ones if any
            result.splice(i, 1, ...newStmts);
            i--;

            continue;
        } // if( stmt instanceof VarStmt )

        if(
            stmt instanceof BreakStmt
            || stmt instanceof ContinueStmt
            || stmt instanceof EmptyStmt
            || stmt instanceof UsingStmt
            || stmt instanceof UsingAliasStmt
        ) continue;

        if( isImplicitAssignmentStmt( stmt ) ) continue;
        if( isExplicitAssignmentStmt( stmt ) ) {
            const newAssingedExpr = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                stmt.assignedExpr,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newAssingedExpr ) return undefined;
            stmt.assignedExpr = newAssingedExpr;
            continue;
        }

        if( stmt instanceof BlockStmt ) {
            const nextBodyStmts = _getMatchedRedeemerBlockStatements(
                compiler,
                stmt.stmts,
                paramsInternalNamesMap,
                contextVarsMapping,
                renamedVariables
            );
            if( !Array.isArray( nextBodyStmts ) ) return undefined;
            stmt.stmts = nextBodyStmts;
            continue;
        }

        if( stmt instanceof ReturnStmt ) {
            if( !stmt.value ) continue;
            const newReturnExpr = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                stmt.value,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newReturnExpr ) return undefined;
            stmt.value = newReturnExpr;
            continue;
        }

        if( stmt instanceof IfStmt ) {
            const nextContidionExpr = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                stmt.condition,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !nextContidionExpr ) return undefined;
            stmt.condition = nextContidionExpr;

            const nextThenStmts = _getMatchedRedeemerBlockStatements(
                compiler,
                stmt.thenBranchBlock().stmts,
                paramsInternalNamesMap,
                contextVarsMapping,
                renamedVariables
            );
            if( !Array.isArray( nextThenStmts ) ) return undefined;
            stmt.thenBranch = new BlockStmt( nextThenStmts, stmt.thenBranch.range );

            if( stmt.elseBranch ) {
                const nextElseStmts = _getMatchedRedeemerBlockStatements(
                    compiler,
                    stmt.elseBranchBlock()!.stmts,
                    paramsInternalNamesMap,
                    contextVarsMapping,
                    renamedVariables
                );
                if( !Array.isArray( nextElseStmts ) ) return undefined;
                stmt.elseBranch = new BlockStmt( nextElseStmts, stmt.elseBranch.range );
            }
            continue;
        }

        if( stmt instanceof MatchStmt ) {
            const nextMatchExpr = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                stmt.matchExpr,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !nextMatchExpr ) return undefined;
            stmt.matchExpr = nextMatchExpr;

            for( let i = 0; i < stmt.cases.length; i++ ) {
                const c = stmt.cases[i];

                const nextCaseBody = _getMatchedRedeemerBlockStatements(
                    compiler,
                    c.bodyBlockStmt().stmts,
                    paramsInternalNamesMap,
                    contextVarsMapping,
                    renamedVariables
                );
                if( !Array.isArray( nextCaseBody ) ) return undefined;
                c.body = new BlockStmt( nextCaseBody, c.body.range );
            }

            if( stmt.elseCase ) {
                const nextElseBody = _getMatchedRedeemerBlockStatements(
                    compiler,
                    stmt.elseCase.bodyBlockStmt().stmts,
                    paramsInternalNamesMap,
                    contextVarsMapping,
                    renamedVariables
                );
                if( !Array.isArray( nextElseBody ) ) return undefined;
                stmt.elseCase.body = new BlockStmt( nextElseBody, stmt.elseCase.body.range );
            }
            continue;
        }

        if( stmt instanceof FailStmt ) {
            if( !stmt.value ) continue;
            const newFailExpr = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                stmt.value,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newFailExpr ) return undefined;
            stmt.value = newFailExpr;
            continue;
        }

        if( stmt instanceof AssertStmt ) {
            const newConditionExpr = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                stmt.condition,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newConditionExpr ) return undefined;
            stmt.condition = newConditionExpr;

            if( stmt.elseExpr ) {
                const newElseExpr = _exprReplaceParamsAndAssertNoLitContext(
                    compiler,
                    stmt.elseExpr,
                    paramsInternalNamesMap,
                    renamedVariables
                );
                if( !newElseExpr ) return undefined;
                stmt.elseExpr = newElseExpr;
            }
            continue;
        }

        if( stmt instanceof ForStmt ) {
            if( stmt.init ) {
                const nextInitStmts = _getMatchedRedeemerBlockStatements(
                    compiler,
                    [ stmt.init ],
                    paramsInternalNamesMap,
                    contextVarsMapping,
                    renamedVariables
                );
                if(!(
                    Array.isArray( nextInitStmts )
                    && nextInitStmts.length === 1
                )) return undefined;
                const nextInit = nextInitStmts[0];
                if(!( nextInit instanceof VarStmt ))
                throw new Error("unreachable::_getMatchedRedeemerBlockStatements::ForStmt::init");
                stmt.init = nextInit;
            }
            if( stmt.condition ) {
                const newConditionExpr = _exprReplaceParamsAndAssertNoLitContext(
                    compiler,
                    stmt.condition,
                    paramsInternalNamesMap,
                    renamedVariables
                );
                if( !newConditionExpr ) return undefined;
                stmt.condition = newConditionExpr;
            }
            for( let i = 0; i < stmt.updates.length; i++ ) {
                const updateStmt = stmt.updates[i];
                const nextUpdateStmts = _getMatchedRedeemerBlockStatements(
                    compiler,
                    [ updateStmt ],
                    paramsInternalNamesMap,
                    contextVarsMapping,
                    renamedVariables
                );
                if(!(
                    Array.isArray( nextUpdateStmts )
                    && nextUpdateStmts.length === 1
                )) return undefined;
                const nextUpdateStmt = nextUpdateStmts[0];
                if(!( isImplicitAssignmentStmt( nextUpdateStmt ) || isExplicitAssignmentStmt( nextUpdateStmt ) ))
                throw new Error("unreachable::_getMatchedRedeemerBlockStatements::ForStmt::update");
                stmt.updates[i] = nextUpdateStmt;
            }

            const nextBodyStmts = _getMatchedRedeemerBlockStatements(
                compiler,
                stmt.bodyBlock().stmts,
                paramsInternalNamesMap,
                contextVarsMapping,
                renamedVariables
            );
            if( !Array.isArray( nextBodyStmts ) ) return undefined;
            stmt.body = new BlockStmt( nextBodyStmts, stmt.body.range );
            continue;
        }

        if( stmt instanceof ForOfStmt ) {
            const newIterableExpr = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                stmt.iterable,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newIterableExpr ) return undefined;
            stmt.iterable = newIterableExpr;

            const nextBodyStmts = _getMatchedRedeemerBlockStatements(
                compiler,
                stmt.bodyBlock().stmts,
                paramsInternalNamesMap,
                contextVarsMapping,
                renamedVariables
            );
            if( !Array.isArray( nextBodyStmts ) ) return undefined;
            stmt.body = new BlockStmt( nextBodyStmts, stmt.body.range );
            continue;
        }
        if( stmt instanceof WhileStmt ) {
            const newConditionExpr = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                stmt.condition,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newConditionExpr ) return undefined;
            stmt.condition = newConditionExpr;

            const nextBodyStmts = _getMatchedRedeemerBlockStatements(
                compiler,
                stmt.bodyBlock().stmts,
                paramsInternalNamesMap,
                contextVarsMapping,
                renamedVariables
            );
            if( !Array.isArray( nextBodyStmts ) ) return undefined;
            stmt.body = new BlockStmt( nextBodyStmts, stmt.body.range );
            continue;
        }

        if( stmt instanceof TraceStmt ) {
            const newExpr = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                stmt.expr,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newExpr ) return undefined;
            stmt.expr = newExpr;
            continue;
        }

        if( stmt instanceof VoidStmt ) {
            const newExpr = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                stmt.expr,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newExpr ) return undefined;
            stmt.expr = newExpr;
            continue;
        }

        const tsEnsureExhaustiveCheck: never = stmt;
        console.error( stmt );
        throw new Error("unreachable::_getMatchedRedeemerBlockStatements::stmt::");
    }

    return result;
}

function _exprReplaceParamsAndAssertNoLitContext(
    compiler: AstCompiler,
    expr: PebbleExpr,
    paramsInternalNamesMap: Map<string, string>,
    renamedVariables: RenamedVariables,
): PebbleExpr | undefined
{
    if( expr instanceof LitContextExpr )
    return compiler.error(
        DiagnosticCode._context_can_only_be_destructured_as_an_unnamed_object,
        expr.range
    );
    if( isPropAccessExpr( expr ) && expr.object instanceof LitThisExpr )
    {
        const paramName = expr.prop.text;
        const internalName = paramsInternalNamesMap.get( paramName );
        if( !internalName )
        return compiler.error(
            DiagnosticCode._0_is_not_a_contract_parameter,
            expr.prop.range, paramName
        );

        // the param's name names it (the variable it becomes has a name of the compiler's)
        referenceSymbol( compiler.program, expr.prop.range, compiler.program.symbols?.symbolOfTirName( internalName ) );
        return new Identifier( internalName, expr.range );
    }
    if( expr instanceof LitThisExpr )
    return compiler.error(
        DiagnosticCode._this_in_a_contract_context_can_only_be_used_to_read_parameters_in_a_contract_method,
        expr.range
    );
    if( expr instanceof Identifier ) {
        const renamed = renamedVariables[ expr.text ];
        if( renamed )
        {
            // a name the context's destructuring introduced: the one visible here
            const file = expr.range.source?.absoluteProjPath;
            const symbols = compiler.program.symbols;
            if( symbols && file ) referenceSymbol( compiler.program, expr.range, symbols.visibleAt( file, expr.range.start ).find( s => s.name === expr.text ) );
            return new Identifier( renamed, expr.range );
        }
        return expr;
    }
    if(
        isUnaryPrefixExpr( expr )
        || expr instanceof NonNullExpr
    ) {
        const newOperand = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.operand,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newOperand ) return undefined;
        expr.operand = newOperand;
        return expr;
    }
    if(
        // isLitteralExpr( expr )
        expr instanceof LitVoidExpr
        || expr instanceof LitUndefExpr
        || expr instanceof LitTrueExpr
        || expr instanceof LitFalseExpr
        || expr instanceof LitThisExpr
        || expr instanceof LitContextExpr
        || expr instanceof LitStrExpr
        || expr instanceof LitIntExpr
        || expr instanceof LitHexBytesExpr
        || expr instanceof LitFailExpr
    ) return expr;
    if( expr instanceof LitArrExpr ) {
        for( let i = 0; i < expr.elems.length; i++ ) {
            const newElem = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                expr.elems[i],
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newElem ) return undefined;
            expr.elems[i] = newElem;
        }
        return expr;
    }
    if( expr instanceof LitMapExpr ) {
        // a map literal: its keys are expressions, as its values are
        for( const exprs of [ expr.keys, expr.values ] )
        for( let i = 0; i < exprs.length; i++ ) {
            const newExpr = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                exprs[i],
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newExpr ) return undefined;
            exprs[i] = newExpr;
        }
        return expr;
    }
    if(
        expr instanceof LitObjExpr
        || expr instanceof LitNamedObjExpr
    ) {
        // only the field *values* are expressions; field names are not variables
        for( let i = 0; i < expr.values.length; i++ ) {
            const newValue = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                expr.values[i],
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newValue ) return undefined;
            expr.values[i] = newValue;
        }
        return expr;
    }
    if( isBinaryExpr( expr ) ) {
        const newLeft = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.left,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newLeft ) return undefined;
        expr.left = newLeft;

        const newRight = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.right,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newRight ) return undefined;
        expr.right = newRight;

        return expr;
    }
    if( expr instanceof ParentesizedExpr ) {
        const newInner = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.expr,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newInner ) return undefined;
        expr.expr = newInner;
        return expr;
    }
    if( expr instanceof TypeConversionExpr ) {
        const newInner = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.expr,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newInner ) return undefined;
        expr.expr = newInner;
        return expr;
    }
    if( expr instanceof IsExpr ) {
        const newInner = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.instanceExpr,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newInner ) return undefined;
        expr.instanceExpr = newInner;
        return expr;
    }
    if( isPropAccessExpr( expr ) ) {
        const newObject = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.object,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newObject ) return undefined;
        expr.object = newObject;
        return expr;
    }
    if( expr instanceof ElemAccessExpr ) {
        const newObj = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.arrLikeExpr,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newObj ) return undefined;
        expr.arrLikeExpr = newObj;

        const newIndex = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.indexExpr,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newIndex ) return undefined;
        expr.indexExpr = newIndex;

        return expr;
    }
    if( expr instanceof TernaryExpr ) {
        const newCondition = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.condition,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newCondition ) return undefined;
        expr.condition = newCondition;

        const newIfTrue = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.ifTrue,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newIfTrue ) return undefined;
        expr.ifTrue = newIfTrue;

        const newIfFalse = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.ifFalse,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newIfFalse ) return undefined;
        expr.ifFalse = newIfFalse;

        return expr;
    }
    if( expr instanceof CaseExpr ) {
        const newTestExpr = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.matchExpr,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newTestExpr ) return undefined;
        expr.matchExpr = newTestExpr;

        for( let i = 0; i < expr.cases.length; i++ ) {
            const c = expr.cases[i];

            const newCaseBody = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                c.body,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newCaseBody ) return undefined;
            c.body = newCaseBody;
        }

        if( expr.wildcardCase ) {
            const newWildcardBody = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                expr.wildcardCase.body,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newWildcardBody ) return undefined;
            expr.wildcardCase.body = newWildcardBody;
        }

        return expr;
    }

    if( expr instanceof CallExpr ) {
        const newCallee = _exprReplaceParamsAndAssertNoLitContext(
            compiler,
            expr.funcExpr,
            paramsInternalNamesMap,
            renamedVariables
        );
        if( !newCallee ) return undefined;
        expr.funcExpr = newCallee;

        for( let i = 0; i < expr.args.length; i++ ) {
            const arg = expr.args[i];
            const newArg = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                arg,
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newArg ) return undefined;
            expr.args[i] = newArg;
        }

        return expr;
    }

    if( expr instanceof FuncExpr ) {

        const sigParams = expr.signature.params;
        for( const param of sigParams ) {
            if( param.initExpr ) param.initExpr = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                param.initExpr,
                paramsInternalNamesMap,
                renamedVariables
            );
        }

        const nextBodyStmts = _getMatchedRedeemerBlockStatements(
            compiler,
            expr.bodyBlockStmt().stmts,
            paramsInternalNamesMap,
            undefined, // contextVarsMapping,
            renamedVariables
        );
        if( !Array.isArray( nextBodyStmts ) ) return undefined;
        expr.body = new BlockStmt(
            nextBodyStmts,
            expr.body.range
        );

        return expr;
    }

    if( expr instanceof TemplateStrExpr ) {
        for( let i = 0; i < expr.exprs.length; i++ ) {
            const newSub = _exprReplaceParamsAndAssertNoLitContext(
                compiler,
                expr.exprs[i],
                paramsInternalNamesMap,
                renamedVariables
            );
            if( !newSub ) return undefined;
            expr.exprs[i] = newSub;
        }
        return expr;
    }

    const tsEnsureExhaustiveCheck: never = expr;
    console.error(expr);
    throw new Error("unreachable::_exprReplaceParamsAndAssertNoLitContext");
}

function _buildSpendCaseBlock(
    compiler: AstCompiler,
    contractDecl: ContractDecl,
    derived: DerivedContractTypes,
    paramsInternalNamesMap: Map<string, string>,
    baseContextVars: RenamedVariables,
    contractRange: SourceRange,
): BodyStmt[] | undefined
{
    const mockRange = SourceRange.mock;
    const hasPlainSpend = contractDecl.spendMethods.length > 0;
    const hasState = contractDecl.stateDecls.length > 0;

    // legacy / pure-plain-spend behavior: identical UPLC to before
    if( !hasState ) {
        return _getMatchedPurposeBlockStatements(
            compiler,
            contractDecl.spendMethods,
            paramsInternalNamesMap,
            baseContextVars,
            derived.directRedeemerTypeDef!,
            contractRange,
        );
    }

    // synthetic union datum type (derived + registered upfront)
    const datumTypeDef = derived.datumTypeDef!;
    const datumTypeName = datumTypeDef.name.text;

    // build fallback (used when datum is absent or doesn't match any state)
    // we bind the plain-spend redeemer match as a 0-arg function value, then
    // call it via `return fallback();` at every fallback site. the 0-arg-func
    // → delay lowering keeps the body emitted only once.
    let fallbackBindStmt: VarStmt | undefined;
    let fallbackFuncName: string | undefined;
    const makeFallbackBody = (): BodyStmt[] => {
        if( hasPlainSpend ) {
            return [
                new ReturnStmt(
                    new CallExpr(
                        new Identifier( fallbackFuncName!, mockRange ),
                        undefined, // genericTypeArgs
                        [],
                        mockRange
                    ),
                    mockRange
                )
            ];
        }
        return [ new FailStmt( undefined, contractRange ) ];
    };

    if( hasPlainSpend ) {
        fallbackFuncName = getUniqueInternalName("unknownDatum");
        // pure-plain-spend behavior: identical UPLC to before
        const plainBody = _getMatchedPurposeBlockStatements(
            compiler,
            contractDecl.spendMethods,
            paramsInternalNamesMap,
            baseContextVars,
            derived.directRedeemerTypeDef!,
            contractRange,
        );
        if( !Array.isArray( plainBody ) ) return undefined;

        fallbackBindStmt = new VarStmt(
            [
                new SimpleVarDecl(
                    new Identifier( fallbackFuncName, mockRange ),
                    new AstFuncType(
                        [], // params
                        new AstVoidType( mockRange ),
                        mockRange
                    ),
                    new FuncExpr(
                        new Identifier( fallbackFuncName, mockRange ),
                        CommonFlags.None,
                        [], // typeParams
                        new AstFuncType(
                            [], // params
                            new AstVoidType( mockRange ),
                            mockRange
                        ),
                        new BlockStmt( plainBody, contractRange ),
                        ArrowKind.None,
                        mockRange
                    ), // initExpr
                    CommonFlags.Const,
                    mockRange
                )
            ],
            mockRange
        );
    }

    const datumUniqueName = getUniqueInternalName("datum");
    const datumAsUnionName = getUniqueInternalName("datumUnion");

    // build per-state cases
    const datumMatchCases: MatchStmtCase[] = [];
    for( const stateDecl of contractDecl.stateDecls ) {
        let stateBody: BodyStmt[];

        // deconstruct each field of the state's constructor into a fresh
        // internal placeholder so the existing match-compiler accepts the
        // pattern (which requires every field to be specified)
        const fieldExtracts = stateDecl.fields.map( f => ({
            originalName: f.name.text,
            extractName: getUniqueInternalName( `${stateDecl.name.text}_${f.name.text}` ),
            range: f.name.range,
        }) );

        if( stateDecl.spendMethods.length === 0 ) {
            // readonly-state: never spendable
            stateBody = [ new FailStmt( undefined, stateDecl.range ) ];
        } else {
            // synthesize a per-state single-constructor struct so that
            // `state.fieldName` is type-checked against a struct that has
            // only this state's fields (the multi-ctor union would reject
            // the access since fields differ across constructors).
            const perStateStructDecl = new StructDecl(
                new Identifier(
                    getUniqueInternalName( `${contractDecl.name.text}_${stateDecl.name.text}` ),
                    mockRange
                ),
                [], // typeParams
                [
                    new StructConstrDecl(
                        new Identifier( stateDecl.name.text, mockRange ),
                        stateDecl.fields,
                        stateDecl.range
                    )
                ],
                // tagged, like the contract datum this is a view of
                StructDeclAstFlags.onlyDataEncoding,
                stateDecl.range
            );
            compiler.registerInternalTypeDecl( perStateStructDecl );
            const stateFile = stateDecl.name.range.source?.absoluteProjPath;
            if( stateFile ) compiler.registerInternalStructSymbol( perStateStructDecl, compiler.program.symbols?.symbolAt( stateFile, stateDecl.name.range.start ) );
            const perStateStructName = perStateStructDecl.name.text;

            // synthesize: const state = StateStruct{ field1: _f1, ... };
            // - state has type StateStruct (single-ctor) so state.x type-checks
            // - LitNamedObjExpr at expressify short-circuits property access
            //   to the bound field value (the extracted variable)
            const stateUniqueName = getUniqueInternalName( `state_${stateDecl.name.text}` );
            const stateBindStmt = new VarStmt(
                [
                    new SimpleVarDecl(
                        new Identifier( stateUniqueName, mockRange ),
                        new AstNamedTypeExpr(
                            new Identifier( perStateStructName, mockRange ),
                            [], // typeArgs
                            mockRange
                        ),
                        new LitNamedObjExpr(
                            new Identifier( stateDecl.name.text, mockRange ),
                            fieldExtracts.map( fe => new Identifier( fe.originalName, mockRange ) ),
                            fieldExtracts.map( fe => new Identifier( fe.extractName, mockRange ) ),
                            mockRange,
                            new Identifier( perStateStructName, mockRange )
                        ), // initExpr
                        CommonFlags.Const,
                        mockRange
                    )
                ],
                mockRange
            );

            const perStateContextVars: RenamedVariables = Object.freeze({
                ...baseContextVars,
                state: stateUniqueName,
            });

            const redeemerStmts = _getMatchedPurposeBlockStatements(
                compiler,
                stateDecl.spendMethods,
                paramsInternalNamesMap,
                perStateContextVars,
                derived.stateRedeemerTypeDefs.get( stateDecl.name.text )!,
                stateDecl.range,
            );
            if( !Array.isArray( redeemerStmts ) ) return undefined;

            stateBody = [ stateBindStmt, ...redeemerStmts ];
        }

        const fieldsMap = new Map<Identifier, VarDecl>(
            fieldExtracts.map( fe => [
                new Identifier( fe.originalName, mockRange ),
                SimpleVarDecl.onlyNameConst( fe.extractName, mockRange )
            ])
        );

        datumMatchCases.push(
            new MatchStmtCase(
                new NamedDeconstructVarDecl(
                    new Identifier( stateDecl.name.text, mockRange ),
                    fieldsMap,
                    undefined, // rest
                    undefined, // type
                    undefined, // initExpr
                    CommonFlags.Const,
                    stateDecl.range
                ),
                new BlockStmt( stateBody, stateDecl.range ),
                stateDecl.range
            )
        );
    }

    // bind: const datumUnion: ContractDatum = datum as ContractDatum;
    // we match on this bound variable so the existing match-narrowing
    // mechanism narrows it to the matched constructor inside each arm.
    const datumAsUnionBindStmt = new VarStmt(
        [
            new SimpleVarDecl(
                new Identifier( datumAsUnionName, mockRange ),
                new AstNamedTypeExpr(
                    new Identifier( datumTypeName, mockRange ),
                    [], // typeArgs
                    mockRange
                ),
                new TypeConversionExpr(
                    new Identifier( datumUniqueName, mockRange ),
                    new AstNamedTypeExpr(
                        new Identifier( datumTypeName, mockRange ),
                        [], // typeArgs
                        mockRange
                    ),
                    mockRange
                ),
                CommonFlags.Const,
                mockRange
            )
        ],
        mockRange
    );

    const datumMatchStmt = new MatchStmt(
        new Identifier( datumAsUnionName, mockRange ),
        datumMatchCases,
        new MatchStmtElseCase(
            new BlockStmt( makeFallbackBody(), contractRange ),
            contractRange
        ),
        contractRange
    );

    // BUG 20 (masterpiece): the datum is UNTRUSTED data — the state match
    // lowers to a bare `case` over the union constructors, so an ill-formed
    // datum (non-constr, or an unknown constructor tag) crashed BEFORE
    // dispatch instead of reaching the bare-`spend` fallback. Guard the
    // decode explicitly:
    //   if( chooseData<bool>( datum, true, false.. ) )   // is it a constr?
    //       if( unConstrData( datum ).index < nStates )  // known state tag?
    //           <cast + state match>
    //       else fallback
    //   else fallback
    const mkStdBuiltin = ( fn: string ) => new DotPropAccessExpr(
        new DotPropAccessExpr(
            new Identifier( "std", mockRange ),
            new Identifier( "builtins", mockRange ),
            mockRange
        ),
        new Identifier( fn, mockRange ),
        mockRange
    );
    const datumIsConstrCond = new CallExpr(
        mkStdBuiltin( "chooseData" ),
        [ new AstBooleanType( mockRange ) ],
        [
            new Identifier( datumUniqueName, mockRange ),
            new LitTrueExpr( mockRange ),   // caseConstr
            new LitFalseExpr( mockRange ),  // caseMap
            new LitFalseExpr( mockRange ),  // caseList
            new LitFalseExpr( mockRange ),  // caseIData
            new LitFalseExpr( mockRange ),  // caseBData
        ],
        mockRange
    );
    const datumTagInRangeCond = new LessThanExpr(
        new DotPropAccessExpr(
            new CallExpr(
                mkStdBuiltin( "unConstrData" ),
                undefined, // genericTypeArgs
                [ new Identifier( datumUniqueName, mockRange ) ],
                mockRange
            ),
            new Identifier( "index", mockRange ),
            mockRange
        ),
        new LitIntExpr( BigInt( contractDecl.stateDecls.length ), mockRange ),
        mockRange
    );
    const guardedDatumDispatch = new IfStmt(
        datumIsConstrCond,
        new BlockStmt([
            new IfStmt(
                datumTagInRangeCond,
                new BlockStmt( [ datumAsUnionBindStmt, datumMatchStmt ], contractRange ),
                new BlockStmt( makeFallbackBody(), contractRange ),
                mockRange
            )
        ], contractRange ),
        new BlockStmt( makeFallbackBody(), contractRange ),
        mockRange
    );

    // outer match: optionalDatum -> Some{ value: datum } / Nothing
    const optionalMatch = new MatchStmt(
        new Identifier( baseContextVars.optionalDatum, mockRange ),
        [
            new MatchStmtCase(
                new NamedDeconstructVarDecl(
                    new Identifier( "Some", mockRange ),
                    new Map<Identifier, VarDecl>([
                        [
                            new Identifier( "value", mockRange ),
                            SimpleVarDecl.onlyNameConst( datumUniqueName, mockRange )
                        ]
                    ]),
                    undefined, // rest
                    undefined, // type
                    undefined, // initExpr
                    CommonFlags.Const,
                    contractRange
                ),
                new BlockStmt(
                    [ guardedDatumDispatch ],
                    contractRange
                ),
                contractRange
            ),
            new MatchStmtCase(
                new NamedDeconstructVarDecl(
                    new Identifier( "None", mockRange ),
                    new Map(),
                    undefined, // rest
                    undefined, // type
                    undefined, // initExpr
                    CommonFlags.Const,
                    contractRange
                ),
                new BlockStmt( makeFallbackBody(), contractRange ),
                contractRange
            ),
        ],
        undefined, // elseCase
        contractRange
    );

    const result: BodyStmt[] = [];
    if( fallbackBindStmt ) result.push( fallbackBindStmt );
    result.push( optionalMatch );
    return result;
}
