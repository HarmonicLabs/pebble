import { SourceRange } from "../../../ast/Source/SourceRange";
import { _ir_apps } from "../../../IR/IRNodes/IRApp";
import { IRCase } from "../../../IR/IRNodes/IRCase";
import { IRConst } from "../../../IR/IRNodes/IRConst";
import { IRConstr } from "../../../IR/IRNodes/IRConstr";
import { IRFunc } from "../../../IR/IRNodes/IRFunc";
import { IRHoisted } from "../../../IR/IRNodes/IRHoisted";
import { IRNative } from "../../../IR/IRNodes/IRNative";
import { IRVar } from "../../../IR/IRNodes/IRVar";
import type { IRTerm } from "../../../IR/IRTerm";
import { TirBoolT } from "../types/TirNativeType/native/bool";
import { TirBytesT } from "../types/TirNativeType/native/bytes";
import { TirDataT } from "../types/TirNativeType/native/data";
import { TirIntT } from "../types/TirNativeType/native/int";
import { TirLinearMapT } from "../types/TirNativeType/native/linearMap";
import { TirLinearMapEntryT } from "../types/TirNativeType/native/linearMapEntry";
import { TirListT } from "../types/TirNativeType/native/list";
import { TirDataOptT } from "../types/TirNativeType/native/Optional/data";
import { TirSopOptT } from "../types/TirNativeType/native/Optional/sop";
import { TirStringT } from "../types/TirNativeType/native/string";
import { TirVoidT } from "../types/TirNativeType/native/void";
import { TirValueT } from "../types/TirNativeType/native/value";
import { TirArrayT } from "../types/TirNativeType/native/array";
import { TirDataStructType, TirSoPStructType } from "../types/TirStructType";
import { TirEnumType } from "../types/TirEnumType";
import { isTirType, TirType } from "../types/TirType";
import { getListTypeArg } from "../types/utils/getListTypeArg";
import { getOptTypeArg } from "../types/utils/getOptTypeArg";
import { getUnaliased } from "../types/utils/getUnaliased";
import { ITirExpr } from "./ITirExpr";
import { TirExpr } from "./TirExpr";
import { ToIRTermCtx } from "./ToIRTermCtx";

export class TirFromDataExpr
    implements ITirExpr
{
    constructor(
        public dataExpr: TirExpr,
        readonly type: TirType,
        readonly range: SourceRange
    ) {}

    toString(): string
    {
        return `fromData<${this.type.toString()}>(${this.dataExpr.toString()})`;
    }
    pretty( indent: number ): string
    {
        const singleIndent = "  ";
        const indent_base = singleIndent.repeat(indent);
        return `fromData<${this.type.toString()}>(${this.dataExpr.pretty(indent)})`;
    }

    clone(): TirExpr
    {
        return new TirFromDataExpr(
            this.dataExpr.clone(),
            this.type.clone(),
            this.range.clone()
        );
    }

    get isConstant(): boolean { return this.dataExpr.isConstant; }

    deps(): string[]
    {
        return this.dataExpr.deps();
    }

    toIR( ctx: ToIRTermCtx ): IRTerm
    {
        return _inlineFromData(
            this.type,
            this.dataExpr.toIR( ctx )
        );
    }

}

export function _inlineFromData(
    target_t: TirType,
    dataExprIR: IRTerm,
    /** BACKSTOP against recursive `runtime struct` types — see
     * `_inlineToData`; guarantees a finite, typed failure instead of an
     * endless eager expansion if an AST-layer check is ever missed. */
    _visitedSops: Set<string> = new Set()
): IRTerm
{
    const to_t = getUnaliased( target_t );

    if(
        // target type is data-encoded
        to_t instanceof TirDataStructType
        || to_t instanceof TirDataOptT
        || to_t instanceof TirDataT
    ) return dataExprIR;

    if( to_t instanceof TirLinearMapT )
    return _ir_apps(
        // linear maps only have pairs as elements
        // and we only support pairs of data (bc we only have `mkPairData`)
        IRNative.unMapData,
        dataExprIR
    );

    // LinearMapEntry is Pair<Data,Data> at runtime — no conversion needed
    if( to_t instanceof TirLinearMapEntryT ) return dataExprIR;

    // Native Value: data -> Value via `unValueData`
    if( to_t instanceof TirValueT )
    return _ir_apps(
        IRNative.unValueData,
        dataExprIR
    );

    // Native Array<T>: data -> [data] (unListData) -> Array<T>
    // for non-data element types we map elements through their fromData first.
    if( to_t instanceof TirArrayT )
    {
        const elems_t = getUnaliased( (to_t as TirArrayT).typeArg );
        const listOfDataExpr = _ir_apps( IRNative.unListData, dataExprIR );
        if( elems_t instanceof TirDataStructType
            || elems_t instanceof TirDataOptT
            || elems_t instanceof TirDataT
        ) return _ir_apps( IRNative.listToArray, listOfDataExpr );
        return _ir_apps(
            IRNative.listToArray,
            _ir_apps(
                IRNative._mkMapList,
                IRConst.listOf( elems_t )([]),
                _fromDataUplcFunc( elems_t ),
                listOfDataExpr
            )
        );
    }

    if( to_t instanceof TirListT )
    {
        const elems_t = getUnaliased( getListTypeArg( to_t )! );

        const listOfDataExpr =  _ir_apps(
            IRNative.unListData,
            dataExprIR
        );
        
        if( elems_t instanceof TirDataStructType
            || elems_t instanceof TirDataOptT
            || elems_t instanceof TirDataT
        ) return listOfDataExpr;

        return _ir_apps(
            IRNative._mkMapList,
            IRConst.listOf( elems_t )([]),
            _fromDataUplcFunc( elems_t ),
            listOfDataExpr
        );
    }

    if( to_t instanceof TirSopOptT )
    {
        // SoP optional convention: the `Some` of a SoP optional wraps RAW
        // DATA and every consumer applies `_inlineFromData` on extraction
        // (see `TirCaseExpr._sopStructToIR`) — so decoding data into an
        // optional keeps the payload AS data (decoding it here would make
        // the extraction decode twice: "unIData :: not data value").
        //
        // Case(unConstrData(data), [\idxSym fieldsSym ->
        //     Case(idxSym, [
        //         IRConstr(0, [headList(fieldsSym)]),  -- Some (payload stays data)
        //         IRConstr(1, [])                      -- None
        //     ])
        // ])
        const idxSym = Symbol("optIdx");
        const fieldsListSym = Symbol("optFields");
        return new IRCase(
            _ir_apps( IRNative.unConstrData, dataExprIR ),
            [
                new IRFunc(
                    [ idxSym, fieldsListSym ],
                    new IRCase(
                        new IRVar( idxSym ),
                        [
                            // ctor 0: Some
                            new IRConstr( 0, [
                                _ir_apps(
                                    IRNative.headList,
                                    new IRVar( fieldsListSym )
                                )
                            ]),
                            // ctor 1: None
                            new IRHoisted( new IRConstr( 1, [] ) )
                        ]
                    )
                )
            ]
        );
    }

    if( to_t instanceof TirSoPStructType )
    {
        return _inlineMultiSopConstrFromData( to_t, dataExprIR, _visitedSops );
    }

    return _ir_apps(
        _fromDataUplcFunc( to_t ),
        dataExprIR
    );
};

export function _fromDataUplcFunc(
    _target_t: TirType
): IRTerm
{
    const target_t = getUnaliased( _target_t );

    if(
        target_t instanceof TirDataT
        || target_t instanceof TirDataOptT
        || target_t instanceof TirDataStructType
    ) return IRNative._id;

    if( target_t instanceof TirIntT ) return IRNative.unIData;
    if( target_t instanceof TirEnumType ) return IRNative.unIData;
    if( target_t instanceof TirBytesT ) return IRNative.unBData;
    if( target_t instanceof TirVoidT ) return _mkUnit.clone();
    if( target_t instanceof TirBoolT ) return _boolFromData.clone();
    if( target_t instanceof TirStringT ) return _strFromData.clone();
    // Native Value: data -> Value via `unValueData`
    if( target_t instanceof TirValueT ) return IRNative.unValueData;

    if( target_t instanceof TirLinearMapT )
    // linear maps only have pairs as elements
    // and we only support pairs of data (bc we only have `mkPairData`)
    return IRNative.unMapData;

    if( target_t instanceof TirListT )
    {
        const elems_t = getUnaliased( getListTypeArg( target_t )! );

        if( elems_t instanceof TirDataStructType
            || elems_t instanceof TirDataOptT
            || elems_t instanceof TirDataT
        ) return IRNative.unListData;

        return mkMapListFromData( elems_t );
    }

    if(
        target_t instanceof TirSopOptT
        || target_t instanceof TirSoPStructType
    ) {
        return mkSopFromData( target_t );
    }

    throw new Error(
        `TirFromDataExpr: cannot convert from Data to type ${target_t.toString()}`
    );
}

// replace old numeric-arity helpers
const _unitFromDataSym = Symbol("unit");
const _mkUnit = new IRHoisted(
    new IRFunc(
        [ _unitFromDataSym ],
        IRConst.unit
    )
);

const _boolFromDataDataSym = Symbol("boolData");
// Case(unConstrData(data), [\idxSym _fieldsSym ->
//     Case(idxSym, [
//         IRConst.bool(false),  -- ctor 0 → false
//         IRConst.bool(true)    -- ctor 1 → true
//     ])
// ])
// the ledger's encoding of a boolean (PlutusTx `Bool`: `False` is the first constructor),
// the same `_boolToData` (`TirToDataExpr`) writes; any other constructor is not a boolean,
// and fails
const _boolFromDataIdxSym = Symbol("boolIdx");
const _boolFromDataFieldsSym = Symbol("boolFields_unused");
const _boolFromData = new IRHoisted( new IRFunc(
    [ _boolFromDataDataSym ], // data
    new IRCase(
        _ir_apps(
            IRNative.unConstrData,
            new IRVar( _boolFromDataDataSym )
        ),
        [
            new IRFunc(
                [ _boolFromDataIdxSym, _boolFromDataFieldsSym ],
                new IRCase(
                    new IRVar( _boolFromDataIdxSym ),
                    [
                        IRConst.bool( false ),
                        IRConst.bool( true )
                    ]
                )
            )
        ]
    )
));

const _strFromDataDataSym = Symbol("strData");
const _strFromData = new IRHoisted( new IRFunc(
    [ _strFromDataDataSym ], // data
    _ir_apps(
        IRNative.decodeUtf8,
        _ir_apps(
            IRNative.unBData,
            new IRVar( _strFromDataDataSym )
        )
    )
));

export function _inilneSingeSopConstrFromData(
    sop_t: TirSoPStructType,
    dataExprIR: IRTerm,
    _visitedSops: Set<string> = new Set()
): IRTerm
{
    if( sop_t.constructors.length !== 1 )
    throw new Error("_inilneSingeSopConstrFromData: multiple constructors");

    const constr = sop_t.constructors[0];

    if( constr.fields.length === 0 )
    return new IRHoisted( new IRConstr( 0, [] ) );

    // Case(unConstrData(data), [\_idxSym fieldsListSym -> IRConstr(0, [...fields])])
    // Single ctor, so the index is ignored — the outer Case destructures
    // the pair via a 2-arg branch and we only consume the fields list.
    const idxSym = Symbol("singleCtorIdx_unused");
    const fieldsListSym = Symbol("fieldsList");
    const mkSop = (): IRTerm =>
                new IRConstr(
                    0,
                    constr.fields.map( (field, i) => {
                        const field_t = getUnaliased( field.type );
                        if( !isTirType( field_t ) ) throw new Error("TirFromDataExpr: unreachable");

                        return _inlineFromData(
                            field_t,
                            _ir_apps(
                                IRNative.headList,
                                i === 0
                                    ? new IRVar( fieldsListSym )
                                    : _ir_apps(
                                        IRNative.dropList,
                                        IRConst.int( i ),
                                        new IRVar( fieldsListSym )
                                    )
                            ),
                            _visitedSops
                        );
                    } )
                );

    // untagged: the data is `listData( fields )`, no constructor pair
    if( sop_t.untagged )
    return _ir_apps(
        new IRFunc( [ fieldsListSym ], mkSop() ),
        _ir_apps( IRNative.unListData, dataExprIR )
    );

    return new IRCase(
        _ir_apps( IRNative.unConstrData, dataExprIR ),
        [
            new IRFunc(
                [ idxSym, fieldsListSym ],
                mkSop()
            )
        ]
    );
}

export function _inlineMultiSopConstrFromData(
    sop_t: TirSoPStructType,
    dataExprIR: IRTerm,
    _visitedSops: Set<string> = new Set()
): IRTerm
{
    // BACKSTOP: recursive runtime struct in the eager data decoder
    const key = sop_t.toTirTypeKey();
    if( _visitedSops.has( key ) )
    throw new Error(
        `recursive runtime struct '${sop_t.toString()}' cannot be decoded from data; `
        + "declare it as a `data struct` to cross the data boundary"
    );
    _visitedSops.add( key );

    try {
        if( sop_t.constructors.length <= 1 )
        return _inilneSingeSopConstrFromData( sop_t, dataExprIR, _visitedSops );

        // Case(unConstrData(data), [\idxSym fieldsListSym ->
        //     Case(idxSym, [
        //         IRConstr(0, [...fields_of_ctor_0]),
        //         IRConstr(1, [...fields_of_ctor_1]),
        //         ...
        //     ])
        // ])
        const idxSym = Symbol("ctorIdx");
        const fieldsListSym = Symbol("fieldsList");

        const continuations: IRTerm[] = sop_t.constructors.map( ( constr, constrIdx ) =>
        {
            if( constr.fields.length === 0 )
            return new IRHoisted( new IRConstr( constrIdx, [] ) );

            if( constr.fields.length === 1 ) {
                const value_t = getUnaliased( constr.fields[0].type );
                if( !isTirType( value_t ) ) throw new Error("TirFromDataExpr: unreachable");

                return new IRConstr( constrIdx, [
                    _inlineFromData(
                        value_t,
                        _ir_apps(
                            IRNative.headList,
                            new IRVar( fieldsListSym )
                        ),
                        _visitedSops
                    )
                ]);
            }

            return new IRConstr(
                constrIdx,
                constr.fields.map( ( field, i ) => {
                    const field_t = getUnaliased( field.type );
                    if( !isTirType( field_t ) ) throw new Error("TirFromDataExpr: unreachable");

                    return _inlineFromData(
                        field_t,
                        _ir_apps(
                            IRNative.headList,
                            i === 0
                                ? new IRVar( fieldsListSym )
                                : _ir_apps(
                                    IRNative.dropList,
                                    IRConst.int( i ),
                                    new IRVar( fieldsListSym )
                                )
                        ),
                        _visitedSops
                    );
                } )
            );
        });

        return new IRCase(
            _ir_apps( IRNative.unConstrData, dataExprIR ),
            [
                new IRFunc(
                    [ idxSym, fieldsListSym ],
                    new IRCase(
                        new IRVar( idxSym ),
                        continuations
                    )
                )
            ]
        );
    } finally {
        _visitedSops.delete( key );
    }
}

// new cached hoisted helpers (mirroring TirToDataExpr pattern)
const _mapListFromDataOfType: Record<string, IRHoisted> = {};
function mkMapListFromData( elems_t: TirType ): IRHoisted
{
    const key = elems_t.toTirTypeKey();
    if( _mapListFromDataOfType[key] ) return _mapListFromDataOfType[key].clone();

    const listDataSym = Symbol("mapListFromData_data");
    _mapListFromDataOfType[key] = new IRHoisted(new IRFunc(
        [ listDataSym ], // data (list data)
        _ir_apps(
            IRNative._mkMapList,
            IRConst.listOf( elems_t )([]),
            _fromDataUplcFunc( elems_t ),
            _ir_apps(
                IRNative.unListData,
                new IRVar( listDataSym ) // data
            )
        )
    ));

    return _mapListFromDataOfType[key].clone();
}

const _sopFromDataOfType: Record<string, IRHoisted> = {};
function mkSopFromData( target_t: TirSoPStructType | TirSopOptT ): IRHoisted
{
    const key = target_t.toTirTypeKey();
    if( _sopFromDataOfType[key] ) return _sopFromDataOfType[key].clone();

    const dataSym = Symbol("sop_data");
    _sopFromDataOfType[key] = new IRHoisted(
        new IRFunc(
            [ dataSym ], // data
            _inlineFromData(
                target_t,
                new IRVar( dataSym )
            )
        )
    );

    return _sopFromDataOfType[key].clone();
}