// `pebble profile` CLI tests: `--test`, `--eval`, `--json`, `--diff`, `--runs`, `--seed`, `--top`, `--sort`.
// Needs `dist` built (`npm run build:no-gen`) with the updated `@harmoniclabs/pebble` in node_modules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DataB, DataConstr, DataI } from "@harmoniclabs/plutus-data";
import { parseUPLC } from "@harmoniclabs/uplc";
import { savedEvaluationToJson } from "@harmoniclabs/plutus-machine";

const here = dirname( fileURLToPath( import.meta.url ) );
const cli = join( here, "..", "dist", "index.js" );

function project( source )
{
    const dir = mkdtempSync( join( tmpdir(), "pebble-profile-" ) );
    mkdirSync( join( dir, "src" ) );
    writeFileSync( join( dir, "src", "index.pebble" ), source );
    writeFileSync( join( dir, "pebble.config.json" ), JSON.stringify({
        entry: "./src/index.pebble",
        outDir: "./out",
        compilerVersion: ">=0.6.0",
    }));
    return dir;
}

function pebble( cwd, args )
{
    const r = spawnSync( process.execPath, [ cli, ...args ], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, FORCE_COLOR: "0" },
        timeout: 120_000,
    });
    return {
        out: r.stdout.replace( /\r\n/g, "\n" ),
        err: r.stderr.replace( /\r\n/g, "\n" ),
        code: r.status,
    };
}

const SAMPLE_SRC = `
function sumTo( n: int ): int {
    let acc = 0;
    for( let i = 1; i <= n; i++ ) {
        acc = acc + i;
    }
    return acc;
}

test unitBench() {
    assert sumTo( 20 ) == 210;
}

test propBench( x: int ) {
    const k = ( x < 0 ? -x : x ) % 12;
    assert sumTo( k ) >= 0;
}
`;

test( "pebble profile --test (human-readable & --json)", () => {
    const dir = project( SAMPLE_SRC );
    try {
        const human = pebble( dir, [ "profile", "--test", "unitBench" ] );
        assert.equal( human.code, 0, human.err );
        assert.ok( human.out.includes( "[PASS]" ), human.out );
        assert.ok( human.out.includes( "Functions" ), human.out );
        assert.ok( human.out.includes( "Builtins vs CEK Overhead" ), human.out );
        assert.ok( human.out.includes( "Script Size Breakdown" ), human.out );

        const jsonRes = pebble( dir, [ "profile", "--test", "unitBench", "--json", "--top", "5", "--sort", "mem" ] );
        assert.equal( jsonRes.code, 0, jsonRes.err );
        // Compact single-line deterministic JSON
        assert.equal( jsonRes.out.trim().split( "\n" ).length, 1 );
        const report = JSON.parse( jsonRes.out );
        assert.equal( report.summary.passed, true );
        assert.ok( report.summary.cpu > 0 );
        assert.ok( report.summary.mem > 0 );
        assert.ok( report.summary.feeLovelace > 0 );
        assert.ok( report.summary.scriptBytes > 0 );
        assert.ok( report.functions.length <= 5 );
        assert.ok( report.hotLines.length <= 5 );
    }
    finally { rmSync( dir, { recursive: true, force: true } ); }
});

test( "pebble profile --test property fuzzing with --runs and --seed", () => {
    const dir = project( SAMPLE_SRC );
    try {
        const r = pebble( dir, [ "profile", "--test", "propBench", "--runs", "8", "--seed", "0", "--json" ] );
        assert.equal( r.code, 0, r.err );
        const report = JSON.parse( r.out );
        assert.equal( report.summary.passed, true );
        assert.ok( report.coverage );
        assert.equal( report.coverage.runs, 8 );
        assert.equal( report.coverage.passedRuns, 8 );
        assert.ok( typeof report.coverage.worstSeed === "number" );

        // Reproducing the exact worst seed gives identical CPU/mem
        const repro = pebble( dir, [
            "profile", "--test", "propBench",
            "--runs", "1",
            "--seed", String( report.coverage.worstSeed ),
            "--json",
        ]);
        assert.equal( repro.code, 0, repro.err );
        const reproReport = JSON.parse( repro.out );
        assert.equal( reproReport.summary.cpu, report.summary.cpu );
        assert.equal( reproReport.summary.mem, report.summary.mem );
    }
    finally { rmSync( dir, { recursive: true, force: true } ); }
});

test( "pebble profile --diff reports exact deltas and output works as next baseline", () => {
    const dir = project( SAMPLE_SRC );
    try {
        const baseRes = pebble( dir, [ "profile", "--test", "unitBench", "--json" ] );
        assert.equal( baseRes.code, 0, baseRes.err );
        const basePath = join( dir, "baseline.json" );
        writeFileSync( basePath, baseRes.out );

        // Optimize sumTo to O(1) closed form
        const optSrc = `
function sumTo( n: int ): int {
    return ( n * ( n + 1 ) ) / 2;
}

test unitBench() {
    assert sumTo( 20 ) == 210;
}
`;
        writeFileSync( join( dir, "src", "index.pebble" ), optSrc );

        const diffJsonRes = pebble( dir, [ "profile", "--test", "unitBench", "--diff", basePath, "--json" ] );
        assert.equal( diffJsonRes.code, 0, diffJsonRes.err );
        const nextReport = JSON.parse( diffJsonRes.out );
        assert.ok( nextReport.diff );
        assert.ok( nextReport.diff.summary.cpu < 0 );
        assert.ok( nextReport.diff.summary.mem < 0 );
        assert.ok( nextReport.diff.summary.feeLovelace < 0 );

        // Verify chained hill-climbing: diffing against nextReport yields 0 delta
        const nextPath = join( dir, "next.json" );
        writeFileSync( nextPath, diffJsonRes.out );
        const chainRes = pebble( dir, [ "profile", "--test", "unitBench", "--diff", nextPath, "--json" ] );
        assert.equal( chainRes.code, 0, chainRes.err );
        const chained = JSON.parse( chainRes.out );
        assert.equal( chained.diff.summary.cpu, 0 );
        assert.equal( chained.diff.summary.mem, 0 );

        // Human-readable diff mode works too
        const humanDiff = pebble( dir, [ "profile", "--test", "unitBench", "--diff", basePath ] );
        assert.equal( humanDiff.code, 0, humanDiff.err );
        assert.ok( humanDiff.out.includes( "ΔFee" ), humanDiff.out );
    }
    finally { rmSync( dir, { recursive: true, force: true } ); }
});

test( "pebble profile --eval replays a saved script evaluation", () => {
    const contractSrc = `
contract Counter {
    spend count( n: int ) {
        let acc = 0;
        for( let i = 0; i < n; i++ ) {
            acc = acc + i;
        }
        assert acc == 45;
    }
}
`;
    const dir = project( contractSrc );
    try {
        const comp = pebble( dir, [ "compile" ] );
        assert.equal( comp.code, 0, comp.err );

        const flatBytes = readFileSync( join( dir, "out", "out.flat" ) );
        const program = parseUPLC( flatBytes );
        const scriptContext = new DataConstr( 0, [
            new DataConstr( 0, [] ),
            new DataConstr( 0, [ new DataI( 10 ) ] ),
            new DataConstr( 1, [
                new DataConstr( 0, [ new DataB( "00".repeat( 32 ) ), new DataI( 0 ) ] ),
                new DataConstr( 1, [] ),
            ]),
        ]);
        const saved = savedEvaluationToJson({
            program,
            args: [ scriptContext ],
            purpose: "spend",
            index: 0,
        });
        const evalPath = join( dir, "eval.json" );
        writeFileSync( evalPath, JSON.stringify( saved ) );

        const prof = pebble( dir, [ "profile", "--eval", evalPath, "--json" ] );
        assert.equal( prof.code, 0, prof.err );
        const report = JSON.parse( prof.out );
        assert.equal( report.summary.passed, true );
        assert.ok( report.functions.some( f => f.name === "count" ), JSON.stringify( report.functions ) );
    }
    finally { rmSync( dir, { recursive: true, force: true } ); }
});

test( "pebble profile CLI error handling returns exit code 1", () => {
    const dir = project( SAMPLE_SRC );
    try {
        const noTarget = pebble( dir, [ "profile" ] );
        assert.equal( noTarget.code, 1 );
        assert.ok( noTarget.err.includes( "--test" ) );

        const badSort = pebble( dir, [ "profile", "--test", "unitBench", "--sort", "bogus" ] );
        assert.equal( badSort.code, 1 );
        assert.ok( badSort.err.includes( "invalid --sort" ) );

        const missingTest = pebble( dir, [ "profile", "--test", "doesNotExist" ] );
        assert.equal( missingTest.code, 1 );
        assert.ok( missingTest.err.includes( "no test named" ) );

        const missingDiff = pebble( dir, [ "profile", "--test", "unitBench", "--diff", "nope.json" ] );
        assert.equal( missingDiff.code, 1 );
        assert.ok( missingDiff.err.includes( "baseline file not found" ) );
    }
    finally { rmSync( dir, { recursive: true, force: true } ); }
});
