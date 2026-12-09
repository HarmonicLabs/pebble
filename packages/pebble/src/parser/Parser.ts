import { Identifier } from "../ast/nodes/common/Identifier";
import { NamedDeconstructVarDecl } from "../ast/nodes/statements/declarations/VarDecl/NamedDeconstructVarDecl";
import { SingleDeconstructVarDecl } from "../ast/nodes/statements/declarations/VarDecl/SingleDeconstructVarDecl";
import { VarDecl } from "../ast/nodes/statements/declarations/VarDecl/VarDecl";
import { VarStmt } from "../ast/nodes/statements/VarStmt";
import { PebbleAst } from "../ast/PebbleAst";
import { SourceKind, Source } from "../ast/Source/Source";
import { CommonFlags, LIBRARY_PREFIX, PATH_DELIMITER } from "../common";
import { DiagnosticEmitter } from "../diagnostics/DiagnosticEmitter";
import { DiagnosticMessage } from "../diagnostics/DiagnosticMessage";
import { DiagnosticCode } from "../diagnostics/diagnosticMessages.generated";
import { Token } from "../tokenizer/Token";
import { Tokenizer, TokenizerState } from "../tokenizer/Tokenizer";
import { isNonEmpty } from "../utils/isNonEmpty";
import { PebbleExpr } from "../ast/nodes/expr/PebbleExpr";
import { SourceRange } from "../ast/Source/SourceRange";
import { SimpleVarDecl } from "../ast/nodes/statements/declarations/VarDecl/SimpleVarDecl";
import { ArrayLikeDeconstr } from "../ast/nodes/statements/declarations/VarDecl/ArrayLikeDeconstr";
import { IdentifierHandling } from "../tokenizer/IdentifierHandling";
import { makeUnaryPrefixExpr } from "../ast/nodes/expr/unary/UnaryPrefixExpr";
import { LitUndefExpr } from "../ast/nodes/expr/litteral/LitUndefExpr";
import { LitVoidExpr } from "../ast/nodes/expr/litteral/LitVoidExpr";
import { LitFalseExpr } from "../ast/nodes/expr/litteral/LitFalseExpr";
import { LitThisExpr } from "../ast/nodes/expr/litteral/LitThisExpr";
import { LitTrueExpr } from "../ast/nodes/expr/litteral/LitTrueExpr";
import { ParentesizedExpr } from "../ast/nodes/expr/ParentesizedExpr";
import { ArrowKind } from "../ast/nodes/expr/functions/ArrowKind";
import { FuncExpr, TypeParamDecl } from "../ast/nodes/expr/functions/FuncExpr";
import { AstBooleanType, AstBytesType, AstListType, AstIntType, AstNativeOptionalType, AstVoidType, AstLinearMapType, AstFuncType } from "../ast/nodes/types/AstNativeTypeExpr";
import { AstNamedTypeExpr } from "../ast/nodes/types/AstNamedTypeExpr";
import { AstRedeemerOfTypeExpr } from "../ast/nodes/types/AstRedeemerOfTypeExpr";
import { LitArrExpr } from "../ast/nodes/expr/litteral/LitArrExpr";
import { LitNamedObjExpr } from "../ast/nodes/expr/litteral/LitNamedObjExpr";
import { LitObjExpr } from "../ast/nodes/expr/litteral/LitObjExpr";
import { LitMapExpr } from "../ast/nodes/expr/litteral/LitMapExpr";
import { LitStrExpr } from "../ast/nodes/expr/litteral/LitStrExpr";
import { TemplateStrExpr } from "../ast/nodes/expr/litteral/TemplateStrExpr";
import { LitIntExpr } from "../ast/nodes/expr/litteral/LitIntExpr";
import { LitHexBytesExpr } from "../ast/nodes/expr/litteral/LitHexBytesExpr";
import { ContractExecLevel } from "../ast/nodes/statements/declarations/FuncDecl";
import { CallExpr } from "../ast/nodes/expr/functions/CallExpr";
import { BlockStmt } from "../ast/nodes/statements/BlockStmt";
import { BreakStmt } from "../ast/nodes/statements/BreakStmt";
import { ContinueStmt } from "../ast/nodes/statements/ContinueStmt";
import { ForStmt } from "../ast/nodes/statements/ForStmt";
import { ForOfStmt } from "../ast/nodes/statements/ForOfStmt";
import { IfStmt } from "../ast/nodes/statements/IfStmt";
import { ReturnStmt } from "../ast/nodes/statements/ReturnStmt";
import { EmptyStmt } from "../ast/nodes/statements/EmptyStmt";
import { FuncDecl } from "../ast/nodes/statements/declarations/FuncDecl";
import { CharCode } from "../utils/CharCode";
import { FailStmt } from "../ast/nodes/statements/FailStmt";
import { TraceStmt } from "../ast/nodes/statements/TraceStmt";
import { VoidStmt } from "../ast/nodes/statements/VoidStmt";
import { AssertStmt } from "../ast/nodes/statements/AssertStmt";
import { TestStmt } from "../ast/nodes/statements/TestStmt";
import { TestParam } from "../ast/nodes/statements/TestParam";
import { MatchStmt, MatchStmtCase, MatchStmtElseCase } from "../ast/nodes/statements/MatchStmt";
import { WhileStmt } from "../ast/nodes/statements/WhileStmt";
import { CaseExpr, CaseExprMatcher, CaseWildcardMatcher } from "../ast/nodes/expr/CaseExpr";
import { StructConstrDecl, StructDecl, StructDeclAstFlags } from "../ast/nodes/statements/declarations/StructDecl";
import { InterfaceDecl, InterfaceDeclMethod } from "../ast/nodes/statements/declarations/InterfaceDecl";
import { ImportStarStmt } from "../ast/nodes/statements/ImportStarStmt";
import { ImportDecl, ImportStmt } from "../ast/nodes/statements/ImportStmt";
import { ExportImportStmt } from "../ast/nodes/statements/ExportImportStmt";
import { ExportStarStmt } from "../ast/nodes/statements/ExportStarStmt";
import { InterfaceMethodImpl, TypeImplementsStmt } from "../ast/nodes/statements/TypeImplementsStmt";
import { TypeAliasDecl } from "../ast/nodes/statements/declarations/TypeAliasDecl";
import { EnumDecl, EnumValueDecl } from "../ast/nodes/statements/declarations/EnumDecl";
import { TypeConversionExpr } from "../ast/nodes/expr/TypeConversionExpr";
import { NonNullExpr } from "../ast/nodes/expr/unary/NonNullExpr";
import { ElemAccessExpr } from "../ast/nodes/expr/ElemAccessExpr";
import { IsExpr } from "../ast/nodes/expr/IsExpr";
import { TernaryExpr } from "../ast/nodes/expr/TernaryExpr";
import { makePropAccessExpr } from "../ast/nodes/expr/PropAccessExpr";
import { makeBinaryExpr } from "../ast/nodes/expr/binary/BinaryExpr";
import { AssignmentStmt, isAssignmentStmt, makeAssignmentStmt } from "../ast/nodes/statements/AssignmentStmt";
import { AstTypeExpr } from "../ast/nodes/types/AstTypeExpr";
import { hoistStatementsInplace } from "./hoistStatementsInplace";
import { UsingAliasStmt, UsingPath, UsingRhs, UsingStmt, UsingStmtDeclaredConstructor } from "../ast/nodes/statements/UsingStmt";
import { NamespaceDecl, NamespaceMember, NamespaceMemberStmt } from "../ast/nodes/statements/declarations/NamespaceDecl";
import { IncrStmt } from "../ast/nodes/statements/IncrStmt";
import { DecrStmt } from "../ast/nodes/statements/DecrStmt";
import { ExportStmt } from "../ast/nodes/statements/ExportStmt";
import { defaultSymbolForge } from "../compiler/internalVar";
import { BodyStmt, TopLevelStmt } from "../ast/nodes/statements/PebbleStmt";
import { Precedence, determinePrecedence } from "./Precedence";
import { tokenFromKeyword } from "../tokenizer/utils/tokenFromKeyword";
import { LitFailExpr } from "../ast/nodes/expr/litteral/LitFailExpr";
import { ContractDecl } from "../ast/nodes/statements/declarations/ContractDecl";
import { StateDecl } from "../ast/nodes/statements/declarations/StateDecl";
import { LitContextExpr } from "../ast/nodes/expr/litteral/LitContextExpr";
import { tokenIsAlsoIdentifier } from "../tokenizer/utils/tokenIsAlsoIdentifier";

interface ParseStmtOpts {
    isExport?: boolean;
    topLevel?: boolean;
}

export class Parser extends DiagnosticEmitter
{
    readonly tn: Tokenizer;
    /**
     * When set, the leading primary of the next parsed expression must NOT be
     * interpreted as a named-object/struct literal (`Ident{ ... }`).
     *
     * This is needed for statements of the form `<keyword> <expr> { ... }`
     * (eg. `match subject { ... }`) where the `{` introduces the statement
     * block, not a struct literal body. The flag is consumed (and cleared) by
     * the first `parseExprStart` call, so nested expressions still allow
     * struct literals.
     */
    private _noStructLiteral: boolean = false;
    /**
     * When set (while parsing the subject / arm bodies of a `case` expression),
     * the `is` keyword is treated as a low-precedence arm separator rather than
     * the binary `is` (type-narrowing) operator. This lets an arm body absorb
     * higher-precedence operators (comparisons, arithmetic, etc.) while still
     * stopping before the next arm's `is`.
     *
     * Inside parentheses the body is re-parsed at a low precedence, so a binary
     * `is` there is still recognised normally (eg. `=> ( x is Foo )`).
     */
    private _caseArmIsLowPrec: boolean = false;
    constructor(
        tokenizer: Tokenizer,
        diagnostics: DiagnosticMessage[] | undefined = undefined
    ) {
        super( diagnostics );
        this.tn = tokenizer;
    }

    static parseFile(
        path: string,
        src: string,
        getUid: () => string = defaultSymbolForge.getUid.bind( defaultSymbolForge ),
        isEntry: boolean = false
    ): [ Source, DiagnosticMessage[] ]
    {
        const internalPath = path; // getInternalPath( path );
    
        const kind = (
            isEntry
            ? SourceKind.UserEntry
            : path.startsWith(LIBRARY_PREFIX)
                ? path.indexOf(PATH_DELIMITER, LIBRARY_PREFIX.length) < 0
                    ? SourceKind.LibraryEntry
                    : SourceKind.Library
                : SourceKind.User
        );
    
        const source = new Source(
            kind,
            internalPath,
            getUid(),
            src
        );

        return [
            source,
            Parser.parseSource( source )
        ]; 
    }
    
    static parseSource(
        src: Source,
        diagnostics?: DiagnosticMessage[]
    ): DiagnosticMessage[]
    {
        return new Parser(
            new Tokenizer( src ),
            diagnostics
        ).parseSource();
    }

    parseSource(): DiagnosticMessage[]
    {
        const src = this.tn.source;
        if( src.statements.length > 0 ) return this.diagnostics;

        const tn = this.tn;
        let stmt: any;
        while( !tn.eof() )
        {
            stmt = this.parseTopLevelStatement();
            if( stmt ) src.statements.push( stmt );
            else this.skipStatement();
        }

        hoistStatementsInplace( src.statements );

        return this.diagnostics;
    }

    parseTopLevelStatement(): TopLevelStmt | undefined
    {
        const tn = this.tn;
        
        let flags = CommonFlags.None;
        // where the statement's first token starts; `tn.pos` is where the
        // previous statement ended, which put every declaration's range
        // (diagnostics, sourcemaps) on the line before it
        tn.peek();
        let startPos = tn.nextTokenPos;

        // `export` keyword
        // `export default` is NOT supported (`export default` should have never exsisted)
        if( tn.skip( Token.Export ) ) {
            const exportEnd = tn.pos;
            // Re-export forms `export * from "..."` / `export { x } from "..."`
            // parse through `parseExport` (supported since 0.4.3): the
            // referenced file becomes a dependency edge and its exported
            // symbols are merged into this file's exports.
            const afterExport = tn.peek();
            if( afterExport === Token.Asterisk || afterExport === Token.OpenBrace )
            {
                return this.parseExport( startPos );
            }
            const stmt = this.parseTopLevelStatement();
            if( !stmt ) return undefined;
            // `export contract` is allowed since 0.3.7: it exports the
            // contract's TYPE-level symbols (datum union, redeemer unions)
            return new ExportStmt( stmt, tn.range( startPos, exportEnd ) );
        }

        const initialState = tn.mark();

        let statement: PebbleAst | undefined = undefined;
        let first = tn.peek();
        if (startPos < 0) startPos = tn.nextTokenPos;

        switch( first ) {
            case Token.Var:
            case Token.Let:
            case Token.Const: {
                tn.next(); // skip `const` | `let` | `var`
                flags |= first === Token.Const ? CommonFlags.Const : CommonFlags.Let;

                if( tn.skip( Token.Enum ) )
                {
                    tn.reset( initialState );
                    this.skipStatement();
                    return this.error(
                        DiagnosticCode.Not_implemented_0,
                        tn.range(), "const enum"
                    );
                }
                statement = this.parseVarStmt( flags, startPos );
                break;
            }
            case Token.Using: {
                tn.next(); // skip `using`
                statement = this.parseUsingDecl();
                break;
            }
            case Token.Namespace: {
                tn.next(); // skip `namespace`
                statement = this.parseNamespaceDecl( startPos );
                break;
            }
            case Token.Enum: {
                tn.next();
                statement = this.parseEnum(flags, startPos);
                // decorators = undefined;
                break;
            }
            case Token.Function: {
                tn.next();
                statement = this.parseFuncDecl(flags, startPos);
                // decorators = undefined;
                break;
            }
            case Token.Data: {
                // `next()` skips `data` keyword
                tn.next();
                let extraFlags = StructDeclAstFlags.onlyDataEncoding;
                // accept `data untagged struct ...`
                if( tn.peek() === Token.Untagged ) {
                    tn.next();
                    extraFlags |= StructDeclAstFlags.untagged;
                }
                // positions on (expected) `struct` keyword
                if( tn.peek() !== Token.Struct ) {
                    return this.error(
                        DiagnosticCode._0_expected,
                        tn.range(), "struct"
                    );
                }
                tn.next(); // skip `struct`
                statement = this.parseStruct(
                    extraFlags,
                    flags,
                    startPos
                );
                break;
            }
            case Token.Runtime: {
                // `next()` skips `runtime` keyword
                tn.next();
                // positions on (expected) `struct` keyword
                if( tn.peek() !== Token.Struct ) {
                    return this.error(
                        DiagnosticCode._0_expected,
                        tn.range(), "struct"
                    );
                }
                tn.next(); // skip `struct`
                statement = this.parseStruct(
                    StructDeclAstFlags.onlySopEncoding,
                    flags,
                    startPos
                );
                break;
            }
            case Token.Struct: {
                tn.next();
                statement = this.parseStruct( StructDeclAstFlags.none, flags, startPos );
                break;
            }
            case Token.Untagged: {
                // `untagged` keyword forces listData encoding (single ctor).
                // Accept: `untagged struct ...` or `untagged data struct ...`.
                tn.next(); // skip `untagged`
                let extraFlags = StructDeclAstFlags.untagged;
                if( tn.peek() === Token.Data ) {
                    tn.next(); // skip `data`
                    extraFlags |= StructDeclAstFlags.onlyDataEncoding;
                }
                if( tn.peek() !== Token.Struct ) {
                    return this.error(
                        DiagnosticCode._0_expected,
                        tn.range(), "struct"
                    );
                }
                tn.next(); // skip `struct`
                statement = this.parseStruct( extraFlags, flags, startPos );
                break;
            }
            case Token.Interface: {
                tn.next();
                statement = this.parseInterface(flags, startPos);
                // decorators = undefined;
                break;
            }
            case Token.Import: {
                tn.next();
                statement = this.parseImport();
                break;
            }
            case Token.Type: { // also identifier // no more
                // let state = tn.mark();
                tn.next();
                // if (tn.peek(IdentifierHandling.Prefer) === Token.Identifier) {
                //     tn.discard(state);
                //     statement = this.parseTypeDeclaration(flags, startPos);
                //     // decorators = undefined;
                // } else {
                //     tn.reset(state);
                //     statement = this.parseStatement(true);
                // }
                statement = this.parseTypeStmt(flags, startPos);
                break;
            }
            case Token.Contract: {
                tn.next(); // skip `contract`
                statement = this.parseContractDecl( startPos );
                break;
            }
            default: {
                statement = this.parseStatement({ topLevel: true, isExport: false });
            }
            break;
        }

        tn.skip( Token.Semicolon ); // if any

        return statement;
    }

    parseContractDecl( startPos: number ): ContractDecl | undefined
    {
        const tn = this.tn;
        startPos = typeof startPos === "number" ? startPos : tn.tokenPos;

        // at 'contract': Identifier '{' ... '}'

        const contractName = this.parseIdentifier();
        if( !contractName )
        return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );

        if( !tn.skip( Token.OpenBrace ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "{"
        );

        const params: SimpleVarDecl[] = [];
        const spendMethods: FuncDecl[] = [];
        const mintMethods: FuncDecl[] = [];
        const certifyMethods: FuncDecl[] = [];
        const withdrawMethods: FuncDecl[] = [];
        const proposeMethods: FuncDecl[] = [];
        const voteMethods: FuncDecl[] = [];
        const guardMethods: FuncDecl[] = [];
        const stateDecls: StateDecl[] = [];
        while( !tn.skip( Token.CloseBrace ) )
        {
            tn.skip( Token.Semicolon ); // if any

            const thisStartPos = tn.tokenPos;

            const prevState = tn.mark();
            let nextToken = tn.next();

            // optional execution-level keyword: `top <purpose>` / `nested <purpose>`
            let execLevel: ContractExecLevel = "top";
            if( nextToken === Token.Top || nextToken === Token.Nested )
            {
                const levelToken = nextToken;
                const afterLevel = tn.next();
                if( !isContractPurposeToken( afterLevel ) )
                return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "contract method purpose (spend, mint, certify, withdraw, propose, vote, guard)"
                );
                execLevel = levelToken === Token.Nested ? "nested" : "top";
                nextToken = afterLevel;
            }

            switch( nextToken ) {
                case Token.State: {
                    const stateDecl = this.parseStateDecl( thisStartPos );
                    if( !stateDecl ) return undefined;

                    if( stateDecls.some( s => s.name.text === stateDecl.name.text ) )
                    return this.error(
                        DiagnosticCode.Duplicate_identifier_0,
                        stateDecl.name.range, stateDecl.name.text
                    );

                    stateDecls.push( stateDecl );
                    continue;
                }
                break;
                case Token.Param: {
                    const varDecl = this._parseVarDecl( CommonFlags.Const );
                    if( !varDecl ) return undefined;
                    if(!( varDecl instanceof SimpleVarDecl ))
                    return this.error(
                        DiagnosticCode._0_expected,
                        varDecl.range, "simple variable declaration"
                    );

                    if( !varDecl.type )
                    return this.error(
                        DiagnosticCode._0_expected,
                        varDecl.range, "Type annotation"
                    );

                    if( varDecl.initExpr )
                    return this.error(
                        DiagnosticCode.Contract_parameters_cannot_have_an_initializer_expression,
                        varDecl.range
                    );

                    params.push( varDecl );
                    continue;
                }
                break;
                // methods
                case Token.Spend:
                case Token.Mint: 
                case Token.Certify: 
                case Token.Withdraw: 
                case Token.Propose:
                case Token.Vote:
                case Token.Guard: {
                    const funcDecl = this.parseFuncDecl(
                        CommonFlags.None,
                        thisStartPos,
                        new AstVoidType( tn.range() )
                    );
                    if( !funcDecl ) return undefined;
                    if(!( funcDecl.expr.signature.returnType instanceof AstVoidType ))
                    return this.error(
                        DiagnosticCode.Contract_methods_must_return_void_or_fail,
                        funcDecl.expr.signature.returnType?.range ?? funcDecl.expr.signature.range
                    );
                    funcDecl.execLevel = execLevel;

                    (
                        nextToken === Token.Spend ? spendMethods :
                        nextToken === Token.Mint ? mintMethods :
                        nextToken === Token.Certify ? certifyMethods :
                        nextToken === Token.Withdraw ? withdrawMethods :
                        nextToken === Token.Propose ? proposeMethods :
                        nextToken === Token.Vote ? voteMethods :
                        nextToken === Token.Guard ? guardMethods :
                        spendMethods // default to spendMethods, should never happen
                    ).push( funcDecl );
                    continue;
                }
                break;

                default: {
                    tn.reset( prevState );
                    return this.error(
                        DiagnosticCode._0_expected,
                        tn.range(), "contract member declaration"
                    );
                }
            }
            continue;
        }

        return new ContractDecl(
            contractName,
            params,
            spendMethods,
            mintMethods,
            certifyMethods,
            withdrawMethods,
            proposeMethods,
            voteMethods,
            guardMethods,
            stateDecls,
            tn.range( startPos, tn.pos )
        );
    }

    parseStateDecl( startPos: number ): StateDecl | undefined
    {
        const tn = this.tn;
        startPos = typeof startPos === "number" ? startPos : tn.tokenPos;

        // at 'state': Identifier '{' ... '}'

        if( !tn.skipIdentifier() )
        return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );

        const name = new Identifier( tn.readIdentifier(), tn.range() );

        if( !tn.skip( Token.OpenBrace ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "{"
        );

        const fields: SimpleVarDecl[] = [];
        const spendMethods: FuncDecl[] = [];

        while( !tn.skip( Token.CloseBrace ) )
        {
            tn.skip( Token.Comma ); // if any
            tn.skip( Token.Semicolon ); // if any

            if( tn.skip( Token.CloseBrace ) ) break;

            const memberStartPos = tn.tokenPos;
            const prevState = tn.mark();
            let nextToken = tn.next();

            // optional execution-level keyword before a spend method; a field
            // may legitimately be NAMED `top`/`nested`, so only treat the
            // token as a level when a purpose keyword follows
            let execLevel: ContractExecLevel = "top";
            if( nextToken === Token.Top || nextToken === Token.Nested )
            {
                const levelState = tn.mark();
                const afterLevel = tn.next();
                if( isContractPurposeToken( afterLevel ) )
                {
                    execLevel = nextToken === Token.Nested ? "nested" : "top";
                    nextToken = afterLevel;
                }
                else tn.reset( levelState );
            }

            if( nextToken === Token.Spend ) {
                const funcDecl = this.parseFuncDecl(
                    CommonFlags.None,
                    memberStartPos,
                    new AstVoidType( tn.range() )
                );
                if( !funcDecl ) return undefined;
                if(!( funcDecl.expr.signature.returnType instanceof AstVoidType ))
                return this.error(
                    DiagnosticCode.Contract_methods_must_return_void_or_fail,
                    funcDecl.expr.signature.returnType?.range ?? funcDecl.expr.signature.range
                );
                funcDecl.execLevel = execLevel;
                spendMethods.push( funcDecl );
                continue;
            }

            if(
                nextToken === Token.Mint
                || nextToken === Token.Certify
                || nextToken === Token.Withdraw
                || nextToken === Token.Propose
                || nextToken === Token.Vote
                || nextToken === Token.Guard
            ) {
                return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "spend method or field"
                );
            }

            // not a method: parse as field declaration
            tn.reset( prevState );
            if( spendMethods.length > 0 ) {
                // fields must come before spend methods
                return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "spend method"
                );
            }

            const field = this._parseVarDecl( CommonFlags.Const );
            if( !field ) return undefined;
            if(!( field instanceof SimpleVarDecl ))
            return this.error(
                DiagnosticCode.Invalid_field_declaration,
                field.range
            );
            if( !field.type )
            return this.error(
                DiagnosticCode.Type_expected,
                field.range.atEnd()
            );
            if( field.initExpr )
            return this.error(
                DiagnosticCode.Initialization_expressions_are_not_allowed_in_a_struct_declaration,
                SourceRange.join( field.type.range.atEnd(), field.initExpr.range )
            );

            fields.push( field );
        }

        tn.skip( Token.Semicolon ); // if any

        return new StateDecl(
            name,
            fields,
            spendMethods,
            tn.range( startPos, tn.pos )
        );
    }
    parseUsingDecl(): UsingStmt | UsingAliasStmt | undefined
    {
        const tn = this.tn;
        const startPos = tn.tokenPos;

        // alias form: `using <ident> = <NamespacePath>;`
        if( !tn.skip( Token.OpenBrace ) )
        {
            if( !tn.skipIdentifier() ) return this.error(
                DiagnosticCode._0_expected,
                tn.range(), "{"
            );

            const alias = new Identifier( tn.readIdentifier(), tn.range() );

            if( !tn.skip( Token.Equals ) ) return this.error(
                DiagnosticCode._0_expected,
                tn.range(), "="
            );

            const path = this.parseUsingPath();
            if( !path ) return undefined;

            return new UsingAliasStmt(
                alias,
                path,
                tn.range( startPos, tn.pos )
            );
        }

        // destructure form: `using { a, b: c } = <rhs>;`
        const members = new Array<UsingStmtDeclaredConstructor>();
        while( !tn.skip( Token.CloseBrace ) )
        {
            const thisStartPos = tn.tokenPos;

            if( !tn.skipIdentifier() ) return this.error(
                DiagnosticCode.Identifier_expected,
                tn.range()
            );

            const identifier = new Identifier( tn.readIdentifier(), tn.range() );

            let renamed: Identifier | undefined = undefined;
            if( tn.skip( Token.Colon ) )
            {
                if( !tn.skipIdentifier() ) return this.error(
                    DiagnosticCode.Identifier_expected,
                    tn.range()
                );
                renamed = new Identifier( tn.readIdentifier(), tn.range() );
            }

            members.push(new UsingStmtDeclaredConstructor(
                identifier,
                renamed,
                tn.range( thisStartPos, tn.pos )
            ));

            if( !tn.skip( Token.Comma ) )
            {
                if( tn.skip( Token.CloseBrace ) ) break;
                return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "}"
                );
            }
        }

        if( !tn.skip( Token.Equals ) ) return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "="
        );

        const rhs = this.parseUsingRhs();
        if( !rhs ) return undefined;

        return new UsingStmt(
            members,
            rhs,
            tn.range( startPos, tn.pos )
        );
    }

    /**
     * parse a dotted chain of identifiers: `A`, `A.B`, `A.B.C`, ...
     * used for namespace paths on the RHS of `using` statements.
     */
    parseUsingPath(): UsingPath | undefined
    {
        const tn = this.tn;
        const startPos = tn.tokenPos;

        if( !tn.skipIdentifier() ) return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );

        const segments: Identifier[] = [
            new Identifier( tn.readIdentifier(), tn.range() )
        ];

        while( tn.skip( Token.Dot ) )
        {
            if( !tn.skipIdentifier() ) return this.error(
                DiagnosticCode.Identifier_expected,
                tn.range()
            );
            segments.push( new Identifier( tn.readIdentifier(), tn.range() ) );
        }

        return new UsingPath( segments, tn.range( startPos, tn.pos ) );
    }

    /**
     * parse the RHS of `using { ... } = <rhs>;`:
     *  - if it begins with a native type keyword (or a generic struct
     *    with type args), it's parsed as `AstTypeExpr` (legacy
     *    struct-destructure behavior)
     *  - if it's a single identifier followed by `<`, it's also parsed as
     *    a generic type expression
     *  - otherwise, it's parsed as a dotted `UsingPath`
     *    (a namespace path; the compiler decides whether it's a struct
     *    type or a namespace based on what the head identifier resolves to)
     */
    parseUsingRhs(): UsingRhs | undefined
    {
        const tn = this.tn;
        const next = tn.peek();

        // native type keywords always go through parseTypeExpr
        if(
            next === Token.Void
            || next === Token.Boolean
            || next === Token.Int
            || next === Token.Bytes
            || next === Token.Optional
            || next === Token.List
            || next === Token.LinearMap
        ) {
            const t = this.parseTypeExpr();
            if( !t ) return undefined;
            return t;
        }

        const path = this.parseUsingPath();
        if( !path ) return undefined;

        // single-segment path followed by `<...>` → generic struct type expression
        if(
            path.segments.length === 1
            && tn.peek() === Token.LessThan
        ) {
            tn.next(); // consume `<`
            const tyArgs: AstTypeExpr[] = [];
            do {
                const ty = this.parseTypeExpr();
                if( !ty ) return undefined;
                tyArgs.push( ty );
            } while( tn.skip( Token.Comma ) );

            if( !tn.skip( Token.GreaterThan ) ) return this.error(
                DiagnosticCode._0_expected,
                tn.range(), ">"
            );

            return new AstNamedTypeExpr(
                path.segments[0],
                tyArgs,
                tn.range( path.range.start, tn.pos )
            );
        }

        return path;
    }

    /**
     * parse a namespace body: `{ (private? <member-decl>)* }`
     *
     * called with `namespace` already consumed; `startPos` is the position
     * of the `namespace` keyword.
     */
    parseNamespaceDecl( startPos: number ): NamespaceDecl | undefined
    {
        const tn = this.tn;

        if( !tn.skipIdentifier() ) return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );
        const name = new Identifier( tn.readIdentifier(), tn.range() );

        if( !tn.skip( Token.OpenBrace ) ) return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "{"
        );

        const members: NamespaceMember[] = [];
        while( !tn.skip( Token.CloseBrace ) )
        {
            tn.skip( Token.Semicolon );
            if( tn.skip( Token.CloseBrace ) ) break;

            const memberStartPos = tn.tokenPos;
            const isPrivate = tn.skip( Token.Private );
            // namespace members are PUBLIC by default (only `private` hides
            // them), so a leading `export` is redundant — but tolerate it
            // rather than erroring, for consistency with `export namespace`
            // and TypeScript-shaped expectations (audit BUG 38).
            if( !isPrivate ) tn.skip( Token.Export );

            const member = this.parseNamespaceMember();
            if( !member ) return undefined;

            members.push( new NamespaceMember(
                isPrivate,
                member,
                tn.range( memberStartPos, tn.pos )
            ) );

            tn.skip( Token.Semicolon );
        }

        return new NamespaceDecl(
            name,
            members,
            tn.range( startPos, tn.pos )
        );
    }

    /**
     * parse a single namespace body member. delegates to the relevant
     * top-level-style parser based on the next token, but rejects
     * declarations that aren't allowed inside a namespace body
     * (no `export`, no `import`, no `using`, no `contract`, no `test`).
     */
    parseNamespaceMember(): NamespaceMemberStmt | undefined
    {
        const tn = this.tn;
        const startPos = tn.tokenPos;
        const flags = CommonFlags.None;
        const first = tn.peek();

        switch( first )
        {
            case Token.Namespace: {
                tn.next();
                return this.parseNamespaceDecl( startPos );
            }
            case Token.Function: {
                tn.next();
                return this.parseFuncDecl( flags, startPos );
            }
            case Token.Interface: {
                tn.next();
                return this.parseInterface( flags, startPos );
            }
            case Token.Var:
            case Token.Let:
            case Token.Const: {
                tn.next();
                return this.parseVarStmt(
                    first === Token.Const ? CommonFlags.Const : CommonFlags.Let,
                    startPos
                );
            }
            case Token.Enum: {
                tn.next();
                return this.parseEnum( flags, startPos );
            }
            case Token.Struct: {
                tn.next();
                return this.parseStruct( StructDeclAstFlags.none, flags, startPos );
            }
            case Token.Data: {
                tn.next();
                let extraFlags = StructDeclAstFlags.onlyDataEncoding;
                // accept `data untagged struct ...`
                if( tn.peek() === Token.Untagged ) {
                    tn.next();
                    extraFlags |= StructDeclAstFlags.untagged;
                }
                if( tn.peek() !== Token.Struct ) return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "struct"
                );
                tn.next();
                return this.parseStruct( extraFlags, flags, startPos );
            }
            case Token.Untagged: {
                // same forms as at the top level:
                // `untagged struct ...` or `untagged data struct ...`
                tn.next();
                let extraFlags = StructDeclAstFlags.untagged;
                if( tn.peek() === Token.Data ) {
                    tn.next();
                    extraFlags |= StructDeclAstFlags.onlyDataEncoding;
                }
                if( tn.peek() !== Token.Struct ) return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "struct"
                );
                tn.next();
                return this.parseStruct( extraFlags, flags, startPos );
            }
            case Token.Runtime: {
                tn.next();
                if( tn.peek() !== Token.Struct ) return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "struct"
                );
                tn.next();
                return this.parseStruct( StructDeclAstFlags.onlySopEncoding, flags, startPos );
            }
            case Token.Type: {
                tn.next();
                const stmt = this.parseTypeStmt( flags, startPos );
                if( !stmt ) return undefined;
                if( !( stmt instanceof TypeAliasDecl ) ) return this.error(
                    DiagnosticCode._0_expected,
                    stmt.range, "type alias declaration"
                );
                return stmt;
            }
            default:
                return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "namespace member declaration"
                );
        }
    }

    parseTypeParameters(): Identifier[] | undefined
    {
        const tn = this.tn;
        // at '<': TypeParameter (',' TypeParameter)* '>'

        const typeParams = new Array<Identifier>();
        while( !tn.skip( Token.GreaterThan ) )
        {
            if( !tn.skipIdentifier() )
            return this.error(
                DiagnosticCode.Identifier_expected,
                tn.range()
            );

            typeParams.push( new Identifier( tn.readIdentifier(), tn.range() ) );

            if( tn.skip( Token.Comma ) ) continue;

            if( tn.skip( Token.GreaterThan ) ) break;
            else return this.error(
                DiagnosticCode._0_expected,
                tn.range(), ">"
            );
        }

        return typeParams;
    }

    /**
     * Parses a function's type-parameter list with optional `implements`
     * interface constraints:
     *   `<T, U implements ToData, V implements Foo>`
     *
     * Returns `TypeParamDecl[]` so the compiler can read each param's
     * optional constraint at template-registration time. Struct/interface
     * decls keep using the simpler {@link parseTypeParameters} which
     * returns bare `Identifier[]`.
     */
    parseFuncTypeParameters(): TypeParamDecl[] | undefined
    {
        const tn = this.tn;
        // at '<': TypeParamDecl (',' TypeParamDecl)* '>'

        const typeParams = new Array<TypeParamDecl>();
        while( !tn.skip( Token.GreaterThan ) )
        {
            const startPos = tn.tokenPos;
            if( !tn.skipIdentifier() )
            return this.error(
                DiagnosticCode.Identifier_expected,
                tn.range()
            );

            const name = new Identifier( tn.readIdentifier(), tn.range() );
            let constraint: AstTypeExpr | undefined = undefined;
            if( tn.skip( Token.Implements ) )
            {
                constraint = this.parseTypeExpr();
                if( !constraint ) return undefined;
            }

            typeParams.push(
                new TypeParamDecl( name, constraint, tn.range( startPos, tn.pos ) )
            );

            if( tn.skip( Token.Comma ) ) continue;

            if( tn.skip( Token.GreaterThan ) ) break;
            else return this.error(
                DiagnosticCode._0_expected,
                tn.range(), ">"
            );
        }

        return typeParams;
    }

    parseTypeArguments(): AstTypeExpr[] | undefined
    {
        const tn = this.tn;
        // at '<': TypeParameter (',' TypeParameter)* '>'

        const typeArgs = new Array<AstTypeExpr>();
        while( !tn.skip( Token.GreaterThan ) )
        {
            const typeArg = this.parseTypeExpr();
            if( !typeArg ) return undefined;
            typeArgs.push( typeArg );

            if( tn.skip( Token.Comma ) ) continue;

            if( tn.skip( Token.GreaterThan ) ) break;
            else return this.error(
                DiagnosticCode._0_expected,
                tn.range(), ">"
            );
        }

        return typeArgs;
    }

    parseExport(
        startPos?: number
    ): ExportImportStmt | ExportStarStmt | undefined
    {
        const tn = this.tn;

        startPos = startPos ?? tn.tokenPos;


        // export { ... } from "module";
        if( tn.skip( Token.OpenBrace ) )
        {
            const members = new Array<ImportDecl>();
            while( !tn.skip( Token.CloseBrace ) )
            {
                const member = this.parseImportDeclaration();
                if( !member ) return undefined;
                members.push( member );

                if( tn.skip( Token.Comma ) ) continue;

                if( tn.skip( Token.CloseBrace ) ) break;
                else return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "}"
                );
            }

            if( !tn.skip( Token.From ) )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), "from"
            );
    
            if( !tn.skip( Token.StringLiteral ) )
            return this.error(
                DiagnosticCode.String_literal_expected,
                tn.range()
            );

            // read BEFORE skipping the semicolon (same as the import parsers)
            const exportImportPath = new LitStrExpr( tn.readString(), tn.range() );

            tn.skip( Token.Semicolon ); // if any

            return new ExportImportStmt(
                members,
                exportImportPath,
                tn.range( startPos, tn.pos )
            );
        }

        // export * from "module";
        if( !tn.skip( Token.Asterisk ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "{ or *"
        );

        if( !tn.skip( Token.From ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "from"
        );

        if( !tn.skip( Token.StringLiteral ) )
        return this.error(
            DiagnosticCode.String_literal_expected,
            tn.range()
        );

        // read BEFORE skipping the semicolon (same as the import parsers)
        const exportStarPath = new LitStrExpr( tn.readString(), tn.range() );

        tn.skip( Token.Semicolon ); // if any

        return new ExportStarStmt(
            exportStarPath,
            tn.range( startPos, tn.pos )
        );
    }

    parseTypeStmt(
        flags: CommonFlags = CommonFlags.None,
        startPos?: number
    ): TypeAliasDecl | TypeImplementsStmt | undefined
    {
        const tn = this.tn;
        startPos = startPos ?? tn.tokenPos;

        // at 'type': Type
        // (('=' Type ) ';'?) |
        // ('implements' Identifier '{' MethodImpl* '}' ';'?)

        if( !tn.skipIdentifier() )
        return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );

        const typeName = new Identifier( tn.readIdentifier(), tn.range() );

        // if `type Name<...params> = ...` these are parameters
        // if `type Name<...args> implements ...` these are arguments
        // so we parse as arguments
        // and later convert to only identifiers if necessary
        let typeArgs: AstTypeExpr[] = [];
        if( tn.skip( Token.LessThan ) )
        {
            typeArgs = this.parseTypeArguments()!;
            if( !Array.isArray( typeArgs ) || typeArgs.length <= 0 ) return undefined;
            // flags |= CommonFlags.Generic;
        }

        // type NewType = OriginalType
        // if not `=` then it must be `implements` later
        if( tn.skip( Token.Equals ) )
        {
            const nParams = typeArgs.length;
            const typeParams = new Array<Identifier>( nParams);
            for( let i = 0; i < nParams; ++i )
            {
                const arg = typeArgs[ i ];
                if(!( arg instanceof AstNamedTypeExpr ))
                return this.error(
                    DiagnosticCode.Type_parameters_must_be_identifiers,
                    arg.range
                );
                typeParams[i] = arg.name;
            }

            const aliasedType = this.parseTypeExpr();
            if( !aliasedType ) return undefined;

            tn.skip( Token.Semicolon ); // if any

            return new TypeAliasDecl(
                typeName,
                typeParams,
                aliasedType,
                tn.range( startPos, tn.pos )
            );
        }

        if( !tn.skip( Token.Implements ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "implements"
        );

        const typeId = new AstNamedTypeExpr(
            typeName,
            typeArgs,
            tn.range( startPos, tn.pos )
        );

        let interfaceType: AstTypeExpr | undefined = undefined;

        if( !tn.skip( Token.OpenBrace ) )
        {
            const state = tn.mark();
            interfaceType = this.parseTypeExpr();
            if(
                !interfaceType ||
                !tn.skip( Token.OpenBrace )
            )
            {
                const otherState = tn.mark();
                tn.reset( state );
                this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "{"
                );
                tn.reset( otherState );
                return undefined;
            }
        }

        const members = new Array<InterfaceMethodImpl>();
        while( !tn.skip( Token.CloseBrace ) )
        {
            const startPos = tn.tokenPos;

            const namedSig = this.parseNamedFuncSig( flags, tn.tokenPos );
            if( !namedSig ) return undefined;

            const [ methodName, typeParams, sig ] = namedSig;

            if( !tn.skip( Token.OpenBrace ) )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), "{"
            );

            const body = this.parseBlockStmt();
            if( !body ) return undefined;

            members.push(
                new InterfaceMethodImpl(
                    methodName,
                    // InterfaceMethodImpl still uses bare Identifier[];
                    // strip any constraint clauses (method-decl constraints
                    // would be a separate feature).
                    typeParams?.map( p => p.name ) ?? [],
                    sig,
                    body,
                    tn.range( startPos, tn.pos )
                )
            );
        }

        tn.skip( Token.Semicolon ); // if any

        return new TypeImplementsStmt(
            typeId,
            interfaceType,
            members,
            tn.range()
        );
    }

    parseImport(): ImportStmt | ImportStarStmt | undefined
    {
        const tn = this.tn;

        // at 'import':
        //  ('{' (ImportMember (',' ImportMember)* '}') | ('*' 'as' Identifier)?
        //  'from' StringLiteral ';'?

        const startPos = tn.tokenPos;

        if( tn.skip( Token.Asterisk ) ) // import * as module from "module";
        {
            if( !tn.skip( Token.As ) )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), "as"
            );

            if( !tn.skipIdentifier() )
            return this.error(
                DiagnosticCode.Identifier_expected,
                tn.range()
            );

            const identifier = new Identifier( tn.readIdentifier(), tn.range() );

            if( !tn.skip( Token.From ) )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), "from"
            );

            if( !tn.skip( Token.StringLiteral ) )
            return this.error(
                DiagnosticCode.String_literal_expected,
                tn.range()
            );

            const path = new LitStrExpr( tn.readString(), tn.range() );

            tn.skip( Token.Semicolon ); // if any

            return new ImportStarStmt(
                identifier,
                path,
                tn.range( startPos, tn.pos )
            );
        }

        if( !tn.skip( Token.OpenBrace ) ) // import { ... } from "module";
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "{"
        );

        const members = new Array<ImportDecl>();
        while( !tn.skip( Token.CloseBrace ) )
        {
            let member = this.parseImportDeclaration();
            if (!member) return undefined;
            members.push( member );

            if( !tn.skip( Token.Comma ) )
            {
                if (tn.skip( Token.CloseBrace)) break;
                return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "}"
                );
            }
        }

        if( !tn.skip( Token.From ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "from"
        );

        if( !tn.skip( Token.StringLiteral ) )
        return this.error(
            DiagnosticCode.String_literal_expected,
            tn.range()
        );

        const path = new LitStrExpr( tn.readString(), tn.range() );

        tn.skip( Token.Semicolon ); // if any

        return new ImportStmt(
            members,
            path,
            tn.range( startPos, tn.pos )
        );
    }

    parseImportDeclaration(): ImportDecl | undefined
    {
        const tn = this.tn;
        // before: Identifier ('as' Identifier)?

        if( !tn.skipIdentifier(IdentifierHandling.Always) )
        return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );
        
        let identifier = new Identifier(tn.readIdentifier(), tn.range());

        let asIdentifier: Identifier | undefined = undefined;
        if( tn.skip( Token.As ) )
        {
            if( !tn.skipIdentifier() )
            return this.error(
                DiagnosticCode.Identifier_expected,
                tn.range()
            );
             
            asIdentifier = new Identifier(tn.readIdentifier(), tn.range());
        }

        return new ImportDecl(
            identifier,
            asIdentifier,
            asIdentifier ? SourceRange.join(identifier.range, asIdentifier.range) :
            identifier.range
        );
    }

    parseInterface(
        flags: CommonFlags,
        startPos?: number,
    ): InterfaceDecl | undefined
    {
        const tn = this.tn;

        // at 'interface': Identifier
        // ('<' TypeParameters '>')?
        // '{' (FuncDecl | VarDecl)* '}' ';'?

        startPos = startPos ?? tn.tokenPos;

        if( !tn.skipIdentifier() )
        return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );

        const name = new Identifier( tn.readIdentifier(), tn.range() );

        let typeParams: Identifier[] = [];
        if( tn.skip( Token.LessThan ) )
        {
            typeParams = this.parseTypeParameters()!;
            if(
                !Array.isArray( typeParams )
                || typeParams.length <= 0
            ) return undefined; // we had "<" so we expect
        }

        if( !tn.skip( Token.OpenBrace ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "{"
        );

        const members = new Array<InterfaceDeclMethod>();
        while( !tn.skip( Token.CloseBrace ) )
        {
            const namedSig = this.parseNamedFuncSig( flags, tn.tokenPos );
            if( !namedSig ) return undefined;

            const [ methodName, typeParams, sig ] = namedSig;

            let body: BlockStmt | undefined = undefined;
            if( tn.skip( Token.OpenBrace ) )
            {
                body = this.parseBlockStmt();
                if( !body ) return undefined;
            }

            members.push(
                new InterfaceDeclMethod(
                    methodName,
                    // typeParams ?? [],
                    sig,
                    body,
                    tn.range( startPos, tn.pos )
                )
            );

            // tolerate an optional `;` after a method signature/body — the
            // TypeScript-shaped syntax leads people to write it, and every
            // other declaration form already accepts it (audit BUG 36).
            tn.skip( Token.Semicolon );
        }

        tn.skip( Token.Semicolon ); // if any

        return new InterfaceDecl(
            name,
            typeParams ?? [],
            members,
            tn.range( startPos, tn.pos )
        );
    }

    parseStruct(
        structDeclFlags: StructDeclAstFlags,
        flags = CommonFlags.Const,
        startPos?: number
    ): StructDecl | undefined
    {
        const tn = this.tn;

        startPos = startPos ?? tn.tokenPos;

        if( !tn.skipIdentifier() )
        return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );

        const name = new Identifier( tn.readIdentifier(), tn.range() );

        let typeParams: Identifier[] = [];
        if( tn.skip( Token.LessThan ) )
        {
            typeParams = this.parseTypeParameters()!;
            if(
                !Array.isArray( typeParams )
                || typeParams.length <= 0
            ) return undefined;
            // flags |= CommonFlags.Generic;
        }

        if( !tn.skip( Token.OpenBrace ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "{"
        );

        if( tn.skip( Token.CloseBrace ) ) // single constr no fields shortcut
        {
            if( typeParams.length > 0 )
            {
                for( const param of typeParams )
                {
                    this.error(
                        DiagnosticCode.Type_parameter_is_unused,
                        param.range
                    ); // recoverable
                }
            }
            const range = tn.range( startPos, tn.pos );
            tn.skip( Token.Semicolon ); // if any
            return new StructDecl(
                name,
                [], // typeParams
                [
                    new StructConstrDecl(
                        new Identifier( name.text, name.range ),
                        [], // fields
                        range
                    )
                ],
                structDeclFlags | StructDeclAstFlags.shortcutSingleConstructor,
                range.clone()
            );
        }

        let constrIdentifier: Identifier | undefined = undefined;

        // in case of single constr shortcut
        const preIdState = tn.mark();

        if( !tn.skipIdentifier() )
        return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );

        constrIdentifier = new Identifier( tn.readIdentifier() , tn.range() );
        
        // no `{` after identifier means single constr shortcut
        if( !tn.skip( Token.OpenBrace ) )
        {
            // reset before identifier, because this is a field name
            tn.reset( preIdState );

            constrIdentifier = undefined;
            
            const fields = this.parseStructConstrFields( flags );
            if( !fields ) return undefined;

            // `parseStructConstrFields` already skips the closing brace
            // if( !tn.skip( Token.CloseBrace ) )

            tn.skip( Token.Semicolon ); // if any
            return new StructDecl(
                name,
                typeParams,
                [
                    new StructConstrDecl(
                        new Identifier( name.text, name.range ),
                        fields,
                        tn.range( startPos, tn.pos )
                    )
                ],
                structDeclFlags | StructDeclAstFlags.shortcutSingleConstructor,
                tn.range( startPos, tn.pos )
            );
        }

        const constrFields = this.parseStructConstrFields( flags );
        if( !Array.isArray( constrFields ) ) return undefined;
        
        const constrs = [
            new StructConstrDecl(
                constrIdentifier,
                constrFields,
                tn.range( startPos, tn.pos )
            )
        ];

        while( !tn.skip( Token.CloseBrace ) )
        {
            if( !tn.skipIdentifier() )
            return this.error(
                DiagnosticCode.Identifier_expected,
                tn.range()
            );
    
            constrIdentifier = new Identifier( tn.readIdentifier(), tn.range() );
            
            // no `{` only allowed in single constr shortcut
            // this is not the case
            if( !tn.skip( Token.OpenBrace ) )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), "{"
            );
    
            const constrFields = this.parseStructConstrFields( flags );
            if( !Array.isArray( constrFields ) ) return undefined;
            
            constrs.push(
                new StructConstrDecl(
                    constrIdentifier,
                    constrFields,
                    tn.range( startPos, tn.pos )
                )
            );
        }

        tn.skip( Token.Semicolon ); // if any

        return new StructDecl(
            name,
            typeParams,
            constrs,
            structDeclFlags,
            tn.range( startPos, tn.pos )
        );
    }

    parseStructConstrFields( flags: CommonFlags ): SimpleVarDecl[] | undefined
    {
        const tn = this.tn;
        // at '{'

        const fields = new Array<SimpleVarDecl>();

        while( !tn.skip( Token.CloseBrace ) )
        {
            const field = this._parseVarDecl( flags );
            if( !field ) return this.warning(
                DiagnosticCode._0_expected,
                tn.range(), "var declaration"
            );

            if(!(field instanceof SimpleVarDecl))
            return this.error(
                DiagnosticCode.Invalid_field_declaration,
                field.range
            );

            if( !field.type )
            return this.error(
                DiagnosticCode.Type_expected,
                field.range.atEnd()
            );

            if( field.initExpr )
            return this.error(
                DiagnosticCode.Initialization_expressions_are_not_allowed_in_a_struct_declaration,
                SourceRange.join( field.type.range.atEnd(), field.initExpr.range )
            );

            fields.push( field );

            if(
                tn.skip( Token.Comma ) ||
                tn.skip( Token.Semicolon ) ||
                tn.isNextTokenOnNewLine()
            ) continue;

            if( tn.skip( Token.CloseBrace ) ) break;
            else return this.error(
                DiagnosticCode._0_expected,
                tn.range(), "}"
            );
        }

        return fields;
    }
    
    private parseNamedFuncSig(
        flags: CommonFlags = CommonFlags.None,
        startPos?: number,
        defaultReturnType?: AstTypeExpr | undefined
    ): [ Identifier, TypeParamDecl[] | undefined, AstFuncType ] | undefined
    {
        const tn = this.tn;

        startPos = startPos ?? tn.tokenPos;

        if( !tn.skipIdentifier() )
        return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );

        const name = new Identifier( tn.readIdentifier(), tn.range() );
        let sigStart = -1;

        let typeParams: TypeParamDecl[] | undefined = undefined;
        if( tn.skip( Token.LessThan ) )
        {
            sigStart = tn.tokenPos;
            typeParams = this.parseFuncTypeParameters();
            if( !typeParams || typeParams.length === 0 ) return undefined;
            // flags |= CommonFlags.Generic;
        }

        if( !tn.skip( Token.OpenParen ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "("
        );

        sigStart = sigStart < 0 ? tn.tokenPos : sigStart;

        const params = this.parseParameters();
        if( !params ) return undefined;

        let returnType: AstTypeExpr | undefined = defaultReturnType;
        if( tn.skip( Token.Colon ) )
        {
            returnType = this.parseTypeExpr();
            if( !returnType ) return undefined;
        }

        return [
            name,
            typeParams,
            new AstFuncType(
                params,
                returnType,
                tn.range( sigStart, tn.pos )
            )
        ];
    }

    parseFuncDecl(
        flags: CommonFlags,
        startPos?: number,
        defaultReturnType?: AstTypeExpr | undefined
    ): FuncDecl | undefined
    {
        const tn = this.tn;

        startPos = startPos ?? tn.tokenPos;

        const namedSig = this.parseNamedFuncSig( flags, startPos, defaultReturnType );
        if( !namedSig ) return undefined;

        const [ name, typeParamsRaw, sig ] = namedSig;
        // `parseNamedFuncSig` returns `TypeParamDecl[]` (with optional
        // `implements` constraint per param) — `FuncExpr.typeParams` carries
        // them through to template registration.
        const typeParams: TypeParamDecl[] = typeParamsRaw ?? [];

        if( !tn.skip( Token.OpenBrace ) )
        return this.error(
            DiagnosticCode.Function_implementation_is_missing_or_not_immediately_following_the_declaration,
            tn.range()
        );

        const body = this.parseBlockStmt();
        if( !body ) return undefined;

        const endPos = tn.pos;

        tn.skip( Token.Semicolon ); // if any

        const expr = new FuncExpr(
            name,
            flags,
            typeParams,
            sig,
            body,
            ArrowKind.None,
            tn.range( startPos, endPos )
        );
        return new FuncDecl( expr );
    }

    parseEnum(
        flags: CommonFlags,
        startPos: number
    ): EnumDecl | undefined
    {
        const tn = this.tn;
        // at 'enum': Identifier '{' (EnumValueDecl (',' EnumValueDecl )*)? '}' ';'?

        if( tn.next() !== Token.Identifier )
        return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );
        const identifier = new Identifier( tn.readIdentifier(), tn.range() );
        if( !tn.skip( Token.OpenBrace ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "{"
        );

        const members = new Array<EnumValueDecl>();
        while( !tn.skip( Token.CloseBrace ) )
        {
            const member = this.parseEnumValue( CommonFlags.None );
            if( !member ) return undefined;
            members.push( member );
            
            if( tn.skip( Token.Comma ) ) continue;

            if( tn.skip( Token.CloseBrace ) ) break;
            else return this.error(
                DiagnosticCode._0_expected,
                tn.range(), "}"
            );
        }

        tn.skip( Token.Semicolon ); // if any

        return new EnumDecl(
            identifier,
            members,
            tn.range( startPos, tn.pos )
        );
    }

    parseEnumValue(
        parentFlags: CommonFlags
    ): EnumValueDecl | undefined
    {
        const tn = this.tn;
        // before: Identifier ('=' Expression)?

        if( !tn.skipIdentifier() )
        return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );
        const identifier = new Identifier(tn.readIdentifier(), tn.range());
        let value: PebbleExpr | undefined = undefined;
        if( tn.skip( Token.Equals ) )
        {
            value = this.parseExpr(Precedence.Comma + 1);
            if (!value) return undefined;
        }
        return new EnumValueDecl(
            identifier,
            parentFlags,
            value,
            SourceRange.join(identifier.range, tn.range())
        );
    }

    parseVarStmt(
        flags: CommonFlags,
        startPos: number,
        opts: Partial<ParseVarOpts> = defaultParseVarOpts
    ): VarStmt | undefined
    {
        const tn = this.tn;
        // at (`const` | `let` | `var`)
        // varDecl [, ...varDecl] `;`?

        opts = {
            ...defaultParseVarOpts,
            ...opts
        };
        const isFor = opts.isFor;

        const decls: VarDecl[] = [];
        let decl: VarDecl | undefined = undefined;
        do {
            const diagnosticsBefore = this.diagnostics.length;
            decl = this._parseVarDecl( flags );
            if( !decl ) return undefined;
            if( !isFor && !decl.initExpr )
            {
                // an initializer that failed to parse has its own diagnostic
                if( this.diagnostics.length === diagnosticsBefore )
                this.error(
                    DiagnosticCode.Variable_declaration_must_have_an_initializer,
                    decl.range
                );
                return undefined;
            }
            decls.push( decl );
        } while( tn.skip( Token.Comma ) ); // keep pushing while there are commas
        
        if( !isNonEmpty( decls ) )
        {
            this.error(
                DiagnosticCode.A_variable_statement_must_have_at_least_one_variable_declaration,
                tn.range( startPos, tn.pos )
            );
            return undefined;
        }

        const result = new VarStmt( decls, tn.range( startPos, tn.pos ) );

        // if there is no final semicolon (and we are not in a for loop)
        if( !isFor && !tn.skip( Token.Semicolon ) )
        {
            // check for automatic semicolon insertion
            this.emitErrorIfInvalidAutoSemicolon();
        }

        return result;
    }

    // parseVarDecl(
    //     flags: CommonFlags = CommonFlags.None,
    //     opts: Partial<ParseVarOpts> = defaultParseVarOpts
    // ): VarDecl | undefined
    // {
    //     const tn = this.tn;
    //     // const startRange = tn.range();
    // 
    //     opts = {
    //         ...defaultParseVarOpts,
    //         ...opts
    //     };
    // 
    //     const varDecl = this._parseVarDecl();
    //     if( !varDecl ) return undefined;
    // 
    //     if( !varDecl.initExpr && !opts.isParam )
    //     {
    //     }
    // }

    /**
     * the parsed variable declaration may or may not have a type and/or an initializer
     * 
     * this is so that `_parseVarDecl` can be used both when parsing a variable statement
     * or (recursively) when parsing a deconstructed variable declaration
     * 
     * in the case of the variable statement, and a destructured variable,
     * an intializer is REQUIRED, with an optional explicit type
     * 
     * on the contrary in case we are parsing a field of a deconstructed variable declaration
     * an initializer MUST NOT be present NOR a type
     * 
     * EDIT:
     * This method is also used while parsing contract `param`s;
     */
    private _parseVarDecl(
        flags: CommonFlags,
        skipTypeAndInitializer = false
    ): VarDecl | undefined
    {
        const tn = this.tn;

        // ConstrName{ ... } || renamed
        const identifierToken = tn.peek();
        if(
            identifierToken !== Token.Identifier
            && identifierToken !== Token.OpenBrace // valid var destructuring (single constr obj)
            && identifierToken !== Token.OpenBracket // valid var destructuring (array-like)
            && !tokenIsAlsoIdentifier( identifierToken )
        ) return this.error(
            DiagnosticCode._0_keyword_cannot_be_used_here,
            tn.range( tn.nextTokenPos, tn.nextToken ),
            Token[ identifierToken ]
        );

        const renamedField: Identifier | undefined = this.parseIdentifier();

        if(
            tn.skip( Token.OpenBrace )
        ) // ConstrName{ ... } || { ... }
        {
            const unnamed = this.parseSingleDeconstructVarDecl( flags, skipTypeAndInitializer );
            if( !unnamed ) return undefined;
            return renamedField instanceof Identifier ? 
                // ConstrName{ ... }
                NamedDeconstructVarDecl.fromSingleDeconstruct( renamedField, unnamed ) :
                // { ... }
                unnamed;
        }
        else if( tn.skip( Token.OpenBracket ) ) // [ ... ]
        {
            if( renamedField instanceof Identifier ) // renamed[ ... ] (what?)
            {
                this.error(
                    DiagnosticCode.Unexpected_token,
                    tn.range(),
                );
                return undefined;
            }
            return this.parseArrayLikeDeconstr( flags, skipTypeAndInitializer );
        }
        else if( renamedField instanceof Identifier ) // renamed
        {
            let explicitType: AstTypeExpr | undefined = undefined;
            let initializer: PebbleExpr | undefined = undefined;
            if( !skipTypeAndInitializer ) {
                [ explicitType, initializer ] = this._parseTypeAndInitializer();
            }
            
            let range = renamedField.range;
            if( initializer ) range = SourceRange.join( range, initializer.range );
            else if( explicitType ) range = SourceRange.join( range, explicitType.range );

            return new SimpleVarDecl(
                renamedField,
                explicitType,
                initializer,
                flags,
                range
            );
        }
        else return undefined;
    }

    parseSingleDeconstructVarDecl(
        flags: CommonFlags,
        skipTypeAndInitializer: boolean = false
    ): SingleDeconstructVarDecl | undefined
    {
        const tn = this.tn;

        const initRange = tn.range();

        let elements = new Map<Identifier, VarDecl>();
        let fieldName: Identifier | undefined = undefined;
        let element: VarDecl | undefined = undefined;
        let rest: Identifier | undefined = undefined;
        let isRest = false;
        let startRange: SourceRange | undefined = undefined
        let explicitType: AstTypeExpr | undefined = undefined;
        let initializer: PebbleExpr | undefined = undefined;
        while( !tn.skip( Token.CloseBrace ) )
        {
            if( isRest )
            {
                this.error(
                    DiagnosticCode.A_rest_element_must_be_last_in_an_object_destructuring_pattern,
                    tn.range()
                );
                return undefined
            }
            
            startRange = tn.range();

            if( tn.skip( Token.Dot_Dot_Dot) ) isRest = true;

            // field
            fieldName = this.parseIdentifier()!;
            if( isRest ) {
                rest = fieldName;
                tn.skip( Token.Comma ); // skip comma if present
                continue; // checks for close brace and exits while loop
            }

             if( !fieldName ) { // (eg: { , ... }) ??
                this.error(
                    DiagnosticCode.Identifier_expected,
                    tn.range()
                );
                return undefined;
            }

            if( !tn.skip( Token.Colon ) ) // only field, with no colon (eg: { field, ... })
            {
                element = SimpleVarDecl.onlyIdentifier( fieldName, flags );
                elements.set( fieldName, element );

                if(tn.skip( Token.CloseBrace)) break; // last field destructured

                if( !tn.skip( Token.Comma) )
                {
                    this.error(
                        DiagnosticCode._0_expected,
                        tn.range(), ","
                    );
                    return undefined;
                }

                continue; // early continue to check for close brace or next field
            }            
            // else ther is colon (eg: { field: ... })

            // A nested pattern field (`W{ i: A{ x } }`) must inherit the
            // enclosing pattern's `skipTypeAndInitializer`. Without this, a
            // nested deconstruct parsed inside a `match`/`when` clause (which
            // parses with the flag set) still ran `_parseTypeAndInitializer`
            // and mis-consumed the trailing `}: { ... }`, producing spurious
            // "Statement expected" errors (audit BUG 33). The
            // `const`-destructure form worked only because there the flag was
            // already false on both levels.
            element = this._parseVarDecl( flags, skipTypeAndInitializer );
            if( !element ) // field: ... what?
            {
                this.error(
                    DiagnosticCode.Unexpected_token,
                    tn.range()
                );
                return undefined;
            }

            if( element.initExpr )
            {
                this.error(
                    DiagnosticCode.A_field_in_a_deconstructed_declaration_cannot_have_an_initialization,
                    element.range
                );
                return undefined;
            }
            if( element.type )
            {
                this.error(
                    DiagnosticCode.A_field_in_a_deconstructed_declaration_cannot_have_an_explicit_type_did_you_mean_to_cast_using_the_as_keyword,
                    element.range
                );
                return undefined;
            }

            if( tn.skip( Token.As ) )
            {
                const castType = this.parseTypeExpr();
                if( !castType )
                {
                    this.error(
                        DiagnosticCode.Type_expected,
                        tn.range()
                    );
                    return undefined;
                }
                element.type = castType;
                /// @ts-ignore Cannot assign to 'range' because it is a read-only property.ts(2540)
                element.range =
                    SourceRange.join( element.range, castType.range );
            }

            elements.set( fieldName, element );
            tn.skip( Token.Comma ); // skip comma if present
        } // while( !tn.skip( Token.CloseBrace ) )

        if( !skipTypeAndInitializer ) {
            [ explicitType, initializer ] = this._parseTypeAndInitializer();
        }

        return new SingleDeconstructVarDecl(
            elements,
            rest,
            explicitType,
            initializer,
            flags,
            SourceRange.join( initRange, tn.range() )
        );
    }

    parseArrayLikeDeconstr(
        flags: CommonFlags,
        skipTypeAndInitializer: boolean = false
    ): ArrayLikeDeconstr | undefined
    {
        const tn = this.tn;

        // at '[': ( VarDecl ','? )* ']' ( ':' AstTypeExpr )? ( '=' PebbleExpr )?

        // the `[`'s start (`tn.pos` is its end)
        const startPos = tn.tokenPos;

        const elems = new Array<VarDecl>();
        let rest: Identifier | undefined = undefined;

        while( !tn.skip( Token.CloseBracket ) )
        {
            if( tn.skip( Token.Dot_Dot_Dot ) )
            {
                if( rest )
                return this.error(
                    DiagnosticCode.A_rest_element_must_be_last_in_an_array_destructuring_pattern,
                    tn.range()
                );

                rest = this.parseIdentifier();
                if( !rest )
                return this.error(
                    DiagnosticCode.Identifier_expected,
                    tn.range()
                );

                tn.skip( Token.Comma ); // skip comma if present

                continue; // checks for close bracket
            }

            if( rest )
            return this.error(
                DiagnosticCode.A_rest_element_must_be_last_in_an_array_destructuring_pattern,
                rest.range
            );

            const elem = this._parseVarDecl( flags );
            if( !elem ) return undefined;

            if( elem.initExpr || elem.type )
            return this.error(
                DiagnosticCode.Deconstructed_elements_may_not_have_initializers_or_explicit_types,
                elem.initExpr ? elem.initExpr.range : elem.type!.range
            );

            if( tn.skip( Token.As ) )
            {
                const castType = this.parseTypeExpr();
                if( !castType )
                {
                    this.error(
                        DiagnosticCode.Type_expected,
                        tn.range()
                    );
                    return undefined;
                }
                elem.type = castType;
                /// @ts-ignore Cannot assign to 'range' because it is a read-only property.ts(2540)
                elem.range =
                    SourceRange.join( elem.range, castType.range );
            }

            elems.push( elem );

            if( tn.skip( Token.Comma ) ) continue;

            if( tn.skip( Token.CloseBracket ) ) break;
            else {
                this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "]"
                );
                return undefined;
            }
        }

        let explicitType: AstTypeExpr | undefined = undefined;
        let initializer: PebbleExpr | undefined = undefined;
        if( !skipTypeAndInitializer ) {
            [ explicitType, initializer ] = this._parseTypeAndInitializer();
        }

        let range = tn.range( startPos, tn.pos );

        if( initializer ) range = SourceRange.join( range, initializer.range );
        else if( explicitType ) range = SourceRange.join( range, explicitType.range );

        return new ArrayLikeDeconstr(
            elems,
            rest,
            explicitType,
            initializer,
            flags,
            range
        );
    }

    /** the identifier at the current position, with its own range */
    parseIdentifier(): Identifier | undefined
    {
        const tn = this.tn;
        if( !tn.skipIdentifier() ) return undefined;
        const name = tn.readIdentifier();
        return new Identifier( name, tn.range() );
    }

    /**
     * parses `(: AstTypeExpr)? (= PebbleExpr)?` for parameters and variable declarations
     */
    private _parseTypeAndInitializer(
        startRange: SourceRange = this.tn.range(),
        isRest: boolean = false,
    ): [ type: AstTypeExpr | undefined, initializer: PebbleExpr | undefined ]
    {
        const tn = this.tn;

        let type: AstTypeExpr | undefined = undefined;

        if( tn.skip( Token.Colon ) ) type = this.parseTypeExpr();

        if( !tn.skip( Token.Equals ) ) return [ type, undefined ];

        if( isRest ){
            this.error(
                DiagnosticCode.A_rest_parameter_cannot_have_an_initializer,
                SourceRange.join( startRange, tn.range() )
            );
        }

        const init = this.parseExpr(Precedence.Comma + 1);
        return [ type, init ];
    }

    parseTypeExpr(
        suppressErrors: boolean = false
    ): AstTypeExpr | undefined
    {
        const tn = this.tn;

        const canError = !suppressErrors;

        const token = tn.next();
        let startPos = tn.tokenPos;

        const currRange = tn.range( startPos, tn.pos );

        switch( token )
        {
            case Token.Void: return new AstVoidType( currRange );
            // case Token.True:
            // case Token.False:
            case Token.Boolean: return new AstBooleanType( currRange );
            case Token.Int: return new AstIntType( currRange )
            // case Token.Number: return new AstIntType( currRange )
            case Token.Bytes: return new AstBytesType( currRange );
            // `data` is registered in the prelude as a named type; expose it
            // as a plain `AstNamedTypeExpr` so it can be written in type
            // position (e.g. `function f(x: data): ...`).
            case Token.Data: return new AstNamedTypeExpr(
                new Identifier( "data", currRange ),
                [],
                currRange
            );
            case Token.Optional: {

                if( !tn.skip( Token.LessThan ) )
                {
                    canError && this.error(
                        DiagnosticCode._0_expected,
                        currRange, "Type argument for Optional"
                    );
                    return undefined;
                }

                const tyArg = this.parseTypeExpr();
                if( !tyArg ) return undefined;

                if (!tn.skip( Token.GreaterThan)) {
                    canError && this.error(
                        DiagnosticCode._0_expected,
                        tn.range(tn.pos), ">"
                    );
                    return undefined;
                }

                return new AstNativeOptionalType( tyArg, tn.range( startPos, tn.pos ) );
            }
            case Token.List: {

                if( !tn.skip( Token.LessThan ) )
                {
                    canError && this.error(
                        DiagnosticCode._0_expected,
                        currRange, "Type argument for Optional"
                    );
                    return undefined;
                }

                const tyArg = this.parseTypeExpr();
                if( !tyArg ) return undefined;

                if (!tn.skip( Token.GreaterThan)) {
                    canError && this.error(
                        DiagnosticCode._0_expected,
                        tn.range(tn.pos), ">"
                    );
                    return undefined;
                }

                return new AstListType( tyArg, tn.range( startPos, tn.pos ) );
            }
            case Token.LinearMap: {

                if( !tn.skip( Token.LessThan ) )
                {
                    canError && this.error(
                        DiagnosticCode._0_expected,
                        currRange, "Type argument for Optional"
                    );
                    return undefined;
                }

                const keyTy = this.parseTypeExpr();
                if( !keyTy ) return undefined;

                if( !tn.skip( Token.Comma ) )
                {
                    canError && this.error(
                        DiagnosticCode._0_expected,
                        currRange, ","
                    );
                    return undefined;
                }

                const valTy = this.parseTypeExpr();
                if( !valTy ) return undefined;

                if (!tn.skip( Token.GreaterThan)) {
                    canError && this.error(
                        DiagnosticCode._0_expected,
                        tn.range(tn.pos), ">"
                    );
                    return undefined;
                }

                return new AstLinearMapType( keyTy, valTy, tn.range( startPos, tn.pos ) );
            }
            case Token.Identifier: {

                let name = new Identifier( tn.readIdentifier(), tn.range() );

                // `redeemerof C` / `redeemerof C.State` — contextual keyword:
                // two consecutive identifiers are never otherwise valid in
                // type position, so this is unambiguous; a user type actually
                // named `redeemerof` (not followed by an identifier) still
                // parses as a plain named type below.
                if(
                    name.text === "redeemerof"
                    && tn.peek() === Token.Identifier
                ) {
                    const target = this.parseTypeExpr( suppressErrors );
                    if( !target ) return undefined;
                    if(!( target instanceof AstNamedTypeExpr ))
                    {
                        canError && this.error(
                            DiagnosticCode.Type_expected,
                            tn.range()
                        );
                        return undefined;
                    }
                    return new AstRedeemerOfTypeExpr(
                        target,
                        tn.range( startPos, tn.pos )
                    );
                }

                // TS-style qualified type name (`Ns.Type`, `Struct.Constructor`);
                // type args (if any) belong to the LAST segment
                const path: Identifier[] = [];
                while( tn.skip( Token.Dot ) )
                {
                    if( !tn.skipIdentifier() ) {
                        canError && this.error(
                            DiagnosticCode.Identifier_expected,
                            tn.range()
                        );
                        return undefined;
                    }
                    path.push( name );
                    name = new Identifier( tn.readIdentifier(), tn.range() );
                }

                const params = new Array<AstTypeExpr>();

                if( tn.skip( Token.LessThan ) )
                {
                    do {
                        const ty = this.parseTypeExpr();
                        if( !ty ) return undefined;
                        params.push( ty );
                    } while( tn.skip( Token.Comma ) );

                    if( !tn.skip( Token.GreaterThan ) )
                    {
                        canError && this.error(
                            DiagnosticCode._0_expected,
                            tn.range(), ">"
                        );
                        return undefined;
                    }
                }

                return new AstNamedTypeExpr(
                    name,
                    params,
                    tn.range( startPos, tn.pos ),
                    path
                );
            }
            case Token.OpenParen: {
                // TypeScript-style function type annotation:
                //   ( name: Type, ... ) => ReturnType
                // used for higher-order function parameters, e.g.
                //   function ap( f: (a: int) => int, x: int ): int { ... }
                // the `(` was already consumed by `tn.next()` above, so
                // `parseParameters()` starts at the first parameter.
                const params = this.parseParameters();
                if( !params ) return undefined;
                if( !tn.skip( Token.FatArrow ) )
                {
                    canError && this.error(
                        DiagnosticCode._0_expected,
                        tn.range(), "=>"
                    );
                    return undefined;
                }
                const returnType = this.parseTypeExpr( suppressErrors );
                if( !returnType ) return undefined;
                return new AstFuncType(
                    params,
                    returnType,
                    tn.range( startPos, tn.pos )
                );
            }
            default: {
                canError && this.error(
                    DiagnosticCode.Type_expected,
                    tn.range()
                );
                return undefined;
            }
        }
    }

    parseParenthesizedExpr(
        startPos?: number | undefined
    ): ParentesizedExpr | undefined
    {
        const tn = this.tn;
        startPos = tn.range( startPos ).start;
        const inner = this.parseExpr();
        if (!inner) return undefined;
        if (!tn.skip( Token.CloseParen)) {
            this.error(
                DiagnosticCode._0_expected,
                tn.range(), ")"
            );
            return undefined;
        }
        return new ParentesizedExpr(inner, tn.range(startPos, tn.pos));
    }

    /**
     * Like {@link determinePrecedence} but context-sensitive: inside a `case`
     * expression the `is` keyword acts as a low-precedence arm separator.
     */
    private precedenceOf( kind: Token ): Precedence
    {
        if( kind === Token.Is && this._caseArmIsLowPrec )
            return Precedence.CaseExpr;
        return determinePrecedence( kind );
    }

    parseExpr(
        precedence: Precedence = Precedence.Comma
    ): PebbleExpr | undefined
    {
        const tn = this.tn;

        let expr: PebbleExpr = this.parseExprStart()!;
        if( !expr ) {
            return undefined;
        }

        const startPos = expr.range.start;

        if( tn.skip( Token.HexBytesLiteral ) )
        {
            const hexBytes = tn.readHexBytes();
            if( !hexBytes ) return undefined;
            return new LitHexBytesExpr(
                hexBytes,
                tn.range( startPos, tn.pos )
            );
        }

        // precedence climbing
        // see: http://www.engr.mun.ca/~theo/Misc/exp_parsing.htm#climbing
        let nextPrecedence: Precedence;
        let prevState: TokenizerState;
        outer_while: while(
            (
                nextPrecedence = this.precedenceOf( tn.peek() )
            ) >= precedence
        ) {
            prevState = tn.mark();
            const token = tn.next();

            // DO NOT DIRECTLY RETURN FROM HERE
            // we need to loop to support right associative operators
            // and also to support constructs like a.b().c.d()[x]!.e().f.g
            switch( token ) {
                case Token.As: {
                    if( tn.skip( Token.Const ) )
                    return this.error(
                        DiagnosticCode.Not_implemented_0,
                        tn.range(), "as const"
                    );

                    const toType = this.parseTypeExpr();
                    if( !toType ) return undefined;

                    expr = new TypeConversionExpr(
                        expr,
                        toType,
                        tn.range( startPos, tn.pos )
                    );
                    break;
                }
                case Token.Exclamation: {
                    expr = new NonNullExpr(
                        expr,
                        tn.range( startPos, tn.pos )
                    );
                    expr = this.tryParseCallExprOrReturnSame( expr );
                    break;
                }
                case Token.Is: {
                    if( !tn.skipIdentifier() )
                    {
                        this.error(
                            DiagnosticCode.Identifier_expected,
                            tn.range()
                        );
                        return undefined;
                    }
                    const ofConstr = new Identifier( tn.readIdentifier(), tn.range() );
                    expr = new IsExpr(
                        expr,
                        ofConstr,
                        tn.range( startPos, tn.pos )
                    );
                    break;
                }
                case Token.OpenBracket: { // [ // accessing list element
                    const idxExpr = this.parseExpr();
                    if( !idxExpr ) return undefined;
                    if( !tn.skip( Token.CloseBracket ) )
                    return this.error(
                        DiagnosticCode._0_expected,
                        tn.range(), "]"
                    );
                    expr = new ElemAccessExpr(
                        expr,
                        idxExpr,
                        tn.range( startPos, tn.pos )
                    );
                    break;
                }
                case Token.Plus_Plus:
                case Token.Minus_Minus: {

                    // `return x++;`: it threw (a crash, where a diagnostic belongs)
                    return this.error(
                        DiagnosticCode.Assignments_are_statements_not_expressions,
                        tn.range()
                    );

                    /*
                    if(!( expr instanceof Identifier ))
                    return this.error(
                        DiagnosticCode.The_operand_of_an_increment_or_decrement_operator_must_be_a_variable,
                        expr.range
                    );

                    expr = makeUnaryPostfixExpr(
                        token,
                        expr,
                        tn.range( startPos, tn.pos )
                    );
                    */

                    break;
                }
                case Token.Question: {
                    const ifTrue = this.parseExpr();
                    if( !ifTrue ) return undefined;

                    if( !tn.skip( Token.Colon ) )
                    return this.error(
                        DiagnosticCode._0_expected,
                        tn.range(), ":"
                    );

                    // The else branch runs as far as an expression can — but not past the
                    // end of a `case` arm it is the body of. There the next arm's `is`
                    // separates arms (see `_caseArmIsLowPrec`) and binds looser than `?:`,
                    // so a branch read down to the comma took it for an `x is Pattern`
                    // test of its own last operand, and the arm after it was lost
                    // ("Statement expected", reported lines below).
                    const ifFalse = this.parseExpr(
                        this._caseArmIsLowPrec && precedence > Precedence.CaseExpr
                            ? Precedence.CaseExpr + 1
                            : precedence > Precedence.Comma ? Precedence.Comma + 1 : Precedence.Comma
                    );
                    if( !ifFalse ) return undefined;

                    expr = new TernaryExpr(
                        expr,
                        ifTrue,
                        ifFalse,
                        tn.range( startPos, tn.pos )
                    );
                    break;
                }
                // case Token.Comma: { // comma operator
                //     const commaExprs = [ expr ];
                //     do {
                //         expr = this.parseExpr( Precedence.Comma + 1 )!;
                //         if( !expr ) return undefined;
                //         commaExprs.push( expr );
                //     } while( tn.skip( Token.Comma ) );
                //     expr = new CommaExpr(
                //         commaExprs,
                //         tn.range( startPos, tn.pos )
                //     );
                //     break;
                // }
                case Token.Question_Dot:
                case Token.Exclamation_Dot:
                case Token.Dot: { // accessing property
                    let prop: Identifier | CallExpr | undefined = undefined;
                    if( tn.skipIdentifier( IdentifierHandling.Always ) )
                    {
                        prop = new Identifier(
                            tn.readIdentifier(),
                            tn.range()
                        );
                        expr = makePropAccessExpr(
                            token,
                            expr,
                            prop,
                            tn.range( startPos, tn.pos )
                        );
                        // pass `true` so we attempt `<TypeArgs>` parsing —
                        // generic calls on dotted paths (e.g. `std.x.f<T>(a)`)
                        // need this to consume the type arguments.
                        expr = this.tryParseCallExprOrReturnSame( expr, true );
                        break;
                    }

                    const state = tn.mark();
                    prop = this.parseExpr( Precedence.Comma + 1 ) as CallExpr | undefined;

                    if( prop instanceof CallExpr )
                    {
                        expr = this.joinPropertyCall(
                            startPos,
                            expr,
                            prop
                        )!;
                        if( !expr ) return undefined;
                        break;
                    }
                    else {
                        let errRange: SourceRange;
                        if( prop ) errRange = (prop as PebbleExpr).range;
                        else {
                            tn.reset( state );
                            errRange = tn.range();
                        }
                        return this.error(
                            DiagnosticCode.Identifier_expected,
                            errRange
                        );
                    }
                    break;
                }
                case Token.Equals:
                case Token.Plus_Equals:
                case Token.Minus_Equals:
                case Token.Asterisk_Asterisk_Equals:
                case Token.Asterisk_Equals:
                case Token.Slash_Equals:
                case Token.Percent_Equals:
                case Token.LessThan_LessThan_Equals:
                case Token.GreaterThan_GreaterThan_Equals:
                case Token.GreaterThan_GreaterThan_GreaterThan_Equals:
                case Token.Ampersand_Equals:
                case Token.Caret_Equals:
                case Token.Ampersand_Ampersand_Equals:
                case Token.Bar_Bar_Equals :
                case Token.Question_Question_Equals:
                case Token.Bar_Equals: {
                    return this.error(
                        DiagnosticCode.Assignments_are_statements_not_expressions,
                        tn.range()
                    );
                }
                // BinaryExpression (right associative)
                case Token.Asterisk_Asterisk: {
                    const next = this.parseExpr( nextPrecedence );
                    if( !next ) return undefined;
                    expr = makeBinaryExpr(
                        token,
                        expr,
                        next,
                        tn.range( startPos, tn.pos )
                    );
                    break;
                }
                // BinaryExpression
                case Token.LessThan:
                case Token.GreaterThan:
                case Token.LessThan_Equals:
                case Token.GreaterThan_Equals:
                case Token.Equals_Equals:
                case Token.Equals_Equals_Equals:
                case Token.Exclamation_Equals_Equals:
                case Token.Exclamation_Equals:
                case Token.Plus:
                case Token.Minus:
                case Token.Asterisk:
                case Token.Slash:
                case Token.Percent:
                case Token.LessThan_LessThan:
                case Token.GreaterThan_GreaterThan:
                case Token.GreaterThan_GreaterThan_GreaterThan:
                case Token.Ampersand:
                case Token.Bar:
                case Token.Caret:
                case Token.Ampersand_Ampersand:
                case Token.Question_Question:
                case Token.Bar_Bar:
                // case Token.In:
                {
                    const next = this.parseExpr( nextPrecedence + 1 );
                    if( !next ) return undefined;
                    expr = makeBinaryExpr(
                        token,
                        expr,
                        next,
                        tn.range( startPos, tn.pos )
                    );
                    break;
                }
                // comma operator handled in caller (only valid in for statements)
                case Token.Comma: {
                    tn.reset( prevState );
                    break outer_while;
                }
                default: {
                    return this.error(
                        DiagnosticCode.Expression_expected,
                        tn.range()
                    );
                }
            }
        }

        return expr;
    }

    parseExprStart(): PebbleExpr | undefined
    {
        const tn = this.tn;
        // consume the flag: only the leading primary of this expression is
        // affected; any nested expression parsed below allows struct literals.
        const noStructLiteral = this._noStructLiteral;
        this._noStructLiteral = false;
        const token = tn.next( IdentifierHandling.Prefer );
        const startPos = tn.tokenPos;

        switch (token) {

            // TODO: SpreadPebbleExpr, YieldPebbleExpr
            // case Token.Yield: 
            case Token.Dot_Dot_Dot:
            {
                this.error(
                    DiagnosticCode.Not_implemented_0,
                    tn.range(), "SpreadPebbleExpr, YieldPebbleExpr"
                )
                return undefined;
            }

            // UnaryPrefixPebbleExpr
            case Token.Exclamation:
            case Token.Tilde:
            case Token.Plus:
            case Token.Minus:
            // case Token.TypeOf:
            // case Token.Delete:
            {
                let operand = this.parseExpr(Precedence.UnaryPrefix);
                if (!operand) return undefined;
                return makeUnaryPrefixExpr(
                    token,
                    operand,
                    tn.range(startPos, tn.pos)
                );
            }
            case Token.Plus_Plus:
            case Token.Minus_Minus: {
                let operand = this.parseExpr(Precedence.UnaryPrefix);
                if (!operand) return undefined;
                if(!(
                    operand instanceof Identifier
                    // operand instanceof ElementAccessExpr ||
                    // operand instanceof PropertyAccessExpr
                ))
                {
                    this.error(
                        DiagnosticCode.The_operand_of_an_increment_or_decrement_operator_must_be_a_variable,
                        operand.range
                    );
                }
                return makeUnaryPrefixExpr(
                    token,
                    operand,
                    tn.range(startPos, tn.pos)
                );
            }
            // Special Identifier
            case Token.Void: return new LitVoidExpr( tn.range() );
            case Token.Fail: return new LitFailExpr( tn.range() );
            case Token.Undefined: return new LitUndefExpr(tn.range());
            case Token.True: return new LitTrueExpr(tn.range());
            case Token.False: return new LitFalseExpr(tn.range());
            case Token.This: return new LitThisExpr(tn.range());
            case Token.Context: return new LitContextExpr(tn.range());

            // ParenthesizedPebbleExpr or FunctionPebbleExpr
            case Token.OpenParen: {
                // determine whether this is a function expression

                // close paren immediately follows open (`()`)
                // must be a function expression
                // (fast route)
                if( tn.skip( Token.CloseParen) ) {
                    return this.parseCommonFuncExpr(
                        Identifier.anonymous(tn.range(startPos)),
                        [],
                        ArrowKind.Parenthesized
                    );
                }

                const isFunc = this.isArrowFuncOrParenExprLookahead();
                
                if (isFunc)
                    return this.parseFunctionExpr();
                else {
                    const inner = this.parseParenthesizedExpr( startPos );
                    if( !inner ) return undefined;
                    return this.tryParseCallExprOrReturnSame( inner );
                }
           }
            // ArrayLiteralPebbleExpr
            case Token.OpenBracket: {
                const elementPebbleExprs = new Array<PebbleExpr>();
                while (!tn.skip( Token.CloseBracket ))
                {
                    let expr: PebbleExpr | undefined;
                    if (tn.peek() === Token.Comma) {
                        this.error(
                            DiagnosticCode.Expression_expected,
                            tn.range()
                        );
                        return undefined;
                    } else {
                        expr = this.parseExpr(Precedence.Comma + 1);
                        if (!expr) return undefined;
                    }
                 
                    elementPebbleExprs.push(expr);

                    if( tn.skip( Token.Comma ) ) continue;

                    if( tn.skip( Token.CloseBracket ) ) {
                        break;
                    } else {
                        this.error(
                            DiagnosticCode._0_expected,
                            tn.range(), "]"
                        );
                        return undefined;
                    }
                }
                return new LitArrExpr(
                    elementPebbleExprs,
                    tn.range(startPos, tn.pos)
                );
            }
            // LitObjExpr | LitMapExpr
            //
            // `{ a: 1, b }`: every key a bare identifier -> `LitObjExpr` (a struct's
            // fields; or, typed as a `LinearMap`, the empty map `{}`)
            // `{ #01: 10, f( x ): 20 }`: a key that is any other expression -> `LitMapExpr`
            case Token.OpenBrace: {
                let startPos = tn.tokenPos;
                // one entry per `key: value`; `name` is set for a bare identifier key
                const entries = new Array<{ name: Identifier | undefined, key: PebbleExpr, value: PebbleExpr }>();
                while (!tn.skip( Token.CloseBrace)) {

                    let name: Identifier | undefined = undefined;
                    let key: PebbleExpr | undefined = undefined;
                    let value: PebbleExpr | undefined = undefined;

                    // a bare identifier key is an identifier followed by `:`, `,` or `}`;
                    // an identifier followed by anything else starts an expression
                    // (`a.b: 1`, `f( x ): 1`)
                    const beforeKey = tn.mark();
                    if( tn.skipIdentifier() )
                    {
                        const identifier = new Identifier( tn.readIdentifier(), tn.range() );
                        const next = tn.peek();
                        if(
                            next === Token.Colon
                            || next === Token.Comma
                            || next === Token.CloseBrace
                        ) {
                            name = identifier;
                            key = identifier;
                            // shorthand `{ a }`: the value is the variable of the same name
                            if( !tn.skip( Token.Colon ) ) value = identifier;
                        }
                        else tn.reset( beforeKey );
                    }

                    if( !key )
                    {
                        key = this.parseExpr( Precedence.Comma + 1 );
                        if( !key ) return undefined;
                        if( !tn.skip( Token.Colon ) )
                        {
                            this.error(
                                DiagnosticCode._0_expected,
                                tn.range(), ":"
                            );
                            return undefined;
                        }
                    }

                    if( !value )
                    {
                        value = this.parseExpr(Precedence.Comma + 1);
                        if (!value) return undefined;
                    }

                    entries.push({ name, key, value });

                    if( tn.skip( Token.Comma ) ) continue; 

                    if( tn.skip( Token.CloseBrace) ) break;
                    else {
                        this.error(
                            DiagnosticCode._0_expected,
                            tn.range(), "}"
                        );
                        return undefined;
                    }
                }

                const range = tn.range(startPos, tn.pos);
                if( entries.every( entry => entry.name !== undefined ) )
                return new LitObjExpr(
                    entries.map( entry => entry.name! ),
                    entries.map( entry => entry.value ),
                    range
                );

                // a map literal. A bare identifier is never one of its keys: `{ a: 1 }` is
                // how a struct's fields are written, so `a` there is not read as a variable
                // in SOME literals only (those that happen to have another kind of key too)
                for( const entry of entries )
                {
                    if( entry.name === undefined ) continue;
                    this.error(
                        DiagnosticCode.A_bare_identifier_cannot_be_the_key_of_a_map_literal_Write_0_value_to_use_the_value_of_the_variable_as_the_key,
                        entry.name.range, entry.name.text
                    );
                    return undefined;
                }

                return new LitMapExpr(
                    entries.map( entry => entry.key ),
                    entries.map( entry => entry.value ),
                    range
                );
            }
            case Token.Identifier: {
                const identifierText = tn.readIdentifier();
                // special expressions
                switch( identifierText )
                {
                    case "undefined": return new LitUndefExpr(tn.range());
                    case "true": return new LitTrueExpr(tn.range());
                    case "false": return new LitFalseExpr(tn.range());
                    case "this": return new LitThisExpr(tn.range());
                    case "void": return new LitVoidExpr(tn.range());
                    case "fail": return new LitFailExpr(tn.range());
                }

                const identifier = new Identifier(identifierText, tn.range(startPos, tn.pos));

                // LitNamedObjExpr
                // eg: `Identifier{ a: 1, b: 2 }`
                if( !noStructLiteral && tn.peek() === Token.OpenBrace ) {
                    const endPos = tn.pos;
                    const litObjExpr = this.parseExprStart();
                    if(!( litObjExpr instanceof LitObjExpr ))
                    {
                        this.error(
                            DiagnosticCode.Object_literal_expected,
                            tn.range( identifier.range.end, endPos )
                        );
                        return undefined;
                    }

                    return new LitNamedObjExpr(
                        identifier,
                        litObjExpr.fieldNames,
                        litObjExpr.values,
                        SourceRange.join( identifier.range, litObjExpr.range )
                    );
                }

                // LitNamedObjExpr with type qualifier
                // eg: `Type.Constructor{ a: 1, b: 2 }`
                // or through a namespace path (BUG 48):
                // `Ns.Type.Constructor{ ... }`, `Ns.Inner.Type.Constructor{ ... }`
                if( !noStructLiteral && tn.peek() === Token.Dot ) {
                    const savedState = tn.mark();
                    const segments: Identifier[] = [];
                    while( tn.peek() === Token.Dot ) {
                        tn.next(); // consume '.'
                        if( !tn.skipIdentifier( IdentifierHandling.Always ) ) break;
                        segments.push( new Identifier(
                            tn.readIdentifier(),
                            tn.range()
                        ) );
                    }
                    if( segments.length > 0 && tn.peek() === Token.OpenBrace ) {
                        // last segment is the CONSTRUCTOR; the one before it
                        // (or the leading identifier) is the TYPE; anything
                        // before that is a namespace path
                        const ctorIdentifier = segments[ segments.length - 1 ];
                        const typeName = segments.length >= 2
                            ? segments[ segments.length - 2 ]
                            : identifier;
                        const typePath = segments.length >= 2
                            ? [ identifier, ...segments.slice( 0, segments.length - 2 ) ]
                            : [];
                        const litObjExpr = this.parseExprStart();
                        if( litObjExpr instanceof LitObjExpr ) {
                            return new LitNamedObjExpr(
                                ctorIdentifier,
                                litObjExpr.fieldNames,
                                litObjExpr.values,
                                SourceRange.join( identifier.range, litObjExpr.range ),
                                typeName,
                                typePath
                            );
                        }
                    }
                    tn.reset(savedState);
                }

                // param => ...
                if(
                    tn.peek() === Token.FatArrow
                    // && !tn.isNextTokenOnNewLine() // original impl had this, not sure why
                ) {
                    return this.parseCommonFuncExpr(
                        Identifier.anonymous(tn.range(startPos)),
                        [
                            // a parameter is `const` unless it says `let`, and a
                            // bare one cannot say it: flagged as anything else, an
                            // inner lambda could not capture it (error 30207)
                            SimpleVarDecl.onlyIdentifier( identifier, CommonFlags.Const )
                        ],
                        ArrowKind.Single,
                        startPos
                    );
                }
                return this.tryParseCallExprOrReturnSame(identifier, true);
            }
            case Token.StringLiteral: {
                return new LitStrExpr(tn.readString(), tn.range(startPos, tn.pos));
            }
            case Token.StringTemplateLiteralQuote: {
                return this.parseTemplateLiteral( startPos );
            }
            case Token.IntegerLiteral: {
                const value = tn.readInteger();
                tn.checkForIdentifierStartAfterNumericLiteral();
                return new LitIntExpr(value, tn.range(startPos, tn.pos));
            }
            case Token.HexBytesLiteral: {
                return new LitHexBytesExpr(
                    tn.readHexBytes(),
                    tn.range(startPos, tn.pos)
                );
            };
            // RegexpLiteralPebbleExpr
            // note that this also continues on invalid ones so the surrounding AST remains intact
            case Token.Slash: {
                this.error(
                    DiagnosticCode.Not_implemented_0,
                    tn.range(), "RegexpLiteralPebbleExpr"
                );
                return undefined;
                // let regexpPattern = tn.readRegexpPattern(); // also reports
                // if (!tn.skip( Token.Slash)) {
                //     this.error(
                //         DiagnosticCode._0_expected,
                //         tn.range(), "/"
                //     );
                //     return undefined;
                // }
                // return new RegexpLiteralPebbleExpr(
                //     regexpPattern,
                //     tn.readRegexpFlags(), // also reports
                //     tn.range(startPos, tn.pos)
                // );
            }
            case Token.Function: {
                const expr = this.parseFunctionExpr();
                if (!expr) return undefined;
                return this.tryParseCallExprOrReturnSame(expr);
            }
            case Token.Case: {
                const expr = this.parseCaseExpr();
                if (!expr) return undefined;
                return expr;
            }
            case Token.Fail: {
                return new LitFailExpr( tn.range() );
            }
            // case Token.Class: return this.parseClassPebbleExpr();
            // case Token.Struct: return this.parseStructExpr();
            default: {
                if (token === Token.EndOfFile) {
                    this.error(
                        DiagnosticCode.Unexpected_end_of_text,
                        tn.range(startPos)
                    );
                } else {
                    this.error(
                        DiagnosticCode.Expression_expected,
                        tn.range()
                    );
                }
                return undefined;
            }
        }
    }

    private joinPropertyCall(
        startPos: number,
        expr: PebbleExpr,
        call: CallExpr
    ): CallExpr | undefined
    {
        const tn = this.tn;
        let callee = call.funcExpr;
        switch( true )
        {
            case callee instanceof Identifier: return call;
            case callee instanceof CallExpr: {
                const inner = this.joinPropertyCall(
                    startPos,
                    expr,
                    callee as any as CallExpr
                );
                if( !inner ) return undefined;
                call = new CallExpr(
                    inner,
                    call.genericTypeArgs,
                    call.args,
                    tn.range( startPos, tn.pos )
                );
                break;
            }
            default: {
                return this.error(
                    DiagnosticCode.Identifier_expected,
                    call.range
                );
            }
        }
        return call;
    }

    /**
     * The integer literal an arm of a `match` or of a `case` over an `int` matches
     * (`when 3:`, `is 0x0f =>`, `when -1:`): `undefined`, and nothing consumed, when what
     * follows is not one.
     *
     * Only a literal: what a pattern names has to be known when compiling, to build the
     * branch table.
     */
    private _tryParseIntPattern(): LitIntExpr | undefined
    {
        const tn = this.tn;

        const first = tn.peek();
        if( first !== Token.IntegerLiteral && first !== Token.Minus ) return undefined;

        const state = tn.mark();
        tn.next();
        const startPos = tn.tokenPos;

        const negative = first === Token.Minus;
        if( negative )
        {
            // a `-` that is not the sign of a literal: not an integer pattern
            if( tn.peek() !== Token.IntegerLiteral )
            {
                tn.reset( state );
                return undefined;
            }
            tn.next();
        }

        const value = tn.readInteger();
        tn.checkForIdentifierStartAfterNumericLiteral();
        return new LitIntExpr( negative ? -value : value, tn.range( startPos, tn.pos ) );
    }

    parseCaseExpr(): CaseExpr | undefined
    {
        const tn = this.tn;
        // at 'case': Expression ('is' VarDecl '=>' Expression)+ ('else' Expression)?

        const startPos = tn.tokenPos;

        // within the case expression, `is` is a low-precedence arm separator
        const prevCaseArmIsLowPrec = this._caseArmIsLowPrec;
        this._caseArmIsLowPrec = true;
        try {

        // parse the matched expression at a precedence higher than `is`
        // so the case-level `is` is left unconsumed
        const expr = this.parseExpr( Precedence.Relational + 1 );
        if (!expr) return undefined;

        const cases = new Array<CaseExprMatcher>();

        while( tn.skip( Token.Is ) )
        {
            const startPos = tn.tokenPos;

            // `is 3 =>`: an integer literal, for a case on an `int`
            const matcher = this._tryParseIntPattern() ?? this._parseVarDecl( CommonFlags.Const );
            if( !matcher ) return undefined;

            // SimpleVarDecl patterns are validated by the AstCompiler, which
            // has type info (enum-member promotion vs invalid catch-all).
            if( !( matcher instanceof LitIntExpr ) && ( matcher.initExpr || matcher.type ) )
            return this.error(
                DiagnosticCode.Patterns_may_not_have_initializers_or_explicit_types,
                matcher.initExpr ? matcher.initExpr.range : matcher.type!.range
            );

            if( !tn.skip( Token.FatArrow ) )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), "=>"
            );

            // parse the body absorbing all operators tighter than `is`; the
            // low-precedence `is` (see `_caseArmIsLowPrec`) stops the body
            // before the next case-arm's `is`
            const body = this.parseExpr( Precedence.CaseExpr + 1 );
            if( !body ) return undefined;

            cases.push(
                new CaseExprMatcher(
                    matcher,
                    body,
                    tn.range( startPos, tn.pos )
                )
            );
        }

        let wildcardCase: CaseWildcardMatcher | undefined = undefined;
        if( tn.skip( Token.Else ) )
        {
            const wildcardStart = tn.tokenPos;
            // parse the body absorbing all operators tighter than `is`
            const body = this.parseExpr( Precedence.CaseExpr + 1 );
            if( !body ) return undefined;
            wildcardCase = new CaseWildcardMatcher(
                body,
                tn.range( wildcardStart )
            )
        }

        // do NOT consume a trailing `;` here: it terminates the ENCLOSING
        // statement, not the case expression. Eating it made the surrounding
        // statement parser fail on whatever came next when the declaration
        // and the case shared a line (`const x = case … ; return x;` →
        // "Unexpected token" at `return`), while the multi-line form was
        // saved by automatic line termination — i.e. formatting changed
        // semantics (BUG 46).

        const finalRange = tn.range( startPos, tn.pos );

        if( cases.length < 1 )
        return this.error(
            DiagnosticCode.A_case_expression_must_have_at_least_one_clause,
            finalRange
        );

        return new CaseExpr(
            expr,
            cases,
            wildcardCase,
            finalRange
        );

        } finally {
            this._caseArmIsLowPrec = prevCaseArmIsLowPrec;
        }
    }

    parseFunctionExpr(): FuncExpr | undefined
    {
        const tn = this.tn;
        const startPos = tn.tokenPos;
        let name: Identifier | undefined = undefined;
        let arrowKind: ArrowKind = ArrowKind.None;

        // either at 'function':
        //  Identifier?
        //  '(' Parameters (':' Type)?
        //  PebbleStmt

        if (tn.token === Token.Function) {
            if (tn.skipIdentifier()) {
                name = new Identifier(tn.readIdentifier(), tn.range());
            } else { // empty name
                name = Identifier.anonymous(tn.range(tn.pos));
            }
            
            if (!tn.skip( Token.OpenParen )) {
                this.error(
                    DiagnosticCode._0_expected,
                    tn.range(tn.pos), "("
                );
                return undefined;
            }

            // or at '(' of arrow function:
            //  Parameters (':' Type)?
            //  PebbleStmt

        } else {
            arrowKind = ArrowKind.Parenthesized;
            if(tn.token !== Token.OpenParen)
            {
                this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "("
                );
                return undefined;
            }
            name = Identifier.anonymous(tn.range(tn.tokenPos));
        } 

        // TODO: type parameters? doesn't seem worth it.

        let signatureStart = tn.pos;
        let parameters = this.parseParameters();
        if (!parameters) return undefined;

        return this.parseCommonFuncExpr(
            name, 
            parameters, 
            arrowKind, 
            startPos, 
            signatureStart
        );
    }

    parseParameters(): VarDecl[] | undefined
    {
        const tn = this.tn;

        // at Token.OpenParen
        // (Parameter (',' Parameter)*)?
        // Token.CloseParen

        // at '(': (Parameter (',' Parameter)*)? ')'
        let parameters = new Array<VarDecl>();

        while( !tn.skip( Token.CloseParen ) )
        {
            let param = this.parseParameter( tn.skip( Token.Let ) ? CommonFlags.Let : CommonFlags.Const );
            if (!param) return undefined;
            parameters.push(param);

            if (!tn.skip( Token.Comma))
            {
                // if not comma, then we expect no more params
                if (tn.skip( Token.CloseParen)) break;

                this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), ")"
                );
                return undefined;
            }
        }
        
        return parameters;
    }

    parseParameter( flags: CommonFlags ): VarDecl | undefined
    {
        const tn = this.tn;
        // before: Identifier '?'? (':' Type)? ('=' PebbleExpr)?

        if (tn.skip( Token.Dot_Dot_Dot)) {
            this.error(
                DiagnosticCode.A_parameter_property_cannot_be_declared_using_a_rest_parameter,
                tn.range()
            );
            return undefined;
        }

        return this._parseVarDecl( flags );
    }

    /**
     * usually called right after a function expression or access property (method) expression
     * 
     * example: the function expression parsed the identifier of the function,
     * and now we look for the "call" part of the expression 
     * 
     * ```ts
     * function foo() {}
     * 
     * // `foo` is the function expression
     * // `()` is the call part of the expression
     * foo() // <- here
     * ``` 
     */
    private tryParseCallExprOrReturnSame(
        callerExpr: PebbleExpr,
        potentiallyGeneric: boolean = false
    ): PebbleExpr {
        const tn = this.tn;
        let typeArguments: AstTypeExpr[] | undefined = undefined;
        while (
            tn.skip( Token.OpenParen) ||
            potentiallyGeneric &&
            (typeArguments = this.tryParseTypeArgumentsBeforeArguments())
        ) {
            let args = this.parseArguments();
            if (!args) break;
            callerExpr = new CallExpr( // is again callable
                callerExpr,
                typeArguments,
                args,
                tn.range( callerExpr.range.start, tn.pos )
            );
            potentiallyGeneric = false;
        }
        return callerExpr;
    }

    tryParseTypeArgumentsBeforeArguments(): AstTypeExpr[] | undefined
    {
        const tn = this.tn;
        // at '<': Type (',' Type)* '>' '('

        const state = tn.mark();
        // This parse is SPECULATIVE: `expr < (...)` is far more often a
        // comparison than a generic call. Any diagnostic recorded while
        // attempting the generic interpretation must be rolled back when we
        // bail — sub-parsers reached from `parseTypeExpr` (e.g.
        // `parseParameters` inside a `(a: int) => r` function type) emit
        // errors unconditionally, and a leaked "')' expected" here broke
        // every `n < (s + 1)` comparison (GravityDex BUG 2).
        const nDiags = this.diagnostics.length;
        const bail = (): undefined => {
            this.diagnostics.length = nDiags;
            tn.reset(state);
            return undefined;
        };
        if (!tn.skip( Token.LessThan)) return undefined;

        const startPos = tn.tokenPos;
        let typeArguments: AstTypeExpr[] = [];
        do {
            // closing '>'
            if (tn.peek() === Token.GreaterThan) break;

            let type = this.parseTypeExpr( /*suppressError*/ true );
            if( !type ) return bail();

            typeArguments.push(type);
        } while( tn.skip( Token.Comma ) );

        // closing '>'
        if( !tn.skip( Token.GreaterThan ) ) return bail();

        let end = tn.pos;
        // next token must be '('
        // because this method is called BEFORE parsing arguments
        if( !tn.skip( Token.OpenParen) ) return bail();

        if( typeArguments.length <= 0 )
        {
            this.error(
                DiagnosticCode.Type_argument_list_cannot_be_empty,
                tn.range(startPos, end)
            );
            return undefined;
        }

        return typeArguments;
    }

    parseArguments(): PebbleExpr[] | undefined
    {
        const tn = this.tn;
        // at '(': (PebbleExpr (',' PebbleExpr)*)? ')'

        let args = new Array<PebbleExpr>();
        while( !tn.skip( Token.CloseParen ) )
        {
            const expr = this.parseExpr( Precedence.Comma + 1 );
            if (!expr) return undefined;
            args.push(expr);

            if( tn.skip( Token.Comma ) ) continue;

            if (tn.skip( Token.CloseParen)) break;

            this.error(
                DiagnosticCode._0_expected,
                tn.range(), ")"
            );
            return undefined;
        }
        return args;
    }

    private emitErrorIfInvalidAutoSemicolon(): void {
        const tn = this.tn;
        // see: https://tc39.es/ecma262/#sec-automatic-semicolon-insertion
        const nextToken = tn.peek();
        if(
            nextToken === Token.EndOfFile  ||
            nextToken === Token.CloseBrace || // } => end of block
            tn.isNextTokenOnNewLine()
        ) return undefined; // all good
        this.error(
            DiagnosticCode.Unexpected_token,
            tn.range(tn.nextTokenPos)
        );
    }

    /* essentially parses function body */
    private parseCommonFuncExpr(
        name: Identifier,
        parameters: VarDecl[],
        arrowKind: ArrowKind,
        startPos: number = -1,
        signatureStart: number = -1
    ): FuncExpr | undefined {
        const tn = this.tn;

        if (startPos < 0) startPos = name.range.start;
        if (signatureStart < 0) signatureStart = startPos;

        let returnType: AstTypeExpr | undefined = undefined;
        
        // either `function ( ... )` or `( ... )`
        // BUT NOT `param =>`
        // AND there is a `:`
        // we parse the return type
        if( arrowKind !== ArrowKind.Single && tn.skip( Token.Colon) )
        {
            returnType = this.parseTypeExpr();
            if (!returnType) return undefined;
        }
        // else the return type stays undefined (to infer)
        else returnType = undefined;
 
        const expectArrow = arrowKind !== ArrowKind.None;

        if(
            expectArrow &&              // if we expect an arrow
            !tn.skip( Token.FatArrow )  // but there is none; then error 
        ) return this.error(
                DiagnosticCode._0_expected,
                tn.range(tn.pos), "=>"
            );

        let signature = new AstFuncType(
            parameters,
            returnType,
            tn.range( signatureStart, tn.pos )
        );

        let body: BlockStmt | PebbleExpr | undefined = undefined;
        if( expectArrow )
        {
            // if `{` then block statement `() => {}`
            // else lambda `() => expr`
            body = tn.skip( Token.OpenBrace ) ?
                this.parseBlockStmt( false ) :
                this.parseExpr( Precedence.Comma + 1 );
        } else {
            // function name(...) expects necessarely a block statement as body
            if (!tn.skip( Token.OpenBrace)) {
                this.error(
                    DiagnosticCode._0_expected,
                    tn.range(tn.pos), "{"
                );
                return undefined;
            }
            body = this.parseBlockStmt( false );
        }
        if( !body ) return undefined;

        return new FuncExpr(
            name,
            CommonFlags.None,
            [],
            signature,
            body,
            arrowKind,
            tn.range(startPos, tn.pos)
        );
    }

    parseStatement(
        {
            topLevel,
            isExport
        }: Partial<ParseStmtOpts> = {
            topLevel: false,
            isExport: false
        }
    ): BodyStmt | undefined
    {
        const tn = this.tn;
        // at previous token

        const state = tn.mark();
        // a statement that failed with its own diagnostic needs no "Statement expected." too
        const diagnosticsBefore = this.diagnostics.length;
        const token = tn.next();
        let statement: BodyStmt | undefined = undefined;
        switch (token) {
            case Token.Break: {
                statement = this.parseBreak();
                break;
            }
            case Token.Var:
            case Token.Let:
            case Token.Const: {
                statement = this.parseVarStmt(
                    token === Token.Const ? CommonFlags.Const : CommonFlags.Let,
                    tn.tokenPos
                );
                break;
            }
            case Token.Using: {
                statement = this.parseUsingDecl();
                break;
            }
            case Token.Continue: {
                statement = this.parseContinue();
                break;
            }
            // case Token.Do: {
            //     statement = this.parseDoStatement();
            //     break;
            // }
            case Token.For: {
                statement = this.parseForStatement();
                break;
            }
            case Token.If: {
                statement = this.parseIfStatement();
                break;
            }
            case Token.OpenBrace: {
                statement = this.parseBlockStmt( topLevel );
                break;
            }
            case Token.Return: {
                if( topLevel ) {
                    this.error(
                        DiagnosticCode.A_return_statement_can_only_be_used_within_a_function_body,
                        tn.range()
                    ); // recoverable
                }
                statement = this.parseReturn();
                break;
            }
            case Token.Test: {
                if( !topLevel )
                return this.error(
                    DiagnosticCode.A_test_can_only_be_specified_at_the_top_level_of_the_file_it_cannot_be_defined_in_functions_etc,
                    tn.range()
                );
                statement = this.parseTestStatement();
                break;
            }
            case Token.Semicolon: {
                return new EmptyStmt(tn.range(tn.tokenPos));
            }
            // case Token.Switch: {
            //     statement = this.parseSwitchStatement();
            //     break;
            // }
            case Token.Match: {
                statement = this.parseMatchStatement();
                break;
            };
            // case Token.Throw: {
            //     statement = this.parseThrowStatement();
            //     break;
            // }
            case Token.Fail: {
                statement = this.parseFailStatement();
                break;
            };
            case Token.Assert: {
                statement = this.parseAssertStatement();
                break;
            };
            case Token.Trace: {
                statement = this.parseTraceStatement();
                break;
            };
            // case Token.Try: {
            //     statement = this.parseTryStatement();
            //     break;
            // }
            case Token.Void: {
                statement = this.parseVoidStatement();
                break;
            }
            case Token.While: {
                statement = this.parseWhileStatement();
                break;
            }
            // case Token.Type: { // also identifier
            //     if (tn.peek(IdentifierHandling.Prefer) === Token.Identifier) {
            //         statement = this.parseTypeDeclaration(CommonFlags.None, tn.tokenPos);
            //         break;
            //     }
            //     // fall-through
            // }
            case Token.Equals:
            case Token.Plus_Equals:
            case Token.Minus_Equals:
            case Token.Asterisk_Asterisk_Equals:
            case Token.Asterisk_Equals:
            case Token.Slash_Equals:
            case Token.Percent_Equals:
            case Token.LessThan_LessThan_Equals:
            case Token.GreaterThan_GreaterThan_Equals:
            case Token.GreaterThan_GreaterThan_GreaterThan_Equals:
            case Token.Ampersand_Equals:
            case Token.Caret_Equals:
            case Token.Ampersand_Ampersand_Equals:
            case Token.Bar_Bar_Equals :
            case Token.Question_Question_Equals:
            case Token.Bar_Equals:
            {
                this.error(
                    DiagnosticCode.Not_implemented_0,
                    tn.range(), "mutable variables assignmets"
                );
                break;
            }
            case Token.Identifier: {
                // const preIdState = tn.mark();
                // tn.readIdentifier();
                // const nextToken = tn.peek();
                // tn.reset(preIdState);
                // if( isAssignmentToken( nextToken ) )
                // {
                    statement = this.parseAssignmentStatement();
                    // the `;` that ends it: left there, it was one more (empty) statement, which a
                    // block takes and what follows the body of an `if` or of a `when` does not
                    // (`if( c ) x = 1; else x = 2;` was "Statement expected.")
                    if( statement ) tn.skip( Token.Semicolon ); // if any
                    break;
                // }
                // else fall through to default
            }
            default: {
                // a word that is a keyword somewhere and can name a variable everywhere else
                // (`from`, `as`, `is`, `readonly`, the words of a contract: see
                // `tokenIsAlsoIdentifier`) starts an assignment to that variable, as an
                // identifier does. The switch reads the token as the keyword, which starts no
                // statement: a variable could be declared `from`, read and passed, but
                // `from = from + x;` was "Statement expected." (PEBBLE_BUGS 94). Read it again
                // as the identifier it is here.
                if( tokenIsAlsoIdentifier( token ) )
                {
                    tn.reset( state );
                    statement = this.parseAssignmentStatement();
                    if( statement ) tn.skip( Token.Semicolon ); // if any, as for an identifier
                }
                break;
            }
        }
        if( !statement ) {
            tn.reset(state);
            if( this.diagnostics.length === diagnosticsBefore )
            this.error(
                DiagnosticCode.Statement_expected,
                tn.range()
            );
            this.skipStatement();
        } else {
            // tn.discard(state);
        }
        return statement;
    }

    /*
    parseExprStmt(): ExprStmt | undefined
    {
        const tn = this.tn;

        const startPos = tn.tokenPos;
        const expr = this.parseExpr();
        if (!expr) return undefined;
        
        return new ExprStmt(expr, tn.range(startPos, tn.pos));
    }
    //*/

    parseAssignmentStatement(): AssignmentStmt | undefined
    {
        const tn = this.tn;
        const startPos = tn.tokenPos;
        const startState = tn.mark();

        if( !tn.skipIdentifier() )
        return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );

        const varIdentifier = new Identifier( tn.readIdentifier(), tn.range() );
        const assignmentToken = tn.next();
        switch( assignmentToken )
        {
            case Token.Equals:
            case Token.Plus_Equals:
            case Token.Minus_Equals:
            case Token.Asterisk_Asterisk_Equals:
            case Token.Asterisk_Equals:
            case Token.Slash_Equals:
            case Token.Percent_Equals:
            case Token.LessThan_LessThan_Equals:
            case Token.GreaterThan_GreaterThan_Equals:
            case Token.GreaterThan_GreaterThan_GreaterThan_Equals:
            case Token.Ampersand_Equals:
            case Token.Caret_Equals:
            case Token.Bar_Equals:
            case Token.Ampersand_Ampersand_Equals:
            case Token.Bar_Bar_Equals :
            // case Token.Question_Question_Equals:
            {
                const expr = this.parseExpr();
                if( !expr ) return undefined;
                return makeAssignmentStmt(
                    varIdentifier,
                    assignmentToken,
                    expr,
                    tn.range( startPos, tn.pos )
                );
            }
            case Token.Question_Question_Equals: {
                return this.error(
                    DiagnosticCode.Not_implemented_0,
                    tn.range(), "??="
                )
            }
            case Token.Plus_Plus: {
                return makeAssignmentStmt(
                    varIdentifier,
                    Token.Plus_Equals,
                    new LitIntExpr( BigInt( 1 ), tn.range() ),
                    tn.range( startPos, tn.pos )
                );
            }
            case Token.Minus_Minus: {
                return makeAssignmentStmt(
                    varIdentifier,
                    Token.Minus_Equals,
                    new LitIntExpr( BigInt( 1 ), tn.range() ),
                    tn.range( startPos, tn.pos )
                );
            }
            // `f( x );`, `xs.length();`: Pebble has no expression statements;
            // `p.x = 1;`, `xs[0] = 1;`: it assigns variables only
            case Token.OpenParen:
            case Token.Dot:
            case Token.OpenBracket: {
                tn.reset( startState );
                // calls and accesses, up to a postfix `++`, `=` or anything else
                const target = this.parseExpr( Precedence.UnaryPostfix + 1 );
                const range = tn.range( startPos, tn.pos );
                if( target && ASSIGNMENT_TOKENS.has( tn.peek() ) )
                return this.error(
                    DiagnosticCode.The_left_hand_side_of_an_assignment_must_be_a_variable_a_field_or_an_element_cannot_be_changed_in_place,
                    range
                );
                return this.error(
                    DiagnosticCode.An_expression_cannot_be_a_statement_a_value_that_is_not_used_is_never_computed_Use_it_in_an_assert_for_example_or_remove_it,
                    range
                );
            }
            default: {
                return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "="
                );
            }
        }
    }

    parseBlockStmt(
        topLevel: boolean = false
    ): BlockStmt | undefined
    {
        const tn = this.tn;
        // at '{': PebbleStmt* '}' ';'?

        const startPos = tn.tokenPos;
        const statements = new Array<BodyStmt>();

        while(
            !tn.skip( Token.CloseBrace )
        )
        {
            // the input ended inside the block: what is missing is its `}` (it used to say
            // "Statement expected." at the end of the last statement)
            if( tn.peek() === Token.EndOfFile )
            {
                this.error( DiagnosticCode._0_expected, tn.range( tn.pos, tn.pos ), "}" );
                return undefined;
            }
            let state = tn.mark();
            let statement = this.parseStatement({ topLevel, isExport: false });
            if (!statement) {
                if (tn.token === Token.EndOfFile) return undefined;
                tn.reset(state);
                this.skipStatement();
            } else {
                statements.push(statement);
            }
        }

        let ret = new BlockStmt(statements, tn.range(startPos, tn.pos));
        if (topLevel) tn.skip( Token.Semicolon);
        return ret;
    }

    parseBreak(): BreakStmt | undefined
    {
        const tn = this.tn;
        // at 'break': Identifier? ';'?

        // let identifier: Identifier | undefined = undefined;
        // if (tn.peek() === Token.Identifier && !tn.isNextTokenOnNewLine()) {
        //     tn.next(IdentifierHandling.Prefer);
        //     identifier = new Identifier(tn.readIdentifier(), tn.range());
        // }
        const result = new BreakStmt(tn.range());
        tn.skip( Token.Semicolon); // if any
        return result;
    }

    parseContinue(): ContinueStmt | undefined
    {
        const tn = this.tn;
        // at 'continue': Identifier? ';'?

        // let identifier: Identifier | undefined = undefined;
        // if (tn.peek() === Token.Identifier && !tn.isNextTokenOnNewLine()) {
        //     tn.next(IdentifierHandling.Prefer);
        //     identifier = new Identifier(tn.readIdentifier(), tn.range());
        // }
        let ret = new ContinueStmt(tn.range());
        tn.skip( Token.Semicolon); // if any
        return ret;
    }

    /*
    parseDoStatement(): DoWhileStmt | undefined
    {
        const tn = this.tn;
        // at 'do': Statement 'while' '(' Expression ')' ';'?

        let startPos = tn.tokenPos;
        let statement = this.parseStatement();
        if (!statement) return undefined;

        if( !tn.skip( Token.While ) )
        {
            this.error(
                DiagnosticCode._0_expected,
                tn.range(), "while"
            );
            return undefined;
        }
        if( !tn.skip( Token.OpenParen ) )
        {
            this.error(
                DiagnosticCode._0_expected,
                tn.range(), "("
            );
            return undefined;
        }

        let condition = this.parseExpr();
        if (!condition) return undefined;

        if( !tn.skip( Token.CloseParen ) )
        {
            this.error(
                DiagnosticCode._0_expected,
                tn.range(), ")"
            );
            return undefined;
        }

        const result = new DoWhileStmt(
            statement,
            condition,
            tn.range(startPos, tn.pos)
        );
        tn.skip( Token.Semicolon);
        return result;
    }
    */

    parseForStatement(): ForStmt | ForOfStmt | undefined
    {
        const tn = this.tn;
        // at 'for': '(' Statement? Expression? ';' Expression? ')' Statement

        const startPos = tn.tokenPos;

        if( !tn.skip( Token.OpenParen ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "("
        );

        let init: VarStmt | undefined = undefined;

        // this.parseVarStmt
        const token = tn.peek();
        switch( token )
        {
            case Token.Let:
            case Token.Var:
            case Token.Const: {
                tn.next();
                init = this.parseVarStmt(
                    token === Token.Const ? CommonFlags.Const : CommonFlags.Let,
                    tn.tokenPos,
                    { isFor: true }
                );
                break;
            }
        }

        // for...of
        if( tn.skip( Token.Of ) )
        {
            if(!( init instanceof VarStmt ))
            return this.error(
                DiagnosticCode._0_expected,
                tn.range( startPos ), "Variable declaration"
            );

            const decls = init.declarations;
            if( decls.length !== 1 )
            return this.error(
                DiagnosticCode.Only_a_single_variable_is_allowed_in_a_for_of_statement,
                tn.range()
            );

            // reported, then parsed as if it were not there (nothing else fails because of it)
            const decl = decls[0];
            if( decl.type !== undefined )
            this.error(
                DiagnosticCode.The_left_hand_side_of_a_for_of_statement_cannot_use_a_type_annotation,
                decl.type.range ?? decl.range
            );
            if( decl.initExpr !== undefined )
            this.error(
                DiagnosticCode.The_variable_declaration_of_a_for_of_statement_cannot_have_an_initializer,
                decl.initExpr.range ?? decl.range
            );
            
            const iterable = this.parseExpr();
            if( !iterable ) return undefined;

            if( !tn.skip( Token.CloseParen ) )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), ")"
            );

            const body = this.parseStatement();
            if( !body ) return undefined;

            return new ForOfStmt(
                init as VarStmt<[VarDecl]>,
                iterable,
                body,
                tn.range(startPos, tn.pos)
            );
        }

        // non for...of

        if( !tn.skip( Token.Semicolon ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), ";"
        );

        let condition: PebbleExpr | undefined = undefined;
        if( !tn.skip( Token.Semicolon ) )
        {
            condition = this.parseExpr();
            if (!condition) return undefined;

            if( !tn.skip( Token.Semicolon ) )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), ";"
            );
        }

        let update: BodyStmt | undefined = undefined;
        const updates: (AssignmentStmt | IncrStmt | DecrStmt)[] = [];
        if( !tn.skip( Token.CloseParen ) )
        {
            do {
                update = this.parseStatement();
                if (!update) return undefined;

                if(!(
                    update instanceof IncrStmt
                    || update instanceof DecrStmt
                    || isAssignmentStmt( update )
                ))
                return this.error(
                    DiagnosticCode.Invalid_for_statement_update,
                    update.range
                );
    
                updates.push( update );
            } while( tn.skip( Token.Comma ) );  // comma expression (allowed only in for update part)


            if( !tn.skip( Token.CloseParen ) ) {
                return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), ")"
                );
            }
        }

        const body = this.parseStatement();
        if( !body ) return undefined;
        
        return new ForStmt(
            init,
            condition,
            updates,
            body,
            tn.range(startPos, tn.pos)
        );
    }

    parseIfStatement(): IfStmt | undefined
    {
        const tn = this.tn;
        // at 'if': '(' Expression ')' Statement ('else' Statement)?

        const startPos = tn.tokenPos;

        if( !tn.skip( Token.OpenParen ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "("
        );

        let condition = this.parseExpr();
        if (!condition) return undefined;

        if( !tn.skip( Token.CloseParen ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), ")"
        );

        let thenStatement = this.parseStatement();
        if (!thenStatement) return undefined;

        let elseStatement: BodyStmt | undefined = undefined;
        if( tn.skip( Token.Else ) )
        {
            elseStatement = this.parseStatement();
            if (!elseStatement) return undefined;
        }

        return new IfStmt(
            condition,
            thenStatement,
            elseStatement,
            tn.range(startPos, tn.pos)
        );
    }

    parseReturn(): ReturnStmt | undefined
    {
        const tn = this.tn;
        // at 'return': Expression? ';'

        const startPos = tn.tokenPos;

        let expr: PebbleExpr | undefined = undefined;
        if(
            !tn.skip( Token.Semicolon ) &&
            !tn.isNextTokenOnNewLine()
        ) {
            expr = this.parseExpr();
            if (!expr) return undefined;
            tn.skip( Token.Semicolon ); // if any
        }

        return new ReturnStmt(expr, tn.range(startPos, tn.pos));
    }

    parseTestStatement(): TestStmt | undefined
    {
        const tn = this.tn;
        // at 'test': Identifier '(' TestParam (',' TestParam)* ')' '{' BlockStmt

        // the `test` keyword's start (`tn.pos`, its end, cut it off the statement's range)
        const startPos = tn.tokenPos;

        if( !tn.skipIdentifier() )
        return this.error(
            DiagnosticCode.Identifier_expected,
            tn.range()
        );
        const testName = new Identifier( tn.readIdentifier(), tn.range() );

        if( !tn.skip( Token.OpenParen ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "("
        );

        const params = this.parseTestParameters();
        if( !params ) return undefined;

        if( !tn.skip( Token.OpenBrace ) )
        return this.error(
            DiagnosticCode.Tests_must_be_specified_in_a_block_statement,
            tn.range()
        );

        let body = this.parseBlockStmt();
        if( !body )
        return this.error(
            DiagnosticCode.Tests_must_be_specified_in_a_block_statement,
            tn.range()
        );

        return new TestStmt(
            testName,
            params,
            body,
            tn.range( startPos, tn.pos )
        );
    }

    /**
     * Parses the parameter list of a `test` declaration:
     * `( <id>: <type> ('via' <expr>)? (, <id>: <type> ('via' <expr>)? )* )?`
     *
     * Assumes the opening `(` has already been consumed by the caller.
     * Consumes the closing `)` on success.
     *
     * `via` is recognised here ONLY — function/method/contract parameter
     * parsing uses `parseParameters()` which never looks for `Token.Via`.
     */
    parseTestParameters(): TestParam[] | undefined
    {
        const tn = this.tn;
        const params: TestParam[] = [];

        if( tn.skip( Token.CloseParen ) ) return params;

        while( true )
        {
            const paramStart = tn.pos;

            if( !tn.skipIdentifier() )
            return this.error(
                DiagnosticCode.Identifier_expected,
                tn.range()
            );
            const name = new Identifier( tn.readIdentifier(), tn.range() );

            if( !tn.skip( Token.Colon ) )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), ":"
            );

            const type = this.parseTypeExpr();
            if( !type ) return undefined;

            let viaExpr: import("../ast/nodes/expr/PebbleExpr").PebbleExpr | undefined = undefined;
            if( tn.skip( Token.Via ) )
            {
                const expr = this.parseExpr();
                if( !expr ) return undefined;
                viaExpr = expr;
            }

            params.push( new TestParam( name, type, viaExpr, tn.range( paramStart, tn.pos ) ) );

            if( tn.skip( Token.Comma ) ) continue;
            if( tn.skip( Token.CloseParen ) ) break;

            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), ")"
            );
        }

        return params;
    }

    parseMatchStatement(): MatchStmt | undefined
    {
        const tn = this.tn;
        // at 'match': Expression '{' MatchStmtCase* '}' ';'

        // the `match` keyword's start (`tn.pos`, its end, cut it off the statement's range)
        const startPos = tn.tokenPos;

        // the `{` after the subject opens the match block, not a struct literal
        this._noStructLiteral = true;
        const expr = this.parseExpr();
        this._noStructLiteral = false;
        if( !expr )
        return this.error(
            DiagnosticCode.Expression_expected,
            tn.range( startPos, startPos + 5 )
        );

        if( !tn.skip( Token.OpenBrace ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "{"
        );

        const cases = new Array<MatchStmtCase>();
        while(
            !tn.skip( Token.CloseBrace )
            && tn.peek() !== Token.Else
        )
        {
            if( !tn.skip( Token.When ) ) {
                return this.error(
                    DiagnosticCode._0_expected,
                    tn.range(), "when"
                );
            }

            // const startPos = tn.pos;
            // `when 3:`: an integer literal, for a match on an `int`
            const pattern = this._tryParseIntPattern() ?? this._parseVarDecl( CommonFlags.Const, true );

            if( !pattern )
            return this.error(
                DiagnosticCode.Pattern_expected,
                tn.range()
            );

            // SimpleVarDecl patterns are validated by the AstCompiler, which
            // has type info (enum-member promotion vs invalid catch-all).

            if( !tn.skip( Token.Colon ) )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), ":"
            );

            const statePreBody = tn.mark();
            const body = this.parseStatement({ topLevel: false, isExport: false });
            if( !body )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range( statePreBody.tokenPos, statePreBody.pos ), "{"
            )

            cases.push(
                new MatchStmtCase(
                    pattern,
                    body,
                    tn.range()
                )
            );
        }

        let elseCase: MatchStmtElseCase | undefined = undefined;
        if( tn.skip( Token.Else ) ) {
            // tolerate an optional `:` after `else`, mirroring the required
            // `:` on `when <pattern>:` arms — the parallel form is what users
            // naturally write (audit BUG 33 repro used `else: { ... }`).
            tn.skip( Token.Colon );
            const body = this.parseStatement({ topLevel: false, isExport: false });
            if( !body ) return this.error(
                DiagnosticCode.Statement_expected,
                tn.range()
            );

            elseCase = new MatchStmtElseCase(
                body,
                tn.range()
            );

            if( !tn.skip( Token.CloseBrace ) )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), "}"
            );
        }

        if( cases.length < 1 )
        return this.error(
            DiagnosticCode.A_match_statement_must_have_at_least_one_case,
            tn.range( startPos, tn.pos )
        );

        return new MatchStmt(
            expr,
            cases,
            elseCase,
            tn.range( startPos, tn.pos )
        );
    }

    parseFailStatement(): FailStmt | undefined
    {
        const tn = this.tn;
        const startPos = tn.tokenPos;
        // at 'fail': Expression? ';'

        // the statement's range is the whole statement (it used to be its last token)
        if(
            tn.skip( Token.Semicolon ) ||
            tn.isNextTokenOnNewLine()
        )
        return new FailStmt( undefined, tn.range( startPos, tn.pos ) );

        const expr = this.parseExpr();
        if( !expr ) return undefined;

        const range = tn.range( startPos, tn.pos );
        // the `;` that ends it (see the assignment in `parseStatement`): `when None{}: fail "none";`
        tn.skip( Token.Semicolon ); // if any
        return new FailStmt( expr, range );
    }

    parseTraceStatement(): TraceStmt | undefined
    {
        const tn = this.tn;
        const startPos = tn.tokenPos;
        // at 'trace': Expression ';'?

        const expr = this.parseExpr();
        if( !expr )
        return this.error(
            DiagnosticCode.Expression_expected,
            tn.range()
        );

        const range = tn.range( startPos, tn.pos );
        // the `;` that ends it (see the assignment in `parseStatement`): `when 0: trace "zero";`
        tn.skip( Token.Semicolon ); // if any
        return new TraceStmt( expr, range );
    }

    parseVoidStatement(): VoidStmt | undefined
    {
        const tn = this.tn;
        const startPos = tn.tokenPos;
        // at 'void': Expression ';'?

        const expr = this.parseExpr();
        if( !expr )
        return this.error(
            DiagnosticCode.Expression_expected,
            tn.range()
        );

        const range = tn.range( startPos, tn.pos );
        tn.skip( Token.Semicolon ); // if any
        return new VoidStmt( expr, range );
    }

    /**
     * Parse a backtick-delimited template literal:
     *
     *   `text ${expr1} more text ${expr2} ...`
     *
     * Tokenizer state: on entry, the current token is
     * `Token.StringTemplateLiteralQuote`; the tokenizer is positioned at
     * the opening backtick. `readString()` (called with no arg) consumes
     * the backtick + the first fragment up to `${` or to the closing
     * backtick; if it stopped at `${` it sets `readingTemplateString = true`
     * and the parser must consume an expression + `}` and then call
     * `readString(CharCode.Backtick)` to read the next fragment.
     */
    parseTemplateLiteral( startPos: number ): TemplateStrExpr | undefined
    {
        const tn = this.tn;

        const parts: string[] = [];
        const exprs: PebbleExpr[] = [];

        // First fragment — readString advances past the opening backtick.
        let fragment = tn.readString();
        parts.push( fragment );

        while( tn.readingTemplateString )
        {
            // Just consumed `${`. Parse the interpolated expression.
            const interp = this.parseExpr();
            if( !interp )
            return this.error(
                DiagnosticCode.Expression_expected,
                tn.range()
            );
            exprs.push( interp );

            if( !tn.skip( Token.CloseBrace ) )
            return this.error(
                DiagnosticCode._0_expected,
                tn.range(), "}"
            );

            // Read the next fragment up to the next `${` or the closing
            // backtick. `readingTemplateString` is set inside readString.
            fragment = tn.readString( CharCode.Backtick );
            parts.push( fragment );
        }

        return new TemplateStrExpr( parts, exprs, tn.range( startPos, tn.pos ) );
    }

    parseAssertStatement(): AssertStmt | undefined
    {
        const tn = this.tn;
        const startPos = tn.tokenPos;

        // at 'assert': Expression (else Expression)? ';'?

        const condition = this.parseExpr();
        if( !condition )
        return this.error(
            DiagnosticCode.Expression_expected,
            tn.range()
        );

        // the statement's range is the whole statement: it used to be the last token
        // (the `;`) without `else`, and the `assert` keyword with it
        if( !tn.skip( Token.Else ) )
        {
            tn.skip( Token.Semicolon );
            return new AssertStmt(
                condition,
                undefined,
                tn.range( startPos, tn.pos )
            );
        }

        const message = this.parseExpr();
        if( !message )
        return this.error(
            DiagnosticCode.Expression_expected,
            tn.range()
        );

        tn.skip( Token.Semicolon );

        return new AssertStmt(
            condition,
            message,
            tn.range( startPos, tn.pos )
        );
    }

    parseWhileStatement(): WhileStmt | undefined
    {
        const tn = this.tn;
        // at 'while': '(' Expression ')' Statement

        const startPos = tn.tokenPos;

        if( !tn.skip( Token.OpenParen ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), "("
        );

        let condition = this.parseExpr();
        if (!condition) return undefined;

        if( !tn.skip( Token.CloseParen ) )
        return this.error(
            DiagnosticCode._0_expected,
            tn.range(), ")"
        );

        let statement = this.parseStatement();
        if (!statement)
        return this.error(
            DiagnosticCode.Statement_expected,
            tn.range()
        );

        return new WhileStmt(
            condition,
            statement,
            tn.range(startPos, tn.pos)
        );
    }
    
    /**
     * looks ahead to see if the expression
     * needs to be parsed as an arrow function or a parenthesized expression
     * 
     * @returns {boolean}
     * `true` if the expression is an arrow function,
     * `false` if it is a parenthesized expression
     */
    private isArrowFuncOrParenExprLookahead(): boolean {
        const tn = this.tn;

        // `()` makes no sense as parenthesized expression
        // it must be `() =>` or `(): Type =>`
        if (tn.skip( Token.CloseParen)) return true;

        // get back to this token before return
        const tnState = tn.mark();
        // let again = true;
        while( /* again */ true ) {
            switch( tn.next( IdentifierHandling.Prefer ) ) {

                // function expression rest parameter
                // ( ...rest ) => ...
                case Token.Dot_Dot_Dot: {
                    tn.reset(tnState);
                    return true;
                }

                // possibly a destructured parameter
                // ( { field, ... } ) => ...
                // or a parenthesized object expression
                // ( { a: 1, b: 2 } )
                case Token.OpenBrace: {
                    // skip past the balanced braces
                    this.skipBlock(tn);
                    // check what follows the `}`
                    const afterBrace = tn.next();
                    if( afterBrace === Token.CloseParen ) {
                        // ( { ... } ) — check for `=>`
                        const isArrow = tn.skip( Token.FatArrow );
                        tn.reset(tnState);
                        return isArrow;
                    }
                    if( afterBrace === Token.Comma ) {
                        // ( { ... }, ... ) — multiple params, must be arrow func
                        tn.reset(tnState);
                        return true;
                    }
                    // anything else — parenthesized expression
                    tn.reset(tnState);
                    return false;
                }

                // can be both parenthesized expression or function parameter
                // ( Identifier...
                case Token.Identifier: {

                    // discard identifier for now, we'll get back later
                    tn.readIdentifier();

                    switch (tn.next()) {

                        // if we got here, check for arrow
                        // ( Identifier ) ...
                        case Token.CloseParen: {

                            // `( Identifier ):Type =>` is function expression
                            if (tn.skip( Token.Colon)) {
                                let type = this.parseTypeExpr( true );

                                // we got `( Identifier ):` but no type
                                // so it must be a parenthesized expression
                                // for example in a `match` statement
                                if (type === undefined) {
                                    tn.reset(tnState);
                                    return false;
                                }
                            }

                            // no arrow after `( Identifier )`
                            // so it must be a parenthesized expression
                            if (!tn.skip( Token.FatArrow)) {
                                tn.reset(tnState);
                                return false;
                            }
                            
                            // else (we met `=>`)
                            tn.reset(tnState);
                            return true;
                        }
                        // function expression
                        // type annotation
                        // ( Identifier:Type ...
                        case Token.Colon: {
                            tn.reset(tnState);
                            return true;
                        }
                        // optional parameter not supported in pebble
                        // ( Identifier? ... )
                        // likely optional prop access ( Identifier?.prop ... )
                        case Token.Question: {
                            tn.reset(tnState);
                            return false;
                        }
                        case Token.Comma: {
                            // not necessarlily a function expression
                            // ( Identifier, ...
                            // could be the `comma operator` (https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Comma_operator)
                            // for example in a for loop
                            // for( ...; ...; (i++, j++) )
                            break; // continue
                        }
                        // case Token.EQUALS:  // missing type annotation for simplicity
                        case Token.Equals: {
                            // not necessarlily a function expression
                            // ( Identifier = ...
                            // can still be part of a comma operator (see case Token.Comma)
                            // eg: ( myVar = somehtingElse, doStuff( myVar ) )

                            // parse (and discard) initialization expr
                            // (both comma reassignment or function parameter default value)
                            this.parseExpr(Precedence.Comma + 1);
                            break; // continue
                        }
                        // parenthesized expression
                        default: {
                            tn.reset(tnState);
                            return false;
                        }
                    }
                    break;
                }
                // parenthesized expression
                default: {
                    tn.reset(tnState);
                    return false;
                }
            }
        }

        // parse parenthesized
        tn.reset(tnState);
        return false;
    }

    /** Skips over a statement on errors in an attempt to reduce unnecessary diagnostic noise. */
    skipStatement(): void
    {
        const tn = this.tn;
        if (tn.isNextTokenOnNewLine()) tn.next(); // if reset() to the previous line
        do {
            let nextToken = tn.peek();
            if (
                nextToken === Token.EndOfFile ||   // next step should handle this
                nextToken === Token.Semicolon      // end of the statement for sure
            ) {
                tn.next();
                break;
            }
            if (tn.isNextTokenOnNewLine()) break;   // end of the statement maybe
            switch (tn.next()) {
                case Token.Identifier: {
                    tn.readIdentifier();
                    break;
                }
                case Token.StringLiteral:
                case Token.StringTemplateLiteralQuote: {
                    tn.readString();
                    break;
                }
                case Token.IntegerLiteral: {
                    tn.readInteger();
                    tn.checkForIdentifierStartAfterNumericLiteral();
                    break;
                }
                case Token.HexBytesLiteral: {
                    tn.readHexBytes();
                    break;
                };
                // case Token.FloatLiteral: {
                //     tn.readFloat();
                //     tn.checkForIdentifierStartAfterNumericLiteral();
                //     break;
                // }
                case Token.OpenBrace: {
                    this.skipBlock(tn);
                    break;
                }
            }
        } while (true);
        tn.readingTemplateString = false;
    }

    /** Skips over a block on errors in an attempt to reduce unnecessary diagnostic noise. */
    skipBlock(tn: Tokenizer): void {
        // at '{': ... '}'
        let depth = 1;
        let again = true;
        do {
            switch (tn.next()) {
                case Token.EndOfFile: {
                    this.error(
                        DiagnosticCode._0_expected,
                        tn.range(), "}"
                    );
                    again = false;
                    break;
                }
                case Token.OpenBrace: {
                    ++depth;
                    break;
                }
                case Token.CloseBrace: {
                    --depth;
                    if (!depth) again = false;
                    break;
                }
                case Token.Identifier: {
                    tn.readIdentifier();
                    break;
                }
                case Token.StringLiteral: {
                    tn.readString();
                    break;
                }
                case Token.StringTemplateLiteralQuote: {
                    tn.readString();
                    while (tn.readingTemplateString) {
                        this.skipBlock(tn);
                        tn.readString(CharCode.Backtick);
                    }
                    break;
                }
                case Token.IntegerLiteral: {
                    tn.readInteger();
                    tn.checkForIdentifierStartAfterNumericLiteral();
                    break;
                }
                case Token.HexBytesLiteral: {
                    tn.readHexBytes();
                    break;
                };
                // case Token.FloatLiteral: {
                //     tn.readFloat();
                //     tn.checkForIdentifierStartAfterNumericLiteral();
                //     break;
                // }
            }
        } while (again);
    }

    
}

const defaultParseVarOpts: ParseVarOpts = Object.freeze({
    isFor: false,
    isForOf: false,
    isParam: false
});

export interface ParseVarOpts {
    isFor: boolean;
    isForOf: boolean;
    isParam: boolean
}

/** the contract method purpose keywords (`top`/`nested` may precede any of them) */
/** the tokens that follow an assignment's target */
const ASSIGNMENT_TOKENS: ReadonlySet<Token> = new Set([
    Token.Equals,
    Token.Plus_Equals,
    Token.Minus_Equals,
    Token.Asterisk_Asterisk_Equals,
    Token.Asterisk_Equals,
    Token.Slash_Equals,
    Token.Percent_Equals,
    Token.LessThan_LessThan_Equals,
    Token.GreaterThan_GreaterThan_Equals,
    Token.GreaterThan_GreaterThan_GreaterThan_Equals,
    Token.Ampersand_Equals,
    Token.Caret_Equals,
    Token.Bar_Equals,
    Token.Ampersand_Ampersand_Equals,
    Token.Bar_Bar_Equals,
    Token.Question_Question_Equals,
    Token.Plus_Plus,
    Token.Minus_Minus,
]);

function isContractPurposeToken( tok: Token ): boolean
{
    return (
        tok === Token.Spend
        || tok === Token.Mint
        || tok === Token.Certify
        || tok === Token.Withdraw
        || tok === Token.Propose
        || tok === Token.Vote
        || tok === Token.Guard
    );
}
