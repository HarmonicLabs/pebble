import { Compiler } from "../../../../compiler/Compiler";
import { createMemoryCompilerIoApi } from "../../../../compiler/io/CompilerIoApi";
import { productionOptions, COMPILER_VERSION } from "../../CompilerOptions";
import { lowerPairsAndListsToCaseAndReturnRoot } from "../lowerPairsAndListsToCaseAndReturnRoot";
import { coalesceSingleBranchCasesAndReturnRoot } from "../coalesceSingleBranchCasesAndReturnRoot";
import { rewriteToCaseOverConstAndReturnRoot } from "../rewriteToCaseOverConstAndReturnRoot";
import { IRApp } from "../../../IRNodes/IRApp";
import { IRCase } from "../../../IRNodes/IRCase";
import { IRConst } from "../../../IRNodes/IRConst";
import { IRConstr } from "../../../IRNodes/IRConstr";
import { IRError } from "../../../IRNodes/IRError";
import { IRForced } from "../../../IRNodes/IRForced";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { IRNative } from "../../../IRNodes/IRNative";
import { IRVar } from "../../../IRNodes/IRVar";
import { IRTerm } from "../../../IRTerm";
import { fromUtf8 } from "@harmoniclabs/uint8array-utils";
import { parseUPLC, showUPLC, UPLCConst, UPLCTerm, Application } from "@harmoniclabs/uplc";
import { Machine, CEKConst, CEKError } from "@harmoniclabs/plutus-machine";
import { DataConstr, DataI, DataList } from "@harmoniclabs/plutus-data";

async function compileExportUplc(
    src: string,
    functionName: string,
    extraOpts: Partial<typeof productionOptions> = {}
): Promise<{ flat: Uint8Array; text: string; body: UPLCTerm }>
{
    const ioApi = createMemoryCompilerIoApi({
        sources: new Map([ [ "src/index.pebble", fromUtf8( src ) ] ]),
        useConsoleAsOutput: true,
    });
    const compiler = new Compiler( ioApi, {
        ...productionOptions,
        compilerVersion: COMPILER_VERSION,
        addMarker: false,
        removeTraces: true,
        ...extraOpts,
    });
    await compiler.export({ functionName, entry: "src/index.pebble", root: "/" });
    expect( compiler.diagnostics ).toEqual( [] );
    const flat = ioApi.outputs.get( "out/out.flat" )!;
    const prog = parseUPLC( flat );
    return { flat, text: showUPLC( prog.body ), body: prog.body };
}

function evalWithData( body: UPLCTerm, arg: DataConstr | DataList | DataI )
{
    return Machine.evalSimple( new Application( body, UPLCConst.data( arg ) ) );
}

describe("PV11 pair/list case lowering, native dropList, and void unit pushdown", () => {

    test("keeps native dropList for constant n >= 3 and drops tailList chains", async () => {
        const src = `
using { unListData, headList, unIData } = std.builtins;

export function seventh( d: data ): int {
    const xs = unListData( d );
    return unIData( headList( std.list.drop( 6, xs ) ) );
}`;
        const { text, body } = await compileExportUplc( src, "seventh" );
        expect( text ).toContain( "dropList" );
        expect( text ).not.toContain( "tailList" );

        const arg = new DataList( [ 10, 20, 30, 40, 50, 60, 77, 80 ].map( n => new DataI( n ) ) );
        const res = evalWithData( body, arg );
        expect( res ).toBeInstanceOf( CEKConst );
        expect( ( res as CEKConst ).value ).toBe( 77n );
    });

    test("lowers unConstrData dual index/fields access to PV11 case on pair (no fstPair/sndPair)", async () => {
        const src = `
using { unConstrData, headList, unIData } = std.builtins;

export function tagPlusFirst( d: data ): int {
    const c = unConstrData( d );
    return c.index + unIData( headList( c.fields ) );
}`;
        const { text, body } = await compileExportUplc( src, "tagPlusFirst" );
        expect( text ).not.toContain( "fstPair" );
        expect( text ).not.toContain( "sndPair" );

        const res = evalWithData( body, new DataConstr( 3, [ new DataI( 39 ) ] ) );
        expect( res ).toBeInstanceOf( CEKConst );
        expect( ( res as CEKConst ).value ).toBe( 42n );
    });

    test("lowers headList(tailList(xs)) and recursive head/tail scans to case on list (no tailList)", async () => {
        const src = `
using { unListData, headList, tailList, equalsData } = std.builtins;

function has( xs: List<data>, item: data ): bool {
    const h = headList( xs );
    if( equalsData( h, item ) ) return true;
    return has( tailList( xs ), item );
}

export function check( d: data ): void {
    const xs = unListData( d );
    const second = headList( tailList( xs ) );
    assert has( xs, second );
}`;
        const { text, body } = await compileExportUplc( src, "check" );
        expect( text ).not.toContain( "tailList" );
        expect( text ).not.toContain( "(constr 0" );

        const ok = evalWithData( body, new DataList( [ new DataI( 1 ), new DataI( 2 ) ] ) );
        expect( ok ).toBeInstanceOf( CEKConst );
        expect( ( ok as CEKConst ).value ).toBeUndefined();
    });

    test("merges equalsInteger 0 + equalsInteger 1 into a single case int under optimizeBindingLayout", async () => {
        const src = `
using { unConstrData, headList, unIData } = std.builtins;

export function dispatch( d: data ): void {
    const c = unConstrData( d );
    if( c.index == 0 ) {
        assert unIData( headList( c.fields ) ) == 7;
    } else {
        assert c.index == 1;
        assert c.fields.isEmpty();
    }
}`;
        const { text, body } = await compileExportUplc( src, "dispatch", {
            uplcOptimizations: {
                ...productionOptions.uplcOptimizations,
                optimizeBindingLayout: true,
            }
        });
        expect( text ).not.toContain( "fstPair" );
        expect( text ).not.toContain( "sndPair" );
        expect( text ).not.toContain( "(constr 0" );

        const r0 = evalWithData( body, new DataConstr( 0, [ new DataI( 7 ) ] ) );
        expect( r0 ).toBeInstanceOf( CEKConst );
        expect( ( r0 as CEKConst ).value ).toBeUndefined();
        const r1 = evalWithData( body, new DataConstr( 1, [] ) );
        expect( r1 ).toBeInstanceOf( CEKConst );
        expect( ( r1 as CEKConst ).value ).toBeUndefined();
        expect( evalWithData( body, new DataConstr( 2, [] ) ) ).toBeInstanceOf( CEKError );
        expect( evalWithData( body, new DataConstr( 0, [ new DataI( 8 ) ] ) ) ).toBeInstanceOf( CEKError );
    });

    test("pushes unit continuation into Constr 0 [] return leaves", () => {
        const x = Symbol( "x" );
        const inner = new IRCase( new IRVar( x ), [
            new IRConstr( 0, [] ),
            new IRError(),
        ]);
        const wrapped = new IRFunc( [ x ], new IRCase( inner, [ IRConst.unit ] ) );
        const out = rewriteToCaseOverConstAndReturnRoot( wrapped, true ) as IRFunc;
        expect( out.body ).toBeInstanceOf( IRCase );
        const c = out.body as IRCase;
        expect( c.constrTerm ).toBeInstanceOf( IRVar );
        expect( c.continuations.length ).toBe( 1 );
        expect( c.continuations[0] ).toBeInstanceOf( IRConst );
        expect( ( c.continuations[0] as IRConst ).value ).toBeUndefined();
    });

    test("does not rewrite let-bound pair when variable escapes bare", () => {
        const p = Symbol( "p" );
        const snd = Symbol( "snd" );
        const f = Symbol( "f" );
        const rhs = new IRApp( IRNative.unConstrData, new IRVar( f ) );
        const body = new IRApp( new IRApp( new IRVar( f ), new IRVar( p ) ), new IRApp( new IRVar( snd ), new IRVar( p ) ) );
        const root = new IRApp(
            new IRFunc( [ snd ], new IRApp( new IRFunc( [ p ], body ), rhs ) ),
            new IRForced( new IRForced( IRNative.sndPair ) )
        );
        const out = lowerPairsAndListsToCaseAndReturnRoot( root );
        // Outer let-bound `p` must remain an IRApp(IRFunc([p], ...), rhs) since `p` escapes bare.
        const innerLet = ( ( out as IRApp ).fn as IRFunc ).body;
        expect( innerLet ).toBeInstanceOf( IRApp );
    });

    test("coalesceSingleBranchCases does not drop eta-reduced 1-param case on an already-matched 2-field var", () => {
        const xs = Symbol( "xs" );
        const h = Symbol( "h" );
        const t = Symbol( "t" );
        const u = Symbol( "_" );
        const headFn = Symbol( "headFn" );
        const innerCase = new IRCase( new IRVar( xs ), [ new IRFunc( [ u ], new IRVar( headFn ) ) ] );
        const outerCase = new IRCase( new IRVar( xs ), [ new IRFunc( [ h, t ], innerCase ) ] );
        const root = new IRFunc( [ xs, headFn ], outerCase );
        const out = coalesceSingleBranchCasesAndReturnRoot( root ) as IRFunc;
        const outerAfter = out.body as IRCase;
        const bodyAfter = ( outerAfter.continuations[0] as IRFunc ).body;
        expect( bodyAfter ).toBeInstanceOf( IRCase );
    });
});
