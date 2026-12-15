import { DiagnosticCategory } from "../../diagnostics/DiagnosticCategory";
import { testOptions, COMPILER_VERSION } from "../../IR/toUPLC/CompilerOptions";
import { createMemoryCompilerIoApi } from "../io/CompilerIoApi";
import { Compiler } from "../Compiler";
import { fromUtf8 } from "@harmoniclabs/uint8array-utils";
import { Application, parseUPLC, UPLCConst, UPLCTerm } from "@harmoniclabs/uplc";
import { CEKError, Machine } from "@harmoniclabs/plutus-machine";
import { DataConstr, DataI, DataList } from "@harmoniclabs/plutus-data";
import { IRApp } from "../../IR/IRNodes/IRApp";
import { IRConst } from "../../IR/IRNodes/IRConst";
import { IRDelayed } from "../../IR/IRNodes/IRDelayed";
import { IRForced } from "../../IR/IRNodes/IRForced";
import { IRFunc } from "../../IR/IRNodes/IRFunc";
import { IRNative } from "../../IR/IRNodes/IRNative";
import { IRVar } from "../../IR/IRNodes/IRVar";
import { inlineSingleUseLetBindingsAndReturnRoot } from "../../IR/toUPLC/subRoutines/inlineSingleUseLetBindingsAndReturnRoot";

async function compileExport( src: string, removeTraces: boolean = false ): Promise<UPLCTerm>
{
    const ioApi = createMemoryCompilerIoApi({
        sources: new Map([["test.pebble", fromUtf8( src )]]),
        useConsoleAsOutput: true,
    });
    const c = new Compiler( ioApi, {
        ...testOptions,
        compilerVersion: COMPILER_VERSION,
        removeTraces,
    });
    await c.export({ functionName: "main", entry: "test.pebble", root: "/" });
    const errors = c.diagnostics.filter( d => d.category === DiagnosticCategory.Error );
    if( errors.length > 0 )
        throw new Error( "compile failed: " + errors.map( d => d.toString() ).join( "\n" ) );
    return parseUPLC( ioApi.outputs.get( "out/out.flat" )! ).body;
}

describe("prologue sinking, post-guard placement, and shared tailList spines", () => {

    test("P2: fallible multi-use const after non-terminating if-assert does not float above the guard", async () => {
        const src = `
export function main( tag: int, payload: data ): int {
    if (tag == 0) {
        assert false else "guard_0";
    } else if (tag == 1) {
        assert true;
    } else {
        fail "guard_other";
    }
    const n = payload as int;
    void n;
    return n + n;
}`;
        const uplc = await compileExport( src, false );

        // Passing malformed `payload` (not an int) when tag == 0 MUST hit "guard_0"
        // BEFORE decoding `payload as int`.
        const out = Machine.eval(
            new Application(
                new Application( uplc, UPLCConst.int( 0n ) ),
                UPLCConst.data( new DataConstr( 0n, [] ) )
            )
        );
        expect( out.result ).toBeInstanceOf( CEKError );
        expect( out.logs ).toContain( "guard_0" );

        // Valid path (tag == 1, int payload) still succeeds.
        const ok = Machine.eval(
            new Application(
                new Application( uplc, UPLCConst.int( 1n ) ),
                UPLCConst.data( new DataI( 21n ) )
            )
        );
        expect( ( ok.result as any ).value ).toBe( 42n );
    });

    test("P2: fallible multi-use const after assert does not float above assert", async () => {
        const src = `
export function main( ok: boolean, payload: data ): int {
    assert ok else "assert_failed";
    const n = payload as int;
    void n;
    return n * n + n;
}`;
        const uplc = await compileExport( src, false );
        const out = Machine.eval(
            new Application(
                new Application( uplc, UPLCConst.bool( false ) ),
                UPLCConst.data( new DataList( [] ) )
            )
        );
        expect( out.result ).toBeInstanceOf( CEKError );
        expect( out.logs ).toContain( "assert_failed" );
    });

    test("P2 (branch-dup): fallible const used across if/else after assert stays inside assert guard", async () => {
        const src = `
export function main( ok: boolean, flag: boolean, payload: data ): int {
    assert ok else "guard_before_branch";
    const n = payload as int;
    if (flag) {
        return n + 1;
    } else {
        return n + 2;
    }
}`;
        const uplc = await compileExport( src, false );
        // When `ok == false` and `payload` is NOT an int, must fail with "guard_before_branch"
        // (never evaluating `unIData(payload)` before the assert).
        const out = Machine.eval(
            new Application(
                new Application(
                    new Application( uplc, UPLCConst.bool( false ) ),
                    UPLCConst.bool( true )
                ),
                UPLCConst.data( new DataList( [] ) )
            )
        );
        expect( out.result ).toBeInstanceOf( CEKError );
        expect( out.logs ).toContain( "guard_before_branch" );
        expect( Number( out.budgetSpent.cpu ) ).toBeLessThan( 1_000_000 );
    });

    test("P1: cold helper & partial builtins inside failing-guarded branch do not bloat early-reject prologue", async () => {
        const src = `
function heavyLoop( xs: List<data>, acc: int ): int {
    if (xs.isEmpty()) return acc;
    const h = xs.head() as int;
    const bonus = h == 1 ? 10 : h == 2 ? 20 : h == 3 ? 30 : h == 4 ? 40 : 0;
    return heavyLoop( xs.tail(), acc + h + bonus );
}
export function main( flag: boolean, xs: data ): int {
    assert flag else "early_reject";
    const list = xs as List<data>;
    const a = heavyLoop( list, 0 );
    const b = heavyLoop( list, 1 );
    return a + b;
}`;
        const uplc = await compileExport( src, false );
        // When flag == false, should reject immediately without running heavyLoop setup.
        const out = Machine.eval(
            new Application(
                new Application( uplc, UPLCConst.bool( false ) ),
                UPLCConst.data( new DataI( 0n ) )
            )
        );
        expect( out.result ).toBeInstanceOf( CEKError );
        expect( Number( out.budgetSpent.cpu ) ).toBeLessThan( 1_500_000 );
    });

    test("P3: multi-field Data struct extraction shares tailList spine instead of O(k^2) drops", async () => {
        const src = `
struct Big {
    Big {
        f0: int,
        f1: int,
        f2: int,
        f3: int,
        f4: int,
        f5: int,
        f6: int,
        f7: int
    }
}
export function main( d: data ): int {
    const b = d as Big;
    return b.f0 + b.f2 + b.f4 + b.f6 + b.f7;
}`;
        const uplc = await compileExport( src, true );
        const data = new DataConstr( 0n, [
            new DataI( 1n ), new DataI( 2n ), new DataI( 3n ), new DataI( 4n ),
            new DataI( 5n ), new DataI( 6n ), new DataI( 7n ), new DataI( 8n ),
        ]);
        const out = Machine.eval(
            new Application( uplc, UPLCConst.data( data ) )
        );
        expect( ( out.result as any ).value ).toBe( 1n + 3n + 5n + 7n + 8n );
        // O(k) tailList spine + dual-head-tail Case fusion runs well under 3.5M CPU
        // (quadratic 0+2+4+6+7 = 19 independent tailLists cost >4.5M CPU).
        expect( Number( out.budgetSpent.cpu ) ).toBeLessThan( 3_500_000 );
    });

    test("P5: inlineSingleUseLetBindings cancels trace-free force(delay(x)) -> x", () => {
        const x = Symbol( "x" );
        const root = new IRFunc( [ x ], new IRForced( new IRDelayed( new IRVar( x ) ) ) );
        const out = inlineSingleUseLetBindingsAndReturnRoot( root );
        expect( out ).toBeInstanceOf( IRFunc );
        expect( ( out as IRFunc ).body ).toBeInstanceOf( IRVar );
        expect( ( ( out as IRFunc ).body as IRVar ).name ).toBe( x );
    });

});
