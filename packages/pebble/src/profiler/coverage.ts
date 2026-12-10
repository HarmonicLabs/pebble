import { toHex } from "@harmoniclabs/uint8array-utils";
import type { DebugFunction } from "../compiler/debug/DebugInfo";
import type { DebugTable } from "../compiler/debug/buildDebugTable";
import { positionOf } from "../debugger/report";
import { pctOf, round1 } from "./economics";
import { sourceLineAt } from "./streamProfile";
import type {
    ProfileCoverage,
    ProfileCoverageInput,
    ProfileCoverageWorst,
    ProfileUnhitLine,
} from "./types";

export interface CoverageRunRecord {
    readonly runIndex: number;
    readonly seed: number;
    readonly passed: boolean;
    readonly cpu: number;
    readonly mem: number;
    readonly inputs?: ProfileCoverageInput[];
}

export function jsonSafeInputValue( v: unknown ): unknown
{
    if( typeof v === "bigint" )
    {
        return (
            v <= BigInt( Number.MAX_SAFE_INTEGER ) && v >= BigInt( Number.MIN_SAFE_INTEGER )
                ? Number( v )
                : v.toString()
        );
    }
    if( v instanceof Uint8Array ) return "#" + toHex( v );
    return v;
}

/**
 * Computes multi-run fuzz coverage summary: worst-case CPU & mem runs with reproducible seeds,
 * averages, and unhit executable source lines across all runs.
 */
export function buildProfileCoverage( args: {
    baseSeed: number;
    runs: readonly CoverageRunRecord[];
    worstRunIndex: number;
    worstSeed: number;
    worstInputs?: ProfileCoverageInput[];
    coverageTermHits: Uint32Array;
    debugTable: DebugTable;
    root?: string;
    maxUnhitLines?: number;
} ): ProfileCoverage
{
    const {
        baseSeed,
        runs,
        worstRunIndex,
        worstSeed,
        worstInputs,
        coverageTermHits,
        debugTable: table,
        root,
        maxUnhitLines = 30,
    } = args;

    let passedRuns = 0;
    let failedRuns = 0;
    let sumCpu = 0;
    let sumMem = 0;
    let worstCpu: ProfileCoverageWorst = {
        cpu: -1,
        mem: 0,
        runIndex: 0,
        seed: baseSeed,
    };
    let worstMem: ProfileCoverageWorst = {
        cpu: 0,
        mem: -1,
        runIndex: 0,
        seed: baseSeed,
    };

    for( const r of runs )
    {
        if( r.passed ) passedRuns++;
        else failedRuns++;
        sumCpu += r.cpu;
        sumMem += r.mem;
        if( r.cpu > worstCpu.cpu )
        {
            worstCpu = {
                cpu: r.cpu,
                mem: r.mem,
                runIndex: r.runIndex,
                seed: r.seed,
                ...( r.inputs !== undefined ? { inputs: r.inputs } : {} ),
            };
        }
        if( r.mem > worstMem.mem )
        {
            worstMem = {
                cpu: r.cpu,
                mem: r.mem,
                runIndex: r.runIndex,
                seed: r.seed,
                ...( r.inputs !== undefined ? { inputs: r.inputs } : {} ),
            };
        }
    }

    const nRuns = runs.length;
    if( nRuns === 0 )
    {
        worstCpu = { cpu: 0, mem: 0, runIndex: 0, seed: baseSeed };
        worstMem = { cpu: 0, mem: 0, runIndex: 0, seed: baseSeed };
    }

    // Compute executable line coverage across all runs
    const lineState = new Map<string, { file: string; line: number; fn: string; source: string; hit: boolean }>();
    const stmtHasTerm = new Set<number>();
    const stmtHit = new Set<number>();
    for( let i = 0; i < table.termCount; i++ )
    {
        const s = table.stmtAt[i];
        if( s === undefined ) continue;
        stmtHasTerm.add( s.id );
        if( coverageTermHits[i] > 0 ) stmtHit.add( s.id );
    }

    for( const stmt of table.structure.stmts )
    {
        if( !stmt.isStop || !stmtHasTerm.has( stmt.id ) ) continue;
        const pos = positionOf( stmt.range, root );
        const key = `${pos.file}:${pos.line}`;
        const wasHit = stmtHit.has( stmt.id );
        const existing = lineState.get( key );
        if( existing === undefined )
        {
            lineState.set( key, {
                file: pos.file,
                line: pos.line,
                fn: nonLoopFnName( stmt.fn ),
                source: sourceLineAt( stmt.range.source.text, pos.line ),
                hit: wasHit,
            });
        }
        else if( wasHit )
        {
            existing.hit = true;
        }
    }

    let hitLines = 0;
    const unhitLines: ProfileUnhitLine[] = [];
    for( const entry of lineState.values() )
    {
        if( entry.hit ) hitLines++;
        else
        {
            unhitLines.push({
                file: entry.file,
                line: entry.line,
                function: entry.fn,
                source: entry.source,
            });
        }
    }
    unhitLines.sort( ( a, b ) => a.file.localeCompare( b.file ) || a.line - b.line );

    const totalLines = lineState.size;
    return {
        runs: nRuns,
        seed: baseSeed,
        passedRuns,
        failedRuns,
        maxCpu: worstCpu.cpu,
        maxMem: worstMem.mem,
        avgCpu: nRuns > 0 ? round1( sumCpu / nRuns ) : 0,
        avgMem: nRuns > 0 ? round1( sumMem / nRuns ) : 0,
        worstRunIndex,
        worstSeed,
        ...( worstInputs !== undefined ? { worstInputs } : {} ),
        worstCpu,
        worstMem,
        hitLines,
        totalLines,
        lineCoveragePct: totalLines > 0 ? pctOf( hitLines, totalLines ) : 100,
        unhitLines: unhitLines.slice( 0, maxUnhitLines ),
    };
}

function nonLoopFnName( fn: DebugFunction ): string
{
    let cur = fn;
    while( cur.kind === "loop" && cur.parent !== undefined ) cur = cur.parent;
    return cur.name;
}
