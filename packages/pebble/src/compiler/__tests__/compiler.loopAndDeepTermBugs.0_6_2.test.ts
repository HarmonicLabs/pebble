import { testOptions, COMPILER_VERSION } from "../../IR/toUPLC/CompilerOptions";
import { createMemoryCompilerIoApi } from "../io/CompilerIoApi";
import { Compiler } from "../Compiler";
import { fromUtf8 } from "@harmoniclabs/uint8array-utils";
import { Application, parseUPLC, UPLCConst, UPLCTerm } from "@harmoniclabs/uplc";
import { CEKConst, Machine } from "@harmoniclabs/buildooor";
import { IRApp } from "../../IR/IRNodes/IRApp";
import { IRConst } from "../../IR/IRNodes/IRConst";
import { IRNative } from "../../IR/IRNodes/IRNative";
import { IRTerm } from "../../IR/IRTerm";
import { ToUplcCtx } from "../../IR/toUPLC/ctx/ToUplcCtx";
import { sanifyTree } from "../../IR/toUPLC/subRoutines/sanifyTree";
import { iterTree } from "../../IR/toUPLC/_internal/iterTree";
import { removeUnusedVarsAndReturnRoot } from "../../IR/toUPLC/subRoutines/removeUnusedVarsAndReturnRoot/removeUnusedVarsAndReturnRoot";
import { eliminateDataRoundTripsAndReturnRoot } from "../../IR/toUPLC/subRoutines/eliminateDataRoundTripsAndReturnRoot";
import { AstCompiler } from "../AstCompiler/AstCompiler";
import { IRHoisted, getHoistedTerms, getSortedHoistedSet } from "../../IR/IRNodes/IRHoisted";
import { expressify } from "../TirCompiler/expressify/expressify";
import { TirFuncExpr } from "../tir/expressions/TirFuncExpr";

// Regression tests for bugs of the published 0.6.2 in nested loops that reassign the
// variables they carry, lambdas that shadow a variable of the enclosing function, and
// long chains of bindings (PEBBLE_BUGS 90 to 95). Each `describe` names its bug; a case
// asserts the EVALUATED result.
//
// 92 and 93 made the compiler emit wrong code: each of their cases gives, on 0.6.2,
// a wrong VALUE (written next to it), not a failure. The controls are programs
// either compiler gets right.
//
// PEBBLE_BUGS 96, found the same day with 0.6.2 in a merge of two sorted lists, is the
// last `describe`.

async function compileFn( src: string ): Promise<UPLCTerm> {
    const sources = new Map<string, Uint8Array>([["test.pebble", fromUtf8(src)]]);
    const ioApi = createMemoryCompilerIoApi({ sources, useConsoleAsOutput: false });
    const c = new Compiler(ioApi, { ...testOptions, compilerVersion: COMPILER_VERSION });
    await c.export({ functionName: "main", entry: "test.pebble", root: "/" });
    const errors = c.diagnostics.map( d => d.toString() ).filter( d => d.startsWith("ERROR") );
    if( errors.length )
        throw new Error("compile failed: " + errors.join("\n"));
    return parseUPLC( ioApi.outputs.get("out/out.flat")! ).body;
}

async function diagnosticsOf( src: string ): Promise<string[]> {
    const sources = new Map<string, Uint8Array>([["test.pebble", fromUtf8(src)]]);
    const ioApi = createMemoryCompilerIoApi({ sources, useConsoleAsOutput: false });
    const c = new Compiler(ioApi, { ...testOptions, compilerVersion: COMPILER_VERSION });
    await c.check({ entry: "test.pebble", root: "/" });
    return c.diagnostics.map(d => d.toString());
}

/** `main` applied to integers, evaluated: the integer it returns */
function evalInt( uplc: UPLCTerm, ...args: bigint[] ): bigint {
    let term: UPLCTerm = uplc;
    for( const a of args ) term = new Application( term, UPLCConst.int( a ) );
    const r = Machine.eval( term ).result;
    if( !( r instanceof CEKConst ) ) throw new Error( "eval failed: " + JSON.stringify( (r as any).msg ?? r ) );
    return r.value as bigint;
}

// BUG 91 — `for( ; i < n; )`: a `for` statement may leave out any of its three
// parts. The AST compiler took a missing initializer, or a missing condition, for a
// failure, returned nothing, and said nothing: the function holding the loop was
// left out of the program, and the first call of it failed in the backend with
// "variable '§h_0' not found in the context".

describe("BUG 91: a `for` statement without an initializer or a condition", () => {

    test("no initializer: `for( ; i < 4; )`", async () => {
        const uplc = await compileFn( `
function h( x: int ): int {
    let i = 0;
    for( ; i < 4; ) {
        i = i + 1;
    }
    return i + x;
}
export function main( x: int ): int { return h( x ); }` );
        expect( evalInt( uplc, 1n ) ).toBe( 5n );
    });

    test("no initializer, an update: `for( ; i < 3; i = i + 1 )`", async () => {
        const uplc = await compileFn( `
export function main( x: int ): int {
    let i = 0;
    let s = 0;
    for( ; i < 3; i = i + 1 ) { s = s + x; }
    return s * 10 + i;
}` );
        expect( evalInt( uplc, 2n ) ).toBe( 63n );
    });

    test("no part at all: `for( ;; )`, ended by a `break`", async () => {
        const uplc = await compileFn( `
export function main( n: int ): int {
    let i = 0;
    for( ;; ) {
        i = i + 1;
        if( i == n ) break;
    }
    return i;
}` );
        expect( evalInt( uplc, 4n ) ).toBe( 4n );
    });

    test("no condition, ended by a `return`", async () => {
        const uplc = await compileFn( `
export function main( n: int ): int {
    for( let i = 1; ; i = i * 2 ) {
        if( i > n ) return i;
    }
}` );
        expect( evalInt( uplc, 20n ) ).toBe( 32n );
    });

    test("control: the same loop with its initializer", async () => {
        const uplc = await compileFn( `
export function main( x: int ): int {
    let s = 0;
    for( let i = 0; i < 3; i = i + 1 ) { s = s + x; }
    return s;
}` );
        expect( evalInt( uplc, 2n ) ).toBe( 6n );
    });
});

// BUG 92 — WRONG CODE. The value a variable holds when a loop starts was recomputed
// from the LATEST values of the variables it was computed from. Expressify resolves
// every variable read to the value it holds there; the start of a loop resolved the
// already-resolved values of the variables the loop carries once more, and a second
// resolution reads each variable at its newest value. A variable read by the value
// had to be held as a parameter where the value was taken (a parameter of the
// function, a variable an enclosing loop carries, a variable a branch before
// reassigned) and reassigned between there and the loop.

describe("BUG 92: a loop starts from the values its variables hold, not from recomputed ones", () => {

    test("a parameter reassigned after a value is read from it (0.6.2: 22)", async () => {
        const uplc = await compileFn( `
export function main( let w: int ): int {
    let n = w * 10;
    w = w + 1;
    let d = 2;
    while( d > 0 ) { n = n + 1; d = d - 1; }
    return n;
}` );
        expect( evalInt( uplc, 1n ) ).toBe( 12n );
    });

    // the shape it was found in: the inner loop started from `ii.tail().head()`; the
    // last element is a sentinel the loop does not take, so 0.6.2 reads a wrong one
    // instead of failing on an empty list
    test("an outer loop's list: its head read, the list advanced, the head doubled in an inner loop (0.6.2: 40000)", async () => {
        const uplc = await compileFn( `
function c( xs: List<int> ): int {
    let ii = xs;
    let acc = 0;
    while( ii.length() > 1 ) {
        let n = ii.head();
        ii = ii.tail();
        let d = 3;
        while( d > 0 ) {
            n = n * 2;
            d = d - 1;
        }
        acc = acc * 1000 + n;
    }
    return acc;
}
export function main( k: int ): int { return c( [ 3, 5, k ] ); }` );
        expect( evalInt( uplc, 0n ) ).toBe( 24040n );
    });

    test("the same through a const: `const n0 = ii.head(); ii = ii.tail(); let n = n0;` (0.6.2: 40000)", async () => {
        const uplc = await compileFn( `
function g( xs: List<int> ): int {
    let ii = xs;
    let acc = 0;
    while( ii.length() > 1 ) {
        const n0 = ii.head();
        ii = ii.tail();
        let n = n0;
        let d = 3;
        while( d > 0 ) {
            n = n * 2;
            d = d - 1;
        }
        acc = acc * 1000 + n;
    }
    return acc;
}
export function main( k: int ): int { return g( [ 3, 5, k ] ); }` );
        expect( evalInt( uplc, 0n ) ).toBe( 24040n );
    });

    test("a variable an `if` reassigned before: after it, the variable is the branch's result (0.6.2: 72)", async () => {
        const uplc = await compileFn( `
export function main( let w: int, c: int ): int {
    if( c > 0 ) { w = w + 1; }
    let n = w * 10;
    w = w + 5;
    let d = 2;
    while( d > 0 ) { n = n + 1; d = d - 1; }
    return n;
}` );
        expect( evalInt( uplc, 1n, 1n ) ).toBe( 22n );
    });

    test("control: the variable reassigned after the loop", async () => {
        const uplc = await compileFn( `
export function main( let w: int ): int {
    let n = w * 10;
    let d = 2;
    while( d > 0 ) { n = n + 1; d = d - 1; }
    w = w + 1;
    return n + w;
}` );
        expect( evalInt( uplc, 1n ) ).toBe( 14n );
    });
});

// BUG 93 — WRONG CODE. A value computed before a function was read, inside it, with
// that function's variables. Expressify hands a nested function — the function a
// loop becomes, or a lambda — the values of the enclosing one as their expressions,
// which name the variables they read; the names are looked up where the expression
// is placed. A loop function's parameters were named as the variables they carry, so
// a value read inside a loop and computed from a variable the loop reassigns read
// the loop's current one; and a lambda's parameter, or a variable declared in a
// lambda, named as a variable of the enclosing function, took over the reads of it.

describe("BUG 93: a value computed before a loop or a lambda reads the variables it was computed from", () => {

    // the shape it was found in: `rest.head() == b` compared the head with itself
    test("the lengths of the runs of equal values: `const b = rest.head()` read in a loop that advances `rest` (0.6.2: 6)", async () => {
        const uplc = await compileFn( `
function runs( xs: List<int> ): int {
    let rest = xs;
    let n = 0;
    while( !rest.isEmpty() ) {
        const b = rest.head();
        let k = 0;
        while( !rest.isEmpty() && rest.head() == b ) {
            rest = rest.tail();
            k = k + 1;
        }
        n = n * 10 + k;
    }
    return n;
}
export function main( x: int ): int { return runs( [ x, x, 2, 3, 3, 3 ] ); }` );
        expect( evalInt( uplc, 1n ) ).toBe( 213n );
    });

    test("a parameter reassigned in a loop, read inside it through a const taken before (0.6.2: 30)", async () => {
        const uplc = await compileFn( `
export function main( let i: int ): int {
    const start = i * 10;
    let s = 0;
    while( i < 3 ) { s = s + start; i = i + 1; }
    return s;
}` );
        expect( evalInt( uplc, 1n ) ).toBe( 20n );
    });

    test("a lambda whose parameter is named as a variable of the enclosing function (0.6.2: 21)", async () => {
        const uplc = await compileFn( `
export function main( x: int ): int {
    const y = x + 1;
    const f = ( x: int ): int => x + y;
    return f( 10 );
}` );
        expect( evalInt( uplc, 1n ) ).toBe( 12n );
    });

    test("a `case` binding in a lambda, named as a variable of the enclosing function (0.6.2: 21)", async () => {
        const uplc = await compileFn( `
export function main( value: int ): int {
    const y = value + 1;
    const f = ( p: Optional<int> ): int => case p is Some{ value } => value + y else 0;
    return f( Some{ value: 10 } );
}` );
        expect( evalInt( uplc, 1n ) ).toBe( 12n );
    });

    test("a variable of a lambda, named as one of the enclosing function, reassigned in a loop (0.6.2: 100)", async () => {
        const uplc = await compileFn( `
export function main( k: int ): int {
    const y = k * 100;
    const f = ( n: int ): int => {
        let k = 0;
        let s = 0;
        while( k < n ) { s = s + y; k = k + 1; }
        return s;
    };
    return f( 2 );
}` );
        expect( evalInt( uplc, 1n ) ).toBe( 200n );
    });

    test("control: a `match` binding named as a parameter of the same function", async () => {
        const uplc = await compileFn( `
function viaMatch( value: int, o: Optional<int> ): int {
    const y = value + 1;
    match o {
        when Some{ value }: return value + y;
        when None{}: return y;
    }
}
export function main( v: int ): int { return viaMatch( v, Some{ value: 10 } ); }` );
        expect( evalInt( uplc, 1n ) ).toBe( 12n );
    });
});

// BUG 94 — `from = from + x;` did not parse. `from` (and `as`, `is`, `readonly`, the
// words of a contract) are keywords in some places and can name a variable: one could
// be declared, read and passed, but the parser read the word at the start of a
// statement as the keyword, which starts no statement ("Statement expected.").

describe("BUG 94: an assignment to a variable named by a word that is a keyword elsewhere", () => {

    test("`from = from + x;`", async () => {
        const uplc = await compileFn( `
export function main( k: int ): int {
    let from = k;
    for( const x of [ 1, 2, 3 ] ) {
        from = from + x;
    }
    return from;
}` );
        expect( evalInt( uplc, 0n ) ).toBe( 6n );
    });

    test("`state`, `as`, `mint`, `readonly`: `=`, `+=`, `++`", async () => {
        const uplc = await compileFn( `
export function main( k: int ): int {
    let state = k;
    state = state + 1;
    let as = 2;
    as += 3;
    let mint = 10;
    mint++;
    let readonly = 7;
    readonly = readonly * 2;
    return state * 1000000 + as * 10000 + mint * 100 + readonly;
}` );
        expect( evalInt( uplc, 1n ) ).toBe( 2051114n );
    });

    test("an undeclared one is reported as undeclared, not as a statement that is not one", async () => {
        const diags = await diagnosticsOf( `
export function main( k: int ): int {
    from = k;
    return k;
}` );
        expect( diags.some( d => d.includes( "Statement expected" ) ) ).toBe( false );
        expect( diags.filter( d => d.startsWith( "ERROR" ) ).length ).toBeGreaterThan( 0 );
        expect( diags.some( d => d.includes( "from" ) ) ).toBe( true );
    });
});

// BUG 95 — straight-line code whose values form a chain a thousand deep (each read once,
// by the next) did not compile: "Maximum call stack size exceeded". Nothing is reused; the
// expression is deep. Every walk on the way went down a term by calling itself once per
// term: expressify's copy of a value per use, the conversion of a value to IR, the hash and
// the copy of an IR term, and most backend passes. They keep their own stacks now.

/** `const a0 = a + b; const a1 = a0 * 5 % 1000003; …` up to `a${n}`, returned */
function lineChain( n: number ): string {
    const lines = [ "export function main( a: int, b: int ): int {", "    const a0 = a + b;" ];
    for( let i = 1; i <= n; i++ ) lines.push( `    const a${i} = a${i - 1} * 5 % 1000003;` );
    lines.push( `    return a${n};`, "}" );
    return lines.join( "\n" );
}
function lineChainValue( n: number ): bigint {
    let x = 3n;
    for( let i = 1; i <= n; i++ ) x = x * 5n % 1000003n;
    return x;
}

/** an IR application `depth` deep along its arguments: `((… + 1) + 2) + …` */
function deepSum( depth: number ): IRTerm {
    let t: IRTerm = IRConst.int( 0 );
    for( let i = 1; i <= depth; i++ ) t = new IRApp( new IRApp( IRNative.addInteger, t ), IRConst.int( i ) );
    return t;
}

describe("BUG 95: a term thousands of terms deep", () => {

    test("a chain of 1,000 `const`s each read by the next compiles, and evaluates right", async () => {
        const uplc = await compileFn( lineChain( 1000 ) );
        expect( evalInt( uplc, 3n, 0n ) ).toBe( lineChainValue( 1000 ) );
    }, 600_000 );

    // the walks themselves, on an IR term 40,000 applications deep
    test("the hash and the copy of a deep IR term", () => {
        const t = deepSum( 20_000 );
        const copy = t.clone();
        expect( copy.hash ).toBe( t.hash );
        expect( copy ).not.toBe( t );
    });

    test("the walks of the backend over a deep IR term", () => {
        let t = deepSum( 20_000 );
        sanifyTree( t );
        let visited = 0;
        iterTree( t, () => { visited++; } );
        // two applications, a builtin and a constant per level, and the constant at the bottom
        expect( visited ).toBe( 4 * 20_000 + 1 );
        t = eliminateDataRoundTripsAndReturnRoot( t );
        t = removeUnusedVarsAndReturnRoot( t );
        expect( t.hash ).toBe( deepSum( 20_000 ).hash );
    });

    test("the hoisted terms of a deep IR term, found and sorted", () => {
        // a closed term every 10 levels, the same each time
        let t: IRTerm = IRConst.int( 0 );
        for( let i = 1; i <= 20_000; i++ )
        {
            t = new IRApp( new IRApp( IRNative.addInteger, t ), IRConst.int( i ) );
            if( i % 10 === 0 ) t = new IRApp( new IRHoisted( IRNative.addInteger ), t );
        }
        const found = getHoistedTerms( t );
        expect( found.length ).toBe( 2_000 );
        const sorted = getSortedHoistedSet( found );
        expect( sorted.length ).toBe( 1 );
        expect( sorted[0].nReferences ).toBe( 2_000 );
    });

    test("the conversion of a deep IR term to UPLC", () => {
        const uplc = ToUplcCtx.root().convert( deepSum( 20_000 ) );
        // the outermost application adds the last integer
        expect( ( ( uplc as Application ).arg as UPLCConst ).value ).toBe( 20_000n );
    });
});

// BUG 90 — compile time exponential in a chain of `const`s each read by the next two
// (v_i = f( v_{i-1}, v_{i-2} )): every read of a value was a copy of it, made with the copies
// of the values it reads. In expressify that was the copy each use took (`cloneAtUse`):
// fixed, the uses share the value (with PEBBLE_BUGS 95). The IR the backend is given still
// has a copy of a value at each read, as its letted handling needs: OPEN, see PEBBLE_BUGS.md.

/** `const v0 = a; const v1 = b; const v2 = ( v1 * v0 + 2 ) % P; …` up to `v${n}`, returned */
function fibChain( n: number ): string {
    const lines = [ "const P = 0x800000000000011000000000000000000000000000000000000000000000001;",
        "export function main( a: int, b: int ): int {", "    const v0 = a;", "    const v1 = b;" ];
    for( let i = 2; i <= n; i++ ) lines.push( `    const v${i} = ( v${i - 1} * v${i - 2} + ${i} ) % P;` );
    lines.push( `    return v${n};`, "}" );
    return lines.join( "\n" );
}

/** the TIR expressions a term holds, each counted once (a value shared by its uses is one) */
function countTirObjects( root: unknown ): number {
    const seen = new Set<object>();
    const stack: unknown[] = [ root ];
    while( stack.length > 0 ) {
        const t = stack.pop();
        if( t === null || typeof t !== "object" || seen.has( t as object ) ) continue;
        seen.add( t as object );
        if( Array.isArray( t ) ) { stack.push( ...t ); continue; }
        for( const k of Object.keys( t as object ) ) {
            if( k === "type" || k === "range" || k === "returnType" || k === "_creationStack" || k === "resolvedValue" ) continue;
            stack.push( ( t as any )[ k ] );
        }
    }
    return seen.size;
}

describe("BUG 90: a chain of values each read by the next two", () => {

    test("expressify holds each value once: no copy per read", async () => {
        const n = 20;
        const sources = new Map<string, Uint8Array>([["test.pebble", fromUtf8( fibChain( n ) )]]);
        const io = createMemoryCompilerIoApi({ sources, useConsoleAsOutput: false });
        const program = await new AstCompiler( { ...testOptions, root: "/", entry: "test.pebble", compilerVersion: COMPILER_VERSION } as any, io, [] )
            .export( "main", "test.pebble" );
        const main = program.getMainOrThrow() as TirFuncExpr;
        expressify( main, undefined, program );
        // a few objects per value read; 0.6.2 made fib( 20 ) ≈ 6,765 copies of the first ones
        expect( countTirObjects( main.body ) ).toBeLessThan( 60 * n );
    });

    test("control: a short chain evaluates right", async () => {
        const uplc = await compileFn( fibChain( 12 ) );
        const P = 0x800000000000011000000000000000000000000000000000000000000000001n;
        let v0 = 3n, v1 = 5n;
        for( let i = 2; i <= 12; i++ ) { const v2 = ( v1 * v0 + BigInt( i ) ) % P; v0 = v1; v1 = v2; }
        expect( evalInt( uplc, 3n, 5n ) ).toBe( v1 );
    });
});


// BUG 96 — a `while` in a loop, whose condition reads a variable declared in the loop's body
// and whose body reads a name that sorts before it, did not compile: "variable 'going' not
// found in the context". Every `deps()` gives the names a node reads sorted, each once: a
// block takes its own variables out of its statements' names by a binary search that counts
// on it. `TirWhileStmt.deps` gave its condition's names, then its body's. Whether such a
// program compiled depended on how its variables were spelled (a builtin called in the body
// is named `__pebble__std__builtins__…`, before every name of a program).

/** calls `visit` on every TIR node `root` holds that tells the names it reads, each once */
function forEachTirNodeWithDeps( root: unknown, visit: ( node: { deps(): string[] } ) => void ): void {
    const seen = new Set<object>();
    const stack: unknown[] = [ root ];
    while( stack.length > 0 ) {
        const t = stack.pop();
        if( t === null || typeof t !== "object" || seen.has( t as object ) ) continue;
        seen.add( t as object );
        if( Array.isArray( t ) ) { stack.push( ...t ); continue; }
        if( typeof ( t as any ).deps === "function" ) visit( t as { deps(): string[] } );
        for( const k of Object.keys( t as object ) ) {
            if( k === "type" || k === "range" || k === "returnType" || k === "_creationStack" || k === "resolvedValue" ) continue;
            stack.push( ( t as any )[ k ] );
        }
    }
}

describe("BUG 96: a `while` in a loop, its condition reading a variable of the loop's body", () => {

    test("`going` read by the condition, `acc` by the body (0.6.2: variable 'going' not found)", async () => {
        const uplc = await compileFn( `
export function main( n: int ): int {
    const xs: List<int> = [ 3, 5 ];
    let acc = n;
    for( const x of xs ) {
        let going = true;
        while( going ) {
            if( acc < x ) { acc = acc + 1; } else { going = false; }
        }
    }
    return acc;
}` );
        expect( evalInt( uplc, 1n ) ).toBe( 5n );
    });

    test("a builtin called in the body: `std.builtins.lessThanInteger` (0.6.2: variable 'going' not found)", async () => {
        const uplc = await compileFn( `
export function main( n: int ): int {
    let i = 0;
    let steps = 0;
    while( i < 3 ) {
        let going = true;
        while( going ) {
            if( std.builtins.lessThanInteger( steps, i * n ) ) { steps = steps + 1; } else { going = false; }
        }
        i = i + 1;
    }
    return steps;
}` );
        expect( evalInt( uplc, 2n ) ).toBe( 4n );
    });

    test("three loops deep: `g` read by the condition, `acc` by the body (0.6.2: variable 'g' not found)", async () => {
        const uplc = await compileFn( `
export function main( n: int ): int {
    const xs: List<int> = [ 3, 5 ];
    let acc = n;
    let k = 0;
    while( k < 2 ) {
        for( const v of xs ) {
            let g = v;
            while( g > 0 ) { acc = acc + 1; g = g - 1; }
        }
        k = k + 1;
    }
    return acc;
}` );
        expect( evalInt( uplc, 1n ) ).toBe( 17n );
    });

    test("a merge of two lists sorted by id (0.6.2: variable 'going' not found)", async () => {
        const uplc = await compileFn( `
struct Entry { id: int, weight: int }
struct Change { kind: int, id: int, weight: int }

// \`base\` and \`cs\` sorted by id; a change of kind 1 adds an entry, 2 removes one, 0 sets its weight
function merged( base: List<Entry>, cs: List<Change> ): List<Entry> {
    let out: List<Entry> = [];
    let rest = cs;
    for( const x of base ) {
        let going = true;
        while( going ) {
            if( rest.isEmpty() ) {
                going = false;
            } else {
                const c = rest.head();
                if( std.builtins.lessThanInteger( c.id, x.id ) ) {
                    out = out.prepend( Entry{ id: c.id, weight: c.weight } );
                    rest = rest.tail();
                } else {
                    going = false;
                }
            }
        }
        let kept = true;
        let weight = x.weight;
        if( !rest.isEmpty() ) {
            const c = rest.head();
            if( c.id == x.id ) {
                if( c.kind == 2 ) { kept = false; } else { weight = c.weight; }
                rest = rest.tail();
            }
        }
        if( kept ) { out = out.prepend( Entry{ id: x.id, weight: weight } ); }
    }
    for( const c of rest ) { out = out.prepend( Entry{ id: c.id, weight: c.weight } ); }
    return out.reverse();
}

export function main( k: int ): int {
    const base: List<Entry> = [ Entry{ id: 2, weight: 10 }, Entry{ id: 4, weight: 10 }, Entry{ id: 6, weight: 10 } ];
    const cs: List<Change> = [
        Change{ kind: 1, id: 1, weight: 7 },
        Change{ kind: 0, id: 4, weight: 8 },
        Change{ kind: 2, id: 6, weight: 0 },
        Change{ kind: 1, id: 9, weight: 5 }
    ];
    let code = k;
    for( const e of merged( base, cs ) ) { code = code * 1000 + e.id * 100 + e.weight; }
    return code;
}` );
        // ids 1, 2, 4, 9 with weights 7, 10, 8, 5
        expect( evalInt( uplc, 0n ) ).toBe( 107_210_408_905n );
    });

    test("every node gives the names it reads sorted, each once", async () => {
        const sources = new Map<string, Uint8Array>([["test.pebble", fromUtf8( `
export function main( n: int ): int {
    let acc = n;
    let k = 0;
    while( k < 2 ) {
        let going = true;
        while( going ) {
            if( std.builtins.lessThanInteger( acc, k * 4 ) ) { acc = acc + 1; } else { going = false; }
        }
        k = k + 1;
    }
    return acc;
}` )]]);
        const io = createMemoryCompilerIoApi({ sources, useConsoleAsOutput: false });
        const program = await new AstCompiler( { ...testOptions, root: "/", entry: "test.pebble", compilerVersion: COMPILER_VERSION } as any, io, [] )
            .export( "main", "test.pebble" );
        const main = program.getMainOrThrow() as TirFuncExpr;
        const notSorted: string[] = [];
        forEachTirNodeWithDeps( main.body, node => {
            const deps = node.deps();
            if( !deps.every(( name, i ) => i === 0 || deps[ i - 1 ] < name ) )
                notSorted.push( `${node.constructor.name}: ${deps.join( ", " )}` );
        });
        expect( notSorted ).toEqual( [] );
    });

    test("control: the condition's variable named before the body's (`going`, `zacc`)", async () => {
        const uplc = await compileFn( `
export function main( n: int ): int {
    const xs: List<int> = [ 3, 5 ];
    let zacc = n;
    for( const x of xs ) {
        let going = true;
        while( going ) {
            if( zacc < x ) { zacc = zacc + 1; } else { going = false; }
        }
    }
    return zacc;
}` );
        expect( evalInt( uplc, 1n ) ).toBe( 5n );
    });
});
