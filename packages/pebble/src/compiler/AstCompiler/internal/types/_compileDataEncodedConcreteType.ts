import { AstNamedTypeExpr } from "../../../../ast/nodes/types/AstNamedTypeExpr";
import { AstRedeemerOfTypeExpr } from "../../../../ast/nodes/types/AstRedeemerOfTypeExpr";
import { _compileQualifiedNamedTypeExpr } from "./_compileQualifiedNamedTypeExpr";
import { _compileRedeemerOfTypeExpr } from "./_compileRedeemerOfTypeExpr";
import { AstVoidType, AstBooleanType, AstIntType, AstBytesType, AstNativeOptionalType, AstListType, AstLinearMapType, AstFuncType } from "../../../../ast/nodes/types/AstNativeTypeExpr";
import { AstTypeExpr } from "../../../../ast/nodes/types/AstTypeExpr";
import { DiagnosticCode } from "../../../../diagnostics/diagnosticMessages.generated";
import { TirLinearMapT } from "../../../tir/types/TirNativeType/native/linearMap";
import { TirListT } from "../../../tir/types/TirNativeType/native/list";
import { TirDataOptT } from "../../../tir/types/TirNativeType/native/Optional/data";
import { TirSopOptT } from "../../../tir/types/TirNativeType/native/Optional/sop";
import { TirType } from "../../../tir/types/TirType";
import { TirSoPStructType } from "../../../tir/types/TirStructType";
import { getUnaliased } from "../../../tir/types/utils/getUnaliased";
import { AstCompilationCtx } from "../../AstCompilationCtx";
import { getDataFuncSignature } from "./getDataFuncSignature";
import { referenceSymbol } from "../../utils/symbols";


function isOptionalTypeExpr( typeExpr: AstTypeExpr ): boolean
{
    return typeExpr instanceof AstNativeOptionalType || (
        typeExpr instanceof AstNamedTypeExpr
        && typeExpr.path.length === 0
        && typeExpr.name.text === "Optional"
    );
}

export function _compileDataEncodedConcreteType(
    ctx: AstCompilationCtx,
    typeExpr: AstTypeExpr,
    optionalsAsSop: boolean = false
): TirType | undefined
{
    if( typeExpr instanceof AstRedeemerOfTypeExpr )
        return _compileRedeemerOfTypeExpr( ctx, typeExpr );
    if( typeExpr instanceof AstVoidType ) return ctx.program.stdTypes.void;
    if( typeExpr instanceof AstBooleanType ) return ctx.program.stdTypes.bool;
    if( typeExpr instanceof AstIntType ) return ctx.program.stdTypes.int;
    if( typeExpr instanceof AstBytesType ) return ctx.program.stdTypes.bytes;
    if( typeExpr instanceof AstNativeOptionalType )
    {
        const compiledArg = _compileDataEncodedConcreteType( ctx, typeExpr.typeArg, optionalsAsSop );
        if(!(
            compiledArg
            // && compiledArg.isConcrete()
            && ( optionalsAsSop || compiledArg.hasDataEncoding() )
        )) return undefined;

        return ctx.program.getAppliedGeneric(
            optionalsAsSop ? TirSopOptT.toTirTypeKey() : TirDataOptT.toTirTypeKey(),
            [ compiledArg ]
        );
    }
    if( typeExpr instanceof AstListType )
    {
        const compiledArg = _compileDataEncodedConcreteType( ctx, typeExpr.typeArg );
        if(!(
            compiledArg
            // && compiledArg.isConcrete()
            && compiledArg.hasDataEncoding()
        )) return undefined;
        
        return ctx.program.getAppliedGeneric(
            TirListT.toTirTypeKey(),
            [ compiledArg ]
        );
    }
    if( typeExpr instanceof AstLinearMapType )
    {
        const kArg = _compileDataEncodedConcreteType( ctx, typeExpr.keyTypeArg );
        const vArg = _compileDataEncodedConcreteType( ctx, typeExpr.valTypeArg );
        if(!(
            kArg
            && vArg
            // && kArg.isConcrete()
            // && vArg.isConcrete()
            && kArg.hasDataEncoding()
            && vArg.hasDataEncoding()
        )) return undefined;

        return ctx.program.getAppliedGeneric(
            TirLinearMapT.toTirTypeKey(),
            [ kArg, vArg ]
        );
    }
    if( typeExpr instanceof AstFuncType )
    {
        // higher-order function type annotation `(a: T) => R` — see the
        // matching branch in `_compileSopEncodedConcreteType`. A function
        // value has no data encoding, but the ANNOTATION still resolves to a
        // `TirFuncT` (the same one a declaration with that signature yields).
        return getDataFuncSignature( ctx, typeExpr );
    }
    if( typeExpr instanceof AstNamedTypeExpr ) // struct, aliases and respective params
    {
        // qualified name (`Ns.Type`, `Struct.Constructor`, `Contract.State`)
        if( typeExpr.path.length > 0 )
        {
            return _compileQualifiedNamedTypeExpr(
                ctx,
                typeExpr,
                false, // prefer data encoding
                ( ctx, tyExpr ) => _compileDataEncodedConcreteType( ctx, tyExpr, optionalsAsSop )
            );
        }

        // generic type parameters take precedence: `T` in a generic function
        // body resolves directly to its TirTypeParam, leaving substitution
        // to `monomorphizeGeneric` at call time.
        const typeParam = ctx.scope.resolveTypeParam( typeExpr.name.text );
        if( typeParam ) return typeParam;

        const possibleTirNames = ctx.scope.resolveType( typeExpr.name.text );
        if( !possibleTirNames ) return ctx.error(
            DiagnosticCode._0_is_not_defined,
            typeExpr.name.range, typeExpr.name.text
        );
        referenceSymbol( ctx.program, typeExpr.name.range, possibleTirNames.symbol );

        if( possibleTirNames.isGeneric )
        {
            // Generic named type with explicit type-args, e.g. `List<int>` —
            // compile each arg and apply the generic.
            if( typeExpr.tyArgs.length === 0 ) return ctx.error(
                DiagnosticCode._0_is_not_defined,
                typeExpr.name.range, typeExpr.name.text
            );
            const isOptionalGeneric = possibleTirNames.sopTirName === TirSopOptT.toTirTypeKey();
            const genericKey = ( optionalsAsSop && isOptionalGeneric )
                ? possibleTirNames.sopTirName
                : ( possibleTirNames.dataTirName ?? possibleTirNames.sopTirName );
            const holdsValues =
                genericKey === TirListT.toTirTypeKey()
                || genericKey === TirLinearMapT.toTirTypeKey();
            const arity = ctx.program.getGenericArity( genericKey );
            if( typeof arity === "number" && typeExpr.tyArgs.length !== arity ) return ctx.error(
                DiagnosticCode.Generic_type_0_requires_1_type_argument_s,
                typeExpr.name.range, typeExpr.name.text, arity.toString()
            );
            const compiledArgs: import("../../../tir/types/TirType").TirType[] = [];
            for( const aExpr of typeExpr.tyArgs )
            {
                const a = _compileDataEncodedConcreteType(
                    ctx,
                    aExpr,
                    holdsValues && isOptionalTypeExpr( aExpr ) ? false : optionalsAsSop
                );
                if( !a ) return undefined;
                // a `List` or a `LinearMap` holds UPLC values, in a signature too:
                // a runtime struct, which a parameter may be, is not one
                if(
                    holdsValues
                    && getUnaliased( a ) instanceof TirSoPStructType
                ) return ctx.error(
                    DiagnosticCode.A_0_holds_plain_values_and_1_is_a_runtime_struct_which_has_no_data_encoding_Declare_it_as_a_data_struct_or_keep_such_values_in_a_recursive_runtime_struct,
                    aExpr.range, typeExpr.name.text, a.toString()
                );
                compiledArgs.push( a );
            }
            const applied = ctx.program.getAppliedGeneric(
                genericKey,
                compiledArgs
            );
            // a runtime-only (`runtime struct`) generic has no data encoding:
            // its application must not silently pass in a strictly-data
            // position (struct fields, datum/redeemer). In a function
            // SIGNATURE position (`optionalsAsSop`) the runtime encoding is
            // allowed, matching non-generic runtime structs.
            if( applied instanceof TirSoPStructType && !optionalsAsSop ) return undefined;
            return applied;
        }

        // named user types resolve to their DATA encoding. A runtime-only
        // type (`runtime struct`) has none: in a function SIGNATURE position
        // (`optionalsAsSop`) it resolves to its SoP type — so runtime
        // structs can be passed to / returned from functions — while in a
        // strictly-data position (struct fields, datum/redeemer) it stays
        // unresolvable, which is what marks the container non-data-encodable.
        if( typeof possibleTirNames.dataTirName !== "string" )
        {
            if( !optionalsAsSop ) return undefined;
            return ctx.program.types.get( possibleTirNames.sopTirName );
        }

        return ctx.program.types.get( possibleTirNames.dataTirName );
    }

    const tsEnsureExhautstiveCheck: never = typeExpr;
    console.error( typeExpr );
    throw new Error("unreachable::AstCompiler::_compileDataEncodedConcreteType");
}