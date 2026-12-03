import { testOptions, COMPILER_VERSION } from "../../IR/toUPLC/CompilerOptions";
import { createMemoryCompilerIoApi } from "../io/CompilerIoApi";
import { Compiler } from "../Compiler";
import { fromUtf8 } from "@harmoniclabs/uint8array-utils";
import { Application, Case as UplcCase, parseUPLC, showUPLC, UPLCConst, UPLCTerm } from "@harmoniclabs/uplc";
import { CEKConst, DataI, Machine } from "@harmoniclabs/buildooor";

/**
 * `match` and `case` on an `int`: the arms are integer literals (`when 3:`, `is 3 =>`).
 *
 * Arms on integers close to each other compile to ONE UPLC `case` on the integer (a branch
 * table), where an `if` chain is one `equalsInteger` per arm.
 */

async function compileFn( src: string, name: string = "f" ): Promise<UPLCTerm>
{
    const ioApi = createMemoryCompilerIoApi({
        sources: new Map([["test.pebble", fromUtf8(src)]]),
        useConsoleAsOutput: false,
    });
    const c = new Compiler(ioApi, { ...testOptions, compilerVersion: COMPILER_VERSION });
    await c.export({ functionName: name, entry: "test.pebble", root: "/" });
    if( c.diagnostics.length ) {
        throw new Error("compile failed: " + c.diagnostics.map(d => d.toString()).join("\n"));
    }
    return parseUPLC( ioApi.outputs.get("out/out.flat")! ).body;
}

/** the error messages of a program that must not compile */
async function errorsOf( src: string ): Promise<string[]>
{
    const ioApi = createMemoryCompilerIoApi({
        sources: new Map([["test.pebble", fromUtf8(src)]]),
        useConsoleAsOutput: false,
    });
    const c = new Compiler(ioApi, { ...testOptions, compilerVersion: COMPILER_VERSION });
    await c.check({ entry: "test.pebble", root: "/" });
    return c.diagnostics.map(d => d.toString());
}

/** `f( n )`: its value, or `"fail"` */
function call( uplc: UPLCTerm, n: bigint | number ): bigint | "fail"
{
    const r = Machine.eval( new Application( uplc, UPLCConst.int( n ) ) ).result;
    return r instanceof CEKConst ? r.value as bigint : "fail";
}

function cpuOf( uplc: UPLCTerm, n: bigint | number ): bigint
{
    return Machine.eval( new Application( uplc, UPLCConst.int( n ) ) ).budgetSpent.cpu;
}

/** the number of branches of every `case` in the program, the widest first */
function caseWidths( t: UPLCTerm ): number[]
{
    const widths: number[] = [];
    const visit = ( x: any ) => {
        if( x instanceof UplcCase ) widths.push( x.continuations.length );
        if( x && typeof x === "object" ) {
            for( const k of Object.keys( x ) ) {
                if( k === "parent" ) continue;
                visit( (x as any)[k] );
            }
        }
    };
    visit( t );
    return widths.sort( ( a, b ) => b - a );
}

const uses = ( uplc: UPLCTerm, builtin: string ): boolean => showUPLC( uplc ).includes( `(builtin ${builtin})` );

describe("match / case on an int", () => {

    describe("a branch table", () => {

        test("`case` expression, `else fail`: the table is all there is", async () => {
            const f = await compileFn(`
                export function f( n: int ): int {
                    return case n
                        is 0 => 10
                        is 1 => 11
                        is 2 => 12
                        else fail;
                }
            `);
            // exactly: \\n -> case n [10, 11, 12]
            expect( showUPLC( f ) ).toBe("(lam a (case a (con integer 10) (con integer 11) (con integer 12)))");

            expect( call( f, 0 ) ).toBe( 10n );
            expect( call( f, 1 ) ).toBe( 11n );
            expect( call( f, 2 ) ).toBe( 12n );
            // what no arm names is the `else` arm: here, a failure
            expect( call( f, 3 ) ).toBe("fail");
            expect( call( f, 1000 ) ).toBe("fail");
            expect( call( f, -1 ) ).toBe("fail");
        });

        test("`match` statement: the same program", async () => {
            const asCase = await compileFn(`
                export function f( n: int ): int {
                    return case n is 0 => 10 is 1 => 11 is 2 => 12 else fail;
                }
            `);
            const asMatch = await compileFn(`
                export function f( n: int ): int {
                    match n {
                        when 0: return 10;
                        when 1: return 11;
                        when 2: { return 12; }
                        else fail;
                    }
                }
            `);
            expect( showUPLC( asMatch ) ).toBe( showUPLC( asCase ) );
        });

        test("one step whatever the integer is, where an `if` chain is one comparison per arm", async () => {
            const arms = Array.from({ length: 16 }, ( _, i ) => i );
            const table = await compileFn(`
                export function f( n: int ): int {
                    return case n
                        ${arms.map( i => `is ${i} => ${100 + i}` ).join("\n")}
                        else fail;
                }
            `);
            const chain = await compileFn(`
                export function f( n: int ): int {
                    ${arms.map( i => `if( n == ${i} ) return ${100 + i};` ).join("\n")}
                    fail;
                }
            `);

            expect( caseWidths( table ) ).toEqual([ 16 ]);
            expect( uses( table, "equalsInteger" ) ).toBe( false );
            expect( uses( chain, "equalsInteger" ) ).toBe( true );

            for( const i of arms )
            {
                expect( call( table, i ) ).toBe( BigInt( 100 + i ) );
                expect( call( chain, i ) ).toBe( BigInt( 100 + i ) );
            }
            expect( call( table, 16 ) ).toBe("fail");

            // the same cost for every arm
            expect( cpuOf( table, 15 ) ).toBe( cpuOf( table, 0 ) );
            // and less than the first comparison of the chain alone
            expect( cpuOf( table, 0 ) ).toBeLessThan( cpuOf( chain, 0 ) );
            expect( cpuOf( table, 15 ) * 10n ).toBeLessThan( cpuOf( chain, 15 ) );
        });

        test("the arms in any order", async () => {
            const f = await compileFn(`
                export function f( n: int ): int {
                    return case n is 2 => 12 is 0 => 10 is 1 => 11 else fail;
                }
            `);
            expect( showUPLC( f ) ).toBe("(lam a (case a (con integer 10) (con integer 11) (con integer 12)))");
        });

        test("literals in any base", async () => {
            const f = await compileFn(`
                export function f( n: int ): int {
                    return case n is 0x0 => 10 is 0b1 => 11 is 0o2 => 12 is 0x03 => 13 else fail;
                }
            `);
            expect([ 0, 1, 2, 3, 4 ].map( n => call( f, n ) )).toEqual([ 10n, 11n, 12n, 13n, "fail" ]);
            expect( caseWidths( f ) ).toEqual([ 4 ]);
        });

        test("an arm that fails keeps its branch", async () => {
            const f = await compileFn(`
                export function f( n: int ): int {
                    return case n is 0 => 10 is 1 => fail is 2 => 12 is 3 => fail else fail;
                }
            `);
            expect([ 0, 1, 2, 3, 4, -1 ].map( n => call( f, n ) )).toEqual([ 10n, "fail", 12n, "fail", "fail", "fail" ]);
        });

        test("the matched expression is computed once", async () => {
            const f = await compileFn(`
                export function f( n: int ): int {
                    return case ( n * 7 ) % 4
                        is 0 => 10
                        is 1 => 11
                        is 2 => 12
                        is 3 => 13
                        else 99;
                }
            `);
            const text = showUPLC( f );
            expect( text.split("(builtin multiplyInteger)").length - 1 ).toBe( 1 );
            expect( text.split("(builtin modInteger)").length - 1 ).toBe( 1 );
            for( let n = 0; n < 12; n++ ) expect( call( f, n ) ).toBe( BigInt( 10 + ( n * 7 ) % 4 ) );
            // `%` is `modInteger`: never negative with a positive divisor
            expect( call( f, -1 ) ).toBe( 11n );
        });

        test("a type that is an alias of `int`", async () => {
            const f = await compileFn(`
                type Digit = int;
                function name( d: Digit ): int {
                    match d {
                        when 0: return 10;
                        when 1: return 11;
                        else fail;
                    }
                }
                export function f( n: int ): int { return name( n ); }
            `);
            expect([ 0, 1, 2 ].map( n => call( f, n ) )).toEqual([ 10n, 11n, "fail" ]);
        });
    });

    describe("an `else` arm that does something", () => {

        test("takes every integer out of the table, negative ones too", async () => {
            const f = await compileFn(`
                export function f( n: int ): int {
                    return case n is 0 => 10 is 1 => 11 is 2 => 12 else 99;
                }
            `);
            expect([ 0, 1, 2 ].map( n => call( f, n ) )).toEqual([ 10n, 11n, 12n ]);
            expect([ 3, 4, 1_000_000, -1, -1_000_000 ].map( n => call( f, n ) )).toEqual([ 99n, 99n, 99n, 99n, 99n ]);
            // still one table, behind a check of the range
            expect( caseWidths( f )[0] ).toBe( 3 );
            expect( uses( f, "equalsInteger" ) ).toBe( false );
        });

        test("takes the integers in the table that no arm names", async () => {
            const f = await compileFn(`
                export function f( n: int ): int {
                    return case n is 0 => 10 is 2 => 12 is 5 => 15 else n * 2;
                }
            `);
            expect([ 0, 2, 5 ].map( n => call( f, n ) )).toEqual([ 10n, 12n, 15n ]);
            expect([ 1, 3, 4, 6, 7, -4 ].map( n => call( f, n ) )).toEqual([ 2n, 6n, 8n, 12n, 14n, -8n ]);
            expect( caseWidths( f )[0] ).toBe( 6 );
            // written once, however many integers run it
            expect( showUPLC( f ).split("(builtin multiplyInteger)").length - 1 ).toBe( 1 );
        });

        test("one or two arms are compared: the check of the range would cost more", async () => {
            const two = await compileFn(`
                export function f( n: int ): int {
                    return case n is 0 => 10 is 1 => 11 else 99;
                }
            `);
            expect( uses( two, "equalsInteger" ) ).toBe( true );
            expect( caseWidths( two )[0] ).toBeLessThanOrEqual( 2 );
            expect([ 0, 1, 2, -1 ].map( n => call( two, n ) )).toEqual([ 10n, 11n, 99n, 99n ]);

            // with `else fail` there is no check: a table, also for one arm
            const one = await compileFn(`
                export function f( n: int ): int {
                    return case n is 2 => 12 else fail;
                }
            `);
            expect( uses( one, "equalsInteger" ) ).toBe( false );
            expect( caseWidths( one ) ).toEqual([ 3 ]);
            expect([ 0, 1, 2, 3, -1 ].map( n => call( one, n ) )).toEqual([ "fail", "fail", 12n, "fail", "fail" ]);
        });

        test("in a `match` statement whose arms go on", async () => {
            const f = await compileFn(`
                export function f( n: int ): int {
                    let x = 0;
                    match n {
                        when 0: x = 10;
                        when 1: x = 20;
                        when 2: { x = 30; }
                        else x = 40;
                    }
                    return x + 1;
                }
            `);
            expect([ 0, 1, 2, 3, -1 ].map( n => call( f, n ) )).toEqual([ 11n, 21n, 31n, 41n, 41n ]);
        });

        test("in a loop", async () => {
            // the digits of `n` in base 4, each one mapped by a table
            const f = await compileFn(`
                export function f( n: int ): int {
                    let rest = n;
                    let sum = 0;
                    while( rest > 0 ) {
                        const digit = rest % 4;
                        match digit {
                            when 0: sum = sum + 1;
                            when 1: sum = sum + 10;
                            when 2: sum = sum + 100;
                            else sum = sum + 1000;
                        }
                        rest = rest / 4;
                    }
                    return sum;
                }
            `);
            // 27 = 123 in base 4
            expect( call( f, 27 ) ).toBe( 1110n );
            // 4 = 10 in base 4
            expect( call( f, 4 ) ).toBe( 11n );
            expect( call( f, 0 ) ).toBe( 0n );
        });
    });

    describe("a table that does not start at 0", () => {

        test("is indexed by the distance from the lowest integer", async () => {
            // the value of an ASCII digit
            const f = await compileFn(`
                export function f( n: int ): int {
                    return case n
                        is 48 => 0 is 49 => 1 is 50 => 2 is 51 => 3 is 52 => 4
                        is 53 => 5 is 54 => 6 is 55 => 7 is 56 => 8 is 57 => 9
                        else fail;
                }
            `);
            expect( caseWidths( f ) ).toEqual([ 10 ]);
            for( let d = 0; d < 10; d++ ) expect( call( f, 48 + d ) ).toBe( BigInt( d ) );
            expect([ 47, 58, 0, 9, -1 ].map( n => call( f, n ) )).toEqual([ "fail", "fail", "fail", "fail", "fail" ]);
        });

        test("and so are negative integers", async () => {
            const f = await compileFn(`
                export function f( n: int ): int {
                    return case n is -1 => 100 is 0 => 200 is 1 => 300 else 0;
                }
            `);
            expect([ -1, 0, 1 ].map( n => call( f, n ) )).toEqual([ 100n, 200n, 300n ]);
            expect([ -2, 2, -1000, 1000 ].map( n => call( f, n ) )).toEqual([ 0n, 0n, 0n, 0n ]);
            expect( caseWidths( f )[0] ).toBe( 3 );
        });

        test("a few integers near 0 keep the index as it is", async () => {
            const f = await compileFn(`
                export function f( n: int ): int {
                    return case n is 1 => 11 is 2 => 12 is 3 => 13 else fail;
                }
            `);
            expect( uses( f, "subtractInteger" ) || uses( f, "addInteger" ) ).toBe( false );
            expect([ 0, 1, 2, 3, 4 ].map( n => call( f, n ) )).toEqual([ "fail", 11n, 12n, 13n, "fail" ]);
        });
    });

    describe("integers too far apart for a table", () => {

        test("are compared one by one", async () => {
            const f = await compileFn(`
                export function f( n: int ): int {
                    return case n
                        is 0 => 1
                        is 1000 => 2
                        is 100000000000000000000 => 3
                        is -7 => 5
                        else 4;
                }
            `);
            expect( uses( f, "equalsInteger" ) ).toBe( true );
            // no table: only the two-way `case` of a condition
            expect( caseWidths( f )[0] ).toBeLessThanOrEqual( 2 );
            expect( call( f, 0 ) ).toBe( 1n );
            expect( call( f, 1000 ) ).toBe( 2n );
            expect( call( f, 100000000000000000000n ) ).toBe( 3n );
            expect( call( f, -7 ) ).toBe( 5n );
            expect([ 1, 999, -1, 100000000000000000001n ].map( n => call( f, n ) )).toEqual([ 4n, 4n, 4n, 4n ]);
        });

        test("`else fail` fails for the others", async () => {
            const f = await compileFn(`
                export function f( n: int ): int {
                    match n {
                        when 5: return 1;
                        when 5000: return 2;
                        else fail;
                    }
                }
            `);
            expect([ 5, 5000, 0, 6, -5 ].map( n => call( f, n ) )).toEqual([ 1n, 2n, "fail", "fail", "fail" ]);
        });
    });

    describe("what is not accepted", () => {

        test("no `else` arm", async () => {
            const stmt = await errorsOf(`
                export function f( n: int ): int {
                    match n {
                        when 0: return 10;
                        when 1: return 11;
                    }
                }
            `);
            expect( stmt.length ).toBe( 1 );
            expect( stmt[0] ).toContain("Integer patterns cannot cover every integer: add an 'else' case.");

            const expr = await errorsOf(`
                export function f( n: int ): int {
                    return case n is 0 => 10 is 1 => 11;
                }
            `);
            expect( expr.length ).toBe( 1 );
            expect( expr[0] ).toContain("Integer patterns cannot cover every integer: add an 'else' case.");
        });

        test("the same integer twice, however it is written", async () => {
            const stmt = await errorsOf(`
                export function f( n: int ): int {
                    match n {
                        when 1: return 10;
                        when 0x1: return 11;
                        else fail;
                    }
                }
            `);
            expect( stmt.length ).toBe( 1 );
            expect( stmt[0] ).toContain("The integer 1 is already matched by an earlier case.");

            const expr = await errorsOf(`
                export function f( n: int ): int {
                    return case n is 7 => 10 is 7 => 11 else 0;
                }
            `);
            expect( expr.length ).toBe( 1 );
            expect( expr[0] ).toContain("The integer 7 is already matched by an earlier case.");
        });

        test("a name where an integer goes", async () => {
            const stmt = await errorsOf(`
                const ZERO = 0;
                export function f( n: int ): int {
                    match n {
                        when ZERO: return 10;
                        else fail;
                    }
                }
            `);
            expect( stmt.length ).toBe( 1 );
            expect( stmt[0] ).toContain("A value of type 'int' is matched by integer literals");

            const expr = await errorsOf(`
                export function f( n: int ): int {
                    return case n is Some{ value } => value else 0;
                }
            `);
            expect( expr.length ).toBe( 1 );
            expect( expr[0] ).toContain("A value of type 'int' is matched by integer literals");
        });

        test("an integer where the value is not an `int`", async () => {
            const onEnum = await errorsOf(`
                enum Fruit { Apple, Banana }
                export function f( d: data ): int {
                    const fruit = d as Fruit;
                    match fruit {
                        when 0: return 10;
                        else fail;
                    }
                }
            `);
            expect( onEnum.length ).toBe( 1 );
            expect( onEnum[0] ).toContain("An integer pattern matches a value of type 'int'; this value is of type 'Fruit'.");

            const onOptional = await errorsOf(`
                export function f( o: Optional<int> ): int {
                    return case o is 0 => 10 is None{} => 0;
                }
            `);
            expect( onOptional.length ).toBe( 1 );
            expect( onOptional[0] ).toContain("An integer pattern matches a value of type 'int'");
        });
    });
});

describe("`fail` as the arm of an expression", () => {

    test("`case ... else fail` over an enum", async () => {
        const f = await compileFn(`
            enum Fruit { Apple, Banana, Cherry }
            export function f( d: data ): int {
                const fruit = d as Fruit;
                return case fruit is Apple => 10 is Banana => 20 else fail;
            }
        `);
        const callData = ( n: number ) => {
            const r = Machine.eval( new Application( f, UPLCConst.data( new DataI( n ) ) ) ).result;
            return r instanceof CEKConst ? r.value : "fail";
        };
        expect( callData( 0 ) ).toBe( 10n );
        expect( callData( 1 ) ).toBe( 20n );
        expect( callData( 2 ) ).toBe("fail");
    });

    test("an `is` arm that fails, and no type written anywhere", async () => {
        const f = await compileFn(`
            export function f( n: int ): int {
                const doubled = case n is 0 => fail is 1 => 2 else n + n;
                return doubled;
            }
        `);
        expect([ 0, 1, 5 ].map( n => call( f, n ) )).toEqual([ "fail", 2n, 10n ]);
    });

    test("every `is` arm fails: the type is the one of the `else` arm", async () => {
        const f = await compileFn(`
            export function f( n: int ): int {
                const x = case n is 0 => fail is 1 => fail else n;
                return x;
            }
        `);
        expect([ 0, 1, 5 ].map( n => call( f, n ) )).toEqual([ "fail", "fail", 5n ]);
    });

    test("the arms that do not fail still have to agree", async () => {
        const errors = await errorsOf(`
            export function f( n: int ): int {
                const x = case n is 0 => 1 is 1 => #ff else fail;
                return 0;
            }
        `);
        expect( errors.length ).toBe( 1 );
        expect( errors[0] ).toContain("Type 'bytes' is not assignable to type 'int'.");
    });

    test("`cond ? value : fail`, and `cond ? fail : value`", async () => {
        const positive = await compileFn(`
            export function f( n: int ): int { return n > 0 ? n : fail; }
        `);
        expect([ 5, 1, 0, -3 ].map( n => call( positive, n ) )).toEqual([ 5n, 1n, "fail", "fail" ]);

        const notPositive = await compileFn(`
            export function f( n: int ): int { return n > 0 ? fail : n; }
        `);
        expect([ 5, 1, 0, -3 ].map( n => call( notPositive, n ) )).toEqual([ "fail", "fail", 0n, -3n ]);
    });

    test("a `fail` arm takes the type of the other one", async () => {
        const errors = await errorsOf(`
            export function f( n: int ): bytes {
                const x = n > 0 ? fail : n;
                return x;
            }
        `);
        expect( errors.length ).toBe( 1 );
        expect( errors[0] ).toContain("Type 'int' is not assignable to type 'bytes'.");
    });
});

describe("one statement, with its `;`, as the body of an `if`, of an `else` or of a `when`", () => {

    test("an assignment needs no braces", async () => {
        const f = await compileFn(`
            export function f( n: int ): int {
                let x = 0;
                if( n == 0 ) x = 10; else x = 20;
                if( n == 5 ) x += 1;
                if( n == 6 ) x++; else x--;
                return x;
            }
        `);
        expect([ 0, 1, 5, 6 ].map( n => call( f, n ) )).toEqual([ 9n, 19n, 20n, 21n ]);
    });

    test("nor does `fail` with a message, nor `trace`", async () => {
        const f = await compileFn(`
            export function f( n: int ): int {
                let x = 0;
                match n {
                    when 0: trace "zero";
                    when 1: fail "one";
                    when 2: x = 2;
                    else x = 3;
                }
                if( n == 7 ) fail "seven"; else x = x + 10;
                if( n == 8 ) trace x; else trace "not eight";
                return x;
            }
        `);
        expect([ 0, 1, 2, 3, 7, 8 ].map( n => call( f, n ) )).toEqual([ 10n, "fail", 12n, 13n, "fail", 13n ]);
    });

    test("an `else` goes with the nearest `if`", async () => {
        const f = await compileFn(`
            export function f( n: int ): int {
                let x = 0;
                if( n > 0 ) if( n > 10 ) x = 2; else x = 1;
                return x;
            }
        `);
        expect([ -5, 0, 3, 50 ].map( n => call( f, n ) )).toEqual([ 0n, 0n, 1n, 2n ]);
    });

    test("a block reads the same with or without the `;`", async () => {
        const withSemicolons = await compileFn(`
            export function f( n: int ): int {
                let x = 0;
                x = 10;
                trace x;
                x = x + n;
                if( x > 100 ) { fail "too much"; }
                return x;
            }
        `);
        const without = await compileFn(`
            export function f( n: int ): int {
                let x = 0
                x = 10
                trace x
                x = x + n
                if( x > 100 ) { fail "too much" }
                return x
            }
        `);
        expect( showUPLC( withSemicolons ) ).toBe( showUPLC( without ) );
        expect( call( withSemicolons, 3 ) ).toBe( 13n );
        expect( call( withSemicolons, 300 ) ).toBe("fail");
    });
});
