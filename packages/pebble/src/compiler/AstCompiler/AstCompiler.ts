import { StructDecl, StructDeclAstFlags } from "../../ast/nodes/statements/declarations/StructDecl";
import { TypeAliasDecl } from "../../ast/nodes/statements/declarations/TypeAliasDecl";
import { EnumDecl } from "../../ast/nodes/statements/declarations/EnumDecl";
import { ExportStarStmt } from "../../ast/nodes/statements/ExportStarStmt";
import { getStructType } from "../tir/types/utils/canAssignTo";
import { ExportImportStmt } from "../../ast/nodes/statements/ExportImportStmt";
import { ImportStarStmt } from "../../ast/nodes/statements/ImportStarStmt";
import { ImportDecl, ImportStmt } from "../../ast/nodes/statements/ImportStmt";
import { declareSymbol, referenceSymbol } from "./utils/symbols";
import { PebbleSymbol, SymbolIndex } from "../SymbolIndex";
import { Source, SourceKind } from "../../ast/Source/Source";
import { SourceRange } from "../../ast/Source/SourceRange";
import { DiagnosticEmitter } from "../../diagnostics/DiagnosticEmitter";
import { DiagnosticMessage } from "../../diagnostics/DiagnosticMessage";
import { DiagnosticCode } from "../../diagnostics/diagnosticMessages.generated";
import { CompilerOptions, isLegacyEncodingStrategy, normalizeTargetPlutusVersion } from "../../IR/toUPLC/CompilerOptions";
import { Parser } from "../../parser/Parser";
import { CompilerIoApi, createMemoryCompilerIoApi } from "../io/CompilerIoApi";
import { AstFuncName, PossibleTirTypes, AstScope, TirFuncName, AstContractSymbol, PendingValueDecl } from "./scope/AstScope";
import { TypedProgram } from "../tir/program/TypedProgram";
import { TirAliasType } from "../tir/types/TirAliasType";
import { getAppliedStructTypeName, TirDataStructType, TirSoPStructType, TirStructConstr, TirStructField } from "../tir/types/TirStructType";
import { substituteTypeParams } from "../tir/types/utils/substituteTypeParams";
import { TirEnumType } from "../tir/types/TirEnumType";
import { ExportStmt } from "../../ast/nodes/statements/ExportStmt";
import { ResolveStackNode } from "./utils/deps/ResolveStackNode";
import { AstCompilationCtx } from "./AstCompilationCtx";
import { _compileStatement } from "./internal/statements/_compileStatement";
import { _compileExpr } from "./internal/exprs/_compileExpr";
import { _compileDataEncodedConcreteType } from "./internal/types/_compileDataEncodedConcreteType";
import { getAbsolutePath, getEnvRelativePath } from "../path/getAbsolutePath";
import { TirType } from "../tir/types/TirType";
import { _compileSopEncodedConcreteType } from "./internal/types/_compileSopEncodedConcreteType";
import { InterfaceDecl } from "../../ast/nodes/statements/declarations/InterfaceDecl";
import { AstFuncType, AstVoidType } from "../../ast/nodes/types/AstNativeTypeExpr";
import { FuncDecl } from "../../ast/nodes/statements/declarations/FuncDecl";
import { InterfaceMethodImpl, TypeImplementsStmt } from "../../ast/nodes/statements/TypeImplementsStmt";
import { getUniqueInternalName, PEBBLE_INTERNAL_IDENTIFIER_PREFIX } from "../internalVar";
import { AstNamedTypeExpr } from "../../ast/nodes/types/AstNamedTypeExpr";
import { FuncExpr, TypeParamDecl } from "../../ast/nodes/expr/functions/FuncExpr";
import { TypeParamConstraint } from "../tir/program/TypedProgram";
import { CommonFlags } from "../../common";
import { SimpleVarDecl } from "../../ast/nodes/statements/declarations/VarDecl/SimpleVarDecl";
import { Identifier } from "../../ast/nodes/common/Identifier";
import { ArrowKind } from "../../ast/nodes/expr/functions/ArrowKind";
import { _compileFuncExpr } from "./internal/exprs/_compileFuncExpr";
import { getDataFuncSignature } from "./internal/types/getDataFuncSignature";
import { TirFuncT } from "../tir/types/TirNativeType/native/function";
import { TirTypeParam } from "../tir/types/TirTypeParam";
import { BodyStmt, TopLevelStmt } from "../../ast/nodes/statements/PebbleStmt";
import { ContractDecl } from "../../ast/nodes/statements/declarations/ContractDecl";
import { BlockStmt } from "../../ast/nodes/statements/BlockStmt";
import { FailStmt } from "../../ast/nodes/statements/FailStmt";
import { SingleDeconstructVarDecl } from "../../ast/nodes/statements/declarations/VarDecl/SingleDeconstructVarDecl";
import { VarDecl } from "../../ast/nodes/statements/declarations/VarDecl/VarDecl";
import { MatchStmt, MatchStmtCase, MatchStmtElseCase } from "../../ast/nodes/statements/MatchStmt";
import { NamedDeconstructVarDecl } from "../../ast/nodes/statements/declarations/VarDecl/NamedDeconstructVarDecl";
import { _deriveContractBody } from "./internal/_deriveContractBody/_deriveContractBody";
import { DiagnosticCategory } from "../../diagnostics/DiagnosticCategory";
import { VarStmt } from "../../ast/nodes/statements/VarStmt";
import { _firstDeclStmtRange, _compileSimpleVarDecl } from "./internal/statements/_compileVarStmt";
import { _compileTestStmt } from "./internal/statements/_compileTestStmt";
import { _compileUsingStmt } from "./internal/statements/_compileUsingStmt";
import { _compileUsingAliasStmt } from "./internal/statements/_compileUsingAliasStmt";
import { UsingAliasStmt, UsingPath, UsingStmt } from "../../ast/nodes/statements/UsingStmt";
import { resolveNamespacePath } from "./utils/resolveNamespacePath";
import { SourceTypeMap, CheckResult } from "../SourceTypeMap";
import { isIdentifier } from "../../utils/text";
import { TestStmt } from "../../ast/nodes/statements/TestStmt";
import { NamespaceDecl, NamespaceMember } from "../../ast/nodes/statements/declarations/NamespaceDecl";
import { TirSimpleVarDecl } from "../tir/statements/TirVarDecl/TirSimpleVarDecl";
import { deriveContractTypes, DerivedContractTypes } from "./internal/_deriveContractBody/_deriveContractTypes";
import { AstRedeemerOfTypeExpr } from "../../ast/nodes/types/AstRedeemerOfTypeExpr";
import { splitStatements } from "../../repl/replSyntax";
import { warnUnusedFailingValues } from "./internal/warnUnusedFailingValues";

const enum SrcCompilationState {
    Parsed = 0,
    /** types/interfaces/exported-contract symbols collected + (partial) exports published */
    TypesCollected = 1,
    /** functions/consts/contract bodies compiled too */
    FullyCompiled = 2,
}

interface SrcCompilationInfo {
    state: SrcCompilationState;
    /** working copy of the file's statements (the passes splice it) */
    stmts: TopLevelStmt[];
    importsScope: AstScope;
    topLevelScope: AstScope;
    srcExports: AstScope;
    /** import statements deferred during a partial (cycle) types pass */
    pendingImports: TopLevelStmt[];
    /** re-entrance guard for `_partialTypesPassForCycleTarget` */
    typesPassRunning?: boolean;
}

export interface AstTypeDefCompilationResult {
    sop: TirType | undefined,
    data: TirType | undefined
    methodsNames: Map<AstFuncName, TirFuncName>
}

/**
 * Everything `_fillStructDecl` (pass 2) needs to compile the constructors of
 * a struct forward-declared by `_declareStructPlaceholders` (pass 1).
 */
interface PendingStructFill {
    sop: TirSoPStructType | undefined;
    data: TirDataStructType | undefined;
    methodsNames: Map<AstFuncName, TirFuncName>;
    tirTypeParams: TirTypeParam[];
    exported: boolean;
}
/*
Handling type expressions that depend on other types 
(such as generics, function return types, and inferred types from complex expressions)
requires a more structured approach. 

This typically involves a two-pass system:

    1) First Pass (Declaration & Collection): 
        Collect all type information and dependencies.

    2) Second Pass (Resolution & Inference): 
        Resolve dependent types, infer missing types, 
        and enforce type consistency.
*/
 
/**
 * compiles Pebble AST to a Typed IR program (TypedProgram).
 * 
 * AST -> TypedProgram (astCompiler.program)
 * 
 * The AST is simply the result of tokenization and parsing.
 * 
 * Therefore the AST is only syntactically correct, but not necessarily semantically correct.
 * 
 * During the compilation from AST to TIR,
 * missing types are inferred and the resulting TIR is checked for semantic correctness.
 * 
 * In short, here is where type checking happens.
 */
export class AstCompiler extends DiagnosticEmitter
{
    /** 
     * The standard library scope.
     * 
     * (ScriptContext, built-in functions, etc.)
    **/
    get preludeScope(): AstScope
    {
        return this.program.preludeScope;
    }
    readonly program: TypedProgram;
    readonly parsedAstSources: Map<string, Source> = new Map();

    get rootPath(): string
    {
        return this.cfg.root;
    }

    constructor(
        readonly cfg: CompilerOptions,
        readonly io: CompilerIoApi = createMemoryCompilerIoApi({ useConsoleAsOutput: true }),
        diagnostics?: DiagnosticMessage[]
    )
    {
        super( diagnostics );
        this.program = new TypedProgram(
            this.diagnostics,
            normalizeTargetPlutusVersion( (cfg as Partial<CompilerOptions>)?.targetPlutusVersion )
        );
        // normalize entry to absolute path so import resolution works correctly
        if( typeof cfg.entry === "string" && typeof cfg.root === "string" )
        {
            const resolved = getEnvRelativePath( cfg.entry, cfg.root );
            if( resolved ) cfg.entry = resolved;
        }
        this._isExporting = false;
    }

    private _isExporting: boolean;
    /**
     * the name of the function `export`/`run` asked for, until the function it names in the
     * ENTRY module is found (`program.contractTirFuncName` is then its module-unique name)
     */
    private _exportFuncName: string | undefined = undefined;
    /** scope used to resolve field types of synthetic internal type decls while a contract body is being derived */
    private _internalDeclScope: AstScope | undefined = undefined;
    private _internalDeclSrcUid: string = "";
    async export( funcName: string, modulePath?: string ): Promise<TypedProgram>
    {
        this._isExporting = true;
        if( typeof funcName !== "string" ) throw new Error("AstCompiler.export: funcName must be a string" );

        funcName = funcName.trim();
        if( funcName === "" || !isIdentifier( funcName ) ) throw new Error("AstCompiler.export: funcName must be a valid function identifier" );

        if( typeof modulePath === "string" ) {
            const nextEntryPath = modulePath;
            if( !nextEntryPath ) throw new Error("AstCompiler.export: modulePath not found: " + modulePath );
            this.cfg.entry = nextEntryPath;
        }

        this.program.contractTirFuncName = funcName;
        this._exportFuncName = funcName;

        return await this.compile();
    }

    /**
     * Parses the entry file, wraps all top-level statements
     * (except functions, contracts, type declarations, imports, and exports)
     * into a synthetic function, then compiles via export.
     *
     * The wrapping is done at the source text level (before parsing)
     * so that statements which are not parseable at the top level
     * (e.g. for loops, assignments, trace calls) become valid
     * inside a function body.
     */
    async run(): Promise<TypedProgram>
    {
        const filePath = this.cfg.entry;
        if( !filePath )
        {
            this.error(
                DiagnosticCode.File_0_not_found,
                undefined, this.cfg.entry
            );
            throw new Error("entry file not found");
        }
        if( !this.io.exsistSync( filePath ) )
            throw new Error("AstCompiler.run: entry file does not exist: " + filePath );

        const src = await this.getAbsoulteProjPathSource( filePath );
        if( !src ) throw new Error("AstCompiler.run: could not read source: " + filePath );

        const funcName = _uniqueFuncName( "__pebble_run__", src.text );
        this._isExporting = true;
        this.program.contractTirFuncName = funcName;
        this._exportFuncName = funcName;

        // 1) Rewrite the source text: wrap non-declaration statements in a function
        src.text = _wrapSourceTextForRun( src.text, funcName );
        // update range to match the new text length
        src.range.end = src.text.length;

        // 2) Use the normal compilation pipeline (parse + semantic analysis)
        //    which now sees the entry source as having a top-level function
        return await this.compile();
    }

    /**
     * like `run()` but omits the return type annotation on the wrapping function
     * and turns the last non-declaration statement into a `return` expression,
     * allowing the type to be inferred from the expression.
     */
    async runRepl(): Promise<TypedProgram>
    {
        const filePath = this.cfg.entry;
        if( !filePath )
        {
            this.error(
                DiagnosticCode.File_0_not_found,
                undefined, this.cfg.entry
            );
            throw new Error("entry file not found");
        }
        if( !this.io.exsistSync( filePath ) )
            throw new Error("AstCompiler.runRepl: entry file does not exist: " + filePath );

        const src = await this.getAbsoulteProjPathSource( filePath );
        if( !src ) throw new Error("AstCompiler.runRepl: could not read source: " + filePath );

        const funcName = _uniqueFuncName( "__pebble_repl__", src.text );
        this._isExporting = true;
        this.program.contractTirFuncName = funcName;
        this._exportFuncName = funcName;

        // 1) Rewrite the source text: wrap non-declaration statements in a function
        //    with no return type annotation, and turn the last statement into a return
        src.text = _wrapSourceTextForRepl( src.text, funcName );
        // update range to match the new text length
        src.range.end = src.text.length;

        // 2) Use the normal compilation pipeline (parse + semantic analysis)
        return await this.compile();
    }

    /**
     * runs the frontend only (parsing + semantic analysis + type checking)
     * without requiring a contract and without throwing on diagnostics.
     *
     * returns `CheckResult` with diagnostics, the typed program,
     * and a `SourceTypeMap` for querying types at source positions.
     *
     * `pastErrors` (default): for editors, every file and statement the parser kept is compiled,
     * whatever errors the others have (`TypedProgram.checkOnly`). `false`: compilation stops at
     * the first file with errors, as when compiling (test discovery).
     */
    async check( { pastErrors = true }: { pastErrors?: boolean } = {} ): Promise<CheckResult>
    {
        const filePath = this.cfg.entry;
        if( !filePath )
        {
            this.error(
                DiagnosticCode.File_0_not_found,
                undefined, this.cfg.entry
            );
            return {
                diagnostics: this.diagnostics.slice(),
                program: this.program,
                sourceTypeMap: new SourceTypeMap( this.program ),
                symbols: new SymbolIndex()
            };
        }

        if( !this.io.exsistSync( filePath ) )
        {
            this.error(
                DiagnosticCode.File_0_not_found,
                undefined, filePath
            );
            return {
                diagnostics: this.diagnostics.slice(),
                program: this.program,
                sourceTypeMap: new SourceTypeMap( this.program ),
                symbols: new SymbolIndex()
            };
        }

        this.program.checkOnly = pastErrors;
        this.program.symbols = new SymbolIndex();
        await this.compileFile( filePath, true );
        if( !this.diagnostics.some( d => d.category === DiagnosticCategory.Error ) ) warnUnusedFailingValues( this.program, this );
        // no contract check, no throw — just collect diagnostics
        const typeMap = new SourceTypeMap( this.program, filePath );
        typeMap.buildFromProgram();
        return {
            diagnostics: this.diagnostics.slice(),
            program: this.program,
            sourceTypeMap: typeMap,
            symbols: this.program.symbols
        };
    }

    /**
     * compiles the entry file specified in the config
     *
     * the result is store in `this.program`
     */
    async compile(): Promise<TypedProgram>
    {
        const filePath = this.cfg.entry;
        if( !filePath )
        {
            this.error(
                DiagnosticCode.File_0_not_found,
                undefined, this.cfg.entry
            );
            throw new Error("entry file not found");
        }

        if( !this.io.exsistSync( filePath ) )
            throw new Error("AstCompiler.compile: entry file does not exist: " + filePath );

        const entrySrc = await this.compileFile( filePath, true );
        // warnings do not stop the compilation; the `Compiler` prints the diagnostics (printing
        // them here too showed every error twice)
        if( this.diagnostics.some( d => d.category === DiagnosticCategory.Error ) || !entrySrc ) return this.program;

        this._resolveExportedFunction( entrySrc );

        const mainFuncExpr = this.program.functions.get( this.program.contractTirFuncName );
        if( this.program.contractTirFuncName === "" || !mainFuncExpr ) {
            this.error(
                DiagnosticCode.Contract_is_missing,
                undefined
            );
            return this.program;
        }

        if( !mainFuncExpr ) this.error(
            DiagnosticCode._0_is_not_defined,
            entrySrc.range.atStart(),
            "main"
        );

        warnUnusedFailingValues( this.program, this );
        return this.program;
    }

    /**
     * `export( funcName )` names a function as the ENTRY module sees it. One the module
     * declares is found when it compiles (`_collectTopLevelFuncDeclSig`); this finds the
     * others: a function the entry module imports (under the name it imports it with).
     */
    private _resolveExportedFunction( entrySrc: Source ): void
    {
        const funcName = this._exportFuncName;
        if( funcName === undefined ) return;
        const entryScope = this._srcCompilations.get( entrySrc.absoluteProjPath )?.topLevelScope;
        const tirFuncName = entryScope?.resolveFunctionName( funcName );
        if( tirFuncName === undefined || !this.program.functions.has( tirFuncName ) ) return;
        this.program.contractTirFuncName = tirFuncName;
        this._exportFuncName = undefined; // found
    }

    // mutually recursive
    async compileFile( path: string, isEntryFile = false ): Promise<Source | undefined>
    {
        const src = await this.getAbsoulteProjPathSource( path );
        if( !src ) return;

        // parse imports first
        await this.compileAllDeps(
            ResolveStackNode.entry( src ),
            isEntryFile
        );
        
        // if there were errors
        if( this.diagnostics.some( d => d.category === DiagnosticCategory.Error ) && !this.program.checkOnly ) return;

        await this._compileParsedSource( src, isEntryFile );

        return src;
    }

    /**
     * per-file compilation progress. a file inside an import CYCLE first
     * runs a TYPES-ONLY pass (so cycle mates can bind its type/contract
     * exports) and completes its values pass when its own frame unwinds.
     */
    private readonly _srcCompilations = new Map<string /* absoluteProjPath */, SrcCompilationInfo>();

    private _getOrBeginSrcCompilation( src: Source ): SrcCompilationInfo
    {
        let info = this._srcCompilations.get( src.absoluteProjPath );
        if( info ) return info;

        const importsScope = this.preludeScope.newChildScope({ isFunctionDeclScope: false });
        info = {
            state: SrcCompilationState.Parsed,
            // clone array so we don't remove stmts from the original AST
            stmts: src.statements.slice(),
            importsScope,
            topLevelScope: importsScope.newChildScope({ isFunctionDeclScope: false }),
            srcExports: this.preludeScope.newChildScope({ isFunctionDeclScope: false }),
            pendingImports: [],
        };
        this._srcCompilations.set( src.absoluteProjPath, info );
        return info;
    }

    /**
     * imports + namespaces + types + interfaces + exported-contract type
     * symbols; publishes (possibly partial) exports.
     *
     * `partial === true` (cycle back-edge): imports whose exporter has not
     * published anything yet are DEFERRED to `info.pendingImports` instead
     * of erroring — the values pass re-consumes them strictly.
     */
    private _runTypesPass( src: Source, info: SrcCompilationInfo, partial: boolean ): void
    {
        // defines imported symbols on top level scope, modifies stmts array
        this._consumeImportsAddSymsInScope(
            info.stmts,
            src.absoluteProjPath,
            info.importsScope,
            partial ? info.pendingImports : undefined,
            info.srcExports
        );

        // collect namespace declarations (recursively) so that types/interfaces/signatures
        // can refer to symbols defined inside namespaces.
        this._collectNamespaceDeclarations(
            info.stmts,
            src.uid,
            info.topLevelScope,
            info.srcExports
        );

        // bind top-level namespace `using` statements early so types (e.g.
        // `using { G1 } = std.crypto.bls12_381;`) and builtins/values are in
        // scope for all subsequent declarations in this file.
        this._consumeTopLevelUsings(
            info.stmts,
            info.topLevelScope,
            true // namespacesOnly
        );

        // collect top level **type** (struct and aliases) declarations.
        // `type X = redeemerof C;` aliases are deferred: they resolve
        // through contract symbols that only exist after the
        // exported-contract pass below.
        this._collectTypeDeclarations(
            info.stmts,
            src.uid,
            info.topLevelScope,
            info.srcExports,
            true // deferRedeemerOfAliases
        );

        // collect top level **interface** declarations (NOT implementations)
        this._collectInterfaceDeclarations(
            info.stmts,
            info.topLevelScope,
            info.srcExports,
        );

        // register `export contract` type-level symbols
        // (datum union + redeemer unions, from signatures only)
        this._collectExportedContractTypes(
            info.stmts,
            src.uid,
            info.topLevelScope,
            info.srcExports
        );

        // second types round: the deferred `redeemerof` aliases
        this._collectTypeDeclarations(
            info.stmts,
            src.uid,
            info.topLevelScope,
            info.srcExports
        );

        // publish exports; the values pass keeps mutating the SAME scope
        // object, so importers of a partially-compiled cycle member see the
        // complete exports once this file finishes.
        this.program.setExportedSymbols(
            src.absoluteProjPath,
            info.srcExports
        );

        info.state = SrcCompilationState.TypesCollected;
    }

    private _runValuesPass( src: Source, info: SrcCompilationInfo, isEntryFile: boolean ): void
    {
        // imports deferred during a partial (cycle) types pass: by now the
        // exporters are as complete as they will ever get — consume strictly
        if( info.pendingImports.length > 0 )
        {
            const pending = info.pendingImports.splice( 0 );
            this._consumeImportsAddSymsInScope(
                pending,
                src.absoluteProjPath,
                info.importsScope,
                undefined,
                info.srcExports
            );
        }

        // bind any remaining top-level `using` statements (struct-constructor
        // destructuring, cycle-deferred namespaces, or diagnostics on invalid RHS)
        this._consumeTopLevelUsings(
            info.stmts,
            info.topLevelScope,
            false // namespacesOnly
        );

        // collects top level functions, methods (interface impls), and consts types
        this._collectAllTopLevelSignatures(
            info.stmts,
            src.uid,
            info.topLevelScope,
            info.srcExports,
            isEntryFile
        );

        this.program.setExportedSymbols(
            src.absoluteProjPath,
            info.srcExports
        );

        info.state = SrcCompilationState.FullyCompiled;
    }

    /**
     * translates the source AST statements
     * to TIR statements; and saves the result in `this.program`
     */
    private async _compileParsedSource( src: Source, isEntryFile = false ): Promise<void>
    {
        const info = this._getOrBeginSrcCompilation( src );
        if( info.state >= SrcCompilationState.FullyCompiled ) return;

        if( info.state < SrcCompilationState.TypesCollected )
            this._runTypesPass( src, info, false );

        this._runValuesPass( src, info, isEntryFile );
    }

    private _consumeTopLevelUsings(
        stmts: TopLevelStmt[],
        topLevelScope: AstScope,
        namespacesOnly: boolean
    ): void
    {
        const ctx = AstCompilationCtx.fromScope( this.program, topLevelScope );
        for( let i = 0; i < stmts.length; i++ )
        {
            const stmt = stmts[i];
            if( stmt instanceof UsingAliasStmt )
            {
                if( namespacesOnly && !resolveNamespacePath( ctx, stmt.rhs ) ) continue;
                _compileUsingAliasStmt( ctx, stmt );
                void stmts.splice( i, 1 );
                i--;
            }
            else if( stmt instanceof UsingStmt )
            {
                if( namespacesOnly )
                {
                    if( !( stmt.rhs instanceof UsingPath ) || !resolveNamespacePath( ctx, stmt.rhs ) )
                        continue;
                }
                _compileUsingStmt( ctx, stmt );
                void stmts.splice( i, 1 );
                i--;
            }
        }
    }

    private _collectAllTopLevelSignatures(
        stmts: TopLevelStmt[],
        srcUid: string,
        topLevelScope: AstScope,
        srcExports: AstScope,
        isEntryFile: boolean = false
    ): void
    {
        // The functions and the constants of a module (or of a namespace) are visible in the
        // whole of it, whatever the order the source declares them in. Each one is declared
        // first, and compiled by whichever comes first: its own statement, or the first use
        // of its name (`AstScope.resolveValue`).
        const declarations = this._declareTopLevelValues(
            stmts,
            srcUid,
            topLevelScope,
            srcExports,
            isEntryFile
        );
        this._compileTopLevelValues(
            stmts,
            srcUid,
            topLevelScope,
            isEntryFile,
            declarations
        );
    }

    /**
     * the namespaces declared in a scope (a module's top level, or a namespace's own) whose
     * functions and constants are declared but not compiled yet: how to compile each one's
     * (see `_compileNamespaceDecl`). They compile with the values of the scope they are in,
     * which they can use.
     */
    private readonly _namespacesToCompile = new Map<AstScope, ( () => void )[]>();

    /**
     * compiles the values `_declareTopLevelValues` declared for `stmts`: first those of the
     * namespaces `topLevelScope` declares, then each statement, in source order
     */
    private _compileTopLevelValues(
        stmts: TopLevelStmt[],
        srcUid: string,
        topLevelScope: AstScope,
        isEntryFile: boolean,
        declarations: Map<FuncDecl | SimpleVarDecl, { pending: PendingValueDecl | undefined, compile: () => void }>
    ): void
    {
        const namespaces = this._namespacesToCompile.get( topLevelScope );
        if( namespaces )
        {
            this._namespacesToCompile.delete( topLevelScope );
            for( const compileNamespace of namespaces ) compileNamespace();
        }

        const compileDeclaration = ( node: FuncDecl | SimpleVarDecl ): void => {
            const declaration = declarations.get( node );
            if( !declaration ) return;
            // the first declaration of its name: compiled here, unless a use did already
            if( declaration.pending ) AstScope.compilePendingValue( declaration.pending );
            // a redeclaration: compiled here, where it is refused
            else declaration.compile();
        };

        top_level_stmts_iter: for( let i = 0; i < stmts.length; i++ )
        {
            let stmt = stmts[i];

            let exported = false;
            let exportRange: SourceRange | undefined = undefined;
            if( stmt instanceof ExportStmt )
            {
                exported = true;
                exportRange = stmt.range;
                stmt = stmt.stmt;
            }

            if( stmt instanceof TestStmt )
            {
                declareSymbol( this.program, topLevelScope, {
                    name: stmt.testName.text,
                    kind: "test",
                    nameRange: stmt.testName.range,
                    range: stmt.range,
                });
                if( isEntryFile )
                {
                    const declContext = AstCompilationCtx.fromScope( this.program, topLevelScope );
                    _compileTestStmt(
                        declContext,
                        stmt,
                        srcUid,
                        this.cfg.entry
                    );
                }
                // tests from non-entry files are dropped on the floor:
                // they will be collected when their own file is the entry.
                void stmts.splice( i, 1 );
                i--;
                continue;
            }

            if(!(
                stmt instanceof FuncDecl
                || stmt instanceof TypeImplementsStmt
                || stmt instanceof ContractDecl
                || stmt instanceof VarStmt
            )) continue;

            if( stmt instanceof VarStmt )
            {
                const nDecl = stmt.declarations.length;
                for( let dI = 0; dI < nDecl; dI++ )
                {
                    const decl = stmt.declarations[dI] as SimpleVarDecl;
                    if(!(
                        decl.isConst()
                        && decl instanceof SimpleVarDecl
                    )) {
                        this.error(
                            DiagnosticCode.Only_constants_can_be_declared_outside_of_a_function,
                            stmt.range
                        );
                        // remove from array so we don't process it again
                        void stmts.splice( i, 1 );
                        i--;
                        continue top_level_stmts_iter;
                    }

                    compileDeclaration( decl );
                }

                // remove from array so we don't process it again
                void stmts.splice( i, 1 );
                i--;
                continue;
            }

            if( exported && stmt instanceof TypeImplementsStmt )
            this.error(
                DiagnosticCode.Interface_implementations_cannot_be_exported,
                exportRange ?? stmt.range,
            );

            if( stmt instanceof ContractDecl )
            {
                if(!(
                    // ignore contract declarations if not in the entry file
                    isEntryFile
                    // ignore contract decalarations if we are exporting a specific function
                    || this._isExporting
                )) {
                    // remove from array so we don't process it again
                    void stmts.splice( i, 1 );
                    i--;
                    continue;
                }

                const funcDeclContract = this._contractDeclToFuncDecl( stmt, topLevelScope, srcUid );
                if( !funcDeclContract ) {
                    // remove from array so we don't process it again
                    void stmts.splice( i, 1 );
                    i--;
                    continue;
                }

                this._collectTopLevelFuncDeclSig(
                    funcDeclContract,
                    srcUid,
                    topLevelScope,
                    // `export contract` exports the contract's TYPE symbols
                    // (handled by `_collectExportedContractTypes`), NOT the
                    // synthesized main function as a value
                    undefined, // srcExports
                    undefined, // exportRange
                    // set main
                    true // isEntryFile
                );

                // remove from array so we don't process it again
                void stmts.splice( i, 1 );
                i--;
                continue;
            }

            if( stmt instanceof FuncDecl ) compileDeclaration( stmt );
            else
            this._collectInterfaceImplSigs(
                stmt,
                srcUid,
                topLevelScope
            );

            // remove from array so we don't process it again
            void stmts.splice( i, 1 );
            i--;
        }
    }

    /**
     * Declares the functions and the constants of `stmts` in `topLevelScope`, without
     * compiling them (`AstScope.declarePendingValue`): each one gets the closure that
     * compiles it, exactly as its statement would.
     *
     * @returns for each declaration, how to compile it: `pending` for the first declaration
     * of a name (a use of the name compiles it too); `compile` alone for a redeclaration,
     * which only its own statement compiles (and refuses).
     */
    private _declareTopLevelValues(
        stmts: TopLevelStmt[],
        srcUid: string,
        topLevelScope: AstScope,
        srcExports: AstScope,
        isEntryFile: boolean
    ): Map<FuncDecl | SimpleVarDecl, { pending: PendingValueDecl | undefined, compile: () => void }>
    {
        const declarations = new Map<FuncDecl | SimpleVarDecl, { pending: PendingValueDecl | undefined, compile: () => void }>();
        let exportRange: SourceRange | undefined = undefined;
        const declare = ( node: FuncDecl | SimpleVarDecl, astName: string, compile: () => void ): void => {
            const pending = topLevelScope.declarePendingValue( astName, compile );
            // an exported member is read through the exports' scope too (`Ns.member`, of a
            // namespace): a read there finds the same declaration to compile
            if( pending && exportRange ) srcExports.sharePendingValue( astName, pending );
            declarations.set( node, { pending, compile } );
        };

        for( let stmt of stmts )
        {
            exportRange = undefined;
            if( stmt instanceof ExportStmt )
            {
                exportRange = stmt.range;
                stmt = stmt.stmt;
            }

            const stmtExportRange = exportRange;
            if( stmt instanceof FuncDecl )
            {
                const funcDecl = stmt;
                declare( funcDecl, funcDecl.expr.name.text, () => this._collectTopLevelFuncDeclSig(
                    funcDecl,
                    srcUid,
                    topLevelScope,
                    srcExports,
                    stmtExportRange,
                    // don't set main
                    false, // isEntryFile
                    // the function `export` asks for is one the ENTRY module declares
                    isEntryFile // isEntryTopLevel
                ));
                continue;
            }

            if( !( stmt instanceof VarStmt ) ) continue;

            const varStmt = stmt;
            for( let dI = 0; dI < varStmt.declarations.length; dI++ )
            {
                const decl = varStmt.declarations[dI];
                // only constants can be declared here: the statement's own turn reports the
                // first declaration that is not one, and drops the rest of the statement
                if(!( decl instanceof SimpleVarDecl && decl.isConst() )) break;
                const stmtRange = dI === 0 ? _firstDeclStmtRange( varStmt, decl ) : undefined;
                declare( decl, decl.name.text, () => this._collectTopLevelConst(
                    decl,
                    srcUid,
                    topLevelScope,
                    srcExports,
                    stmtExportRange,
                    isEntryFile,
                    stmtRange
                ));
            }
        }

        return declarations;
    }

    private _collectInterfaceImplSigs(
        stmt: TypeImplementsStmt,
        srcUid: string,
        topLevelScope: AstScope
    ): void
    {
        stmt.typeIdentifier;
        stmt.interfaceType;
        stmt.methodImplementations;
        // stmt.range;

        if(
            stmt.typeIdentifier instanceof AstNamedTypeExpr
            && stmt.typeIdentifier.tyArgs.length > 0
        ) return this.error(
            DiagnosticCode.Not_implemented_0,
            stmt.typeIdentifier.range,
            "generic types interface implementations"
        );

        const typeAstName = stmt.typeIdentifier.toAstName();
        const possibleTirTypes = topLevelScope.resolveLocalType( typeAstName );
        if( !possibleTirTypes )
        return this.error(
            DiagnosticCode.Method_implementations_are_only_allowed_for_types_declared_locally,
            stmt.typeIdentifier.range
        );

        // method BODIES on a generic struct would need per-instantiation
        // monomorphization (`self: Box<T>`); not supported yet.
        if( possibleTirTypes.isGeneric )
        return this.error(
            DiagnosticCode.Not_implemented_0,
            stmt.typeIdentifier.range,
            "methods on generic types are not supported yet"
        );

        const uniqueTypeAstName = PEBBLE_INTERNAL_IDENTIFIER_PREFIX + typeAstName + "_" + srcUid;
        const typeMethodsMap = possibleTirTypes.methodsNames;
        if( stmt.typeIdentifier instanceof AstNamedTypeExpr ) referenceSymbol( this.program, stmt.typeIdentifier.name.range, possibleTirTypes.symbol );

        for( const method of stmt.methodImplementations )
        {
            if(!( method instanceof InterfaceMethodImpl )) continue;

            if( method.typeParameters.length > 0 )
            {
                this.error(
                    DiagnosticCode.Not_implemented_0,
                    method.methodName.range,
                    "generic methods"
                );
                continue;
            }

            const astMethodName = method.methodName.text;
            const tirMethodName = uniqueTypeAstName + "." + astMethodName;
            const methodSymbol = declareSymbol( this.program, topLevelScope, {
                name: astMethodName,
                kind: "method",
                nameRange: method.methodName.range,
                range: method.range,
                container: possibleTirTypes.symbol,
            });
            if( methodSymbol ) this.program.symbols?.registerTirName( tirMethodName, methodSymbol );

            if( typeMethodsMap.has( astMethodName ) )
            {
                this.error(
                    DiagnosticCode.Method_0_is_already_implemented,
                    method.methodName.range,
                    astMethodName
                );
                continue;
            }
            typeMethodsMap.set( astMethodName, tirMethodName );

            // The receiver is EXPLICIT in impl-method syntax
            // (`show( self ): bytes { … }`), mirroring the interface
            // declaration (`show(self): bytes`). An unannotated first
            // parameter named `self`/`this` IS the receiver: type it with
            // the implementing type in place. Only when the user omitted it
            // entirely is a typed `this` receiver prepended.
            const userParams = method.signature.params.slice();
            const firstParam = userParams[0];
            const firstIsReceiver =
                firstParam instanceof SimpleVarDecl
                && ( firstParam.name.text === "self" || firstParam.name.text === "this" )
                && !firstParam.type;
            if( firstIsReceiver )
            {
                userParams[0] = new SimpleVarDecl(
                    (firstParam as SimpleVarDecl).name,
                    stmt.typeIdentifier,
                    undefined, // initExpr
                    CommonFlags.None,
                    (firstParam as SimpleVarDecl).range
                );
            }
            const completeSig = new AstFuncType(
                firstIsReceiver ? userParams : [
                    new SimpleVarDecl(
                        new Identifier("this", stmt.typeIdentifier.range),
                        stmt.typeIdentifier,
                        undefined, // initExpr
                        CommonFlags.None,
                        stmt.typeIdentifier.range
                    ),
                    ...method.signature.params
                ],
                method.signature.returnType,
                method.signature.range,
            );
            const astFuncExpr = new FuncExpr(
                method.methodName,
                CommonFlags.None,
                [], // method.typeParameters,
                completeSig,
                method.body,
                ArrowKind.None,
                method.range
            );

            const funcExpr = _compileFuncExpr(
                AstCompilationCtx.fromScope( this.program, topLevelScope ),
                astFuncExpr,
                undefined,
                true, // isMethod
            );
            if( !funcExpr ) return undefined;

            this.program.functions.set(
                tirMethodName,
                funcExpr
            );
        }

    }

    private _collectTopLevelConst(
        decl: SimpleVarDecl,
        srcUid: string,
        topLevelScope: AstScope,
        srcExports: AstScope | undefined = undefined,
        exportRange: SourceRange | undefined = undefined,
        isEntryFile: boolean = false,
        /** see `_firstDeclStmtRange` */
        stmtRange: SourceRange | undefined = undefined
    ): void
    {
        const astName = decl.name.text;
        const tirConstName = PEBBLE_INTERNAL_IDENTIFIER_PREFIX + astName + "_" + srcUid;
        const declContext = AstCompilationCtx.fromScope( this.program, topLevelScope );

        const tirVarDecl = _compileSimpleVarDecl(
            declContext,
            decl,
            undefined, // type hint (extracted from init expr if explicit, or inferred from expression)
            stmtRange
        );
        if( !tirVarDecl )
        {
            if( exportRange && srcExports ) this._exportFailedDeclaration( astName, topLevelScope, srcExports );
            return undefined;
        }
        if( !tirVarDecl.initExpr ) return this.error(
            DiagnosticCode._const_declarations_must_be_initialized,
            tirVarDecl.range,
        );

        // `program.constants` is a single global map; key by the file-unique
        // tir name (like functions do) so same-named consts in different
        // modules never collide. The module scope keeps the source name as
        // key but resolves to the unique name.
        const uniqueVarDecl = new TirSimpleVarDecl(
            tirConstName,
            tirVarDecl.type,
            tirVarDecl.initExpr,
            tirVarDecl.isConst,
            tirVarDecl.range,
            tirVarDecl.typeAnnotationRange,
            tirVarDecl.sourceName ?? astName
        );

        const scopeInfos = topLevelScope.variables.get( astName );
        if( scopeInfos ) scopeInfos.name = tirConstName;

        // same-module redefinition is already rejected by `_compileSimpleVarDecl`
        // (duplicate identifier in scope); this can only collide on a
        // same-file recompilation, where the last definition wins.
        this.program.constants.set(
            tirConstName,
            uniqueVarDecl
        );

        if( exportRange && srcExports )
        {
            if(
                srcExports.functions.has( astName )
                || srcExports.variables.has( astName )
            )
            return this.error(
                DiagnosticCode._0_is_already_exported,
                exportRange,
                astName
            );
            // key by the source name (what importers reference); the infos
            // carry the unique tir name so accesses resolve to the right
            // entry of `program.constants`.
            if( scopeInfos?.symbol ) scopeInfos.symbol.exported = true;
            srcExports.variables.set( astName, {
                name: tirConstName,
                type: uniqueVarDecl.type,
                isConstant: true,
                symbol: scopeInfos?.symbol
            });
        }
    }

    /**
     * an exported declaration that failed is exported as `topLevelScope` declares it, with its
     * type or as failed: its error is reported, and an importer does not report it missing
     */
    private _exportFailedDeclaration( astName: string, topLevelScope: AstScope, srcExports: AstScope ): void
    {
        const infos = topLevelScope.variables.get( astName );
        if( infos?.symbol ) infos.symbol.exported = true;
        if( infos ) srcExports.defineValue( infos, astName );
        else srcExports.defineFailedValue( astName, topLevelScope.failedValues.get( astName ) );
    }

    private _collectTopLevelFuncDeclSig(
        stmt: FuncDecl,
        srcUid: string,
        topLevelScope: AstScope,
        srcExports: AstScope | undefined = undefined,
        exportRange: SourceRange | undefined = undefined,
        isEntryFile: boolean = false,
        /**
         * `true` for the declarations at the top level of the entry module: the only ones
         * `export( funcName )` can name directly (a function the entry module IMPORTS is
         * found through its scope, see `_resolveExportedFunction`)
         */
        isEntryTopLevel: boolean = false
    ): void
    {
        const astFuncExpr = stmt.expr;
        const astFuncName = astFuncExpr.name.text;
        const tirFuncName = PEBBLE_INTERNAL_IDENTIFIER_PREFIX + astFuncName + "_" + srcUid;

        // the function to export is the one the ENTRY module calls `funcName`: a function of
        // the same name in a module it imports (compiled first) is not it
        if(
            isEntryTopLevel
            && this._exportFuncName !== undefined
            && astFuncName === this._exportFuncName
        ) {
            this.program.contractTirFuncName = tirFuncName;
            this._exportFuncName = undefined; // found
        }

        // Generic function declaration path: do NOT compile the body. Instead,
        // compile the signature in a scope where each type parameter resolves
        // to a fresh `TirTypeParam`, then register a `GenericTemplate` on the
        // program. Call sites instantiate it via `monomorphizeGeneric`.
        if( astFuncExpr.typeParams.length > 0 )
        {
            this._registerGenericTemplate(
                astFuncExpr,
                astFuncName,
                tirFuncName,
                topLevelScope,
                srcExports,
                exportRange
            );
            return;
        }

        const declContext = AstCompilationCtx.fromScope( this.program, topLevelScope );

        // declared before its body compiles, so that the body's own calls find this one, visible
        // in the whole file
        const symbol = declareSymbol( this.program, topLevelScope, {
            name: astFuncName,
            kind: "function",
            nameRange: astFuncExpr.name.range,
            range: stmt.range,
            exported: exportRange !== undefined,
        });

        // the signature first: a function whose body has an error is still declared, with its
        // type, so a call to it does not report it undefined (without a return type, the
        // signature needs the body: it is declared as failed)
        const sig = astFuncExpr.signature.returnType ? getDataFuncSignature( declContext, astFuncExpr.signature ) : undefined;
        if( symbol && sig instanceof TirFuncT ) symbol.type = sig;
        if( astFuncExpr.signature.returnType && !( sig instanceof TirFuncT ) )
        {
            topLevelScope.defineFailedValue( astFuncName, symbol );
            if( exportRange && srcExports ) this._exportFailedDeclaration( astFuncName, topLevelScope, srcExports );
            return undefined;
        }
        const funcExpr = _compileFuncExpr(
            declContext,
            astFuncExpr,
            sig,
            false // isMethod
        );
        if( !funcExpr )
        {
            if( sig instanceof TirFuncT ) topLevelScope.defineValue({ isConstant: true, name: tirFuncName, type: sig, symbol }, astFuncName );
            else topLevelScope.defineFailedValue( astFuncName, symbol );
            if( exportRange && srcExports ) this._exportFailedDeclaration( astFuncName, topLevelScope, srcExports );
            return undefined;
        }

        if( topLevelScope.functions.has( astFuncName ) )
        return this.error(
            DiagnosticCode._0_is_already_defined,
            astFuncExpr.name.range,
            astFuncName
        );

        // `program.functions` is ONE map for the whole program: a function is registered
        // under its module-unique name ONLY, and the module's scope maps the name the source
        // uses to it (as constants do). Registering the bare source name too made two
        // modules that each declare a `helper` share one entry: the calls of one module
        // ran the other module's function.
        this.program.functions.set(
            tirFuncName,
            funcExpr
        );

        topLevelScope.functions.set(
            astFuncName,
            tirFuncName
        );
        if( symbol ) symbol.type = funcExpr.type;
        topLevelScope.defineValue({
            isConstant: true,
            name: tirFuncName,
            type: funcExpr.type,
            symbol,
        }, astFuncName );

        if( exportRange && srcExports )
        {
            if(
                srcExports.functions.has( astFuncName )
                || srcExports.variables.has( astFuncName )
            )
            return this.error(
                DiagnosticCode._0_is_already_exported,
                exportRange,
                astFuncName
            );
            else
            {
                srcExports.functions.set(
                    astFuncName,
                    tirFuncName
                );
                this.program.exportedFunctions.add( tirFuncName );
            }
        }

        if(
            isEntryFile
            && this.program.contractTirFuncName === ""
        ) this.program.contractTirFuncName = tirFuncName;
    }

    /**
     * Register a generic function template. Compile only the signature in a
     * scope where each type parameter is bound to a `TirTypeParam`; the body
     * is deferred until `monomorphizeGeneric` is invoked at a call site.
     */
    private _registerGenericTemplate(
        astFuncExpr: FuncExpr,
        astFuncName: string,
        tirFuncName: string,
        topLevelScope: AstScope,
        srcExports: AstScope | undefined,
        exportRange: SourceRange | undefined
    ): void
    {
        if( topLevelScope.functions.has( astFuncName ) )
        return this.error(
            DiagnosticCode._0_is_already_defined,
            astFuncExpr.name.range,
            astFuncName
        );

        // Detect duplicate type-param names on the template
        const seenParamNames = new Set<string>();
        const tirTypeParams: TirTypeParam[] = [];
        for( const decl of astFuncExpr.typeParams )
        {
            if( seenParamNames.has( decl.name.text ) )
            {
                return this.error(
                    DiagnosticCode._0_is_already_defined,
                    decl.name.range,
                    decl.name.text
                );
            }
            seenParamNames.add( decl.name.text );
            tirTypeParams.push( new TirTypeParam( decl.name.text ) );
        }

        // Build a child scope where each type-param name resolves to its
        // TirTypeParam (via `_compileDataEncodedConcreteType`'s new lookup).
        const templateScope = topLevelScope.newChildScope({
            ...topLevelScope.infos,
            isFunctionDeclScope: false,
            isMethodScope: false
        });
        for( let i = 0; i < astFuncExpr.typeParams.length; i++ )
        {
            templateScope.defineTypeParam( astFuncExpr.typeParams[i].name.text, tirTypeParams[i] );
        }

        // Resolve constraints on each type param (the `implements I` clause).
        // For each constrained param, record the constraint on the template
        // so monomorphizeGeneric can inject the matching dictionary at call
        // sites, and on the template scope so `getPropAccessReturnType` can
        // resolve method calls on `T`-typed values inside the body.
        const constraints: ( TypeParamConstraint | undefined )[] =
            new Array( astFuncExpr.typeParams.length ).fill( undefined );
        for( let i = 0; i < astFuncExpr.typeParams.length; i++ )
        {
            const decl = astFuncExpr.typeParams[i];
            if( !decl.constraint ) continue;
            const con = this._resolveTypeParamConstraint( templateScope, decl );
            if( !con ) return undefined;
            constraints[i] = con;
            templateScope.defineTypeParamConstraint( decl.name.text, con );
        }

        // Compile only the signature: yields a TirFuncT that may contain
        // TirTypeParams in arg/return positions.
        const templateCtx = AstCompilationCtx.fromScope( this.program, templateScope );
        const placeholderFuncType = getDataFuncSignature( templateCtx, astFuncExpr.signature );
        if( !placeholderFuncType ) return undefined;

        // Register the template on the program, under its module-unique name: the bare
        // source name made two modules that each declare a generic `pick<T>` share one
        // template (the calls of one module instantiated the other module's function)
        this.program.genericTemplates.set( tirFuncName, {
            kind: "user",
            astFuncName,
            astFuncExpr,
            typeParams: tirTypeParams,
            definingScope: topLevelScope,
            canonicalTirName: tirFuncName,
            placeholderFuncType,
            constraints,
        });

        // Register the generic placeholder value in the top-level scope so
        // identifier lookup at call sites finds it. The `genericTemplateName`
        // field signals to `_compileCallExpr` that this is a template.
        topLevelScope.functions.set( astFuncName, tirFuncName );
        const symbol = declareSymbol( this.program, topLevelScope, {
            name: astFuncName,
            kind: "function",
            nameRange: astFuncExpr.name.range,
            range: astFuncExpr.range,
            exported: exportRange !== undefined,
            type: placeholderFuncType,
        });
        topLevelScope.defineValue({
            name: tirFuncName,
            type: placeholderFuncType,
            isConstant: true,
            genericTemplateName: tirFuncName,
            symbol,
        }, astFuncName );

        if( exportRange && srcExports )
        {
            if(
                srcExports.functions.has( astFuncName )
                || srcExports.variables.has( astFuncName )
            )
            return this.error(
                DiagnosticCode._0_is_already_exported,
                exportRange,
                astFuncName
            );
            srcExports.functions.set( astFuncName, tirFuncName );
            this.program.exportedFunctions.add( tirFuncName );
            srcExports.defineValue({
                name: tirFuncName,
                type: placeholderFuncType,
                isConstant: true,
                genericTemplateName: tirFuncName,
                symbol,
            }, astFuncName );
        }
    }

    /**
     * Resolve a `<T implements I>` constraint clause to a `TypeParamConstraint`.
     *
     * - `decl.constraint` must be a bare `AstNamedTypeExpr` (no type args).
     * - The named interface must be registered in `scope.interfaces`
     *   (walking up the parent chain via `resolveInterface`).
     *
     * The returned object captures the AST method signatures verbatim so the
     * monomorphizer doesn't have to re-resolve the interface each time.
     */
    private _resolveTypeParamConstraint(
        scope: AstScope,
        decl: TypeParamDecl
    ): TypeParamConstraint | undefined
    {
        const constraint = decl.constraint;
        if( !constraint ) return undefined;

        if( !( constraint instanceof AstNamedTypeExpr ) )
        return this.error(
            DiagnosticCode.Type_expected,
            constraint.range
        );

        if( constraint.tyArgs.length > 0 )
        return this.error(
            DiagnosticCode.Not_implemented_0,
            constraint.range,
            "generic interface as a type-parameter constraint"
        );

        const interfaceName = constraint.name.text;
        const methods = scope.resolveInterface( interfaceName );
        if( !methods )
        return this.error(
            DiagnosticCode._0_is_not_defined,
            constraint.name.range,
            interfaceName
        );

        return { interfaceName, methods };
    }

    /**
     * walks `stmts` for `NamespaceDecl` (optionally wrapped in `ExportStmt`),
     * compiles each one into a `NamespaceSymbol`, and registers it on
     * `enclosingScope` (and `enclosingExports` when exported).
     *
     * removes processed `NamespaceDecl` statements from `stmts`.
     */
    private _collectNamespaceDeclarations(
        stmts: TopLevelStmt[],
        srcUid: string,
        enclosingScope: AstScope,
        enclosingExports: AstScope
    ): void
    {
        for( let i = 0; i < stmts.length; i++ )
        {
            let stmt = stmts[i];
            let exported = false;
            if( stmt instanceof ExportStmt )
            {
                exported = true;
                stmt = stmt.stmt as TopLevelStmt;
            }
            if(!( stmt instanceof NamespaceDecl )) continue;

            this._compileNamespaceDecl(
                stmt,
                srcUid,
                enclosingScope,
                enclosingExports,
                exported
            );

            void stmts.splice( i, 1 );
            i--;
        }
    }

    private _compileNamespaceDecl(
        decl: NamespaceDecl,
        srcUid: string,
        enclosingScope: AstScope,
        enclosingExports: AstScope,
        isExported: boolean
    ): void
    {
        const nsName = decl.name.text;
        if( enclosingScope.namespaces.has( nsName ) )
        return this.error(
            DiagnosticCode._0_is_already_defined,
            decl.name.range, nsName
        );

        const compilationScope = enclosingScope.newChildScope({ isFunctionDeclScope: false });
        const publicScope = enclosingScope.newChildScope({ isFunctionDeclScope: false });
        const nsSrcUid = `${srcUid}::${nsName}`;

        // build a synthetic top-level statement list from the namespace's members:
        // wrap public members in ExportStmt so the existing passes route them
        // to `publicScope` automatically; leave private members bare so they only
        // live in `compilationScope`.
        const fakeStmts: TopLevelStmt[] = decl.members.map( (m: NamespaceMember) =>
            m.isPrivate
                ? m.stmt
                : new ExportStmt( m.stmt, m.range )
        );

        // recurse into nested namespaces first so subsequent passes can
        // resolve `Inner.Member` references.
        this._collectNamespaceDeclarations(
            fakeStmts,
            nsSrcUid,
            compilationScope,
            publicScope
        );

        this._collectTypeDeclarations(
            fakeStmts,
            nsSrcUid,
            compilationScope,
            publicScope
        );

        this._collectInterfaceDeclarations(
            fakeStmts,
            compilationScope,
            publicScope
        );

        // The namespace's functions and constants are DECLARED now, and compiled with the
        // values of the scope the namespace is in (`_compileTopLevelValues`), or by the
        // first use of one, whichever comes first. Compiled right here they could not use
        // the functions and the constants of their own module: this runs with the types,
        // before any value of the module is declared.
        const declarations = this._declareTopLevelValues(
            fakeStmts,
            nsSrcUid,
            compilationScope,
            publicScope,
            false
        );
        let namespacesToCompile = this._namespacesToCompile.get( enclosingScope );
        if( !namespacesToCompile ) this._namespacesToCompile.set( enclosingScope, namespacesToCompile = [] );
        namespacesToCompile.push( () => this._compileTopLevelValues(
            fakeStmts,
            nsSrcUid,
            compilationScope,
            false,
            declarations
        ));

        enclosingScope.defineNamespace({ name: nsName, publicScope });
        if( isExported )
        enclosingExports.defineNamespace({ name: nsName, publicScope });
    }

    private _collectInterfaceDeclarations(
        stmts: TopLevelStmt[],
        topLevelScope: AstScope,
        srcExports: AstScope
    ): void
    {
        for( let i = 0; i < stmts.length; i++ )
        {
            let stmt = stmts[i];
            let exported = false;
            if( stmt instanceof ExportStmt )
            {
                exported = true;
                stmt = stmt.stmt;
            }
            if(!(
                stmt instanceof InterfaceDecl
            )) continue;

            const isGeneric = stmt.typeParams.length > 0;
            if( isGeneric ) {
                this.error(
                    DiagnosticCode.Not_implemented_0,
                    ( stmt.typeParams[0] ?? stmt.name ).range,
                    "generic interfaces are not supported yet"
                );
                continue;
            }

            const methods: Map<string, AstFuncType> = new Map();
            for( const astMethod of stmt.methods ) {
                if( astMethod.body ) this.warning(
                    DiagnosticCode.Default_method_implementatitons_are_not_supported_default_implementation_will_be_ignored,
                    astMethod.body.range
                );
                methods.set( astMethod.name.text, astMethod.signature )
            }

            topLevelScope.interfaces.set( stmt.name.text, methods );

            if( exported ) srcExports.interfaces.set( stmt.name.text, new Map( methods ) );

            // remove from array so we don't process it again
            void stmts.splice( i, 1 );
            i--;
        }
    }

    registerInternalTypeDecl(
        decl: StructDecl | TypeAliasDecl,
        // scope in which the decl's field types are resolved; defaults to the
        // contract source scope while a contract body is being derived (so
        // synthetic decls that reference user types — eg. a redeemer whose
        // fields are the method params — resolve), otherwise the prelude.
        scope: AstScope = this._internalDeclScope ?? this.preludeScope,
        srcUid: string = this._internalDeclSrcUid
    ): void
    {
        this._collectTypeDeclarations(
            [ decl ],
            srcUid,
            scope,
            scope
        );
    }

    /**
     * `decl`, a struct `registerInternalTypeDecl` registered, is `symbol` in the symbol index (the
     * struct a contract state is read as)
     */
    registerInternalStructSymbol( decl: StructDecl, symbol: PebbleSymbol | undefined ): void
    {
        if( symbol ) this.program.symbols?.registerStruct( decl.name.text, this._internalDeclSrcUid, symbol );
    }

    /**
     * registers the type-level symbols of every `export contract` in the
     * file: the state-datum union (under the contract's own name), the
     * merged direct redeemer union and per-state redeemer unions (under
     * internal names, reachable via `redeemerof`), plus an
     * `AstContractSymbol` in both the module scope and the exports.
     *
     * signature-only: method BODIES are neither read nor compiled here.
     * does NOT splice the declarations — `_collectAllTopLevelSignatures`
     * still owns entry-contract handling.
     */
    private _collectExportedContractTypes(
        stmts: TopLevelStmt[],
        srcUid: string,
        topLevelScope: AstScope,
        srcExports: AstScope
    ): void
    {
        for( const stmt of stmts )
        {
            if(!( stmt instanceof ExportStmt )) continue;
            const contractDecl = stmt.stmt;
            if(!( contractDecl instanceof ContractDecl )) continue;

            const derived = this.getOrDeriveContractTypes( contractDecl, topLevelScope, srcUid );
            if( !derived ) continue; // validation errors already reported

            const name = contractDecl.name.text;
            const sym: AstContractSymbol = {
                name,
                datumTirName: derived.datumTirName,
                directRedeemerTirName: derived.directRedeemerTirName,
                stateRedeemerTirNames: derived.stateRedeemerTirNames,
                stateNames: derived.stateNames,
            };

            if( srcExports.contracts.has( name ) )
            {
                this.error(
                    DiagnosticCode._0_is_already_exported,
                    stmt.range, name
                );
                continue;
            }

            topLevelScope.defineContract( sym );
            srcExports.defineContract( sym );

            // stateful contract: the datum union is a user-visible type
            // registered under the contract's own name — export it so
            // `import { C }` binds it and `od as C` / `od as C.State`
            // work through the existing qualified-name machinery.
            if( derived.datumTypeDef )
            {
                const possible = topLevelScope.resolveType( name );
                if( possible && !srcExports.types.has( name ) )
                    srcExports.types.set( name, possible );
            }
        }
    }

    /**
     * per-`ContractDecl` cache of the derived + registered type-level
     * symbols (datum union, merged direct redeemer union, per-state
     * redeemer unions). `null` marks a failed derivation so validation
     * errors are not reported twice.
     *
     * the cache is REQUIRED for correctness when a contract is both
     * exported and the entry: re-deriving would mint new unique names and
     * collide on the datum union's `defineType(contractName)`.
     */
    private readonly _derivedContractTypes = new WeakMap<ContractDecl, DerivedContractTypes | null>();

    getOrDeriveContractTypes(
        contractDecl: ContractDecl,
        scope: AstScope = this._internalDeclScope ?? this.preludeScope,
        srcUid: string = this._internalDeclSrcUid
    ): DerivedContractTypes | undefined
    {
        const cached = this._derivedContractTypes.get( contractDecl );
        if( cached !== undefined ) return cached ?? undefined;

        this._declareContractSymbols( contractDecl, scope, srcUid );
        const derived = deriveContractTypes( this, contractDecl );
        if( !derived )
        {
            this._derivedContractTypes.set( contractDecl, null );
            return undefined;
        }

        const registerAndGetTirName = ( decl: StructDecl ): string | undefined => {
            this.registerInternalTypeDecl( decl, scope, srcUid );
            const possible = scope.resolveType( decl.name.text );
            return possible?.dataTirName ?? possible?.sopTirName;
        };

        if( derived.datumTypeDef )
            derived.datumTirName = registerAndGetTirName( derived.datumTypeDef );
        if( derived.directRedeemerTypeDef )
            derived.directRedeemerTirName = registerAndGetTirName( derived.directRedeemerTypeDef );
        for( const [ stateName, def ] of derived.stateRedeemerTypeDefs )
        {
            const tirName = registerAndGetTirName( def );
            if( tirName ) derived.stateRedeemerTirNames.set( stateName, tirName );
        }

        this._derivedContractTypes.set( contractDecl, derived );
        return derived;
    }

    /**
     * A contract in the symbol index: its params, its states (structs, with their fields), its
     * methods and their parameters. Its datum (`getOrDeriveContractTypes`) is a struct whose
     * constructors are the states, named by the contract: the contract stands for it, so a
     * destructured state field (`state: { deadline }`) names the state's field.
     */
    private _declareContractSymbols(
        decl: ContractDecl,
        scope: AstScope,
        srcUid: string
    ): { contract: PebbleSymbol, params: Map<string, PebbleSymbol> } | undefined
    {
        const symbols = this.program.symbols;
        if( !symbols ) return undefined;
        const contract = declareSymbol( this.program, scope, {
            name: decl.name.text,
            kind: "contract",
            nameRange: decl.name.range,
            range: decl.range,
        });
        if( !contract ) return undefined;
        symbols.registerStruct( decl.name.text, srcUid, contract );

        const params = new Map<string, PebbleSymbol>();
        for( const param of decl.params )
        {
            const symbol = declareSymbol( this.program, scope, {
                name: param.name.text,
                kind: "contractParam",
                nameRange: param.name.range,
                range: param.range,
                container: contract,
            });
            if( symbol ) params.set( param.name.text, symbol );
        }
        const declareMethods = ( methods: FuncDecl[], container: PebbleSymbol ) => {
            for( const method of methods )
            {
                const symbol = declareSymbol( this.program, scope, {
                    name: method.expr.name.text,
                    kind: "contractMethod",
                    nameRange: method.expr.name.range,
                    range: method.range,
                    container,
                });
                // the redeemer fields the compiler makes of them declare them again, as constants
                if( symbol ) for( const p of method.expr.signature.params ) if( p instanceof SimpleVarDecl )
                    declareSymbol( this.program, scope, {
                        name: p.name.text,
                        kind: "parameter",
                        nameRange: p.name.range,
                        range: p.range,
                        visibleIn: { start: p.range.end, end: method.range.end },
                        container: symbol,
                    });
            }
        };
        declareMethods( [
            ...decl.spendMethods, ...decl.mintMethods, ...decl.certifyMethods, ...decl.withdrawMethods,
            ...decl.proposeMethods, ...decl.voteMethods, ...decl.guardMethods,
        ], contract );
        for( const state of decl.stateDecls )
        {
            const stateSymbol = declareSymbol( this.program, scope, {
                name: state.name.text,
                kind: "struct",
                nameRange: state.name.range,
                range: state.range,
                container: contract,
            });
            if( !stateSymbol ) continue;
            for( const field of state.fields ) declareSymbol( this.program, scope, {
                name: field.name.text,
                kind: "field",
                nameRange: field.name.range,
                range: field.range,
                container: stateSymbol,
            });
            declareMethods( state.spendMethods, stateSymbol );
        }
        return { contract, params };
    }

    /**
     * A struct, its constructors and their fields in the symbol index. A constructor named by the
     * struct's own name (`struct Point { x: int }`) is the struct: its uses name the struct, and
     * its fields are the struct's.
     */
    private _declareStructSymbols( stmt: StructDecl, srcUid: string, topLevelScope: AstScope, exported: boolean ): PebbleSymbol | undefined
    {
        const symbols = this.program.symbols;
        if( !symbols ) return undefined;
        const struct = declareSymbol( this.program, topLevelScope, {
            name: stmt.name.text,
            kind: "struct",
            nameRange: stmt.name.range,
            range: stmt.range,
            exported,
        });
        if( !struct ) return undefined;
        symbols.registerStruct( stmt.name.text, srcUid, struct );
        for( const constr of stmt.constrs )
        {
            const isTheStruct = constr.name.text === stmt.name.text && constr.name.range.start === stmt.name.range.start;
            const container = isTheStruct ? struct : declareSymbol( this.program, topLevelScope, {
                name: constr.name.text,
                kind: "constructor",
                nameRange: constr.name.range,
                range: constr.range,
                container: struct,
            }) ?? struct;
            for( const field of constr.fields ) declareSymbol( this.program, topLevelScope, {
                name: field.name.text,
                kind: "field",
                nameRange: field.name.range,
                range: field.range,
                container,
            });
        }
        return struct;
    }

    private _collectTypeDeclarations(
        stmts: TopLevelStmt[],
        srcUid: string,
        topLevelScope: AstScope,
        srcExports: AstScope,
        /**
         * first types round: `type X = redeemerof C;` aliases are left in
         * `stmts` untouched — they can only resolve AFTER
         * `_collectExportedContractTypes` registered the contract symbols,
         * so a second round collects them.
         */
        deferRedeemerOfAliases: boolean = false
    ): void
    {
        // PASS 1: forward-declare ALL struct types as unfilled placeholders,
        // registered on program + scope BY REFERENCE, so struct fields can
        // reference structs declared later in the file — including the
        // struct itself (recursive types) and mutually-recursive siblings.
        const pendingStructFills = this._declareStructPlaceholders(
            stmts, srcUid, topLevelScope, srcExports
        );

        // PASS 2: aliases/enums as before, struct constructors FILLED in
        // declaration order.
        for( let i = 0; i < stmts.length; i++ )
        {
            let stmt = stmts[i];
            let exported = false;
            if( stmt instanceof ExportStmt )
            {
                exported = true;
                stmt = stmt.stmt;
            }
            if(!(
                stmt instanceof StructDecl
                || stmt instanceof TypeAliasDecl
                || stmt instanceof EnumDecl
            )) continue;

            if(
                deferRedeemerOfAliases
                && stmt instanceof TypeAliasDecl
                && stmt.aliasedType instanceof AstRedeemerOfTypeExpr
            ) {
                // only defer when the target contract is not resolvable YET
                // (a SAME-FILE contract, registered by the exported-contract
                // pass that runs after this round). imported contracts are
                // already bound, so those aliases compile right away — and
                // stay usable by structs collected in this same round.
                const head = stmt.aliasedType.target.path[0] ?? stmt.aliasedType.target.name;
                const resolvableNow =
                    topLevelScope.resolveContract( head.text ) !== undefined
                    || topLevelScope.resolveNamespace( head.text ) !== undefined;
                if( !resolvableNow ) continue;
            }

            if( stmt instanceof StructDecl )
            {
                // registration/scope/export already happened in pass 1
                this._fillStructDecl(
                    stmt,
                    srcUid,
                    topLevelScope,
                    srcExports,
                    pendingStructFills.get( stmt )
                );
                void stmts.splice( i, 1 );
                i--;
                continue;
            }

            const isGeneric = stmt instanceof EnumDecl ? false : stmt.typeParams.length > 0;

            if( isGeneric && stmt instanceof TypeAliasDecl )
            {
                // generic type alias (`type Al<T> = List<T>`): registered on
                // the generic registry like a generic struct; instantiation
                // goes through `getAppliedGeneric` + `substituteTypeParams`.
                this._declareGenericTypeAlias( stmt, srcUid, topLevelScope, srcExports, exported );
                void stmts.splice( i, 1 );
                i--;
                continue;
            }

            const tirTypes = stmt instanceof EnumDecl
                ? this._compileEnumDecl( stmt, srcUid, topLevelScope )
                : this._compileTypeAliasDecl( stmt, srcUid, topLevelScope );

            if(
                !tirTypes // undefined
                || !(tirTypes.sop || tirTypes.data) // or both undefined
            ) continue; // ignore type decl

            // define on program
            if( tirTypes.sop  ) this.program.registerType( tirTypes.sop  );
            if( tirTypes.data ) this.program.registerType( tirTypes.data );

            const sopTirName = tirTypes.sop?.toTirTypeKey() ?? tirTypes.data!.toTirTypeKey();
            const dataTirName = tirTypes.data?.toTirTypeKey();

            const possibleTirTypes: PossibleTirTypes = Object.freeze({
                sopTirName,
                dataTirName,
                allTirNames: new Set([
                    sopTirName,
                    dataTirName,
                ].filter( str => typeof str === "string" )) as Set<string>,
                methodsNames: tirTypes.methodsNames,
                isGeneric,
                symbol: declareSymbol( this.program, topLevelScope, {
                    name: stmt.name.text,
                    kind: stmt instanceof EnumDecl ? "enum" : "type",
                    nameRange: stmt.name.range,
                    range: stmt.range,
                    exported,
                }),
            } as PossibleTirTypes);

            // define on scope
            void topLevelScope.defineType(
                stmt.name.text,
                possibleTirTypes
            );

            if( exported )
            {
                if( srcExports.types.has( stmt.name.text ) ) this.error(
                    DiagnosticCode._0_is_already_exported,
                    stmt.name.range,
                    stmt.name.text
                );
                else if( isGeneric ) {
                    // generic type ALIASES are still unsupported
                    this.error(
                        DiagnosticCode.Not_implemented_0,
                        stmt.name.range,
                        "typeParams"
                    );
                    continue;
                }
                else {
                    void srcExports.types.set(
                        stmt.name.text,
                        possibleTirTypes
                    );
                }
            }

            // remove from array so we don't process it again
            void stmts.splice( i, 1 );
            i--;
        }
    }

    /**
     * Pass 1 of struct collection: for every `StructDecl` in `stmts`, create
     * UNFILLED placeholder types (empty constructors), register them on the
     * program (or the generic registry for `struct Box<T>`) and define the
     * scope/export entries. The returned map holds everything
     * `_fillStructDecl` needs to compile the constructors in pass 2.
     */
    private _declareStructPlaceholders(
        stmts: TopLevelStmt[],
        srcUid: string,
        topLevelScope: AstScope,
        srcExports: AstScope
    ): Map<StructDecl, PendingStructFill>
    {
        const pending = new Map<StructDecl, PendingStructFill>();

        for( const topStmt of stmts )
        {
            let stmt: TopLevelStmt = topStmt;
            let exported = false;
            if( stmt instanceof ExportStmt )
            {
                exported = true;
                stmt = stmt.stmt;
            }
            if( !( stmt instanceof StructDecl ) ) continue;

            const isGeneric = stmt.typeParams.length > 0;

            // detect duplicate type-param names on the declaration
            const seenParamNames = new Set<string>();
            const tirTypeParams: TirTypeParam[] = [];
            let paramsOk = true;
            for( const paramName of stmt.typeParams )
            {
                if( seenParamNames.has( paramName.text ) )
                {
                    this.error(
                        DiagnosticCode._0_is_already_defined,
                        paramName.range,
                        paramName.text
                    );
                    paramsOk = false;
                    break;
                }
                seenParamNames.add( paramName.text );
                tirTypeParams.push( new TirTypeParam( paramName.text ) );
            }
            if( !paramsOk ) continue; // declaration ignored (diagnostic emitted)

            const methodsNames: Map<AstFuncName, TirFuncName> = new Map();

            // a generic TEMPLATE records itself as "applied to its own
            // params": applying the template then IS `substituteTypeParams`
            // (which renames `Box` -> `Box<int>` and rewrites the fields,
            // preserving recursive self-references via its `seen` map).
            const appliedInfo = isGeneric
                ? { baseName: stmt.name.text, args: tirTypeParams }
                : undefined;

            const sop = stmt.hasFlag( StructDeclAstFlags.onlyDataEncoding )
                ? undefined
                : TirSoPStructType.unfilled( stmt.name.text, srcUid, methodsNames, appliedInfo );
            const data = stmt.hasFlag( StructDeclAstFlags.onlySopEncoding )
                ? undefined
                : TirDataStructType.unfilled( stmt.name.text, srcUid, methodsNames, appliedInfo );
            if( !sop && !data ) continue;

            // define on program.
            // Generic templates are NOT registered in `program.types` — they
            // live in `program.genericTypes`, and only their applied
            // instances become concrete registered types. Mirrors the native
            // generics in `stdScope`.
            if( !isGeneric )
            {
                if( sop  ) this.program.registerType( sop  );
                if( data ) this.program.registerType( data );
            }
            else
            {
                const mkSubst = ( args: TirType[] ): Map<symbol, TirType> =>
                    new Map( tirTypeParams.map( ( p, i ) => [ p.symbol, args[i] ] ) );
                if( sop ) this.program.defineGenericType(
                    sop.toTirTypeKey(),
                    tirTypeParams.length,
                    ( args: TirType[] ): TirType => substituteTypeParams( sop, mkSubst( args ) ),
                    sop
                );
                if( data ) this.program.defineGenericType(
                    data.toTirTypeKey(),
                    tirTypeParams.length,
                    ( args: TirType[] ): TirType => substituteTypeParams( data, mkSubst( args ) ),
                    data
                );
            }

            const sopTirName = sop?.toTirTypeKey() ?? data!.toTirTypeKey();
            const dataTirName = data?.toTirTypeKey();

            const possibleTirTypes: PossibleTirTypes = Object.freeze({
                sopTirName,
                dataTirName,
                allTirNames: new Set([
                    sopTirName,
                    dataTirName,
                ].filter( str => typeof str === "string" )) as Set<string>,
                methodsNames,
                isGeneric,
                isGenericStruct: isGeneric,
                symbol: this._declareStructSymbols( stmt, srcUid, topLevelScope, exported ),
            } as PossibleTirTypes);

            // define on scope
            void topLevelScope.defineType(
                stmt.name.text,
                possibleTirTypes
            );

            if( exported )
            {
                if( srcExports.types.has( stmt.name.text ) ) this.error(
                    DiagnosticCode._0_is_already_exported,
                    stmt.name.range,
                    stmt.name.text
                );
                else void srcExports.types.set(
                    stmt.name.text,
                    possibleTirTypes
                );
            }

            pending.set( stmt, {
                sop,
                data,
                methodsNames,
                tirTypeParams,
                exported,
            });
        }

        return pending;
    }

    /**
     * Pass 2 of struct collection: compile the constructors of a struct
     * whose placeholder types were declared by `_declareStructPlaceholders`
     * and fill them in place — every reference handed out in the meantime
     * (recursive fields, siblings, aliases) points at the same objects.
     */
    private _fillStructDecl(
        stmt: StructDecl,
        srcUid: string,
        topLevelScope: AstScope,
        srcExports: AstScope,
        pending: PendingStructFill | undefined
    ): void
    {
        // declaration was skipped (duplicate type params / no encodings)
        if( !pending ) return;
        const compiler = this;
        const { sop, data, methodsNames, tirTypeParams } = pending;

        // Generic struct: bind each type param to a fresh `TirTypeParam` in a
        // child scope, so `v: T` in a field position resolves to the param
        // (the type compilers check `resolveTypeParam` before `resolveType`).
        // Mirrors `_registerGenericTemplate` for generic functions.
        let fieldScope = topLevelScope;
        if( tirTypeParams.length > 0 )
        {
            fieldScope = topLevelScope.newChildScope({ ...topLevelScope.infos });
            for( let i = 0; i < stmt.typeParams.length; i++ )
            {
                fieldScope.defineTypeParam( stmt.typeParams[i].text, tirTypeParams[i] );
            }
        }

        // Untagged Data encoding (`listData(...)`) instead of
        // `constrData(0, ...)`. Requires exactly one constructor and is
        // what the shortcut-form syntax (`struct Foo { x: int }`) means,
        // unless `encodingStrategy` is "legacy"; the explicit `untagged`
        // keyword forces it. The explicit single-constructor form
        // (`struct Foo { Foo { x: int } }`) is always tagged.
        const isUntagged =
            stmt.constrs.length === 1 && (
                stmt.hasFlag( StructDeclAstFlags.untagged )
                || (
                    stmt.hasFlag( StructDeclAstFlags.shortcutSingleConstructor )
                    && !isLegacyEncodingStrategy( this.cfg.encodingStrategy )
                )
            );
        if( stmt.hasFlag( StructDeclAstFlags.untagged ) && stmt.constrs.length !== 1 ) {
            this.error(
                DiagnosticCode.Not_implemented_0,
                stmt.name.range,
                "`untagged` struct must have exactly one constructor"
            );
        }

        // sop encoded type
        if( sop )
        {
            sop.fillConstructors(
                stmt.constrs.map( ctor =>
                    new TirStructConstr(
                        ctor.name.text,
                        ctor.fields.map( field => {
                            if( !field.type ) return compiler.error(
                                DiagnosticCode.Type_expected,
                                field.name.range.atEnd()
                            );

                            const fieldType  = _compileSopEncodedConcreteType(
                                AstCompilationCtx.fromScope( compiler.program, fieldScope ),
                                field.type
                            );
                            if( !fieldType ) return undefined

                            return new TirStructField(
                                field.name.text,
                                fieldType
                            );
                        })
                        .filter( f => f instanceof TirStructField ) as TirStructField[]
                    )
                ),
                isUntagged
            );
        }

        // data encoded type
        if( data )
        {
            let canEncodeToData = true;
            const dataCtors = stmt.constrs.map( ctor =>
                new TirStructConstr(
                    ctor.name.text,
                    ctor.fields.map( field => {
                        if( !field.type ) return compiler.error(
                            DiagnosticCode.Type_expected,
                            field.name.range.atEnd()
                        );
                        if( !canEncodeToData ) return undefined;

                        const fieldType  = _compileDataEncodedConcreteType(
                            AstCompilationCtx.fromScope( compiler.program, fieldScope ),
                            field.type
                        );
                        if( !fieldType ) {
                            canEncodeToData = false;
                            return undefined;
                        }

                        return new TirStructField(
                            field.name.text,
                            fieldType
                        );
                    })
                    .filter( f => f instanceof TirStructField ) as TirStructField[]
                )
            );

            if( canEncodeToData ) data.fillConstructors( dataCtors, isUntagged );
            else
            {
                // the data placeholder turned out NOT to be data-encodable:
                // retract everything pass 1 declared for it.
                this._retractDataStructDeclaration( stmt, srcUid, topLevelScope, srcExports, pending );
                if( stmt.hasFlag( StructDeclAstFlags.onlyDataEncoding ) )
                    this.error(
                        DiagnosticCode.Type_0_cannot_be_encoded_as_data,
                        stmt.name.range,
                        stmt.name.text
                    );
                else
                    this.warning(
                        DiagnosticCode.Type_0_cannot_be_encoded_as_data_but_it_has_a_runtime_encoding_Use_runtime_keyword_modifier_for_the_declaration,
                        stmt.range,
                        stmt.name.text
                    );
            }
        }

        // Register the struct's constructors for BARE literal construction
        // (`SW{ a: 1 }` / `P2{ a: 3, b: 9 }` with no type annotation) —
        // previously only a `using` statement populated the constructor
        // registry, so unannotated literals failed with the misleading
        // "'X' is not defined" anywhere in the file (GravityDex BUGs 4/10).
        // First registration of a name wins (like `using`); the annotated
        // and `Type.Constructor{…}` forms are unaffected.
        if( tirTypeParams.length === 0 )
        {
            const dataStillRegistered =
                data && this.program.types.get( data.toTirTypeKey() ) === data;
            const regType = dataStillRegistered ? data : sop;
            if( regType ) for( const ctor of regType.constructors )
            {
                topLevelScope.defineAviableConstructorIfValid(
                    ctor.name,
                    ctor.name,
                    regType
                );
            }
        }
    }

    /**
     * Undo the pass-1 declaration of a DATA struct placeholder whose fields
     * turned out not to be data-encodable: remove it from `program.types`
     * (or the generic registry) and rewrite the scope/export entries so the
     * type only advertises its runtime (SoP) encoding — matching what the
     * old single-pass compilation produced.
     */
    private _retractDataStructDeclaration(
        stmt: StructDecl,
        srcUid: string,
        topLevelScope: AstScope,
        srcExports: AstScope,
        pending: PendingStructFill
    ): void
    {
        const { sop, data } = pending;
        if( !data ) return;
        const dataKey = data.toTirTypeKey();

        if( pending.tirTypeParams.length > 0 ) this.program.deleteGenericType( dataKey );
        else this.program.types.delete( dataKey );

        if( !sop )
        {
            // no encoding left at all: drop the type entirely
            topLevelScope.types.delete( stmt.name.text );
            if( pending.exported ) srcExports.types.delete( stmt.name.text );
            return;
        }

        const sopTirName = sop.toTirTypeKey();
        const fixed: PossibleTirTypes = Object.freeze({
            sopTirName,
            dataTirName: undefined,
            allTirNames: new Set([ sopTirName ]),
            methodsNames: pending.methodsNames,
            isGeneric: pending.tirTypeParams.length > 0,
            isGenericStruct: pending.tirTypeParams.length > 0,
        } as PossibleTirTypes);
        topLevelScope.types.set( stmt.name.text, fixed );
        if( pending.exported && srcExports.types.has( stmt.name.text ) )
            srcExports.types.set( stmt.name.text, fixed );
    }

    /**
     * `type Al<T> = …` — compile the aliased type in a scope binding each
     * type param, then register a generic (per encoding, since alias TIR
     * keys don't distinguish encodings the registry keys do) whose
     * application substitutes the params and wraps the result in a
     * `TirAliasType` named `Al<int>`.
     */
    private _declareGenericTypeAlias(
        stmt: TypeAliasDecl,
        srcUid: string,
        topLevelScope: AstScope,
        srcExports: AstScope,
        exported: boolean
    ): void
    {
        // detect duplicate type-param names
        const seenParamNames = new Set<string>();
        const tirTypeParams: TirTypeParam[] = [];
        for( const paramName of stmt.typeParams )
        {
            if( seenParamNames.has( paramName.text ) ) return void this.error(
                DiagnosticCode._0_is_already_defined,
                paramName.range,
                paramName.text
            );
            seenParamNames.add( paramName.text );
            tirTypeParams.push( new TirTypeParam( paramName.text ) );
        }

        const aliasScope = topLevelScope.newChildScope({ ...topLevelScope.infos });
        for( let i = 0; i < stmt.typeParams.length; i++ )
        {
            aliasScope.defineTypeParam( stmt.typeParams[i].text, tirTypeParams[i] );
        }

        const sopAliasedT = _compileSopEncodedConcreteType(
            AstCompilationCtx.fromScope( this.program, aliasScope ),
            stmt.aliasedType
        );
        const dataAliasedT = _compileDataEncodedConcreteType(
            AstCompilationCtx.fromScope( this.program, aliasScope ),
            stmt.aliasedType
        );
        if( !sopAliasedT && !dataAliasedT ) return; // diagnostics already emitted

        const methodsNames: Map<AstFuncName, TirFuncName> = new Map();
        const baseName = stmt.name.text;
        const arity = tirTypeParams.length;
        const mkSubst = ( args: TirType[] ): Map<symbol, TirType> =>
            new Map( tirTypeParams.map( ( p, i ) => [ p.symbol, args[i] ] ) );
        const mkApplied = ( template: TirType ) => ( args: TirType[] ): TirType =>
            new TirAliasType(
                getAppliedStructTypeName( baseName, args ),
                srcUid,
                substituteTypeParams( template, mkSubst( args ) ),
                methodsNames
            );

        // per-encoding registry keys (a `TirAliasType` key is `name_uid`
        // with no encoding prefix, so the two templates would collide)
        const sopKey = "sop_alias_" + baseName + "_" + srcUid;
        const dataKey = "data_alias_" + baseName + "_" + srcUid;
        if( sopAliasedT ) this.program.defineGenericType( sopKey, arity, mkApplied( sopAliasedT ) );
        if( dataAliasedT ) this.program.defineGenericType( dataKey, arity, mkApplied( dataAliasedT ) );

        const sopTirName = sopAliasedT ? sopKey : dataKey;
        const dataTirName = dataAliasedT ? dataKey : undefined;
        const possibleTirTypes: PossibleTirTypes = Object.freeze({
            sopTirName,
            dataTirName,
            allTirNames: new Set(
                [ sopTirName, dataTirName ].filter( s => typeof s === "string" )
            ) as Set<string>,
            methodsNames,
            isGeneric: true,
        } as PossibleTirTypes);

        void topLevelScope.defineType( stmt.name.text, possibleTirTypes );

        if( exported )
        {
            if( srcExports.types.has( stmt.name.text ) ) this.error(
                DiagnosticCode._0_is_already_exported,
                stmt.name.range,
                stmt.name.text
            );
            else void srcExports.types.set( stmt.name.text, possibleTirTypes );
        }
    }

    private _compileTypeAliasDecl(
        stmt: TypeAliasDecl,
        srcUid: string,
        topLevelScope: AstScope
    ): AstTypeDefCompilationResult | undefined
    {
        const compiler = this;
        const sopAliasedT = _compileSopEncodedConcreteType(
            AstCompilationCtx.fromScope( compiler.program, topLevelScope ),
            stmt.aliasedType
        );
        const dataAliasedT = _compileDataEncodedConcreteType(
            AstCompilationCtx.fromScope( compiler.program, topLevelScope ),
            stmt.aliasedType
        );

        const methodsNames: Map<AstFuncName, TirFuncName> = new Map();

        const sop = sopAliasedT ? new TirAliasType(
            stmt.name.text,
            srcUid,
            sopAliasedT,
            methodsNames // interface implementations
        ) : undefined;
        const data = dataAliasedT ? new TirAliasType(
            stmt.name.text,
            srcUid,
            dataAliasedT,
            methodsNames // interface implementations
        ) : undefined;

        return sop || data ? { sop, data, methodsNames } : undefined;
    }

    private _compileEnumDecl(
        stmt: EnumDecl,
        srcUid: string,
        _topLevelScope: AstScope
    ): AstTypeDefCompilationResult | undefined
    {
        if( stmt.members.length === 0 )
        {
            this.error(
                DiagnosticCode.Enum_must_have_at_least_one_member,
                stmt.name.range
            );
            return undefined;
        }

        const seen = new Set<string>();
        const memberNames: string[] = [];
        for( const m of stmt.members )
        {
            if( m.value !== undefined )
            {
                this.error(
                    DiagnosticCode.Enum_members_cannot_have_explicit_values,
                    m.range
                );
            }
            if( seen.has( m.name.text ) )
            {
                this.error(
                    DiagnosticCode.Duplicate_enum_member_0,
                    m.name.range, m.name.text
                );
                continue;
            }
            seen.add( m.name.text );
            memberNames.push( m.name.text );
        }

        const methodsNames: Map<AstFuncName, TirFuncName> = new Map();
        const enumType = new TirEnumType(
            stmt.name.text,
            srcUid,
            memberNames,
            methodsNames
        );

        return { sop: enumType, data: enumType, methodsNames };
    }

    /**
     * `export * from "./lib.pebble"` — merge every symbol `lib` exports into
     * this file's export scope. Existing entries win (first export of a
     * name sticks); a LOCAL declaration colliding with a re-exported name
     * errors loudly at its own declaration site ("already exported").
     */
    private _reExportAllSymbols(
        from: AstScope,
        into: AstScope,
        _stmt: ExportStarStmt
    ): void
    {
        const mergeMap = <V>( src: Map<string, V>, dst: Map<string, V> ): void => {
            for( const [ name, entry ] of src )
                if( !dst.has( name ) ) dst.set( name, entry );
        };
        mergeMap( from.variables,  into.variables  );
        mergeMap( from.functions,  into.functions  );
        mergeMap( from.types,      into.types      );
        mergeMap( from.interfaces, into.interfaces );
        mergeMap( from.namespaces, into.namespaces );
        mergeMap( from.contracts,  into.contracts  );
        for( const [ name, symbol ] of from.failedValues ) into.defineFailedValue( name, symbol );
    }

    /**
     * `export { x, y as z } from "./lib.pebble"` — copy the named symbols
     * (under their aliases) from `lib`'s exports into this file's.
     */
    private _reExportNamedSymbols(
        from: AstScope,
        into: AstScope,
        stmt: ExportImportStmt
    ): void
    {
        for( const member of stmt.members )
        {
            const srcName = member.identifier.text;
            const dstName = member.asIdentifier?.text ?? srcName;
            let found = false;
            let collided = false;
            const move = <V>( srcMap: Map<string, V>, dstMap: Map<string, V> ): void => {
                if( !srcMap.has( srcName ) ) return;
                found = true;
                if( dstMap.has( dstName ) ) collided = true;
                else dstMap.set( dstName, srcMap.get( srcName )! );
            };
            move( from.variables,  into.variables  );
            move( from.functions,  into.functions  );
            move( from.types,      into.types      );
            move( from.interfaces, into.interfaces );
            move( from.namespaces, into.namespaces );
            move( from.contracts,  into.contracts  );
            if( from.failedValues.has( srcName ) )
            {
                found = true;
                into.defineFailedValue( dstName, from.failedValues.get( srcName ) );
            }

            if( !found ) this.error(
                DiagnosticCode.Module_0_has_no_exported_member_1,
                member.identifier.range,
                stmt.fromPath.string,
                srcName
            );
            else if( collided ) this.error(
                DiagnosticCode._0_is_already_exported,
                ( member.asIdentifier ?? member.identifier ).range,
                dstName
            );
        }
    }

    /**
     * `import { a }` or `import { a as b }` in the symbol index: a declaration of the local name,
     * whose target is the exported declaration. With an alias, the exported name in the import
     * names that declaration, like any use of it.
     */
    private _declareImportSymbol(
        importDecl: ImportDecl,
        localName: string,
        exportedName: string,
        exporterPath: string,
        stmtRange: SourceRange
    ): PebbleSymbol | undefined
    {
        const symbols = this.program.symbols;
        if( !symbols ) return undefined;
        const target = symbols.topLevel( exporterPath, exportedName );
        const local = importDecl.asIdentifier ?? importDecl.identifier;
        if( importDecl.asIdentifier ) referenceSymbol( this.program, importDecl.identifier.range, target );
        const symbol = declareSymbol( this.program, undefined, {
            name: localName,
            kind: "import",
            nameRange: local.range,
            range: stmtRange,
            type: target?.type,
        });
        if( symbol && target && symbol !== target ) symbol.target = target;
        return symbol;
    }

    private _consumeImportsAddSymsInScope(
        stmts: TopLevelStmt[],
        srcAbsPath: string,
        srcImportsScope: AstScope,
        /**
         * when set (partial/cycle types pass): imports whose exporter has
         * not published anything yet are moved here instead of erroring;
         * the values pass re-consumes them strictly.
         */
        deferTo: TopLevelStmt[] | undefined = undefined,
        /**
         * this file's export scope — re-export statements
         * (`export * from` / `export { x } from`) merge the referenced
         * file's exported symbols HERE (and, per TS semantics, do NOT bring
         * the names into the local scope).
         */
        srcExports: AstScope | undefined = undefined
    ): void
    {
        for( let i = 0; i < stmts.length; i++ )
        {
            const stmt = stmts[i];
            if(
                ( stmt instanceof ExportStarStmt || stmt instanceof ExportImportStmt )
                && srcExports
            )
            {
                const importAbsPath = getAbsolutePath( stmt.fromPath.string, srcAbsPath );
                const importedSymbols = importAbsPath === undefined ? undefined : this.program.getExportedSymbols( importAbsPath );
                if( importAbsPath === undefined || !importedSymbols )
                {
                    if( deferTo ) deferTo.push( stmt );
                    else this.error(
                        DiagnosticCode.File_0_not_found,
                        stmt.fromPath.range,
                        importAbsPath ?? stmt.fromPath.string
                    );
                    void stmts.splice( i, 1 );
                    i--;
                    continue;
                }

                if( stmt instanceof ExportStarStmt )
                {
                    this._reExportAllSymbols( importedSymbols, srcExports, stmt );
                    this.program.symbols?.registerStarExport( srcAbsPath, importAbsPath );
                }
                else
                {
                    this._reExportNamedSymbols( importedSymbols, srcExports, stmt );
                    // each name it exports, standing for the declaration in the other file
                    for( const member of stmt.members )
                    {
                        const symbol = this._declareImportSymbol( member, member.asIdentifier?.text ?? member.identifier.text, member.identifier.text, importAbsPath, stmt.range );
                        if( symbol ) symbol.exported = true;
                    }
                }

                void stmts.splice( i, 1 );
                i--;
                continue;
            }
            if( stmt instanceof ImportStarStmt )
            {
                const importAbsPath = getAbsolutePath( stmt.fromPath.string, srcAbsPath );
                const importedSymbols = importAbsPath === undefined ? undefined : this.program.getExportedSymbols( importAbsPath );
                if( !importedSymbols )
                {
                    if( deferTo )
                    {
                        deferTo.push( stmt );
                    }
                    else
                    {
                        this.error(
                            DiagnosticCode.File_0_not_found,
                            stmt.fromPath.range,
                            importAbsPath ?? stmt.fromPath.string
                        );
                    }
                    void stmts.splice( i, 1 );
                    i--;
                    continue;
                }

                const aliasName = stmt.anIdentifier.text;
                const ok = srcImportsScope.defineNamespace({
                    name: aliasName,
                    publicScope: importedSymbols
                });
                if( !ok ) this.error(
                    DiagnosticCode._0_is_already_defined,
                    stmt.anIdentifier.range, aliasName
                );

                void stmts.splice( i, 1 );
                i--;
                continue;
            }
            if(!(
                stmt instanceof ImportStmt
            )) continue;

            const importAbsPath = getAbsolutePath( stmt.fromPath.string, srcAbsPath );
            const importedSymbols = importAbsPath === undefined ? undefined : this.program.getExportedSymbols( importAbsPath );
            if( importAbsPath === undefined || !importedSymbols )
            {
                if( deferTo ) deferTo.push( stmt );
                // the other imports are still consumed
                else this.error(
                    DiagnosticCode.File_0_not_found,
                    stmt.fromPath.range,
                    importAbsPath ?? stmt.fromPath.string
                );
                void stmts.splice( i, 1 );
                i--;
                continue;
            }

            for( const importDecl of stmt.members )
            {
                // the exported name, and the name it has here (`import { a as b }`)
                const declName = importDecl.identifier.text;
                const localName = importDecl.asIdentifier?.text ?? declName;
                const isValue = importedSymbols.variables.has( declName );
                const isType = importedSymbols.types.has( declName );
                const isFunction = importedSymbols.functions.has( declName );
                const isInterface = importedSymbols.interfaces.has( declName );
                const isNamespace = importedSymbols.namespaces.has( declName );
                const isContract = importedSymbols.contracts.has( declName );
                // declared there, but its declaration failed (its error is reported there)
                const isFailed = importedSymbols.failedValues.has( declName );

                if(!(
                    isValue
                    || isType
                    || isFunction
                    || isInterface
                    || isNamespace
                    || isContract
                    || isFailed
                )) {
                    // exporter only ran its types pass (we are on a
                    // cycle-closing edge): values/functions are not
                    // published yet — and never will be for this importer
                    if(
                        this._srcCompilations.get( importAbsPath )?.state
                            === SrcCompilationState.TypesCollected
                    ) {
                        this.error(
                            DiagnosticCode.Circular_import_of_0_may_only_reference_types_and_contracts,
                            importDecl.identifier.range,
                            declName,
                        );
                        continue;
                    }
                    this.error(
                        DiagnosticCode.Module_0_has_no_exported_member_1,
                        importDecl.identifier.range,
                        stmt.fromPath.string,
                        declName,
                    );
                    continue;
                }

                const importSymbol = this._declareImportSymbol( importDecl, localName, declName, importAbsPath, stmt.range );

                // define on source top level scope
                if( isValue ) srcImportsScope.variables.set( localName, { ...importedSymbols.variables.get( declName )!, symbol: importSymbol } );
                if( isFunction )
                {
                    const tirFuncName = importedSymbols.functions.get( declName )!;
                    srcImportsScope.functions.set( localName, tirFuncName );
                    // also define as a value so that `resolveValue` can find it
                    // (mirrors what `_collectTopLevelFuncDeclSig` does for local functions)
                    const funcExpr = this.program.functions.get( tirFuncName );
                    if( funcExpr )
                    {
                        // the importing module's name for it (possibly an `as`
                        // alias, or one a re-export introduced) stands for the
                        // function's module-unique name: an access resolves to
                        // THAT entry of `program.functions`, whatever the same
                        // name means in any other module
                        srcImportsScope.defineValue({
                            isConstant: true,
                            name: tirFuncName,
                            type: funcExpr.type,
                            symbol: importSymbol,
                        }, localName );
                    }
                }
                if( isType )
                {
                    const possible = importedSymbols.types.get( declName )!;
                    srcImportsScope.types.set( localName, importSymbol ? { ...possible, symbol: importSymbol } : possible );
                    // imported structs get their constructors registered for
                    // bare literal construction, like local declarations
                    const importedT =
                        ( possible.dataTirName ? this.program.types.get( possible.dataTirName ) : undefined )
                        ?? this.program.types.get( possible.sopTirName );
                    const importedStructT = importedT ? getStructType( importedT ) : undefined;
                    if( importedStructT ) for( const ctor of importedStructT.constructors )
                    {
                        srcImportsScope.defineAviableConstructorIfValid(
                            ctor.name,
                            ctor.name,
                            importedT!
                        );
                    }
                }
                if( isInterface ) srcImportsScope.interfaces.set( localName, importedSymbols.interfaces.get( declName )! );
                if( isNamespace ) srcImportsScope.defineNamespace({ ...importedSymbols.namespaces.get( declName )!, name: localName });
                if( isContract ) srcImportsScope.defineContract({ ...importedSymbols.contracts.get( declName )!, name: localName });
                if( isFailed ) srcImportsScope.defineFailedValue( localName, importSymbol ?? importedSymbols.failedValues.get( declName ) );
            }

            // remove from array so we don't process it again
            void stmts.splice( i, 1 );
            i--;
        }
    }

    private async _readFile( path: string ): Promise<string | undefined>
    {
        path = getEnvRelativePath( path, this.rootPath )!;
        if( typeof path !== "string" ) return undefined;
        return await this.io.readFile( path, this.rootPath );
    }
    /** MUST NOT be used as a "seen" log */
    private readonly _sourceCache = new Map<string, Source>();
    async getAbsoulteProjPathSource(
        absoluteProjPath: string
    ): Promise<Source | undefined>
    {
        const src = await this._sourceAt( absoluteProjPath );
        if( !src ) return this.error(
            DiagnosticCode.File_0_not_found,
            undefined, absoluteProjPath
        );
        return src;
    }

    /**
     * the source at `absoluteProjPath`, `undefined` if there is no such file. Reports nothing:
     * a missing import is reported where the import is consumed, at its range
     */
    private async _sourceAt( absoluteProjPath: string ): Promise<Source | undefined>
    {
        const cached = this.parsedAstSources.get( absoluteProjPath ) ?? this._sourceCache.get( absoluteProjPath );
        if( cached ) return cached;

        const srcText = await this._readFile( absoluteProjPath );
        // an empty file is a file
        if( typeof srcText !== "string" ) return undefined;

        const src = new Source(
            SourceKind.User,
            absoluteProjPath,
            this.program.getFilePrefix( absoluteProjPath ),
            srcText
        );
        this._sourceCache.set( absoluteProjPath, src );
        return src;
    }

    /**
     * @returns `true` if there were no errors. `false` otherwise.
     */
    async compileAllDeps(
        _resolveStackNode: ResolveStackNode,
        isEntryFile: boolean = false
    ): Promise<boolean>
    {
        const src = _resolveStackNode.dependent; // resolveStackNode instanceof ResolveStackNode ? source.dependent : source;
        const resolveStack = _resolveStackNode; // source instanceof ResolveStackNode ? source : new ResolveStackNode( undefined, src );

        const isCycle = resolveStack.parent?.includesInternalPath( src.absoluteProjPath ) ?? false;

        if( isCycle )
        {
            // import cycles are allowed as long as only TYPE and CONTRACT
            // symbols cross the cycle-closing edge (checked at import
            // consumption — value members of a partially-compiled module
            // produce diagnostic 6056). run a types-only pass on the
            // in-flight target so the importer can bind those symbols.
            const info = this._srcCompilations.get( src.absoluteProjPath );
            if( !info || info.state < SrcCompilationState.TypesCollected )
            {
                await this._partialTypesPassForCycleTarget( src, resolveStack );
            }
            return this.diagnostics.every( d => d.category !== DiagnosticCategory.Error );
        }

        // if already parsed
        if( this.parsedAstSources.has( src.absoluteProjPath ) ) return true;

        Parser.parseSource( src, this.diagnostics );
        this.parsedAstSources.set( src.absoluteProjPath, src );

        // `check()` compiles what the parser kept
        if( this.diagnostics.length > 0 && !this.program.checkOnly ) return false;

        // get all imports to parse recursively
        const imports = src.statements.filter( isImportStmtLike );

        const srcPath = resolveStack.dependent.absoluteProjPath;
        const paths = this.importPathsFromStmts( imports, srcPath );
        const importedSources = await Promise.all(
            paths.map( p => this._sourceAt( p ) )
        );

        for( const src of importedSources )
        {
            if( !src ) continue; // reported where the import is consumed

            const nextStack = new ResolveStackNode( resolveStack, src );
            // recursively parse imported files
            if( !await this.compileAllDeps( nextStack ) && !this.program.checkOnly ) return false;
        }

        await this._compileParsedSource( src, isEntryFile );

        return true;
    }

    /**
     * types-only pass for the TARGET of a cycle-closing import edge (the
     * file is in-flight on the resolve stack: parsed, values pass pending).
     *
     * for determinism (same result whichever cycle member is the entry),
     * the target's NON-cycle dependencies are fully compiled first — its
     * types pass then sees the same environment in every entry order.
     */
    private async _partialTypesPassForCycleTarget(
        src: Source,
        resolveStack: ResolveStackNode
    ): Promise<void>
    {
        const info = this._getOrBeginSrcCompilation( src );
        if(
            info.state >= SrcCompilationState.TypesCollected
            || info.typesPassRunning
        ) return;
        info.typesPassRunning = true;

        const imports = src.statements.filter( isImportStmtLike );
        const paths = this.importPathsFromStmts( imports, src.absoluteProjPath );
        for( const p of paths )
        {
            if( resolveStack.includesInternalPath( p ) ) continue; // in-cycle
            const depSrc = await this._sourceAt( p );
            if( !depSrc ) continue; // reported where the import is consumed
            await this.compileAllDeps( new ResolveStackNode( resolveStack, depSrc ) );
        }

        if( info.state < SrcCompilationState.TypesCollected )
            this._runTypesPass( src, info, true );

        info.typesPassRunning = false;
    }

    /** the files `stmts` import; a path that resolves to none is reported where the import is consumed */
    private importPathsFromStmts(
        stmts: ImportStmtLike[],
        requestingPath: string
    ): string[]
    {
        const paths: string[] = [];
        for( const imp of stmts )
        {
            const absoluteProjPath = getAbsolutePath( imp.fromPath.string, requestingPath );
            if( absoluteProjPath ) paths.push( absoluteProjPath );
        }
        return paths;
    }

    private _reportCircularDependency(
        src: Source,
        resolveStack: ResolveStackNode
    ): void
    {
        const offendingPath = src.absoluteProjPath;
        let prevPath = offendingPath;
        let req: ResolveStackNode = resolveStack;
        const pathsInCycle: string[] = [];
        const seen = new Set<string>();

        // we go through the loop so we can signal the error
        // at every offending import
        while( req = req.parent! ) {
            const importStmt = req.dependent.statements.find( stmt => {
                if( !isImportStmtLike( stmt ) ) return false;

                const asRootPath = getAbsolutePath(
                    stmt.fromPath.string,
                    req.dependent.absoluteProjPath
                );
                if( !asRootPath ) return false;

                return asRootPath === prevPath
            }) as ImportStmtLike | undefined;

            prevPath = req.dependent.absoluteProjPath; 
            if( !importStmt )
            {
                this.error(
                    DiagnosticCode.Import_path_0_is_part_of_a_circular_dependency,
                    new SourceRange( req.dependent, 0, 0 ),
                    offendingPath
                );
                continue;
            }
            
            const thePath = importStmt.fromPath.string;
            const last = seen.has( thePath ) 
            
            if( !last )
            {
                pathsInCycle.push( thePath );
                seen.add( thePath );
            }

            pathsInCycle.push( thePath );
            this.error(
                DiagnosticCode.Import_path_0_is_part_of_a_circular_dependency,
                importStmt.range, thePath
            );
            if( last ) break;
        };
    }

    private _contractDeclToFuncDecl(
        contractDecl: ContractDecl,
        // scope where user types referenced by the contract (eg. method param
        // types used to derive the redeemer) are resolved
        userScope: AstScope = this.preludeScope,
        srcUid: string = ""
    ): FuncDecl | undefined
    {
        const funcName = getUniqueInternalName( contractDecl.name.text );

        const paramsInternalNamesMap = new Map<string, string>();
        const funcParams: SimpleVarDecl[] = new Array( contractDecl.params.length + 1 );
        
        for( const [i,param] of contractDecl.params.entries() )
        {
            if( !param.type ) {
                this.error(
                    DiagnosticCode.Type_expected,
                    param.name.range.atEnd()
                );
                return undefined;
            }
            const astType = param.type;

            const astName = param.name.text;
            if( paramsInternalNamesMap.has( astName ) ) {
                this.error(
                    DiagnosticCode.Duplicate_identifier_0,
                    param.name.range,
                    param.name.text
                );
                return undefined;
            }

            const internalName = getUniqueInternalName( param.name.text );
            paramsInternalNamesMap.set( astName, internalName );
            // `this.<param>` reads the variable of this name (see `_deriveContractBody`)
            const paramSymbol = this._declareContractSymbols( contractDecl, userScope, srcUid )?.params.get( astName );
            if( paramSymbol ) this.program.symbols?.registerTirName( internalName, paramSymbol );

            funcParams[i] = new SimpleVarDecl(
                new Identifier( internalName, param.name.range ),
                astType,
                undefined, // initExpr
                CommonFlags.Const,
                param.range,
                astName // original source name for LSP
            );
        }

        const scriptContextName = getUniqueInternalName("ctx");
        funcParams[ contractDecl.params.length ] = new SimpleVarDecl(
            new Identifier( scriptContextName, contractDecl.name.range ),
            new AstNamedTypeExpr(
                new Identifier( "ScriptContext", contractDecl.name.range ),
                [],
                contractDecl.name.range
            ),
            undefined, // initExpr
            CommonFlags.Const,
            contractDecl.name.range
        );

        const funcSig = new AstFuncType(
            funcParams,
            new AstVoidType( contractDecl.name.range ),
            contractDecl.name.range
        );

        // make user types referenced by synthetic internal type decls (the
        // redeemer / datum / per-state structs derived below) resolvable in the
        // contract's source scope, instead of only the prelude.
        const prevInternalDeclScope = this._internalDeclScope;
        const prevInternalDeclSrcUid = this._internalDeclSrcUid;
        this._internalDeclScope = userScope;
        this._internalDeclSrcUid = srcUid;
        let contractBody: BlockStmt | undefined;
        try {
            contractBody = _deriveContractBody(
                this,
                contractDecl,
                paramsInternalNamesMap,
                scriptContextName
            );
        } finally {
            this._internalDeclScope = prevInternalDeclScope;
            this._internalDeclSrcUid = prevInternalDeclSrcUid;
        }
        if( !contractBody ) return undefined;

        return new FuncDecl(
            new FuncExpr(
                new Identifier( funcName, contractDecl.name.range ),
                CommonFlags.None,
                [], // typeParameters
                funcSig,
                contractBody,
                ArrowKind.None,
                contractDecl.range
            )
        );
    }
}

type ImportStmtLike = ImportStarStmt | ImportStmt | ExportStarStmt | ExportImportStmt;

function isImportStmtLike( stmt: any ): stmt is ImportStmtLike
{
    return (
        stmt instanceof ImportStmt
        || stmt instanceof ImportStarStmt
        || stmt instanceof ExportStarStmt
        || stmt instanceof ExportImportStmt
    );
}

/** Keywords that start a top-level declaration (kept outside the run wrapper). */
const _declKeywords = new Set([
    "import",
    "export",
    "function",
    "struct",
    "enum",
    "type",
    "interface",
    "contract",
    "data",
    "runtime",
]);

/**
 * Returns a function name that does not appear in the source text.
 * Starts with `baseName` and appends an incrementing suffix if needed.
 */
function _uniqueFuncName( baseName: string, sourceText: string ): string
{
    let name = baseName;
    let i = 0;
    while( sourceText.includes( name ) )
    {
        name = baseName + "_" + (i++);
    }
    return name;
}

/**
 * Splits source text into declaration blocks and body blocks
 * using a simple character scanner, then wraps body blocks
 * in a `function <funcName>(): void { ... }`.
 *
 * Declaration keywords (import, export, function, struct, enum, type, interface,
 * contract, data, runtime) are recognized at the start of each top-level statement
 * and kept outside the wrapper. Everything else goes inside the wrapper function.
 */
function _wrapSourceTextForRun( text: string, funcName: string ): string
{
    const len = text.length;
    const ranges: { start: number; end: number; isDecl: boolean }[] = [];

    let pos = 0;

    while( pos < len )
    {
        // skip whitespace
        while( pos < len && _isWhitespace( text.charCodeAt( pos ) ) ) pos++;
        if( pos >= len ) break;

        const stmtStart = pos;

        // read the first word to determine if this is a declaration
        const word = _readWord( text, pos );
        const isDecl = _declKeywords.has( word );

        // find the end of this statement:
        // track brace/paren depth, respect strings and comments
        let braceDepth = 0;
        let parenDepth = 0;
        let ended = false;

        while( pos < len && !ended )
        {
            const ch = text.charCodeAt( pos );

            // single-line comment
            if( ch === 0x2F /* / */ && pos + 1 < len && text.charCodeAt( pos + 1 ) === 0x2F /* / */ )
            {
                pos += 2;
                while( pos < len && text.charCodeAt( pos ) !== 0x0A /* \n */ ) pos++;
                continue;
            }
            // multi-line comment
            if( ch === 0x2F /* / */ && pos + 1 < len && text.charCodeAt( pos + 1 ) === 0x2A /* * */ )
            {
                pos += 2;
                while( pos < len && !( text.charCodeAt( pos ) === 0x2A && pos + 1 < len && text.charCodeAt( pos + 1 ) === 0x2F ) ) pos++;
                pos += 2; // skip */
                continue;
            }
            // string literals
            if( ch === 0x22 /* " */ || ch === 0x27 /* ' */ || ch === 0x60 /* ` */ )
            {
                pos++;
                while( pos < len )
                {
                    const sc = text.charCodeAt( pos );
                    if( sc === 0x5C /* \ */ ) { pos += 2; continue; } // escaped char
                    if( sc === ch ) { pos++; break; }
                    pos++;
                }
                continue;
            }

            if( ch === 0x28 /* ( */ )
            {
                parenDepth++;
                pos++;
            }
            else if( ch === 0x29 /* ) */ )
            {
                parenDepth--;
                pos++;
            }
            else if( ch === 0x7B /* { */ )
            {
                braceDepth++;
                pos++;
            }
            else if( ch === 0x7D /* } */ )
            {
                braceDepth--;
                pos++;
                if( braceDepth <= 0 && parenDepth <= 0 )
                {
                    let p2 = pos;
                    while( p2 < len && _isWhitespace( text.charCodeAt( p2 ) ) ) p2++;
                    // `import { X } from "..."` / `export { X } from "..."`:
                    // the braces do NOT end the statement — the from-clause
                    // (and its terminating `;`) belongs to it
                    if( _readWord( text, p2 ) === "from" )
                    {
                        pos = p2 + 4; // skip `from`, keep scanning to the `;`
                        continue;
                    }
                    // consume optional trailing semicolon
                    if( p2 < len && text.charCodeAt( p2 ) === 0x3B /* ; */ ) pos = p2 + 1;
                    ended = true;
                }
            }
            else if( ch === 0x3B /* ; */ && braceDepth === 0 && parenDepth === 0 )
            {
                pos++;
                ended = true;
            }
            else
            {
                pos++;
            }
        }

        const stmtEnd = pos;
        // skip empty ranges
        if( stmtEnd > stmtStart )
        {
            ranges.push({ start: stmtStart, end: stmtEnd, isDecl });
        }
    }

    // If there are no body ranges, nothing to wrap
    if( ranges.every( r => r.isDecl ) )
    {
        return text;
    }

    // Build the new source text
    const declarations: string[] = [];
    const bodyParts: string[] = [];

    for( const r of ranges )
    {
        const slice = text.substring( r.start, r.end );
        if( r.isDecl ) declarations.push( slice );
        else bodyParts.push( slice );
    }

    return (
        declarations.join( "\n" ) +
        ( declarations.length > 0 ? "\n" : "" ) +
        "function " + funcName + "(): void {\n" +
        bodyParts.join( "\n" ) + "\n" +
        "}\n"
    );
}

/**
 * Like `_wrapSourceTextForRun` but:
 * - omits the return type annotation (no `: void`)
 * - turns the last non-declaration statement into a `return` expression
 *
 * This allows the compiler to infer the return type from the expression,
 * used by the REPL to evaluate and return expression values.
 */
function _wrapSourceTextForRepl( text: string, funcName: string ): string
{
    const len = text.length;
    const ranges: { start: number; end: number; isDecl: boolean }[] = [];

    let pos = 0;

    while( pos < len )
    {
        // skip whitespace
        while( pos < len && _isWhitespace( text.charCodeAt( pos ) ) ) pos++;
        if( pos >= len ) break;

        const stmtStart = pos;

        // read the first word to determine if this is a declaration
        const word = _readWord( text, pos );
        const isDecl = _declKeywords.has( word );

        // find the end of this statement:
        // track brace/paren depth, respect strings and comments
        let braceDepth = 0;
        let parenDepth = 0;
        let ended = false;

        while( pos < len && !ended )
        {
            const ch = text.charCodeAt( pos );

            // single-line comment
            if( ch === 0x2F /* / */ && pos + 1 < len && text.charCodeAt( pos + 1 ) === 0x2F /* / */ )
            {
                pos += 2;
                while( pos < len && text.charCodeAt( pos ) !== 0x0A /* \n */ ) pos++;
                continue;
            }
            // multi-line comment
            if( ch === 0x2F /* / */ && pos + 1 < len && text.charCodeAt( pos + 1 ) === 0x2A /* * */ )
            {
                pos += 2;
                while( pos < len && !( text.charCodeAt( pos ) === 0x2A && pos + 1 < len && text.charCodeAt( pos + 1 ) === 0x2F ) ) pos++;
                pos += 2; // skip */
                continue;
            }
            // string literals
            if( ch === 0x22 /* " */ || ch === 0x27 /* ' */ || ch === 0x60 /* ` */ )
            {
                pos++;
                while( pos < len )
                {
                    const sc = text.charCodeAt( pos );
                    if( sc === 0x5C /* \ */ ) { pos += 2; continue; } // escaped char
                    if( sc === ch ) { pos++; break; }
                    pos++;
                }
                continue;
            }

            if( ch === 0x28 /* ( */ )
            {
                parenDepth++;
                pos++;
            }
            else if( ch === 0x29 /* ) */ )
            {
                parenDepth--;
                pos++;
            }
            else if( ch === 0x7B /* { */ )
            {
                braceDepth++;
                pos++;
            }
            else if( ch === 0x7D /* } */ )
            {
                braceDepth--;
                pos++;
                if( braceDepth <= 0 && parenDepth <= 0 )
                {
                    let p2 = pos;
                    while( p2 < len && _isWhitespace( text.charCodeAt( p2 ) ) ) p2++;
                    // `import { X } from "..."` / `export { X } from "..."`:
                    // the braces do NOT end the statement — the from-clause
                    // (and its terminating `;`) belongs to it
                    if( _readWord( text, p2 ) === "from" )
                    {
                        pos = p2 + 4; // skip `from`, keep scanning to the `;`
                        continue;
                    }
                    // consume optional trailing semicolon
                    if( p2 < len && text.charCodeAt( p2 ) === 0x3B /* ; */ ) pos = p2 + 1;
                    ended = true;
                }
            }
            else if( ch === 0x3B /* ; */ && braceDepth === 0 && parenDepth === 0 )
            {
                pos++;
                ended = true;
            }
            else
            {
                pos++;
            }
        }

        const stmtEnd = pos;
        // skip empty ranges
        if( stmtEnd > stmtStart )
        {
            ranges.push({ start: stmtStart, end: stmtEnd, isDecl });
        }
    }

    // always wrapped, declarations only too: the function is the program
    // (without it, `function f() {}` alone was "ERROR 101: Contract is missing")

    // Build the new source text
    const declarations: string[] = [];
    const bodyParts: string[] = [];

    for( const r of ranges )
    {
        const slice = text.substring( r.start, r.end );
        if( r.isDecl ) declarations.push( slice );
        else bodyParts.push( slice );
    }

    // turn the last body part into a return statement
    // (if it isn't already one and doesn't start with a statement keyword)
    if( bodyParts.length > 0 )
    {
        let last = bodyParts[ bodyParts.length - 1 ].trim();
        // remove trailing semicolon for wrapping
        if( last.endsWith(";") ) last = last.slice( 0, -1 ).trim();

        const firstWord = last.match( /^([a-zA-Z_]\w*)/ );
        const isStmtKeyword = firstWord && _stmtKeywords.has( firstWord[1] );
        // `return x = 5;` is not Pebble ("ERROR 2810: Assignments are statements")
        const isAssignment = splitStatements( last )[0]?.kind === "assignment";

        if( !isStmtKeyword && !isAssignment && !last.startsWith("return") )
        {
            bodyParts[ bodyParts.length - 1 ] = "return " + last + ";";
        }
    }

    return (
        declarations.join( "\n" ) +
        ( declarations.length > 0 ? "\n" : "" ) +
        "function " + funcName + "() {\n" +
        bodyParts.join( "\n" ) + "\n" +
        "}\n"
    );
}

const _stmtKeywords = new Set([
    "let", "var", "const", "using",
    "if", "for", "while", "match",
    "return", "break", "continue",
    "trace", "assert", "fail", "test",
]);

function _isWhitespace( ch: number ): boolean
{
    return ch === 0x20 || ch === 0x09 || ch === 0x0A || ch === 0x0D;
}

function _readWord( text: string, pos: number ): string
{
    const start = pos;
    const len = text.length;
    while( pos < len )
    {
        const ch = text.charCodeAt( pos );
        if(
            ( ch >= 0x61 && ch <= 0x7A ) || // a-z
            ( ch >= 0x41 && ch <= 0x5A ) || // A-Z
            ( ch >= 0x30 && ch <= 0x39 ) || // 0-9
            ch === 0x5F // _
        ) pos++;
        else break;
    }
    return text.substring( start, pos );
}