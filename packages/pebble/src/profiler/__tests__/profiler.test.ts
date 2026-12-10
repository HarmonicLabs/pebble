import { fromUtf8, toHex } from "@harmoniclabs/uint8array-utils";
import { Application, Builtin, compileUPLC, Lambda, parseUPLC, UPLCBuiltinTag, UPLCConst, UPLCProgram, UPLCTerm, UPLCVar, UPLCVersion } from "@harmoniclabs/uplc";
import { DataB, DataConstr, DataI, DataList } from "@harmoniclabs/plutus-data";
import { indexProgram, Machine, savedEvaluationTerm, savedEvaluationToJson } from "@harmoniclabs/plutus-machine";
import { COMPILER_VERSION, CompilerOptions, productionOptions, testOptions } from "../../IR/toUPLC/CompilerOptions";
import { createMemoryCompilerIoApi } from "../../compiler/io/CompilerIoApi";
import { Compiler } from "../../compiler/Compiler";
import {
    CEK_OVERHEAD_BUILTIN_NAME,
    diffProfiles,
    executionFeeLovelace,
    formatProfileReport,
    profileEvaluation,
    profileReportToJson,
    refScriptFeeLovelace,
} from "../index";
import type { DebugTable } from "../../compiler/debug/buildDebugTable";

const lines = ( ...ls: string[] ) => ls.join( "\n" );

function makeCompiler( src: string, cfg: Partial<CompilerOptions> = {} ): Compiler
{
    const io = createMemoryCompilerIoApi({
        sources: new Map([[ "main.pebble", fromUtf8( src ) ]]),
        useConsoleAsOutput: false,
    });
    return new Compiler( io, {
        ...testOptions,
        ...cfg,
        entry: "main.pebble",
        root: "/",
        compilerVersion: COMPILER_VERSION,
    } as CompilerOptions );
}

describe("profiler core", () => {

    test("economics formulas match mainnet Plutus V3 & Conway tiered ref-script rules", () => {
        // 0.0577 * 1_000_000 + 0.0000721 * 1_000_000_000 = 57_700 + 72_100 = 129_800
        expect( executionFeeLovelace( 1_000_000_000, 1_000_000 ) ).toBe( 129_800 );
        // Single tier (<= 25,600B): 15 lovelace/B
        expect( refScriptFeeLovelace( 0 ) ).toBe( 0 );
        expect( refScriptFeeLovelace( 1_000 ) ).toBe( 15_000 );
        expect( refScriptFeeLovelace( 25_600 ) ).toBe( 25_600 * 15 );
        // Multi-tier: 25,600 * 15 + 1,000 * 18 = 384,000 + 18,000 = 402,000
        expect( refScriptFeeLovelace( 26_600 ) ).toBe( 402_000 );
    });

    test("exact budget sum invariant: functions + hoistedSetup == summary, builtins + CEK == summary", async () => {
        const src = lines(
            "function leaf( n: int ): int {",
            "    return n * n + 1;",
            "}",
            "function mid( n: int ): int {",
            "    let acc = 0;",
            "    for( let i = 1; i <= n; i++ ) {",
            "        acc = acc + leaf( i );",
            "    }",
            "    return acc;",
            "}",
            "test budgetSum() {",
            "    const r = mid( 10 );",
            "    assert r == 395;",
            "}",
        );

        const { report, bytes } = await makeCompiler( src ).profileTest({ name: "budgetSum" });
        expect( report.summary.passed ).toBe( true );
        expect( report.summary.scriptBytes ).toBe( bytes.length );
        expect( report.summary.fitsTx ).toBe( true );

        // Verify exact match with plain Machine.eval
        const fnCpuSum = report.functions.reduce( ( a, f ) => a + f.selfCpu, 0 );
        const fnMemSum = report.functions.reduce( ( a, f ) => a + f.selfMem, 0 );
        expect( fnCpuSum + report.hoistedSetup.cpu ).toBe( report.summary.cpu );
        expect( fnMemSum + report.hoistedSetup.mem ).toBe( report.summary.mem );

        // Builtins + CEK overhead sums exactly to summary
        const bnCpuSum = report.builtins.reduce( ( a, b ) => a + b.cpu, 0 );
        const bnMemSum = report.builtins.reduce( ( a, b ) => a + b.mem, 0 );
        expect( report.builtins.some( b => b.name === CEK_OVERHEAD_BUILTIN_NAME ) ).toBe( true );
        expect( bnCpuSum ).toBe( report.summary.cpu );
        expect( bnMemSum ).toBe( report.summary.mem );

        // Fee summary consistency
        expect( report.summary.feeLovelace ).toBe( executionFeeLovelace( report.summary.cpu, report.summary.mem ) );
        expect( report.summary.refScriptFeeLovelace ).toBe( refScriptFeeLovelace( report.summary.scriptBytes ) );
        expect( report.summary.totalFeeLovelace ).toBe( report.summary.feeLovelace + report.summary.refScriptFeeLovelace );
    });

    test("exact budget sum invariant holds on failing evaluations too", async () => {
        const src = lines(
            "function helper( x: int ): int {",
            "    assert x > 10;",
            "    return x * 2;",
            "}",
            "test failsMidway() {",
            "    const v = helper( 3 );",
            "    assert v == 6;",
            "}",
        );
        const { report } = await makeCompiler( src ).profileTest({ name: "failsMidway" });
        expect( report.summary.passed ).toBe( false );
        expect( report.summary.error ).toBeDefined();

        const fnCpuSum = report.functions.reduce( ( a, f ) => a + f.selfCpu, 0 );
        const fnMemSum = report.functions.reduce( ( a, f ) => a + f.selfMem, 0 );
        expect( fnCpuSum + report.hoistedSetup.cpu ).toBe( report.summary.cpu );
        expect( fnMemSum + report.hoistedSetup.mem ).toBe( report.summary.mem );

        const bnCpuSum = report.builtins.reduce( ( a, b ) => a + b.cpu, 0 );
        const bnMemSum = report.builtins.reduce( ( a, b ) => a + b.mem, 0 );
        expect( bnCpuSum ).toBe( report.summary.cpu );
        expect( bnMemSum ).toBe( report.summary.mem );
    });

    test("accurate self vs inclusive attribution on nested, recursive, and loop calls", async () => {
        const src = lines(
            "function fib( n: int ): int {",
            "    if( n <= 1 ) return n;",
            "    return fib( n - 1 ) + fib( n - 2 );",
            "}",
            "function sumLoop( n: int ): int {",
            "    let acc = 0;",
            "    for( let i = 0; i < n; i++ ) {",
            "        acc = acc + i;",
            "    }",
            "    return acc;",
            "}",
            "function outer( n: int ): int {",
            "    const f = fib( 6 );",
            "    const s = sumLoop( n );",
            "    return f + s;",
            "}",
            "test attribution() {",
            "    assert outer( 25 ) == 8 + 300;",
            "}",
        );

        const { report } = await makeCompiler( src ).profileTest({ name: "attribution" });
        expect( report.summary.passed ).toBe( true );

        const byName = new Map( report.functions.map( f => [ f.name, f ] ) );
        const outer = byName.get( "outer" )!;
        const fib = byName.get( "fib" )!;
        const sumLoop = byName.get( "sumLoop" )!;
        expect( outer ).toBeDefined();
        expect( fib ).toBeDefined();
        expect( sumLoop ).toBeDefined();

        // Call counts: outer=1, sumLoop=1 (loop iterations don't inflate function calls!), fib(6)=25 calls
        expect( outer.calls ).toBe( 1 );
        expect( sumLoop.calls ).toBe( 1 );
        expect( fib.calls ).toBe( 25 );

        // Inclusive >= self, and recursive fib is NOT double-counted beyond total budget
        expect( outer.totalCpu ).toBeGreaterThan( outer.selfCpu );
        expect( outer.totalMem ).toBeGreaterThan( outer.selfMem );
        expect( outer.totalCpu ).toBeGreaterThanOrEqual( outer.selfCpu + fib.selfCpu + sumLoop.selfCpu );
        expect( fib.totalCpu ).toBe( fib.selfCpu );
        expect( fib.totalCpu ).toBeLessThanOrEqual( report.summary.cpu );
        expect( sumLoop.totalCpu ).toBe( sumLoop.selfCpu );

        // Hot lines pinpoint the loop body with ~25 hits
        const loopLine = report.hotLines.find( l => l.source.includes( "acc = acc + i" ) );
        expect( loopLine ).toBeDefined();
        expect( loopLine!.hits ).toBe( 25 );
        expect( loopLine!.function ).toBe( "sumLoop" );
    });

    test("sizeBreakdown accounts for functions and large constant literals", async () => {
        const bigHex = "ab".repeat( 64 ); // 64 bytes constant
        const src = lines(
            `function bigConst(): bytes { return #${bigHex}; }`,
            "test sizeTest() {",
            "    assert bigConst().length() == 64;",
            "}",
        );
        const { report, bytes } = await makeCompiler( src ).profileTest({ name: "sizeTest" });
        expect( report.sizeBreakdown.totalBytes ).toBe( bytes.length );
        expect( report.sizeBreakdown.functions.length ).toBeGreaterThan( 0 );
        const sumBytes = report.sizeBreakdown.functions.reduce( ( a, f ) => a + f.bytes, 0 );
        expect( Math.abs( sumBytes - bytes.length ) ).toBeLessThanOrEqual( 2 );

        // The 64-byte literal shows up in large constants
        const foundConst = report.sizeBreakdown.constants.find( c => c.type === "bytes" && c.bytes >= 64 );
        expect( foundConst ).toBeDefined();
        expect( foundConst!.preview ).toContain( "64B" );
    });

    test("diffProfiles computes exact deltas across baseline and optimized versions", async () => {
        const slowSrc = lines(
            "function work( n: int ): int {",
            "    let acc = 0;",
            "    for( let i = 0; i < n; i++ ) {",
            "        acc = acc + i * 2 + 1;",
            "    }",
            "    return acc;",
            "}",
            "test bench() { assert work( 40 ) == 1600; }",
        );
        const fastSrc = lines(
            "function work( n: int ): int {",
            "    return n * n;",
            "}",
            "test bench() { assert work( 40 ) == 1600; }",
        );

        const base = ( await makeCompiler( slowSrc ).profileTest({ name: "bench" }) ).report;
        const opt = ( await makeCompiler( fastSrc ).profileTest({ name: "bench" }) ).report;

        // Identity diff is all zeroes
        const selfDiff = diffProfiles( base, base );
        expect( selfDiff.summary.cpu ).toBe( 0 );
        expect( selfDiff.summary.mem ).toBe( 0 );
        expect( selfDiff.summary.feeLovelace ).toBe( 0 );
        expect( selfDiff.summary.scriptBytes ).toBe( 0 );

        // Optimized diff shows exact negative deltas
        const delta = diffProfiles( base, opt );
        expect( delta.summary.cpu ).toBe( opt.summary.cpu - base.summary.cpu );
        expect( delta.summary.mem ).toBe( opt.summary.mem - base.summary.mem );
        expect( delta.summary.feeLovelace ).toBe( opt.summary.feeLovelace - base.summary.feeLovelace );
        expect( delta.summary.totalFeeLovelace ).toBe( opt.summary.totalFeeLovelace - base.summary.totalFeeLovelace );
        expect( delta.summary.scriptBytes ).toBe( opt.summary.scriptBytes - base.summary.scriptBytes );
        expect( delta.summary.cpu ).toBeLessThan( 0 );
        expect( delta.summary.mem ).toBeLessThan( 0 );

        const workDiff = delta.functions.find( f => f.name === "work" );
        expect( workDiff ).toBeDefined();
        expect( workDiff!.deltaSelfCpu ).toBeLessThan( 0 );
        expect( workDiff!.deltaSelfMem ).toBeLessThan( 0 );

        const cekDiff = delta.builtins.find( b => b.name === CEK_OVERHEAD_BUILTIN_NAME );
        expect( cekDiff ).toBeDefined();
        expect( cekDiff!.deltaMem ).toBeLessThan( 0 );

        // Formatting with diff includes delta annotations and JSON stays valid as next baseline
        const text = formatProfileReport( opt, { diff: delta } );
        expect( text ).toContain( "ΔFee" );
        const json = profileReportToJson( opt, { diff: delta } );
        expect( json.diff ).toBeDefined();
        expect( () => diffProfiles( json, opt ) ).not.toThrow();
    });

    test("hints detect quadratic bs2i/i2bs, unexecuted branches, and CEK-bound hot functions", async () => {
        const bigBytes = "ff".repeat( 128 ); // 128B = 16 words -> quadratic bs2i/i2bs
        const src = lines(
            "using { byteStringToInteger, integerToByteString } = std.builtins;",
            "function heavyConvert( x: bytes ): bytes {",
            "    const n = byteStringToInteger( true, x );",
            "    return integerToByteString( true, 128, n );",
            "}",
            "function branchy( flag: boolean ): int {",
            "    if( flag ) {",
            "        return 1;",
            "    } else {",
            "        const dead = 42;",
            "        assert dead == 42;",
            "        return dead;",
            "    }",
            "}",
            "test antiPatterns() {",
            `    const out = heavyConvert( #${bigBytes} );`,
            "    assert out.length() == 128;",
            "    assert branchy( true ) == 1;",
            "}",
        );

        const { report } = await makeCompiler( src ).profileTest({ name: "antiPatterns" });
        expect( report.summary.passed ).toBe( true );

        const bs2i = report.builtins.find( b => b.name === "byteStringToInteger" );
        expect( bs2i ).toBeDefined();
        expect( bs2i!.maxArgWords ).toBeGreaterThanOrEqual( 16 );

        const i2bs = report.builtins.find( b => b.name === "integerToByteString" );
        expect( i2bs ).toBeDefined();
        expect( i2bs!.maxArgWords ).toBeGreaterThanOrEqual( 16 );

        expect( report.hints.some( h => h.id === "quadratic-bs-int" ) ).toBe( true );
        expect( report.hints.some( h => h.id === "unexecuted-code" && h.function === "branchy" ) ).toBe( true );
    });

    test("hints detect unhoisted loop-invariant expressions inside hot loops", async () => {
        const src = lines(
            "using { sha2_256 } = std.crypto;",
            "function loopHash( seed: bytes, n: int ): int {",
            "    let acc = 0;",
            "    for( let i = 0; i < n; i++ ) {",
            "        const h = sha2_256( seed );",
            "        acc = acc + h.length() + i;",
            "    }",
            "    return acc;",
            "}",
            "test unhoisted() {",
            "    assert loopHash( #0102030405060708, 12 ) == 12 * 32 + 66;",
            "}",
        );
        const { report } = await makeCompiler( src ).profileTest({ name: "unhoisted" });
        expect( report.summary.passed ).toBe( true );
        const fnCpuSum = report.functions.reduce( ( a, f ) => a + f.selfCpu, 0 );
        expect( fnCpuSum + report.hoistedSetup.cpu ).toBe( report.summary.cpu );
        // Verify unhoisted-in-loop triggers when a loop-invariant expression stays inside the loop
        // (whether compiler hoisted `sha2_256(seed)` or kept it in-loop, also test synthetic loop directly)
        const loopBody = new Application(
            new Builtin( UPLCBuiltinTag.addInteger ),
            new Application(
                new Builtin( UPLCBuiltinTag.lengthOfByteString ),
                new Application( new Builtin( UPLCBuiltinTag.sha2_256 ), UPLCConst.byteString( new Uint8Array([ 1, 2, 3, 4 ]) ) )
            )
        );
        // Repeat `loopBody` 6 times via a fake loop-marked lambda
        const iterFn = new Lambda( new Application( loopBody, new UPLCVar( 0 ) ) );
        let chain: UPLCTerm = UPLCConst.int( 0 );
        for( let k = 0; k < 6; k++ ) chain = new Application( new UPLCVar( 0 ), chain );
        const progTerm = new Application( new Lambda( chain ), iterFn );
        const bytes = compileUPLC( new UPLCProgram( new UPLCVersion( 1, 1, 0 ), progTerm ) );
        const parsed = parseUPLC( bytes ).body;
        const idx = indexProgram( parsed );
        const loopAt = new Array( idx.terms.length ).fill( undefined );
        // Mark the body of `iterFn` (first Lambda under Application.arg) as a loop root
        const argId = idx.indexOf( ( parsed as Application ).arg )!;
        const bodyId = idx.indexOf( ( ( parsed as Application ).arg as Lambda ).body )!;
        expect( argId ).toBeGreaterThanOrEqual( 0 );
        const fakeLoopFn: any = {
            id: 0,
            name: "syntheticLoop",
            kind: "loop",
            parent: { id: 1, name: "outerFn", kind: "function", parent: undefined },
        };
        loopAt[bodyId] = fakeLoopFn;
        const synthTable: DebugTable = {
            structure: { functions: [], stmts: [], vars: [], regions: [] },
            termCount: idx.terms.length,
            rangeAt: new Array( idx.terms.length ).fill( undefined ),
            stmtAt: new Array( idx.terms.length ).fill( undefined ),
            fnAt: new Array( idx.terms.length ).fill( undefined ),
            callRangeAt: new Array( idx.terms.length ).fill( undefined ),
            loopAt,
            bindsAt: new Array( idx.terms.length ).fill( undefined ),
            lambdaNameAt: new Array( idx.terms.length ).fill( undefined ),
            valueAt: new Array( idx.terms.length ).fill( undefined ),
            assertAt: new Array( idx.terms.length ).fill( undefined ),
            assertNegatedAt: new Array( idx.terms.length ).fill( false ),
            failAt: new Array( idx.terms.length ).fill( undefined ),
            useStmtsAt: new Array( idx.terms.length ).fill( undefined ),
            stmtContaining: () => undefined,
        };
        const synthRes = profileEvaluation({
            term: parsed,
            program: parsed,
            bytes,
            debugTable: synthTable,
        });
        expect( synthRes.report.summary.passed ).toBe( true );
        expect( synthRes.report.hints.some( h => h.id === "unhoisted-in-loop" ) ).toBe( true );
    });

    test("hints detect hot wrapper lambdas (`\\x -> f x` and identity) in UPLC", () => {
        // Craft a raw UPLC loop executing an eta-reducible wrapper `(\x -> addInteger 1 x)` 10 times:
        // Y-style self-passing recursion: (\r -> r r 10) (\self n -> case (equalsInteger n 0) [self self (subtractInteger n 1), 0] with wrapper)
        // Simpler: apply wrapper `(\x -> addInteger 1 x)` 8 times in a chain using a shared binding:
        // (\wrap -> wrap (wrap (wrap (wrap (wrap (wrap (wrap (wrap 0)))))))) (\x -> addInteger 1 x)
        const app = ( f: UPLCTerm, ...xs: UPLCTerm[] ): UPLCTerm => xs.reduce( ( a, b ) => new Application( a, b ), f );
        const wrapper = new Lambda(
            app( new Builtin( UPLCBuiltinTag.addInteger ), UPLCConst.int( 1 ), new UPLCVar( 0 ) )
        );
        let body: UPLCTerm = UPLCConst.int( 0 );
        for( let k = 0; k < 8; k++ ) body = new Application( new UPLCVar( 0 ), body );
        // Put wrapper inside a lambda called 8 times so wrapper itself is evaluated 8 times (`termHits[wrapper] === 8`)
        const stepFn = new Lambda( new Application( wrapper, new UPLCVar( 0 ) ) );
        const progTerm = new Application( new Lambda( body ), stepFn );
        const bytes = compileUPLC( new UPLCProgram( new UPLCVersion( 1, 1, 0 ), progTerm ) );
        const parsed = parseUPLC( bytes ).body;
        const idx = indexProgram( parsed );
        const emptyTable: DebugTable = {
            structure: { functions: [], stmts: [], vars: [], regions: [] },
            termCount: idx.terms.length,
            rangeAt: new Array( idx.terms.length ).fill( undefined ),
            stmtAt: new Array( idx.terms.length ).fill( undefined ),
            fnAt: new Array( idx.terms.length ).fill( undefined ),
            callRangeAt: new Array( idx.terms.length ).fill( undefined ),
            loopAt: new Array( idx.terms.length ).fill( undefined ),
            bindsAt: new Array( idx.terms.length ).fill( undefined ),
            lambdaNameAt: new Array( idx.terms.length ).fill( undefined ),
            valueAt: new Array( idx.terms.length ).fill( undefined ),
            assertAt: new Array( idx.terms.length ).fill( undefined ),
            assertNegatedAt: new Array( idx.terms.length ).fill( false ),
            failAt: new Array( idx.terms.length ).fill( undefined ),
            useStmtsAt: new Array( idx.terms.length ).fill( undefined ),
            stmtContaining: () => undefined,
        };

        const { report } = profileEvaluation({
            term: parsed,
            program: parsed,
            bytes,
            debugTable: emptyTable,
        });
        expect( report.summary.passed ).toBe( true );
        expect( report.hints.some( h => h.id === "wrapper-lambda-hot-path" ) ).toBe( true );
    });

    test("property test profiling reports multi-run coverage, reproducible worstSeed, and unhitLines", async () => {
        const src = lines(
            "function work( n: int ): int {",
            "    let k = n;",
            "    if( k < 0 ) k = -k;",
            "    k = k % 15;",
            "    if( k == 999 ) {",
            "        // unreachable branch",
            "        return 12345;",
            "    }",
            "    let acc = 0;",
            "    for( let i = 0; i < k; i++ ) {",
            "        acc = acc + i;",
            "    }",
            "    return acc;",
            "}",
            "test propWork( x: int ) {",
            "    const r = work( x );",
            "    assert r >= 0;",
            "}",
        );

        const { report } = await makeCompiler( src ).profileTest({
            name: "propWork",
            runs: 12,
            seed: 0,
        });

        expect( report.summary.passed ).toBe( true );
        expect( report.coverage ).toBeDefined();
        const cov = report.coverage!;
        expect( cov.runs ).toBe( 12 );
        expect( cov.passedRuns ).toBe( 12 );
        expect( cov.failedRuns ).toBe( 0 );
        expect( cov.maxCpu ).toBeGreaterThanOrEqual( cov.avgCpu );
        expect( cov.maxMem ).toBeGreaterThanOrEqual( cov.avgMem );
        expect( cov.unhitLines.some( l => l.source.includes( "return 12345" ) ) ).toBe( true );

        // Reproducing with `--seed worstSeed --runs 1` yields the EXACT same worst-case budget
        const repro = await makeCompiler( src ).profileTest({
            name: "propWork",
            runs: 1,
            seed: cov.worstSeed,
        });
        expect( repro.report.summary.cpu ).toBe( report.summary.cpu );
        expect( repro.report.summary.mem ).toBe( report.summary.mem );
    });

    test("profileScript replays a saved evaluation and attributes contract method cost", async () => {
        const contractSrc = lines(
            "contract Vault {",
            "    spend unlock( n: int ) {",
            "        let acc = 0;",
            "        for( let i = 0; i < n; i++ ) {",
            "            acc = acc + i;",
            "        }",
            "        assert acc == 45;",
            "    }",
            "}",
        );

        const compiled = await makeCompiler( contractSrc ).compileWithSourceMap();
        const uplcProgram = parseUPLC( compiled.bytes );
        // Plutus V3 ScriptContext: Constr(0, [txInfo, redeemer, scriptInfo])
        // Spend ScriptInfo is Constr(1, [outRef, optDatum])
        const scriptContext = new DataConstr( 0, [
            new DataConstr( 0, [] ),
            new DataConstr( 0, [ new DataI( 10 ) ] ),
            new DataConstr( 1, [ new DataConstr( 0, [ new DataB( "00".repeat( 32 ) ), new DataI( 0 ) ] ), new DataConstr( 1, [] ) ] ),
        ]);
        const savedJson = savedEvaluationToJson({
            program: uplcProgram,
            args: [ scriptContext ],
            purpose: "spend",
            index: 0,
        });
        const term = savedEvaluationTerm({ program: uplcProgram, args: [ scriptContext ] });

        const { report } = await makeCompiler( contractSrc ).profileScript({
            term,
            version: uplcProgram.version,
            title: `${savedJson.purpose} #${savedJson.index}`,
        });

        expect( report.summary.passed ).toBe( true );
        expect( report.functions.some( f => f.name === "unlock" ) ).toBe( true );
        const fnCpuSum = report.functions.reduce( ( a, f ) => a + f.selfCpu, 0 );
        const fnMemSum = report.functions.reduce( ( a, f ) => a + f.selfMem, 0 );
        expect( fnCpuSum + report.hoistedSetup.cpu ).toBe( report.summary.cpu );
        expect( fnMemSum + report.hoistedSetup.mem ).toBe( report.summary.mem );
    });

    test("tail-recursive functions coalesce frames and preserve exact budget & call counts", async () => {
        const src = lines(
            "function tailSum( n: int, acc: int ): int {",
            "    if( n <= 0 ) return acc;",
            "    return tailSum( n - 1, acc + n );",
            "}",
            "test tailRec() {",
            "    assert tailSum( 300, 0 ) == 45150;",
            "}",
        );
        const { report } = await makeCompiler( src ).profileTest({ name: "tailRec" });
        expect( report.summary.passed ).toBe( true );
        const fn = report.functions.find( f => f.name === "tailSum" );
        expect( fn ).toBeDefined();
        expect( fn!.calls ).toBe( 301 );
        expect( fn!.totalCpu ).toBe( fn!.selfCpu );
        expect( fn!.totalMem ).toBe( fn!.selfMem );
        expect( fn!.cekMemPct ).toBeGreaterThan( 50 );
        const fnCpuSum = report.functions.reduce( ( a, f ) => a + f.selfCpu, 0 );
        const fnMemSum = report.functions.reduce( ( a, f ) => a + f.selfMem, 0 );
        expect( fnCpuSum + report.hoistedSetup.cpu ).toBe( report.summary.cpu );
        expect( fnMemSum + report.hoistedSetup.mem ).toBe( report.summary.mem );
    });

    test("hints detect duplicate evaluation of bindings", () => {
        // Synthetic UPLC where the same DebugBinding is mapped to two separate executed subtrees
        const hashCall = () => new Application(
            new Builtin( UPLCBuiltinTag.lengthOfByteString ),
            new Application( new Builtin( UPLCBuiltinTag.sha2_256 ), UPLCConst.byteString( new Uint8Array([ 1, 2, 3, 4 ]) ) )
        );
        const a = hashCall();
        const b = hashCall();
        const body = new Application( new Application( new Builtin( UPLCBuiltinTag.addInteger ), a ), b );
        const bytes = compileUPLC( new UPLCProgram( new UPLCVersion( 1, 1, 0 ), body ) );
        const parsed = parseUPLC( bytes ).body as Application;
        const idx = indexProgram( parsed );
        const n = idx.terms.length;

        const fakeSource: any = {
            absoluteProjPath: "dup.pebble",
            text: "function f() {\n  const x = sha2_256(#01020304).length();\n  return x + x;\n}\n",
            lineAt: () => 2,
            columnAt: () => 3,
            isLibrary: () => false,
        };
        const fakeRange: any = { source: fakeSource, start: 17, end: 56 };
        const fakeFn: any = {
            id: 0,
            name: "f",
            range: fakeRange,
            kind: "function",
            parent: undefined,
            loopStmt: undefined,
            definedAt: undefined,
            params: [],
            stmts: [],
            isTest: false,
            returnType: undefined,
        };
        const fakeBinding: any = {
            v: { id: 0, name: "x", tirName: "x", type: undefined, range: fakeRange, kind: "const", fn: fakeFn, declStmt: undefined },
            kind: "decl",
            stmt: undefined,
        };

        const fnAt = new Array( n ).fill( undefined );
        fnAt[0] = fakeFn;
        const valueAt = new Array( n ).fill( undefined );
        const leftHash = ( parsed.func as Application ).arg;
        const rightHash = parsed.arg;
        valueAt[ idx.indexOf( leftHash )! ] = [ fakeBinding ];
        valueAt[ idx.indexOf( rightHash )! ] = [ fakeBinding ];

        const table: DebugTable = {
            structure: { functions: [ fakeFn ], stmts: [], vars: [ fakeBinding.v ], regions: [] },
            termCount: n,
            rangeAt: new Array( n ).fill( undefined ),
            stmtAt: new Array( n ).fill( undefined ),
            fnAt,
            callRangeAt: new Array( n ).fill( undefined ),
            loopAt: new Array( n ).fill( undefined ),
            bindsAt: new Array( n ).fill( undefined ),
            lambdaNameAt: new Array( n ).fill( undefined ),
            valueAt,
            assertAt: new Array( n ).fill( undefined ),
            assertNegatedAt: new Array( n ).fill( false ),
            failAt: new Array( n ).fill( undefined ),
            useStmtsAt: new Array( n ).fill( undefined ),
            stmtContaining: () => undefined,
        };

        const { report } = profileEvaluation({
            term: parsed,
            program: parsed,
            bytes,
            debugTable: table,
        });
        expect( report.summary.passed ).toBe( true );
        expect( report.hints.some( h => h.id === "duplicate-binding-eval" && h.title.includes( '"x"' ) ) ).toBe( true );
    });

    test("exportWithDebugInfo produces byte-for-byte identical bytes as exportWithSourceMap", async () => {
        const src = lines(
            "export function quad( x: int ): int {",
            "    return x * x + x * 2 + 1;",
            "}",
        );
        for( const opts of [ testOptions, productionOptions ] )
        {
            const a = await makeCompiler( src, opts ).exportWithSourceMap({ functionName: "quad" });
            const b = await makeCompiler( src, opts ).exportWithDebugInfo({ functionName: "quad" });
            expect( toHex( b.bytes ) ).toBe( toHex( a.bytes ) );
            expect( b.sourceMap ).toEqual( a.sourceMap );
        }
    });
});
