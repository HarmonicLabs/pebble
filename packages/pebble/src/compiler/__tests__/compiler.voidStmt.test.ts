import { testOptions, COMPILER_VERSION } from "../../IR/toUPLC/CompilerOptions";
import { createMemoryCompilerIoApi } from "../io/CompilerIoApi";
import { Compiler } from "../Compiler";
import { fromUtf8 } from "@harmoniclabs/uint8array-utils";
import { Application, parseUPLC, prettyUPLC, UPLCConst, UPLCTerm } from "@harmoniclabs/uplc";
import { DataB, DataConstr, DataI, DataList } from "@harmoniclabs/plutus-data";
import { CEKError, Machine } from "@harmoniclabs/plutus-machine";

async function compileExport(
    src: string,
    functionName: string,
    removeTraces: boolean = false
): Promise<UPLCTerm>
{
    const ioApi = createMemoryCompilerIoApi({
        sources: new Map([[ "test.pebble", fromUtf8( src ) ]]),
        useConsoleAsOutput: true,
    });
    const compiler = new Compiler( ioApi, { ...testOptions, removeTraces, compilerVersion: COMPILER_VERSION } );
    await compiler.export({ functionName, entry: "test.pebble", root: "/" });
    expect( compiler.diagnostics.map( d => d.toString() ) ).toEqual( [] );
    const flat = ioApi.outputs.get( "out/out.flat" );
    expect( flat ).toBeInstanceOf( Uint8Array );
    return parseUPLC( flat! ).body;
}

function evalApplied( fnTerm: UPLCTerm, ...args: UPLCTerm[] )
{
    let term = fnTerm;
    for( const a of args ) term = new Application( term, a );
    return Machine.eval( term );
}

describe( "VoidStmt (void <expr>;)", () => {

    test( "void (d as int); fails on non-int data, succeeds on int data, and emits no equalsInteger", async () => {
        const src = `
function checkInt( d: data ): int {
    void (d as int);
    return 42;
}`;
        const term = await compileExport( src, "checkInt" );
        const pretty = prettyUPLC( term, 2 );

        // Must retain unIData strictly and NOT emit any equalsInteger / chooseUnit workaround
        expect( pretty ).toContain( "unIData" );
        expect( pretty ).not.toContain( "equalsInteger" );
        expect( pretty ).not.toContain( "chooseUnit" );

        // Int data succeeds and returns 42
        const ok = evalApplied( term, UPLCConst.data( new DataI( 7 ) ) );
        expect( ok.result ).not.toBeInstanceOf( CEKError );
        expect( ( ok.result as any ).value ).toBe( BigInt( 42 ) );

        // Non-int data (bytes) must fail via unIData
        const bad = evalApplied( term, UPLCConst.data( new DataB( new Uint8Array([ 1, 2 ]) ) ) );
        expect( bad.result ).toBeInstanceOf( CEKError );
    });

    test( "void pureExpr; is eliminated with zero runtime cost", async () => {
        const srcWithVoid = `
function f( x: int ): int {
    void (1 + 2);
    void (x + 10);
    return x;
}`;
        const srcPlain = `
function f( x: int ): int {
    return x;
}`;
        const termWithVoid = await compileExport( srcWithVoid, "f" );
        const termPlain = await compileExport( srcPlain, "f" );

        const prettyWithVoid = prettyUPLC( termWithVoid, 2 );
        expect( prettyWithVoid ).not.toContain( "addInteger" );
        expect( prettyWithVoid ).toBe( prettyUPLC( termPlain, 2 ) );

        const res = evalApplied( termWithVoid, UPLCConst.int( 99 ) );
        expect( ( res.result as any ).value ).toBe( BigInt( 99 ) );
    });

    test( "void-only helper strips return-value construction while preserving assert, trace, and fallible casts", async () => {
        const src = `
struct Result {
    doubled: int,
    tag: bytes
}

function validateAndBuild( d: data ): Result {
    const n = d as int;
    trace "checking";
    assert n > 0;
    return Result{ doubled: n * 3, tag: #deadbeef };
}

function main( d: data ): void {
    void validateAndBuild( d );
}`;
        const term = await compileExport( src, "main" );
        const pretty = prettyUPLC( term, 2 );

        // Return-value construction (`constrData`, `multiplyInteger`, `#deadbeef`) must be DCE'd away
        expect( pretty ).not.toContain( "constrData" );
        expect( pretty ).not.toContain( "multiplyInteger" );
        expect( pretty ).not.toContain( "deadbeef" );

        // Valid positive int succeeds and logs trace
        const ok = evalApplied( term, UPLCConst.data( new DataI( 5 ) ) );
        expect( ok.result ).not.toBeInstanceOf( CEKError );
        expect( ok.logs ).toContain( "checking" );

        // Zero fails the assert (after tracing)
        const failAssert = evalApplied( term, UPLCConst.data( new DataI( 0 ) ) );
        expect( failAssert.result ).toBeInstanceOf( CEKError );
        expect( failAssert.logs ).toContain( "checking" );

        // Non-int data fails the `d as int` cast
        const failCast = evalApplied( term, UPLCConst.data( new DataB( new Uint8Array([ 0xff ]) ) ) );
        expect( failCast.result ).toBeInstanceOf( CEKError );
    });

    test( "transitive void-only callees both strip return-value computation", async () => {
        const src = `
function inner( d: data ): int {
    const n = d as int;
    assert n > 10;
    return n * 7;
}

function outer( d: data ): int {
    return inner( d ) + 1;
}

function main( d: data ): void {
    void outer( d );
}`;
        const term = await compileExport( src, "main" );
        const pretty = prettyUPLC( term, 2 );

        // Both outer's `+ 1` and inner's `* 7` should be stripped
        expect( pretty ).not.toContain( "multiplyInteger" );
        expect( pretty ).not.toContain( "addInteger" );

        expect( evalApplied( term, UPLCConst.data( new DataI( 20 ) ) ).result ).not.toBeInstanceOf( CEKError );
        expect( evalApplied( term, UPLCConst.data( new DataI( 5 ) ) ).result ).toBeInstanceOf( CEKError );
        expect( evalApplied( term, UPLCConst.data( new DataB( new Uint8Array([]) ) ) ).result ).toBeInstanceOf( CEKError );
    });

    test( "dual-use helper (called in both void and value positions) preserves full return value", async () => {
        const src = `
function helper( d: data ): int {
    const n = d as int;
    assert n > 0;
    return n * 2;
}

function main( a: data, b: data ): int {
    void helper( a );
    const r = helper( b );
    return r + 1;
}`;
        const term = await compileExport( src, "main" );

        // Both valid: returns (10 * 2) + 1 = 21
        const ok = evalApplied( term, UPLCConst.data( new DataI( 3 ) ), UPLCConst.data( new DataI( 10 ) ) );
        expect( ok.result ).not.toBeInstanceOf( CEKError );
        expect( ( ok.result as any ).value ).toBe( BigInt( 21 ) );

        // First arg invalid -> void call MUST still fail
        const badFirst = evalApplied( term, UPLCConst.data( new DataI( 0 ) ), UPLCConst.data( new DataI( 10 ) ) );
        expect( badFirst.result ).toBeInstanceOf( CEKError );

        // Second arg invalid -> value call MUST still fail
        const badSecond = evalApplied( term, UPLCConst.data( new DataI( 3 ) ), UPLCConst.data( new DataB( new Uint8Array([ 1 ]) ) ) );
        expect( badSecond.result ).toBeInstanceOf( CEKError );
    });

    test( "recursive void-only helper validates all elements and strips unused accumulator/return value", async () => {
        const src = `
function validateAllInts( xs: List<data> ): int {
    if( xs.isEmpty() ) return 0;
    const n = xs.head() as int;
    assert n >= 0;
    return validateAllInts( xs.tail() );
}

function main( d: data ): void {
    const xs = d as List<data>;
    void validateAllInts( xs );
}`;
        const term = await compileExport( src, "main" );

        const validList = UPLCConst.data( new DataList([ new DataI( 1 ), new DataI( 2 ), new DataI( 0 ) ]) );
        expect( evalApplied( term, validList ).result ).not.toBeInstanceOf( CEKError );

        const emptyList = UPLCConst.data( new DataList([]) );
        expect( evalApplied( term, emptyList ).result ).not.toBeInstanceOf( CEKError );

        // Negative integer in list must fail assert
        const negList = UPLCConst.data( new DataList([ new DataI( 1 ), new DataI( -1 ) ]) );
        expect( evalApplied( term, negList ).result ).toBeInstanceOf( CEKError );

        // Non-int element in list must fail `as int`
        const badElemList = UPLCConst.data( new DataList([ new DataI( 1 ), new DataB( new Uint8Array([ 9 ]) ) ]) );
        expect( evalApplied( term, badElemList ).result ).toBeInstanceOf( CEKError );
    });

    test( "local const void-only helper strips return value and enforces assertions", async () => {
        const src = `
function main( d: data ): int {
    const check = ( x: data ): int => {
        const n = x as int;
        assert n > 0;
        return n * 99;
    };
    void check( d );
    return 1;
}`;
        const term = await compileExport( src, "main" );
        expect( prettyUPLC( term, 2 ) ).not.toContain( "multiplyInteger" );

        const ok = evalApplied( term, UPLCConst.data( new DataI( 4 ) ) );
        expect( ( ok.result as any ).value ).toBe( BigInt( 1 ) );

        const bad = evalApplied( term, UPLCConst.data( new DataI( 0 ) ) );
        expect( bad.result ).toBeInstanceOf( CEKError );
    });

    test( "void statement works inside contract methods", async () => {
        const src = `
contract VoidCheck {
    spend check() {
        const { tx } = context;
        void (tx.fee + 1);
        void (tx.hash.length());
        assert tx.fee >= 0;
    }
}`;
        const ioApi = createMemoryCompilerIoApi({
            sources: new Map([[ "test.pebble", fromUtf8( src ) ]]),
            useConsoleAsOutput: true,
        });
        const compiler = new Compiler( ioApi, { ...testOptions, compilerVersion: COMPILER_VERSION } );
        await compiler.compile({ entry: "test.pebble", root: "/" });
        expect( compiler.diagnostics.map( d => d.toString() ) ).toEqual( [] );
        expect( ioApi.outputs.get( "out/out.flat" ) ).toBeInstanceOf( Uint8Array );
    });

    test( "void calling a void-returning function preserves side effects without chooseUnit", async () => {
        const src = `
function assertPos( d: data ): void {
    const n = d as int;
    assert n > 0;
}

function main( a: data, b: data ): void {
    void assertPos( a );
    void assertPos( b );
}`;
        const term = await compileExport( src, "main" );
        expect( prettyUPLC( term, 2 ) ).not.toContain( "chooseUnit" );

        expect( evalApplied( term, UPLCConst.data( new DataI( 1 ) ), UPLCConst.data( new DataI( 2 ) ) ).result ).not.toBeInstanceOf( CEKError );
        expect( evalApplied( term, UPLCConst.data( new DataI( 0 ) ), UPLCConst.data( new DataI( 2 ) ) ).result ).toBeInstanceOf( CEKError );
        expect( evalApplied( term, UPLCConst.data( new DataI( 1 ) ), UPLCConst.data( new DataI( -5 ) ) ).result ).toBeInstanceOf( CEKError );
    });

    test( "void statement preserves evaluation order with traces", async () => {
        const src = `
function step( d: data, msg: bytes ): int {
    void (d as int);
    trace msg;
    return 123;
}

function main( a: data, b: data ): void {
    void step( a, "first" );
    void step( b, "second" );
}`;
        const term = await compileExport( src, "main" );
        const ok = evalApplied( term, UPLCConst.data( new DataI( 1 ) ), UPLCConst.data( new DataI( 2 ) ) );
        expect( ok.result ).not.toBeInstanceOf( CEKError );
        expect( ok.logs ).toEqual([ "first", "second" ]);

        // Second fails before logging "second", after logging "first"
        const failSecond = evalApplied(
            term,
            UPLCConst.data( new DataI( 1 ) ),
            UPLCConst.data( new DataConstr( 0, [] ) )
        );
        expect( failSecond.result ).toBeInstanceOf( CEKError );
        expect( failSecond.logs ).toEqual([ "first" ]);
    });

    test( "exported helper called only via void inside another function keeps its return type", async () => {
        const src = `
export function compute( n: int ): int {
    assert n > 0;
    return n * 5;
}

export function caller( n: int ): void {
    void compute( n );
}`;
        // Exporting `compute` directly must still return `n * 5`
        const term = await compileExport( src, "compute" );
        const res = evalApplied( term, UPLCConst.int( 6 ) );
        expect( res.result ).not.toBeInstanceOf( CEKError );
        expect( ( res.result as any ).value ).toBe( BigInt( 30 ) );
    });

    test( "void works with bytes, List<data>, LinearMap<data, data>, and unConstrData checks", async () => {
        const src = `
using { unConstrData } = std.builtins;

function checkAll( a: data, b: data, c: data, d: data ): void {
    void (a as bytes);
    void (b as List<data>);
    void (c as LinearMap<data, data>);
    void unConstrData( d );
}`;
        const term = await compileExport( src, "checkAll" );
        const pretty = prettyUPLC( term, 2 );
        expect( pretty ).toContain( "unBData" );
        expect( pretty ).toContain( "unListData" );
        expect( pretty ).toContain( "unMapData" );
        expect( pretty ).toContain( "unConstrData" );
        expect( pretty ).not.toContain( "equalsByteString" );
        expect( pretty ).not.toContain( "nullList" );

        const { DataMap } = require("@harmoniclabs/plutus-data");
        const okBytes = UPLCConst.data( new DataB( new Uint8Array([ 1, 2 ]) ) );
        const okList = UPLCConst.data( new DataList([]) );
        const okMap = UPLCConst.data( new DataMap([]) );
        const okConstr = UPLCConst.data( new DataConstr( 0, [] ) );
        const badInt = UPLCConst.data( new DataI( 7 ) );

        expect( evalApplied( term, okBytes, okList, okMap, okConstr ).result ).not.toBeInstanceOf( CEKError );
        expect( evalApplied( term, badInt, okList, okMap, okConstr ).result ).toBeInstanceOf( CEKError );
        expect( evalApplied( term, okBytes, badInt, okMap, okConstr ).result ).toBeInstanceOf( CEKError );
        expect( evalApplied( term, okBytes, okList, badInt, okConstr ).result ).toBeInstanceOf( CEKError );
        expect( evalApplied( term, okBytes, okList, okMap, badInt ).result ).toBeInstanceOf( CEKError );
    });

    test( "void v forces a fallible const before a conditional branch that skips v", async () => {
        const src = `
export function main( flag: data, xs: data ): int {
    const v = (xs as List<data>).head();
    void v;
    if ((flag as int) == 0) {
        return 99;
    } else {
        return v as int;
    }
}`;
        const term = await compileExport( src, "main" );
        // flag == 0 skips the else branch, but `void v;` must still force `head()` on empty list!
        const emptyList = UPLCConst.data( new DataList([]) );
        const nonEmpty = UPLCConst.data( new DataList([ new DataI( 42 ) ]) );
        const badHead = UPLCConst.data( new DataList([ new DataB( new Uint8Array([ 1 ]) ) ]) );

        expect( evalApplied( term, UPLCConst.data( new DataI( 0 ) ), emptyList ).result ).toBeInstanceOf( CEKError );
        expect( ( evalApplied( term, UPLCConst.data( new DataI( 0 ) ), badHead ).result as any ).value ).toBe( BigInt( 99 ) );
        expect( ( evalApplied( term, UPLCConst.data( new DataI( 1 ) ), nonEmpty ).result as any ).value ).toBe( BigInt( 42 ) );
        expect( evalApplied( term, UPLCConst.data( new DataI( 1 ) ), emptyList ).result ).toBeInstanceOf( CEKError );
    });
});
