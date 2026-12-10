import * as path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import {
    Compiler,
    diffProfiles,
    formatProfileReport,
    parseSavedEvaluation,
    ProfileDiff,
    ProfileReport,
    profileReportToJson,
    ProfileSortKey,
    savedEvaluationTerm,
} from "@harmoniclabs/pebble";
import { createFsIo } from "../utils/crateFsIo";
import { normalizeRoot } from "../utils/miscellaneous";
import { loadProjectConfig } from "../utils/loadProjectConfig";
import { discoverTestFiles } from "../test/discoverTestFiles";

export interface CliProfileFlags {
    config?: string;
    /** name of the test to profile (or part of it) */
    test?: string;
    /** saved script evaluation (buildooor `saveFailedEvaluations`) to replay */
    eval?: string;
    /** number of fuzz runs for property tests */
    runs?: string;
    /** base seed for property-test PRNG */
    seed?: string;
    /** compact, deterministic JSON output */
    json?: boolean;
    /** baseline profile JSON file for delta comparison */
    diff?: string;
    /** max entries shown per section */
    top?: string;
    /** sort order: fee | cpu | mem | size */
    sort?: string;
}

const VALID_SORTS: readonly ProfileSortKey[] = [ "fee", "cpu", "mem", "size" ];

/**
 * `pebble profile`: low-memory streaming execution budget & script-size profiler.
 *
 * - `--test <name>` profiles a test (of `[path]`, or of the test files under the current directory);
 * - `--eval <file>` replays a saved script evaluation against this project's compiled program.
 *
 * Exits with 0 whenever the evaluation could be profiled (passed or failed), and with 1 on
 * CLI, compile, missing-test, or program-hash mismatch errors (matching `pebble debug`).
 */
export async function profileCommand( target: string | undefined, flags: CliProfileFlags ): Promise<void>
{
    const root = normalizeRoot();
    const baseConfig = loadProjectConfig( root, flags.config );
    const io = createFsIo( root );

    if( ( flags.test === undefined ) === ( flags.eval === undefined ) )
    {
        return fail( "pebble profile: give either --test <name> or --eval <file>" );
    }

    const sortRaw = flags.sort ?? "fee";
    if( !VALID_SORTS.includes( sortRaw as ProfileSortKey ) )
    {
        return fail( `pebble profile: invalid --sort "${sortRaw}" (expected one of: ${VALID_SORTS.join( ", " )})` );
    }
    const sort = sortRaw as ProfileSortKey;

    const top = parseOptionalPositiveInt( flags.top, "--top" );
    if( typeof top === "string" ) return fail( top );

    const runs = parseOptionalPositiveInt( flags.runs, "--runs" );
    if( typeof runs === "string" ) return fail( runs );

    const seed = parseOptionalInt( flags.seed, "--seed" );
    if( typeof seed === "string" ) return fail( seed );

    // Load baseline profile if `--diff` is given
    let baseline: ProfileReport | undefined = undefined;
    if( flags.diff !== undefined )
    {
        const diffPath = path.resolve( root, flags.diff );
        if( !existsSync( diffPath ) )
        {
            return fail( `pebble profile: baseline file not found: ${flags.diff}` );
        }
        try {
            const parsed = JSON.parse( readFileSync( diffPath, "utf8" ) );
            if( !isProfileReportLike( parsed ) )
            {
                return fail( `pebble profile: "${flags.diff}" is not a valid pebble profile JSON report` );
            }
            baseline = parsed;
        }
        catch( e ) {
            return fail( `pebble profile: failed to read baseline "${flags.diff}": ${e instanceof Error ? e.message : String( e )}` );
        }
    }

    let report: ProfileReport;
    try {
        if( flags.eval !== undefined )
        {
            const file = path.resolve( root, flags.eval );
            if( !existsSync( file ) ) return fail( `pebble profile: no such file ${flags.eval}` );
            const ev = parseSavedEvaluation( readFileSync( file, "utf8" ) );
            const title = [
                ev.purpose,
                ev.index !== undefined ? `#${ev.index}` : undefined,
                ev.scriptHash,
            ].filter( x => x !== undefined ).join( " " ) || path.basename( file );

            const compiler = new Compiler( io, { ...baseConfig, root, silent: true } );
            const result = await compiler.profileScript({
                term: savedEvaluationTerm( ev ),
                version: ev.program.version,
                costModel: ev.costModel as any,
                budget: ev.budget,
                sort,
                topHotLines: top ?? 15,
                title,
            });
            report = result.report;
        }
        else
        {
            const found = await profileTestIn( target, flags.test!, {
                root,
                baseConfig,
                io,
                runs,
                seed,
                sort,
                top,
            });
            if( typeof found === "string" ) return fail( found );
            report = found;
        }
    }
    catch( e ) {
        return fail( "pebble profile: " + ( e instanceof Error ? e.message : String( e ) ) );
    }

    const diff: ProfileDiff | undefined = baseline !== undefined
        ? diffProfiles( baseline, report, sort )
        : undefined;

    if( flags.json === true )
    {
        const json = profileReportToJson( report, { top, diff } );
        process.stdout.write( JSON.stringify( json ) + "\n" );
        return;
    }

    process.stdout.write( formatProfileReport( report, { top, diff } ) + "\n" );
}

async function profileTestIn(
    target: string | undefined,
    name: string,
    opts: {
        root: string;
        baseConfig: ReturnType<typeof loadProjectConfig>;
        io: ReturnType<typeof createFsIo>;
        runs: number | undefined;
        seed: number | undefined;
        sort: ProfileSortKey;
        top: number | undefined;
    }
): Promise<ProfileReport | string>
{
    const { root, baseConfig, io, runs, seed, sort, top } = opts;
    const files = await discoverTestFiles( target, undefined, root );
    if( files.length === 0 ) return "pebble profile: no .pebble files found";
    const misses: string[] = [];

    for( const file of files )
    {
        const compiler = new Compiler( io, { ...baseConfig, root, entry: file, silent: true } );
        try {
            const res = await compiler.profileTest({
                name,
                runs,
                seed,
                sort,
                topHotLines: top ?? 15,
            });
            const rel = path.relative( root, file );
            const baseTitle = res.report.title ?? `test ${res.name}`;
            res.report.title = `${baseTitle}  ${rel}`;
            return res.report;
        }
        catch( e ) {
            const msg = e instanceof Error ? e.message : String( e );
            if( !msg.startsWith( "no test named" ) ) return "pebble profile: " + msg;
            misses.push( path.relative( root, file ) );
        }
    }

    return `pebble profile: no test named "${name}" in ${misses.join( ", " )}`;
}

function parseOptionalPositiveInt( raw: string | undefined, flagName: string ): number | undefined | string
{
    if( raw === undefined ) return undefined;
    const n = Number( raw );
    if( !Number.isInteger( n ) || n < 1 )
    {
        return `pebble profile: ${flagName} must be a positive integer (got "${raw}")`;
    }
    return n;
}

function parseOptionalInt( raw: string | undefined, flagName: string ): number | undefined | string
{
    if( raw === undefined ) return undefined;
    const n = Number( raw );
    if( !Number.isInteger( n ) )
    {
        return `pebble profile: ${flagName} must be an integer (got "${raw}")`;
    }
    return n;
}

function isProfileReportLike( obj: unknown ): obj is ProfileReport
{
    if( typeof obj !== "object" || obj === null ) return false;
    const r = obj as Record<string, unknown>;
    return (
        typeof r.summary === "object" && r.summary !== null &&
        typeof ( r.summary as any ).cpu === "number" &&
        typeof ( r.summary as any ).mem === "number" &&
        typeof r.hoistedSetup === "object" && r.hoistedSetup !== null &&
        Array.isArray( r.functions ) &&
        Array.isArray( r.builtins )
    );
}

function fail( msg: string ): void
{
    process.stderr.write( msg + "\n" );
    process.exitCode = 1;
}
