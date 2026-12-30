import { getUnaliased } from "../../tir/types/utils/getUnaliased";
import { isObject } from "@harmoniclabs/obj-utils";
import { SourceRange } from "../../../ast/Source/SourceRange";
import { getUniqueInternalName } from "../../internalVar";
import { TirEqualExpr } from "../../tir/expressions/binary/TirBinaryExpr";
import { TirLitIntExpr } from "../../tir/expressions/litteral/TirLitIntExpr";
import { TirCallExpr } from "../../tir/expressions/TirCallExpr";
import { TirElemAccessExpr } from "../../tir/expressions/TirElemAccessExpr";
import { TirExpr } from "../../tir/expressions/TirExpr";
import { TirFromDataExpr } from "../../tir/expressions/TirFromDataExpr";
import { TirHoistedExpr } from "../../tir/expressions/TirHoistedExpr";
import { TirLettedExpr } from "../../tir/expressions/TirLettedExpr";
import { TirLitObjExpr } from "../../tir/expressions/litteral/TirLitObjExpr";
import { TirLitNamedObjExpr } from "../../tir/expressions/litteral/TirLitNamedObjExpr";
import { TirParentesizedExpr } from "../../tir/expressions/TirParentesizedExpr";
import { TirNativeFunc } from "../../tir/expressions/TirNativeFunc";
import { data_t, int_t } from "../../tir/program/stdScope/stdScope";
import { TirAssertStmt } from "../../tir/statements/TirAssertStmt";
import { TirArrayLikeDeconstr } from "../../tir/statements/TirVarDecl/TirArrayLikeDeconstr";
import { TirNamedDeconstructVarDecl } from "../../tir/statements/TirVarDecl/TirNamedDeconstructVarDecl";
import { TirSimpleVarDecl } from "../../tir/statements/TirVarDecl/TirSimpleVarDecl";
import { TirSingleDeconstructVarDecl } from "../../tir/statements/TirVarDecl/TirSingleDeconstructVarDecl";
import { TirDataStructType } from "../../tir/types/TirStructType";
import { isTirType, TirType } from "../../tir/types/TirType";
import { getListTypeArg } from "../../tir/types/utils/getListTypeArg";
import { toNamedDeconstructVarDecl } from "./toNamedDeconstructVarDecl";
import { TirUnConstrDataResultT } from "../../tir/types/TirNativeType";
import { TirListT } from "../../tir/types/TirNativeType/native/list";
import { TypedProgram } from "../../tir/program/TypedProgram";
import { TirVarDecl } from "../../tir/statements/TirVarDecl/TirVarDecl";
import { debugBindLetted, debugDeclBinding } from "../../debug/debugHooks";

/**
 * Static Single Assignment (SSA) variable name.
 * 
 * while expressifying, we convert mutable variables to constants,
 * where the latest shadows the previous ones.
 * 
 * each new constant introduced is given a new name, added to the context map, pointing to the same `LatestVarNameSSA`.
 * any following variable access that refers to the same variable, will be replaced to the latest name.
 */
export interface LatestVarNameSSA {
    latestName: string;
}

export interface ExpressifyFuncParam {
    name: string;
    type: TirType;
}

export function isExpressifyFuncParam( thing: any ): thing is ExpressifyFuncParam
{
    return isObject( thing ) && (
        typeof thing.name === "string"
        && isTirType( thing.type )
    );
}

export class ExpressifyCtx
{
    readonly hoisted: Map<string, TirHoistedExpr | TirNativeFunc>;

    /**
     * The USER function's declared return type — STABLE across the whole
     * `expressify` call tree, unlike `returnType`, which branch machinery
     * (`expressifyIfBranch`) retargets to synthetic state sops. The
     * `EarlyReturn` payload of any state layer must carry THIS type.
     * Inherited through `newChild`; `expressify()` re-anchors it when a
     * nested user function starts.
     */
    public functionReturnType: TirType;

    constructor(
        readonly parent: ExpressifyCtx | undefined,
        public returnType: TirType,
        readonly program: TypedProgram,
        hoisted?: Map<string, TirHoistedExpr | TirNativeFunc>,
        /** var name -> latest constant name */
        private readonly variables: Map<string, LatestVarNameSSA> = new Map(),
        /** constant name -> func param name (to build var access) */
        readonly funcParams: Map<string, ExpressifyFuncParam> = new Map(),
        /** constant name -> letted expr */
        private readonly lettedConstants: Map<string, TirLettedExpr> = new Map(),
        /** var name -> prop name -> constant name (letted field extraction expr or var access for SoP)*/
        readonly properties: Map<string, Map<string, string>> = new Map(),
    ) {
        this.functionReturnType = parent ? parent.functionReturnType : returnType;
        this.hoisted = (
            hoisted
            ?? this.parent?.hoisted
            ?? new Map<string, TirHoistedExpr>(
                [ ...program.constants.entries() ]
                .map(([ name, decl ]) => {
                    if( !decl.initExpr ) throw new Error(`expected init expr in hoisted constant '${name}'`);
                    const expr = decl.initExpr instanceof TirHoistedExpr ? decl.initExpr : new TirHoistedExpr( name, decl.initExpr );
                    return [ name, expr ];
                })
                .concat(
                    [ ...program.functions.entries() ].map( ([ name, func ]) => {
                        return [ name, new TirHoistedExpr( name, func ) ];
                    }) as [string, TirHoistedExpr][]
                ) as [string, TirHoistedExpr][]
            )
        );
    }

    allVariablesNoLetted(): string[]
    {
        return (
            this.parent?.allVariablesNoLetted() ?? []
        ).concat( ...this.variables.keys() );
    }
    allVariables(): string[]
    {
        const thisVars = new Set([
            ...this.variables.keys(),
            ...this.lettedConstants.keys(),
            ...this.hoisted.keys(),
        ]);
        return (this.parent?.allVariables() ?? []).concat( ...thisVars )
    }

    /**
     * `true` once this ctx (or an ancestor) belongs to a CONDITIONALLY
     * evaluated region of the current function: an `if`/`match` arm or a
     * loop body. Letted constants introduced while `false` are function-
     * scope-eager (see `IRLettedMeta.eagerFnScope`).
     */
    underConditional: boolean = false;
    fnScopeSym: symbol | undefined = undefined;

    newChild( conditional: boolean = true ): ExpressifyCtx
    {
        const child = new ExpressifyCtx( this, this.returnType, this.program );
        child.underConditional = conditional ? true : this.underConditional;
        child.fnScopeSym = this.fnScopeSym;
        return child;
    }

    setNewVariableName(
        oldName: string,
        newName: string
    ): void
    {
        let latestNameSSA = this.variables.get( oldName );
        if( !latestNameSSA ) this.variables.set( oldName, { latestName: newName } );
        else {
            const prevName = latestNameSSA.latestName;
            if( prevName === newName ) return; // no change
            latestNameSSA.latestName = newName;
            this.setNewVariableName( prevName, newName );
            this.setNewVariableName( newName, newName );
        }
    }

    setFuncParam(
        name: string,
        type: TirType
    ): void
    {
        this.setNewVariableName( name, name );
        this.funcParams.set( name, { name, type } );
    }

    /**
     * the variable `varName` is, in this context, the parameter `paramName` of the
     * function being compiled: a variable a loop reassigns, held by the loop function's
     * parameter of its own name (see `expressifyForStmt`)
     */
    setFuncParamFor(
        varName: string,
        paramName: string,
        type: TirType
    ): void
    {
        this.setFuncParam( paramName, type );
        this.setNewVariableName( varName, paramName );
    }

    /**
     * `undefined` means the variable is not in the local context.
     */
    getLocalVariable( name: string ): TirLettedExpr | ExpressifyFuncParam | undefined
    {
        // declared as variable or param
        const latestConstName = this.variables.get( name )?.latestName;
        // no such variable (mutable at least)
        if( !latestConstName ) {
            // try to get var declared as constant
            // return undefined if not present
            return this.lettedConstants.get( name );
        };

        return (
            this.lettedConstants.get( latestConstName )
            ?? this.funcParams.get( latestConstName )
        );
    }

    /**
     * 
     * `undefined` means the variable is not in the function context.
     * 
     * so it is assumed to be an external (hoisted) variable.
     */
    private _getNonHoistedVariable( name: string ): TirLettedExpr | ExpressifyFuncParam | undefined
    {
        return (
            this.getLocalVariable( name )
            ?? this.parent?._getNonHoistedVariable( name )
        );
    }

    getVariable(
        name: string
    ): ExpressifyFuncParam | TirHoistedExpr | TirNativeFunc | TirLettedExpr
    {
        const result = (
            this._getNonHoistedVariable( name )
            ?? this.hoisted.get( name )
        );
        if( !result ) {
            console.log( "[error log]: allVariables", this.allVariables(), "; get:", name );
            throw new Error(`variable '${name}' not found in the context`);
        }
        return result;
    }

    getVariableSSA( name : string ): LatestVarNameSSA | undefined
    {
        return (
            this.variables.get( name )
            ?? this.parent?.getVariableSSA( name )
        );
    }

    private _definesLocally( name: string ): boolean
    {
        return (
            this.variables.has( name )
            || this.funcParams.has( name )
            || this.lettedConstants.has( name )
        );
    }

    /**
     * Property lookup that walks the scope chain, RESPECTING SHADOWING:
     * the walk stops at the first ctx that locally (re)defines `name`, so
     * an inner shadowing binding never resolves against an outer variable's
     * registered fields. Returns the ctx the search stopped at (the
     * variable's defining scope) so a miss can register the decode-once
     * field letteds exactly there — visible to every use site below it.
     */
    findPropResolution(
        name: string,
        prop: string
    ): { constName: string | undefined, definingCtx: ExpressifyCtx | undefined }
    {
        let ctx: ExpressifyCtx | undefined = this;
        while( ctx )
        {
            const map = ctx.properties.get( name );
            if( map ) return { constName: map.get( prop ), definingCtx: ctx };
            if( ctx._definesLocally( name ) ) return { constName: undefined, definingCtx: ctx };
            ctx = ctx.parent;
        }
        return { constName: undefined, definingCtx: undefined };
    }

    introduceFuncParams(
        params: readonly TirSimpleVarDecl[]
    ): void
    {
        for( const param of params ) {
            param.isConst = true;
            this.setFuncParam( param.name, param.type );
        }
    }

    introduceLettedConstant(
        name: string,
        lettedExpr: TirExpr,
        declRange: SourceRange,
        /** see `IRLettedMeta.siteScoped` */
        siteScoped: boolean = false
    ): TirLettedExpr
    {
        // if( this.lettedConstants.has( name ) ) throw new Error(`constant '${name}' already introduced in the context`);
        const existing = this.lettedConstants.get( name );
        if( existing ) return existing.clone() as TirLettedExpr;
        const result = new TirLettedExpr(
            name,
            lettedExpr,
            declRange,
            undefined, // _unsafeVarSym
            undefined, // _creationStack
            siteScoped,
            !siteScoped && !this.underConditional, // eagerFnScope
            undefined, // _expandedWeight
            this.fnScopeSym
        );
        this.lettedConstants.set(
            name,
            result
        );
        // what the value reads, known before a value that reads this one asks
        // (see `TirLettedExpr.deps`)
        result.deps();
        return result.clone() as TirLettedExpr;
    }

    introduceSopConstrFieldsAsProperties(
        sopName: string,
        destructuredPattern: TirNamedDeconstructVarDecl,
    ): void
    {
        const fieldsMap: Map<string, string> = new Map();
        for( const [ fName, varDecl ] of destructuredPattern.fields )
        {
            if(!( varDecl instanceof TirSimpleVarDecl ))
            throw new Error("expected simple var decl in single constr field extraction");

            this.setFuncParam(
                varDecl.name,
                varDecl.type
            );
            fieldsMap.set(
                fName,
                varDecl.name
            );
        }
        this.properties.set(
            sopName,
            fieldsMap
        );
    }

    introduceSopConstrFieldsAsParamsOnly(
        destructuredPattern: TirNamedDeconstructVarDecl
    ): void
    {
        for( const [ fName, varDecl ] of destructuredPattern.fields )
        {
            if(!( varDecl instanceof TirSimpleVarDecl ))
            throw new Error("expected simple var decl in single constr field extraction");

            this.setFuncParam(
                varDecl.name,
                varDecl.type
            );
        }
    }

    introduceSingleConstrDataLettedFields(
        varName: string,
        structExpr: TirExpr,
        structType: TirDataStructType,
        /** see `IRLettedMeta.siteScoped` */
        siteScoped: boolean = false,
        /** guards the nested descent against RECURSIVE single-constructor
         * data structs — a back-edge to a struct already being extracted
         * stops the eager field extraction (the recursive tail decodes
         * lazily, one level per access, like any recursive data value) */
        _visitedStructKeys: Set<string> = new Set()
    ): void
    {
        const structKey = structType.toTirTypeKey();
        if( _visitedStructKeys.has( structKey ) ) return;
        _visitedStructKeys.add( structKey );

        const constr = structType.constructors[0];
        if( constr.fields.length === 0 ) return; // no fields to extract

        const lettedRawFieldsName = getUniqueInternalName(`${varName}_fields`);
        const lettedFields = this.introduceLettedConstant(
            lettedRawFieldsName,
            // untagged structs are `listData( fields )`: no constructor to unwrap
            structType.untagged
            ? new TirCallExpr(
                TirNativeFunc.unListData,
                [ structExpr ],
                new TirListT( data_t ),
                structExpr.range
            )
            : new TirCallExpr(
                TirNativeFunc.unConstrDataResultFields,
                [new TirCallExpr(
                    TirNativeFunc.unConstrData,
                    [ structExpr ],
                    new TirUnConstrDataResultT(),
                    structExpr.range
                )],
                new TirListT( data_t ),
                structExpr.range,
            ),
            structExpr.range,
            siteScoped
        );

        const fieldsMap: Map<string, string> = new Map();
        const dataListT = new TirListT( data_t );
        let curTail: TirLettedExpr = lettedFields;
        for( let i = 0; i < constr.fields.length; i++ )
        {
            if( i > 0 )
            {
                curTail = this.introduceLettedConstant(
                    getUniqueInternalName(`${varName}_tail_${i}`),
                    new TirCallExpr(
                        TirNativeFunc.tailList( data_t ),
                        [ curTail ],
                        dataListT,
                        structExpr.range
                    ),
                    structExpr.range,
                    siteScoped
                );
            }
            const field = constr.fields[i];
            const fieldName = field.name;
            const fieldVarName = getUniqueInternalName(`${varName}_${fieldName}`);
            const fieldType = field.type;

            const lettedField = this.introduceLettedConstant(
                fieldVarName,
                // FieldType.fromData( headList( curTail ) )
                new TirFromDataExpr(
                    new TirCallExpr(
                        TirNativeFunc.headList( data_t ),
                        [ curTail ],
                        data_t,
                        structExpr.range
                    ),
                    fieldType,
                    structExpr.range
                ),
                structExpr.range,
                siteScoped
            );

            fieldsMap.set(
                fieldName,
                fieldVarName
            );

            // data structs cannot have sop-encoded fields (thanks god)
            // recursively introduce letted fields for nested single-constructor data structs
            if(
                fieldType instanceof TirDataStructType
                && fieldType.constructors.length === 1
            )
            {
                this.introduceSingleConstrDataLettedFields(
                    fieldVarName,
                    lettedField,
                    fieldType,
                    siteScoped,
                    _visitedStructKeys
                );
            }
        }

        this.properties.set(
            varName,
            fieldsMap
        );
    }

    /**
     * The fields of a variable of a single-constructor data struct bound to a struct literal:
     * the literal's values. Each value becomes a letted of its own, held by the literal and read
     * by the field: a field read decodes nothing, and a value read through the field and through
     * the variable is evaluated once (PEBBLE_BUGS 97). A value that is itself such a literal is
     * shared the same way, one level down.
     *
     * Returns the names of the fields' letteds, to register as the variable's properties, or
     * `undefined` (and changes nothing) when the literal does not give every field.
     */
    shareStructLiteralFields(
        varName: string,
        literal: TirLitObjExpr | TirLitNamedObjExpr,
        structType: TirDataStructType
    ): Map<string, string> | undefined
    {
        const constr = structType.constructors[0];
        const valueIdxs = constr.fields.map( f => literal.fieldNames.findIndex( n => n.text === f.name ) );
        if( valueIdxs.some( i => i < 0 ) ) return undefined;

        const fieldsMap: Map<string, string> = new Map();
        for( let i = 0; i < constr.fields.length; i++ )
        {
            const field = constr.fields[i];
            const valueIdx = valueIdxs[i];
            const value = literal.values[valueIdx];
            const fieldVarName = getUniqueInternalName(`${varName}_${field.name}`);

            // first the literal inside, if any: its values are shared before it is
            const fieldType = getUnaliased( field.type );
            const inner = unwrapStructLiteral( value );
            const nestedFields = (
                inner
                && fieldType instanceof TirDataStructType
                && fieldType.constructors.length === 1
            ) ? this.shareStructLiteralFields( fieldVarName, inner, fieldType ) : undefined;

            literal.values[valueIdx] = this.introduceLettedConstant( fieldVarName, value, value.range );
            fieldsMap.set( field.name, fieldVarName );
            if( nestedFields ) this.properties.set( fieldVarName, nestedFields );
        }
        return fieldsMap;
    }

    introduceDeconstrDataLettedFields(
        stmt: TirNamedDeconstructVarDecl,
        lettedInitExpr: TirLettedExpr
    ): {
        implicitAssertions: TirAssertStmt[],
        nestedDeconstructs: TirVarDecl[]
    } {
        // aliases of data structs (e.g. `AccountId` = Credential) deconstruct
        // exactly like the struct they alias
        const structType = getUnaliased( stmt.type );
        if(!( stmt.initExpr )) throw new Error("expected init expr in deconstruct data statement");
        if(!( structType instanceof TirDataStructType )) throw new Error("expected data struct type in deconstruct data statement");

        const varName = lettedInitExpr.varName ?? getUniqueInternalName( structType.toString().toLowerCase() );

        const constrName = stmt.constrName;
        const constrIdx = structType.constructors.findIndex( c => c.name === constrName );
        if( constrIdx < 0 ) throw new Error(`constructor ${constrName} not found in data struct ${structType.name}`);

        const constr = structType.constructors[constrIdx];
        if( constr.fields.length === 0 ) return { implicitAssertions: [], nestedDeconstructs: [] }; // no fields to extract, no assertions

        const structExpr = lettedInitExpr ?? stmt.initExpr;

        const assertions: TirAssertStmt[] = [];
        const nestedDeconstructs: TirVarDecl[] = [];

        // untagged structs are `listData( fields )`: there is no
        // constructor pair to unwrap and no tag to check
        const lettedUnconstr = structType.untagged ? undefined : this.introduceLettedConstant(
            getUniqueInternalName(`${varName}_unconstrPair`),
            new TirCallExpr(
                TirNativeFunc.unConstrData,
                [ structExpr ],
                new TirUnConstrDataResultT(),
                stmt.range
            ),
            stmt.range
        );

        // the runtime tag is the constructor's index in the ORIGINAL
        // (un-narrowed) type — for narrowed types (e.g. `Contract.State`,
        // `Struct.Constructor`) the local index would be wrong, and the
        // tag must be checked even when only one LOCAL constructor exists.
        if( lettedUnconstr && ( structType.constructors.length > 1 || structType.isNarrowed() ) )
        assertions.push(
            new TirAssertStmt(
                new TirEqualExpr(
                    new TirCallExpr(
                        TirNativeFunc.unConstrDataResultIndex,
                        [ lettedUnconstr ],
                        int_t,
                        stmt.range
                    ),
                    new TirLitIntExpr(
                        BigInt( structType.parentCtorIdx( constrIdx ) ),
                        stmt.range
                    ),
                    stmt.range
                ),
                undefined, // no trace message
                stmt.range
            )
        );

        const lettedRawFieldsName = getUniqueInternalName(`${varName}_fields`);
        const lettedFields = this.introduceLettedConstant(
            lettedRawFieldsName,
            lettedUnconstr
            ? new TirCallExpr(
                TirNativeFunc.unConstrDataResultFields,
                [ lettedUnconstr ],
                new TirListT( data_t ),
                stmt.range
            )
            : new TirCallExpr(
                TirNativeFunc.unListData,
                [ structExpr ],
                new TirListT( data_t ),
                stmt.range
            ),
            stmt.range
        );

        const fieldsToIntroduce: string[] = [ ...stmt.fields.keys() ]
        const hasRest = typeof stmt.rest === "string";

        const fieldsMap: Map<string, string> = new Map();
        const dataListT = new TirListT( data_t );
        let curTail: TirLettedExpr = lettedFields;
        let curTailIdx = 0;
        for( let i = 0; i < constr.fields.length; i++ )
        {
            const field = constr.fields[i];
            const fieldName = field.name;
            let fieldType = field.type;

            const isFieldToIntroduce = fieldsToIntroduce.includes( fieldName )
            if( !hasRest && !isFieldToIntroduce ) continue; // skip unused field

            const gap = i - curTailIdx;
            if( gap >= 3 )
            {
                curTailIdx = i;
                curTail = this.introduceLettedConstant(
                    getUniqueInternalName(`${varName}_tail_${curTailIdx}`),
                    new TirCallExpr(
                        TirNativeFunc.dropList( data_t ),
                        [
                            new TirLitIntExpr( BigInt( gap ), structExpr.range ),
                            curTail
                        ],
                        dataListT,
                        structExpr.range
                    ),
                    structExpr.range
                );
            }
            else
            {
                while( curTailIdx < i )
                {
                    curTailIdx++;
                    curTail = this.introduceLettedConstant(
                        getUniqueInternalName(`${varName}_tail_${curTailIdx}`),
                        new TirCallExpr(
                            TirNativeFunc.tailList( data_t ),
                            [ curTail ],
                            dataListT,
                            structExpr.range
                        ),
                        structExpr.range
                    );
                }
            }

            const fieldVarDecl = stmt.fields.get( fieldName );

            const fieldVarName = getUniqueInternalName(`${varName}_${fieldName}`);
            
            const lettedField = this.introduceLettedConstant(
                fieldVarName,
                // FieldType.fromData( headList( curTail ) )
                new TirFromDataExpr(
                    new TirCallExpr(
                        TirNativeFunc.headList( data_t ),
                        [ curTail ],
                        data_t,
                        structExpr.range
                    ),
                    fieldType,
                    structExpr.range
                ),
                structExpr.range,
            );

            if( hasRest )
            fieldsMap.set(
                fieldName,
                fieldVarName
            );

            if( !isFieldToIntroduce ) {
                continue; // we only needed to add it as "rest"
            }
            if( !fieldVarDecl )
            throw new Error(`field '${fieldName}' not found in deconstruct data statement`);
 
            if( fieldVarDecl instanceof TirSimpleVarDecl )
            {
                this.setNewVariableName(
                    fieldVarDecl.name,
                    lettedField.varName
                );
                debugBindLetted( lettedField, debugDeclBinding( fieldVarDecl ) );
            }
            else {
                // fieldVarDecl.type ??= fieldType;
                fieldVarDecl.initExpr = lettedField;
                nestedDeconstructs.push( fieldVarDecl );
            }
        }

        if( hasRest )
        this.properties.set(
            stmt.rest,
            fieldsMap
        );

        return {
            implicitAssertions: assertions,
            nestedDeconstructs
        };
    }

    introduceArrayDeconstr(
        stmt: TirArrayLikeDeconstr,
        isDestructuredField: boolean = false
    ): {
        implicitAssertions: TirAssertStmt[],
        nestedDeconstructs: TirVarDecl[]
    }
    {
        if(!( stmt.initExpr )) throw new Error("expected init expr in array-like deconstruct statement");

        const elemsType = getListTypeArg( stmt.type );
        if( !elemsType )
        throw new Error("expected list type in array-like deconstruct statement");

        let lettedArrayExpr: TirLettedExpr;
        if( stmt.initExpr instanceof TirLettedExpr )
        {
            lettedArrayExpr = stmt.initExpr;
        }
        else
        {
            const lettedArrayName = getUniqueInternalName( stmt.type.toString().toLowerCase() );
            lettedArrayExpr = this.introduceLettedConstant(
                lettedArrayName,
                stmt.initExpr,
                stmt.range
            );
        }

        const assertions: TirAssertStmt[] = [];
        const nestedDeconstructs: TirVarDecl[] = [];

        const nElems = stmt.elements.length;
        for( let i = 0; i < nElems; i++ )
        {
            const elemVarDecl = stmt.elements[i];

            const lettedElemName = getUniqueInternalName(`${lettedArrayExpr.varName}_elem_${i}`);
            let lettedExpr: TirExpr = new TirElemAccessExpr(
                lettedArrayExpr,
                new TirLitIntExpr(
                    BigInt(i),
                    elemVarDecl.range
                ),
                isDestructuredField ? data_t : elemVarDecl.type,
                elemVarDecl.range
            );
            if( isDestructuredField )
            lettedExpr = new TirFromDataExpr(
                lettedExpr,
                elemVarDecl.type,
                elemVarDecl.range
            );
            const lettedElem = this.introduceLettedConstant(
                lettedElemName,
                lettedExpr,
                elemVarDecl.range
            );

            if( elemVarDecl instanceof TirSimpleVarDecl )
            {
                this.setNewVariableName(
                    elemVarDecl.name,
                    lettedElem.varName
                );
                debugBindLetted( lettedElem, debugDeclBinding( elemVarDecl ) );

                if(
                    lettedElem.type instanceof TirDataStructType
                    && lettedElem.type.constructors.length === 1
                ) 
                {
                    // if the element is a single-constructor data struct,
                    // we need to introduce its fields as well
                    this.introduceSingleConstrDataLettedFields(
                        elemVarDecl.name,
                        lettedElem,
                        lettedElem.type
                    );
                }
            }
            else if(
                elemVarDecl instanceof TirNamedDeconstructVarDecl
                || elemVarDecl instanceof TirSingleDeconstructVarDecl
            )
            {
                const namedVarDecl = toNamedDeconstructVarDecl( elemVarDecl );
                namedVarDecl.initExpr = lettedElem;
                const introduceFieldsResult = this.introduceDeconstrDataLettedFields(
                    namedVarDecl,
                    lettedElem
                )
                assertions.push( ...introduceFieldsResult.implicitAssertions );
                nestedDeconstructs.push( ...introduceFieldsResult.nestedDeconstructs );
            }
            else if( elemVarDecl instanceof TirArrayLikeDeconstr )
            {
                elemVarDecl.initExpr = lettedElem;
                const introduceFieldsResult = this.introduceArrayDeconstr(
                    elemVarDecl,
                    true // is destructured field
                );
                assertions.push( ...introduceFieldsResult.implicitAssertions );
                nestedDeconstructs.push( ...introduceFieldsResult.nestedDeconstructs );
            }
        }

        if( stmt.rest )
        {
            if( isDestructuredField )
            throw new Error(
                "rest is not implemented in destructured field array-like deconstruct. TODO: map data elems to elem type"
            );


            const lettedRest = this.introduceLettedConstant(
                stmt.rest,
                new TirCallExpr(
                    TirNativeFunc.dropList( elemsType ),
                    [
                        new TirLitIntExpr(
                            BigInt(nElems),
                            stmt.range
                        ),
                        lettedArrayExpr
                    ],
                    new TirListT( elemsType ),
                    stmt.range
                ),
                stmt.range
            );
        }

        return {
            implicitAssertions: assertions,
            nestedDeconstructs
        };
    }
}

/** `expr` if it is a struct literal (in parentheses or not), `undefined` otherwise */
export function unwrapStructLiteral( expr: TirExpr ): TirLitObjExpr | TirLitNamedObjExpr | undefined
{
    while( expr instanceof TirParentesizedExpr ) expr = expr.expr;
    return expr instanceof TirLitObjExpr || expr instanceof TirLitNamedObjExpr ? expr : undefined;
}
