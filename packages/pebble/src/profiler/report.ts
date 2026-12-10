import { MAINNET_TX_MAX_SCRIPT_BYTES, pctOf } from "./economics";
import type { ProfileDiff, ProfileReport } from "./types";

export interface FormatProfileOptions {
    /** Truncate tables to top N rows (default 15) */
    top?: number;
    /** Optional diff against a baseline profile */
    diff?: ProfileDiff;
}

export interface ProfileJsonOptions {
    /** Optional top-N slice for functions/builtins/hotLines/sizeBreakdown */
    top?: number;
    /** Optional diff attached alongside the report (still valid as a future baseline) */
    diff?: ProfileDiff;
}

/**
 * Produces a compact, deterministic JSON-ready object for AI agents and tooling.
 * When `diff` is included, top-level `ProfileReport` fields are preserved untouched so
 * the JSON output can immediately serve as the baseline for the next `--diff`.
 */
export function profileReportToJson(
    report: ProfileReport,
    opts: ProfileJsonOptions = {}
): ProfileReport & { diff?: ProfileDiff }
{
    const top = opts.top;
    const slice = <T>( arr: readonly T[] ): T[] =>
        top !== undefined && top > 0 && arr.length > top ? arr.slice( 0, top ) : arr.slice();

    const out: ProfileReport & { diff?: ProfileDiff } = {
        ...( report.title !== undefined ? { title: report.title } : {} ),
        summary: { ...report.summary },
        hoistedSetup: {
            ...report.hoistedSetup,
            bindings: slice( report.hoistedSetup.bindings ),
        },
        functions: slice( report.functions ),
        builtins: slice( report.builtins ),
        hotLines: slice( report.hotLines ),
        sizeBreakdown: {
            totalBytes: report.sizeBreakdown.totalBytes,
            functions: slice( report.sizeBreakdown.functions ),
            constants: slice( report.sizeBreakdown.constants ),
        },
        hints: report.hints.slice(),
        ...( report.coverage !== undefined ? { coverage: report.coverage } : {} ),
    };

    if( opts.diff !== undefined )
    {
        out.diff = {
            summary: { ...opts.diff.summary },
            hoistedSetup: { ...opts.diff.hoistedSetup },
            functions: slice( opts.diff.functions ),
            builtins: slice( opts.diff.builtins ),
        };
    }

    return out;
}

/**
 * Formats a `ProfileReport` (and optional `ProfileDiff`) as a clean, scannable terminal report.
 */
export function formatProfileReport(
    report: ProfileReport,
    opts: FormatProfileOptions = {}
): string
{
    const top = opts.top ?? 15;
    const diff = opts.diff;
    const s = report.summary;
    const lines: string[] = [];

    const status = s.passed ? "PASS" : `FAIL (${s.error ?? "error"})`;
    lines.push( `${report.title ?? "pebble profile"}  [${status}]` );
    lines.push( "=".repeat( 76 ) );

    // Summary block
    const fitsLabel = s.fitsTx ? "yes" : "NO (exceeds mainnet tx limit)";
    lines.push(
        `  CPU:          ${fmtInt( s.cpu )}  (${s.txCpuPct}% of 10B tx limit)` +
        ( diff ? `  [${fmtSignedInt( diff.summary.cpu )} / ${fmtSignedPct( diff.summary.cpuPct )}]` : "" )
    );
    lines.push(
        `  Memory:       ${fmtInt( s.mem )}  (${s.txMemPct}% of 16.5M tx limit)` +
        ( diff ? `  [${fmtSignedInt( diff.summary.mem )} / ${fmtSignedPct( diff.summary.memPct )}]` : "" )
    );
    lines.push(
        `  Exec fee:     ${fmtLovelace( s.feeLovelace )}  +  Ref script fee: ${fmtLovelace( s.refScriptFeeLovelace )}  =  ${fmtLovelace( s.totalFeeLovelace )}` +
        ( diff ? `  [${fmtSignedInt( diff.summary.totalFeeLovelace )} lovelace / ${fmtSignedPct( diff.summary.totalFeePct )}]` : "" )
    );
    lines.push(
        `  Script size:  ${fmtInt( s.scriptBytes )} B  (${pctOf( s.scriptBytes, MAINNET_TX_MAX_SCRIPT_BYTES )}% of ${fmtInt( MAINNET_TX_MAX_SCRIPT_BYTES )} B)  |  Fits tx: ${fitsLabel}` +
        ( diff ? `  [${fmtSignedInt( diff.summary.scriptBytes )} B]` : "" )
    );
    lines.push(
        `  CEK steps:    ${fmtInt( s.cekSteps )}` +
        ( diff ? `  [${fmtSignedInt( diff.summary.cekSteps )} / ${fmtSignedPct( diff.summary.cekStepsPct )}]` : "" )
    );

    // Hoisted setup
    const hs = report.hoistedSetup;
    lines.push( "" );
    lines.push(
        `Hoisted setup:  ${fmtInt( hs.cpu )} CPU  |  ${fmtInt( hs.mem )} mem  |  ${hs.feeLovelace} lovelace  (${fmtInt( hs.cekSteps )} steps)` +
        ( diff ? `  [Δcpu ${fmtSignedInt( diff.hoistedSetup.cpu )}, Δmem ${fmtSignedInt( diff.hoistedSetup.mem )}]` : "" )
    );
    if( hs.bindings.length > 0 )
    {
        for( const b of hs.bindings.slice( 0, Math.min( top, 5 ) ) )
        {
            const loc = b.file !== undefined ? `  ${b.file}:${b.line}` : "";
            lines.push(
                `  - ${b.name.padEnd( 28 )}  cpu ${fmtInt( b.cpu ).padStart( 11 )}  mem ${fmtInt( b.mem ).padStart( 8 )}  ${b.flatBytes}B${loc}`
            );
        }
    }

    // Functions table
    if( report.functions.length > 0 )
    {
        lines.push( "" );
        lines.push( "Functions" );
        const fnDiffByKey = new Map<string, { dCpu: number; dMem: number; dFee: number }>();
        if( diff )
        {
            for( const fd of diff.functions )
            {
                fnDiffByKey.set( `${fd.name}\0${fd.file}`, {
                    dCpu: fd.deltaSelfCpu,
                    dMem: fd.deltaSelfMem,
                    dFee: fd.deltaSelfFeeLovelace,
                });
            }
        }

        const header = [
            "Function".padEnd( 24 ),
            "Calls".padStart( 7 ),
            "Self CPU".padStart( 13 ),
            "Self Mem".padStart( 10 ),
            "Tot Mem".padStart( 10 ),
            "Fee".padStart( 9 ),
            "CEK/Bn%".padStart( 11 ),
            ...( diff ? [ "ΔFee".padStart( 10 ) ] : [] ),
            "Top Builtins",
        ].join( "  " );
        lines.push( "  " + header );
        lines.push( "  " + "-".repeat( header.length ) );

        for( const fn of report.functions.slice( 0, top ) )
        {
            const fd = fnDiffByKey.get( `${fn.name}\0${fn.file}` );
            const bns = fn.topBuiltins.map( b => `${b.name}(${b.calls})` ).join( ", " );
            const row = [
                clip( fn.name, 24 ).padEnd( 24 ),
                fmtInt( fn.calls ).padStart( 7 ),
                fmtInt( fn.selfCpu ).padStart( 13 ),
                fmtInt( fn.selfMem ).padStart( 10 ),
                fmtInt( fn.totalMem ).padStart( 10 ),
                fn.selfFeeLovelace.toFixed( 1 ).padStart( 9 ),
                `${Math.round( fn.cekMemPct )}/${Math.round( fn.builtinMemPct )}`.padStart( 11 ),
                ...( diff ? [ ( fd ? fmtSignedNum( fd.dFee ) : "0" ).padStart( 10 ) ] : [] ),
                bns,
            ].join( "  " );
            lines.push( "  " + row );
        }
    }

    // Builtins & CEK overhead
    if( report.builtins.length > 0 )
    {
        lines.push( "" );
        lines.push( "Builtins vs CEK Overhead" );
        const bnDiffByName = new Map<string, { dCpu: number; dMem: number }>();
        if( diff )
        {
            for( const bd of diff.builtins ) bnDiffByName.set( bd.name, { dCpu: bd.deltaCpu, dMem: bd.deltaMem } );
        }

        const header = [
            "Builtin".padEnd( 26 ),
            "Calls".padStart( 9 ),
            "CPU".padStart( 13 ),
            "Mem".padStart( 10 ),
            "Mem%".padStart( 7 ),
            "MaxWords".padStart( 9 ),
            ...( diff ? [ "ΔMem".padStart( 10 ) ] : [] ),
        ].join( "  " );
        lines.push( "  " + header );
        lines.push( "  " + "-".repeat( header.length ) );

        for( const b of report.builtins.slice( 0, top ) )
        {
            const bd = bnDiffByName.get( b.name );
            const row = [
                clip( b.name, 26 ).padEnd( 26 ),
                fmtInt( b.calls ).padStart( 9 ),
                fmtInt( b.cpu ).padStart( 13 ),
                fmtInt( b.mem ).padStart( 10 ),
                `${pctOf( b.mem, s.mem ).toFixed( 1 )}%`.padStart( 7 ),
                ( b.maxArgWords > 0 ? String( b.maxArgWords ) : "-" ).padStart( 9 ),
                ...( diff ? [ ( bd ? fmtSignedInt( bd.dMem ) : "0" ).padStart( 10 ) ] : [] ),
            ].join( "  " );
            lines.push( "  " + row );
        }
    }

    // Hot lines
    if( report.hotLines.length > 0 )
    {
        lines.push( "" );
        lines.push( "Hot Lines" );
        const header = [
            "Location".padEnd( 28 ),
            "Hits".padStart( 7 ),
            "Self CPU".padStart( 13 ),
            "Self Mem".padStart( 10 ),
            "Source",
        ].join( "  " );
        lines.push( "  " + header );
        lines.push( "  " + "-".repeat( header.length ) );

        for( const l of report.hotLines.slice( 0, top ) )
        {
            const loc = `${l.file}:${l.line}`;
            const row = [
                clip( loc, 28 ).padEnd( 28 ),
                fmtInt( l.hits ).padStart( 7 ),
                fmtInt( l.selfCpu ).padStart( 13 ),
                fmtInt( l.selfMem ).padStart( 10 ),
                clip( l.source, 50 ),
            ].join( "  " );
            lines.push( "  " + row );
        }
    }

    // Script size breakdown
    lines.push( "" );
    lines.push( `Script Size Breakdown (${fmtInt( report.sizeBreakdown.totalBytes )} B)` );
    for( const f of report.sizeBreakdown.functions.slice( 0, Math.min( top, 10 ) ) )
    {
        const loc = f.file !== undefined ? `  (${f.file}:${f.line})` : "";
        lines.push(
            `  ${clip( f.name, 28 ).padEnd( 28 )}  ${String( f.bytes ).padStart( 8 )} B  (${f.pct.toFixed( 1 ).padStart( 5 )}%)${loc}`
        );
    }
    if( report.sizeBreakdown.constants.length > 0 )
    {
        lines.push( "  Large constants:" );
        for( const c of report.sizeBreakdown.constants.slice( 0, Math.min( top, 5 ) ) )
        {
            const label = c.binding ?? c.type;
            lines.push(
                `    ${clip( label, 24 ).padEnd( 24 )}  ${String( c.bytes ).padStart( 8 )} B  (${c.pct.toFixed( 1 ).padStart( 5 )}%)  ${clip( c.preview, 40 )}`
            );
        }
    }

    // Multi-run coverage
    if( report.coverage !== undefined )
    {
        const cov = report.coverage;
        lines.push( "" );
        lines.push(
            `Coverage (${cov.runs} runs, base seed=${cov.seed}, passed=${cov.passedRuns}, failed=${cov.failedRuns})`
        );
        lines.push(
            `  Worst CPU: ${fmtInt( cov.maxCpu )} (seed=${cov.worstCpu.seed})  |  ` +
            `Worst Mem: ${fmtInt( cov.maxMem )} (seed=${cov.worstMem.seed})  |  ` +
            `Avg: ${fmtInt( Math.round( cov.avgCpu ) )} CPU / ${fmtInt( Math.round( cov.avgMem ) )} mem`
        );
        lines.push(
            `  Line coverage: ${cov.hitLines}/${cov.totalLines} (${cov.lineCoveragePct}%)` +
            ( cov.unhitLines.length > 0 ? `  |  Unhit lines: ${cov.unhitLines.length}` : "" )
        );
        for( const u of cov.unhitLines.slice( 0, 5 ) )
        {
            lines.push( `    unhit ${u.file}:${u.line} (${u.function})  ${clip( u.source, 48 )}` );
        }
    }

    // Hints
    if( report.hints.length > 0 )
    {
        lines.push( "" );
        lines.push( "Hints" );
        for( const h of report.hints )
        {
            const sev = h.severity === "high" ? "HIGH" : h.severity === "medium" ? "MED " : "LOW ";
            const loc = h.file !== undefined ? ` [${h.file}:${h.line}]` : "";
            lines.push( `  [${sev}] ${h.title}${loc}` );
            lines.push( `         ${h.detail}` );
        }
    }

    return lines.join( "\n" );
}

function fmtInt( n: number ): string
{
    return Math.round( n ).toLocaleString( "en-US" );
}

function fmtSignedInt( n: number ): string
{
    const r = Math.round( n );
    return ( r >= 0 ? "+" : "" ) + r.toLocaleString( "en-US" );
}

function fmtSignedNum( n: number ): string
{
    const s = n.toFixed( 1 );
    return n >= 0 ? `+${s}` : s;
}

function fmtSignedPct( n: number ): string
{
    const s = n.toFixed( 1 ) + "%";
    return n >= 0 ? `+${s}` : s;
}

function fmtLovelace( lovelace: number ): string
{
    const ada = ( lovelace / 1_000_000 ).toFixed( 4 );
    return `${fmtInt( lovelace )} lovelace (${ada} ADA)`;
}

function clip( s: string, max: number ): string
{
    return s.length <= max ? s : s.slice( 0, max - 1 ) + "…";
}
