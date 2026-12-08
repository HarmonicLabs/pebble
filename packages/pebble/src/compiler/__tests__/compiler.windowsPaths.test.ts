import { testOptions, COMPILER_VERSION, CompilerOptions } from "../../IR/toUPLC/CompilerOptions";
import { createMemoryCompilerIoApi } from "../io/CompilerIoApi";
import { Compiler } from "../Compiler";
import { TestResult } from "../test/TestResult";
import { fromUtf8, toHex } from "@harmoniclabs/uint8array-utils";
import { SourceLocation } from "@harmoniclabs/plutus-machine";

/**
 * A project under a Windows root (`C:\project`): what the CLI passes on Windows, where
 * `path.resolve` writes paths with `\`.
 *
 * The compiler builds its paths with `/`. With a root written with `\` the entry became
 * `C:\project//C:\project/src/index.pebble` ("entry file does not exist"), and an import of
 * a file given by its Windows path resolved from `/`. These tests run on every system: the
 * files are in memory, under the names Node.js would open on Windows.
 *
 * Each case is compared with the same project under a POSIX root: same bytes, same source
 * map, same locations.
 */

const lines = ( ...ls: string[] ) => ls.join( "\n" );
const at = ( l: SourceLocation | undefined ) => l ? `${l.source}:${l.line}:${l.column}` : "-";

const CONSTS = lines(
/* 1 */ "export function base(): int {",
/* 2 */ "    return 10;",
/* 3 */ "}",
);
// in a subdirectory, importing from its parent
const MATH = lines(
/* 1 */ "import { base } from \"../consts\";",
/* 2 */ "export function check( a: int ): int {",
/* 3 */ "    assert a > base();",
/* 4 */ "    return a;",
/* 5 */ "}",
);
const INDEX = lines(
/* 1 */ "import { check } from \"./lib/math.pebble\";",
/* 2 */ "function entry( a: int ): int {",
/* 3 */ "    return check( a ) + 1;",
/* 4 */ "}",
);
const TESTS = lines(
/* 1 */ "import { check } from \"./lib/math.pebble\";",
/* 2 */ "test passes() { assert check( 11 ) == 11; }",
/* 3 */ "test fails() { assert check( 5 ) == 5; }",
);

const FILES: [ string, string ][] = [
    [ "src/index.pebble", INDEX ],
    [ "src/index.test.pebble", TESTS ],
    [ "src/consts.pebble", CONSTS ],
    [ "src/lib/math.pebble", MATH ],
];

/** the project's files under `dir` (`/` separated, no leading `/`: the memory IO's names) */
function makeCompiler( dir: string )
{
    const ioApi = createMemoryCompilerIoApi({
        sources: new Map( FILES.map( ([ name, src ]) => [ dir + "/" + name, fromUtf8( src ) ] ) ),
        useConsoleAsOutput: false,
    });
    const compiler = new Compiler( ioApi, { ...testOptions, compilerVersion: COMPILER_VERSION } as CompilerOptions );
    return { compiler, ioApi };
}

async function exported( dir: string, root: string, entry: string )
{
    const { compiler } = makeCompiler( dir );
    const { bytes, sourceMap } = await compiler.exportWithSourceMap({ functionName: "entry", root, entry } as any );
    expect( compiler.diagnostics.map( String ) ).toEqual( [] );
    return { hex: toHex( bytes ), sourceMap };
}

async function tested( dir: string, root: string, entry: string ): Promise<Record<string, string[]>>
{
    const { compiler } = makeCompiler( dir );
    const results: TestResult[] = await compiler.test({ root, entry } as any );
    expect( compiler.diagnostics.map( String ) ).toEqual( [] );
    const out: Record<string, string[]> = {};
    for( const r of results )
    {
        const err = r.iterations[ r.iterations.length - 1 ]?.error;
        out[ r.name ] = r.passed ? [ "PASS" ] : [
            at( err?.location ),
            ...( err?.stack ?? [] ).map( f => `${f.functionName ?? "?"}@${at( f.location )}` )
        ];
    }
    return out;
}

describe("a project under a Windows root", () => {

    test("`pebble export`: the entry relative to a root written with `\\`", async () => {
        const posix = await exported( "project", "/project", "./src/index.pebble" );
        const windows = await exported( "C:/project", "C:\\project", "./src/index.pebble" );

        expect( windows.hex ).toEqual( posix.hex );
        // every file found (the imports too), each named from the root
        expect( [ ...windows.sourceMap.sources ].sort() ).toEqual([
            "src/consts.pebble",
            "src/index.pebble",
            "src/lib/math.pebble",
        ]);
        expect( windows.sourceMap ).toEqual( posix.sourceMap );
    });

    test("a root written with `/`, and one ending with its separator", async () => {
        const posix = await exported( "project", "/project", "./src/index.pebble" );
        for( const root of [ "C:/project", "C:\\project\\", "C:/project/" ] )
        {
            const windows = await exported( "C:/project", root, "./src/index.pebble" );
            expect( windows.hex ).toEqual( posix.hex );
            expect( windows.sourceMap ).toEqual( posix.sourceMap );
        }
    });

    test("`pebble test`: the entry given by its Windows path, importing other files", async () => {
        const posix = await tested( "project", "/project", "/project/src/index.test.pebble" );
        const windows = await tested( "C:/project", "C:\\project", "C:\\project\\src\\index.test.pebble" );

        expect( posix ).toEqual({
            passes: [ "PASS" ],
            fails: [
                "src/lib/math.pebble:3:5",
                "check@src/lib/math.pebble:3:5",
                "test fails@src/index.test.pebble:3:23",
            ],
        });
        expect( windows ).toEqual( posix );
    });

    test("a file on another drive than the root is not taken for one of the project", async () => {
        const { compiler } = makeCompiler( "D:/elsewhere" );
        await expect(
            compiler.exportWithSourceMap({ functionName: "entry", root: "C:\\project", entry: "./src/index.pebble" } as any )
        ).rejects.toThrow( "C:/project/src/index.pebble" );
    });
});
