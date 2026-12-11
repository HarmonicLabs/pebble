import { IRNativeTag } from "../../IRNodes/IRNative/IRNativeTag";
import { IRTerm } from "../../IRTerm";
import { irMeta } from "../../sourceMap/irRanges";

/**
 * Exact argument arity for Plutus V1/V2/V3 builtins (after any required `force`s).
 *
 * Applying `k < arity` eager-safe arguments to any builtin in UPLC NEVER executes
 * the builtin and NEVER fails — it solely constructs a `CEKBuiltin` partial
 * application value. (`trace` is excluded deliberately to avoid perturbing
 * trace ordering / sourceMap tracePoints.)
 */
export const BUILTIN_ARITY: ReadonlyMap<IRNativeTag, number> = new Map<IRNativeTag, number>([
    // integers
    [ IRNativeTag.addInteger, 2 ],
    [ IRNativeTag.subtractInteger, 2 ],
    [ IRNativeTag.multiplyInteger, 2 ],
    [ IRNativeTag.divideInteger, 2 ],
    [ IRNativeTag.quotientInteger, 2 ],
    [ IRNativeTag.remainderInteger, 2 ],
    [ IRNativeTag.modInteger, 2 ],
    [ IRNativeTag.equalsInteger, 2 ],
    [ IRNativeTag.lessThanInteger, 2 ],
    [ IRNativeTag.lessThanEqualInteger, 2 ],
    // bytestrings
    [ IRNativeTag.appendByteString, 2 ],
    [ IRNativeTag.consByteString, 2 ],
    [ IRNativeTag.sliceByteString, 3 ],
    [ IRNativeTag.lengthOfByteString, 1 ],
    [ IRNativeTag.indexByteString, 2 ],
    [ IRNativeTag.equalsByteString, 2 ],
    [ IRNativeTag.lessThanByteString, 2 ],
    [ IRNativeTag.lessThanEqualsByteString, 2 ],
    // hashes & crypto
    [ IRNativeTag.sha2_256, 1 ],
    [ IRNativeTag.sha3_256, 1 ],
    [ IRNativeTag.blake2b_256, 1 ],
    [ IRNativeTag.blake2b_224, 1 ],
    [ IRNativeTag.keccak_256, 1 ],
    [ IRNativeTag.ripemd_160, 1 ],
    [ IRNativeTag.verifyEd25519Signature, 3 ],
    [ IRNativeTag.verifyEcdsaSecp256k1Signature, 3 ],
    [ IRNativeTag.verifySchnorrSecp256k1Signature, 3 ],
    // strings
    [ IRNativeTag.appendString, 2 ],
    [ IRNativeTag.equalsString, 2 ],
    [ IRNativeTag.encodeUtf8, 1 ],
    [ IRNativeTag.decodeUtf8, 1 ],
    // control / lists / pairs / data
    [ IRNativeTag.strictIfThenElse, 3 ],
    [ IRNativeTag.chooseUnit, 2 ],
    [ IRNativeTag.fstPair, 1 ],
    [ IRNativeTag.sndPair, 1 ],
    [ IRNativeTag.strictChooseList, 3 ],
    [ IRNativeTag.mkCons, 2 ],
    [ IRNativeTag.headList, 1 ],
    [ IRNativeTag.tailList, 1 ],
    [ IRNativeTag.nullList, 1 ],
    [ IRNativeTag.chooseData, 6 ],
    [ IRNativeTag.constrData, 2 ],
    [ IRNativeTag.mapData, 1 ],
    [ IRNativeTag.listData, 1 ],
    [ IRNativeTag.iData, 1 ],
    [ IRNativeTag.bData, 1 ],
    [ IRNativeTag.unConstrData, 1 ],
    [ IRNativeTag.unMapData, 1 ],
    [ IRNativeTag.unListData, 1 ],
    [ IRNativeTag.unIData, 1 ],
    [ IRNativeTag.unBData, 1 ],
    [ IRNativeTag.equalsData, 2 ],
    [ IRNativeTag.mkPairData, 2 ],
    [ IRNativeTag.mkNilData, 1 ],
    [ IRNativeTag.mkNilPairData, 1 ],
    [ IRNativeTag.serialiseData, 1 ],
    // BLS12-381
    [ IRNativeTag.bls12_381_G1_add, 2 ],
    [ IRNativeTag.bls12_381_G1_neg, 1 ],
    [ IRNativeTag.bls12_381_G1_scalarMul, 2 ],
    [ IRNativeTag.bls12_381_G1_equal, 2 ],
    [ IRNativeTag.bls12_381_G1_compress, 1 ],
    [ IRNativeTag.bls12_381_G1_uncompress, 1 ],
    [ IRNativeTag.bls12_381_G1_hashToGroup, 2 ],
    [ IRNativeTag.bls12_381_G2_add, 2 ],
    [ IRNativeTag.bls12_381_G2_neg, 1 ],
    [ IRNativeTag.bls12_381_G2_scalarMul, 2 ],
    [ IRNativeTag.bls12_381_G2_equal, 2 ],
    [ IRNativeTag.bls12_381_G2_compress, 1 ],
    [ IRNativeTag.bls12_381_G2_uncompress, 1 ],
    [ IRNativeTag.bls12_381_G2_hashToGroup, 2 ],
    [ IRNativeTag.bls12_381_millerLoop, 2 ],
    [ IRNativeTag.bls12_381_mulMlResult, 2 ],
    [ IRNativeTag.bls12_381_finalVerify, 2 ],
    // bitwise & Plomin/Chang2
    [ IRNativeTag.integerToByteString, 3 ],
    [ IRNativeTag.byteStringToInteger, 2 ],
    [ IRNativeTag.andByteString, 3 ],
    [ IRNativeTag.orByteString, 3 ],
    [ IRNativeTag.xorByteString, 3 ],
    [ IRNativeTag.complementByteString, 1 ],
    [ IRNativeTag.readBit, 2 ],
    [ IRNativeTag.writeBits, 3 ],
    [ IRNativeTag.replicateByte, 2 ],
    [ IRNativeTag.shiftByteString, 2 ],
    [ IRNativeTag.rotateByteString, 2 ],
    [ IRNativeTag.countSetBits, 1 ],
    [ IRNativeTag.findFirstSetBit, 1 ],
    [ IRNativeTag.expModInteger, 3 ],
    [ IRNativeTag.dropList, 2 ],
    [ IRNativeTag.lengthOfArray, 1 ],
    [ IRNativeTag.listToArray, 1 ],
    [ IRNativeTag.indexArray, 2 ],
    [ IRNativeTag.bls12_381_G1_multiScalarMul, 2 ],
    [ IRNativeTag.bls12_381_G2_multiScalarMul, 2 ],
    [ IRNativeTag.insertCoin, 4 ],
    [ IRNativeTag.lookupCoin, 3 ],
    [ IRNativeTag.unionValue, 2 ],
    [ IRNativeTag.valueContains, 2 ],
    [ IRNativeTag.valueData, 1 ],
    [ IRNativeTag.unValueData, 1 ],
    [ IRNativeTag.scaleValue, 2 ],
]);

/**
 * Builtins that are total on well-typed inputs (never fail with CEKError),
 * so saturated applications can safely be reordered, dropped if unused, or
 * inlined into strict single-use sites.
 */
export const TOTAL_BUILTINS: ReadonlySet<IRNativeTag> = new Set<IRNativeTag>([
    IRNativeTag.addInteger,
    IRNativeTag.subtractInteger,
    IRNativeTag.multiplyInteger,
    IRNativeTag.equalsInteger,
    IRNativeTag.lessThanInteger,
    IRNativeTag.lessThanEqualInteger,
    IRNativeTag.appendByteString,
    IRNativeTag.sliceByteString,
    IRNativeTag.lengthOfByteString,
    IRNativeTag.equalsByteString,
    IRNativeTag.lessThanByteString,
    IRNativeTag.lessThanEqualsByteString,
    IRNativeTag.sha2_256,
    IRNativeTag.sha3_256,
    IRNativeTag.blake2b_256,
    IRNativeTag.blake2b_224,
    IRNativeTag.keccak_256,
    IRNativeTag.ripemd_160,
    IRNativeTag.appendString,
    IRNativeTag.equalsString,
    IRNativeTag.encodeUtf8,
    IRNativeTag.nullList,
    IRNativeTag.constrData,
    IRNativeTag.mapData,
    IRNativeTag.listData,
    IRNativeTag.iData,
    IRNativeTag.bData,
    IRNativeTag.equalsData,
    IRNativeTag.mkPairData,
    IRNativeTag.mkNilData,
    IRNativeTag.mkNilPairData,
    IRNativeTag.serialiseData,
    IRNativeTag.bls12_381_G1_add,
    IRNativeTag.bls12_381_G1_neg,
    IRNativeTag.bls12_381_G1_scalarMul,
    IRNativeTag.bls12_381_G1_equal,
    IRNativeTag.bls12_381_G1_compress,
    IRNativeTag.bls12_381_G2_add,
    IRNativeTag.bls12_381_G2_neg,
    IRNativeTag.bls12_381_G2_scalarMul,
    IRNativeTag.bls12_381_G2_equal,
    IRNativeTag.bls12_381_G2_compress,
    IRNativeTag.bls12_381_millerLoop,
    IRNativeTag.bls12_381_mulMlResult,
    IRNativeTag.bls12_381_finalVerify,
    IRNativeTag.byteStringToInteger,
    IRNativeTag.andByteString,
    IRNativeTag.orByteString,
    IRNativeTag.xorByteString,
    IRNativeTag.complementByteString,
    IRNativeTag.shiftByteString,
    IRNativeTag.rotateByteString,
    IRNativeTag.countSetBits,
    IRNativeTag.findFirstSetBit,
    IRNativeTag.dropList,
    IRNativeTag.lengthOfArray,
    IRNativeTag.listToArray,
    IRNativeTag.lookupCoin,
    IRNativeTag.valueContains,
    IRNativeTag.valueData,
    IRNativeTag._increment,
    IRNativeTag._decrement,
    IRNativeTag._isZero,
    IRNativeTag._not,
]);

export function hasTracePoints( t: IRTerm ): boolean
{
    return Boolean( irMeta( t ).tracePoints?.length );
}

export function subtreeHasTracePoints( root: IRTerm ): boolean
{
    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const t = stack.pop()!;
        if( hasTracePoints( t ) ) return true;
        for( const c of t.children() ) stack.push( c );
    }
    return false;
}
