import { testOptions, COMPILER_VERSION } from "../../IR/toUPLC/CompilerOptions";
import { createMemoryCompilerIoApi } from "../io/CompilerIoApi";
import { Compiler } from "../Compiler";
import { fromUtf8 } from "@harmoniclabs/uint8array-utils";
import { parseUPLC, UPLCConst, Application, UPLCTerm } from "@harmoniclabs/uplc";
import { CEKError, Machine } from "@harmoniclabs/plutus-machine";
import { DataB, DataConstr, DataI } from "@harmoniclabs/plutus-data";

// BUG 97 — a `const` of a single-constructor data struct, bound to a call, evaluated the call
// twice when one of its fields was read (`v.n`) and the `const` itself was used as well:
// returned, put in another value, passed to a function. The fields were read from a copy of
// the initializer instead of from the variable, so the call ran once for the fields and once
// for the variable; bound to a struct literal, a call in the literal ran twice the same way.
// Each case below runs one costly call (`heavy`, 100 BLAKE2b-256 hashes); a method that runs
// it twice costs twice the steps of `once`, which runs it once.

const COMMON = `
struct Pair { Pair { a: bytes, n: int } }
struct Wrap { Wrap { inner: Pair, k: int } }
runtime struct RPair { RPair { a: bytes, n: int } }

function heavy( b: bytes ): bytes { let h = b; for( let i = 0; i < 100; i = i + 1 ) { h = std.crypto.blake2b_256( h ); } return h; }
function vouched( p: Pair ): Pair { assert heavy( p.a ).length() == 32; return p; }
function vouchedWrap( w: Wrap ): Wrap { assert heavy( w.inner.a ).length() == 32; return w; }
function vouchedR( p: Pair ): RPair { assert heavy( p.a ).length() == 32; return RPair{ a: p.a, n: p.n }; }
function isLong( q: Pair ): boolean { return q.a.length() == 32; }

function through( p: Pair ): Pair { const v = vouched( p ); assert v.n >= 0; return v; }
function throughOpt( p: Pair ): Optional<Pair> { const v = vouched( p ); assert v.n >= 0; return Some{ value: v }; }
function throughWrap( p: Pair ): Wrap { const v = vouched( p ); assert v.n >= 0; return Wrap{ inner: v, k: 1 }; }
function throughClosure( p: Pair ): Pair { const v = vouched( p ); const f = ( x: int ): int => v.n + x; assert f( 0 ) >= 0; return v; }
function throughLet( p: Pair ): Pair { let v = vouched( p ); assert v.n >= 0; return v; }
function throughCheck( p: Pair ): boolean { const v = vouched( p ); assert v.n >= 0; return isLong( v ); }
function throughNested( p: Pair ): Wrap { const v = vouchedWrap( Wrap{ inner: p, k: 1 } ); assert v.inner.n >= 0; return v; }
function throughTwo( p: Pair ): Pair { const v = vouched( p ); assert v.n >= 0 && v.a.length() == 32; return v; }
function throughDestr( p: Pair ): Pair { const v = vouched( p ); const Pair{ n: m } = v; assert m >= 0; return v; }
function throughR( p: Pair ): RPair { const v = vouchedR( p ); assert v.n >= 0; return v; }
function throughOther( p: Pair ): int { const v = vouched( p ); assert v.n >= 0; return v.n; }
function throughNoField( p: Pair ): Pair { const v = vouched( p ); return v; }
function literal( p: Pair ): Pair { const v = Pair{ a: heavy( p.a ), n: p.n }; assert v.a.length() == 32; return v; }
function literalField( p: Pair ): int { const v = Pair{ a: heavy( p.a ), n: p.n }; assert v.a.length() == 32; return v.n; }
`;

/** the methods of the contract, in order: their index is the redeemer's constructor */
const METHODS: [ name: string, body: string ][] = [
    [ "once",         "const v = vouched( p ); assert v.n >= 0;" ],
    [ "passedOn",     "assert through( p ).a.length() == 32;" ],
    [ "optional",     "const Some{ value: w } = throughOpt( p ); assert w.a.length() == 32;" ],
    [ "wrapped",      "assert throughWrap( p ).inner.a.length() == 32;" ],
    [ "closure",      "assert throughClosure( p ).a.length() == 32;" ],
    [ "letVar",       "assert throughLet( p ).a.length() == 32;" ],
    [ "passedToFn",   "assert throughCheck( p );" ],
    [ "nested",       "assert throughNested( p ).inner.a.length() == 32;" ],
    [ "twoFields",    "assert throughTwo( p ).a.length() == 32;" ],
    [ "destructured", "assert throughDestr( p ).a.length() == 32;" ],
    [ "sopStruct",    "assert throughR( p ).a.length() == 32;" ],
    [ "otherValue",   "assert throughOther( p ) >= 0;" ],
    [ "noField",      "assert throughNoField( p ).a.length() == 32;" ],
    [ "literal",      "assert literal( p ).n >= 0;" ],
    [ "literalField", "assert literalField( p ) >= 0;" ],
];

const SOURCE = COMMON + `
contract EvaluatedOnce {
${ METHODS.map(([ name, body ]) => `    withdraw ${name}( p: Pair ) { ${body} }`).join( "\n" ) }
}
`;

async function compileContract( src: string ): Promise<UPLCTerm>
{
    const ioApi = createMemoryCompilerIoApi({
        sources: new Map([ [ "main.pebble", fromUtf8( src ) ] ]),
        useConsoleAsOutput: false,
    });
    const c = new Compiler( ioApi, { ...testOptions, compilerVersion: COMPILER_VERSION } );
    const flat = await c.compile({ entry: "main.pebble", root: "/" } as any );
    const errors = c.diagnostics.map( d => d.toString() ).filter( d => d.startsWith( "ERROR" ) );
    if( errors.length ) throw new Error( "compile failed: " + errors.join( "\n" ) );
    return parseUPLC( flat ).body;
}

/**
 * runs the withdraw method at `index` with `Pair{ a, n }` as its argument, in a V3 context
 * whose transaction is not read by these methods; the steps it took, or `undefined` if it failed
 */
function stepsOf( contract: UPLCTerm, index: number, a: Uint8Array = new Uint8Array( 32 ).fill( 7 ), n: bigint = 1n ): number | undefined
{
    const pair = new DataConstr( 0, [ new DataB( a ), new DataI( n ) ] );
    const credential = new DataConstr( 0, [ new DataB( new Uint8Array( 28 ).fill( 1 ) ) ] );
    const context = new DataConstr( 0, [
        new DataI( 0 ),                         // the transaction (not read)
        new DataConstr( index, [ pair ] ),      // the redeemer: which method, and its argument
        new DataConstr( 2, [ credential ] ),    // rewarding: a withdrawal
    ]);
    const { result, budgetSpent } = Machine.eval( new Application( contract, UPLCConst.data( context ) ) );
    return result instanceof CEKError ? undefined : Number( budgetSpent.cpu );
}

jest.setTimeout( 300_000 );

describe("BUG 97: a struct `const` bound to a call is evaluated once, whatever reads it", () => {

    let contract: UPLCTerm;
    let once: number;
    beforeAll( async () => {
        contract = await compileContract( SOURCE );
        once = stepsOf( contract, 0 )!;
    });

    test("`once` runs the costly call: the measure the others are compared with", () => {
        // 100 BLAKE2b-256 hashes: some 65 million steps
        expect( once ).toBeGreaterThan( 50_000_000 );
    });

    // twice the steps on 0.6.2 for each of these: the call ran once for the field read and once
    // for the `const` (returned, wrapped, passed on); now within a quarter of `once`
    const DUPLICATED_ON_0_6_2 = [
        [ "passedOn",   "the `const` returned, a field of the result read by the caller" ],
        [ "optional",   "the `const` returned in an `Optional`" ],
        [ "wrapped",    "the `const` returned in another struct" ],
        [ "closure",    "the field read by a lambda that captures the `const`" ],
        [ "letVar",     "a `let` in place of the `const`" ],
        [ "passedToFn", "the `const` passed to another function" ],
        [ "nested",     "a field of a field read (`v.inner.n`)" ],
        [ "twoFields",  "two fields read, the `const` returned" ],
        [ "literal",    "the `const` bound to a struct literal holding a call, a field read, the `const` returned" ],
    ];
    for( const [ name, what ] of DUPLICATED_ON_0_6_2 )
    {
        test(`${what} (0.6.2: twice the steps of \`once\`)`, () => {
            const steps = stepsOf( contract, METHODS.findIndex(([ m ]) => m === name ) );
            expect( steps ).toBeDefined();
            expect( steps! ).toBeLessThan( 1.25 * once );
        });
    }

    // controls: once on 0.6.2 as well
    const ONCE_ON_0_6_2 = [
        [ "destructured", "the field read by destructuring the `const`" ],
        [ "sopStruct",    "a `runtime` (SoP) struct" ],
        [ "otherValue",   "a field read, another value returned" ],
        [ "noField",      "the `const` returned, no field read" ],
        [ "literalField", "the `const` bound to a struct literal holding a call, a field read, another value returned" ],
    ];
    for( const [ name, what ] of ONCE_ON_0_6_2 )
    {
        test(`control: ${what}`, () => {
            const steps = stepsOf( contract, METHODS.findIndex(([ m ]) => m === name ) );
            expect( steps ).toBeDefined();
            expect( steps! ).toBeLessThan( 1.25 * once );
        });
    }

    test("what the methods check is checked as before: a negative `n`, or an `a` not 32 bytes long, fails", () => {
        const short = new Uint8Array( 31 ).fill( 7 );
        for( const [ name ] of DUPLICATED_ON_0_6_2 )
        {
            const index = METHODS.findIndex(([ m ]) => m === name );
            expect( stepsOf( contract, index, undefined, -1n ) ).toBeUndefined();
            // `literal` keeps a hash of `a`, 32 bytes long whatever `a` is
            if( name !== "literal" ) expect( stepsOf( contract, index, short ) ).toBeUndefined();
        }
        expect( stepsOf( contract, METHODS.findIndex(([ m ]) => m === "literal" ), short ) ).toBeDefined();
    });
});
