import { Application, Delay, Lambda, UPLCConst, UPLCVar } from "@harmoniclabs/uplc";
import { ProgramIndex } from "@harmoniclabs/plutus-machine";

// `UPLCTermTag` numeric values (avoids deep ESM subpath import)
const TERM_VAR = 0;
const TERM_DELAY = 1;
const TERM_LAMBDA = 2;
const TERM_APPLICATION = 3;
const TERM_FORCE = 5;
const TERM_ERROR = 6;
const TERM_CONSTR = 8;
const TERM_CASE = 9;
import type { DebugBinding, DebugFunction } from "../compiler/debug/DebugInfo";
import type { DebugTable } from "../compiler/debug/buildDebugTable";
import { positionOf, stmtText } from "../debugger/report";
import {
    MAINNET_TX_MAX_CPU,
    MAINNET_TX_MAX_MEM,
    MAINNET_TX_MAX_SCRIPT_BYTES,
    executionFeeExact,
    round1,
    round2,
} from "./economics";
import type {
    ProfileBuiltinEntry,
    ProfileFunctionEntry,
    ProfileHint,
    ProfileHoistedSetup,
    ProfileSizeBreakdown,
    ProfileSummary,
} from "./types";

export interface AnalyzeHintsArgs {
    summary: ProfileSummary;
    hoistedSetup: ProfileHoistedSetup;
    functions: readonly ProfileFunctionEntry[];
    builtins: readonly ProfileBuiltinEntry[];
    sizeBreakdown: ProfileSizeBreakdown;
    index: ProgramIndex;
    table: DebugTable;
    termCpu: Float64Array;
    termMem: Float64Array;
    termBuiltinCpu: Float64Array;
    termBuiltinMem: Float64Array;
    termHits: Uint32Array;
    /** Aggregated hits across all fuzz runs when profiling multiple runs */
    coverageTermHits?: Uint32Array;
    /** Number of calls per DebugFunction.id (including calls during hoisted setup) */
    callsByDebugFnId: Uint32Array;
    /** Indices of top-level hoisted value roots (excluded from hot-redex warnings) */
    hoistedRootAt: Int32Array;
    /** Set of termIds of top-level hoisted binder Lambdas (strictly loop-invariant) */
    hoistedLambdaIds: ReadonlySet<number>;
    root?: string;
}

const SEVERITY_RANK: Record<ProfileHint["severity"], number> = {
    high: 0,
    medium: 1,
    low: 2,
};

export function analyzeHints( args: AnalyzeHintsArgs ): ProfileHint[]
{
    const hints: ProfileHint[] = [];
    const { summary, hoistedSetup, functions, builtins, sizeBreakdown } = args;

    checkTxLimits( summary, hints );
    checkQuadraticBsInt( summary, builtins, hints );
    checkCekBoundFunctions( summary, functions, hints );
    checkHeavyHoistedSetup( summary, hoistedSetup, hints );
    checkLargeConstants( summary, sizeBreakdown, hints );
    checkWrapperLambdas( args, hints );
    checkUnhoistedInLoops( args, hints );
    checkDuplicateBindingEval( args, hints );
    checkUnexecutedCode( args, hints );

    hints.sort( ( a, b ) => {
        const sr = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
        if( sr !== 0 ) return sr;
        const af = a.impact?.feeLovelace ?? 0;
        const bf = b.impact?.feeLovelace ?? 0;
        if( bf !== af ) return bf - af;
        return a.id.localeCompare( b.id );
    });

    return hints;
}

function checkTxLimits( summary: ProfileSummary, hints: ProfileHint[] ): void
{
    if( summary.fitsTx ) return;
    const exceeded: string[] = [];
    if( summary.cpu > MAINNET_TX_MAX_CPU )
    {
        exceeded.push( `CPU ${summary.cpu.toLocaleString()} > ${MAINNET_TX_MAX_CPU.toLocaleString()} (${summary.txCpuPct}%)` );
    }
    if( summary.mem > MAINNET_TX_MAX_MEM )
    {
        exceeded.push( `mem ${summary.mem.toLocaleString()} > ${MAINNET_TX_MAX_MEM.toLocaleString()} (${summary.txMemPct}%)` );
    }
    if( summary.scriptBytes > MAINNET_TX_MAX_SCRIPT_BYTES )
    {
        exceeded.push( `script size ${summary.scriptBytes}B > ${MAINNET_TX_MAX_SCRIPT_BYTES}B` );
    }
    hints.push({
        id: "tx-limit-exceeded",
        severity: "high",
        title: "Exceeds mainnet Plutus V3 transaction limits",
        detail: `Exceeds tx limits: ${exceeded.join( "; " )}.`,
        impact: {
            cpu: Math.max( 0, summary.cpu - MAINNET_TX_MAX_CPU ),
            mem: Math.max( 0, summary.mem - MAINNET_TX_MAX_MEM ),
            bytes: Math.max( 0, summary.scriptBytes - MAINNET_TX_MAX_SCRIPT_BYTES ),
        },
    });
}

function checkQuadraticBsInt(
    summary: ProfileSummary,
    builtins: readonly ProfileBuiltinEntry[],
    hints: ProfileHint[]
): void
{
    for( const b of builtins )
    {
        if( b.name !== "byteStringToInteger" && b.name !== "integerToByteString" ) continue;
        const memShare = summary.mem > 0 ? b.mem / summary.mem : 0;
        const cpuShare = summary.cpu > 0 ? b.cpu / summary.cpu : 0;
        if( b.maxArgWords < 8 && memShare < 0.10 && cpuShare < 0.10 ) continue;

        const approxBytes = b.maxArgWords * 8;
        const fee = round2( executionFeeExact( b.cpu, b.mem ) );
        const severity: ProfileHint["severity"] =
            ( b.maxArgWords >= 16 || memShare >= 0.15 || cpuShare >= 0.15 ) ? "high" : "medium";
        hints.push({
            id: "quadratic-bs-int",
            severity,
            title: `Large quadratic ${b.name} calls (max ${b.maxArgWords} words / ~${approxBytes}B)`,
            detail:
                `${b.name} was called ${b.calls}x costing ${b.cpu.toLocaleString()} CPU / ${b.mem.toLocaleString()} mem ` +
                `(${round1( Math.max( memShare, cpuShare ) * 100 )}% of budget). Plutus V3 ${b.name} scales quadratically ` +
                `with operand width; split into <= 32B-64B chunks or use bitwise/slice builtins.`,
            impact: { cpu: b.cpu, mem: b.mem, feeLovelace: fee },
        });
    }
}

function checkCekBoundFunctions(
    summary: ProfileSummary,
    functions: readonly ProfileFunctionEntry[],
    hints: ProfileHint[]
): void
{
    let emitted = 0;
    for( const fn of functions )
    {
        if( emitted >= 3 ) break;
        const memShare = summary.mem > 0 ? fn.selfMem / summary.mem : 0;
        const cpuShare = summary.cpu > 0 ? fn.selfCpu / summary.cpu : 0;
        if( Math.max( memShare, cpuShare ) < 0.08 ) continue;
        if( fn.cekMemPct < 70 || fn.selfMem < 5_000 ) continue;

        emitted++;
        hints.push({
            id: "cek-bound-hot-function",
            severity: Math.max( memShare, cpuShare ) >= 0.25 ? "high" : "medium",
            title: `${fn.name} is CEK-step bound (${fn.cekMemPct}% of self mem is CEK overhead)`,
            detail:
                `${fn.name} (${fn.calls} calls) spends ${fn.cekMemPct}% of its self memory on CEK machine steps ` +
                `vs ${fn.builtinMemPct}% in builtins. Consider reducing per-iteration closures/helper calls, ` +
                `unrolling or batching loop work, or using tighter data/bitwise packing.`,
            file: fn.file,
            line: fn.line,
            function: fn.name,
            impact: {
                cpu: fn.selfCpu,
                mem: fn.selfMem,
                feeLovelace: fn.selfFeeLovelace,
            },
        });
    }
}

function checkHeavyHoistedSetup(
    summary: ProfileSummary,
    hoistedSetup: ProfileHoistedSetup,
    hints: ProfileHint[]
): void
{
    const memShare = summary.mem > 0 ? hoistedSetup.mem / summary.mem : 0;
    const cpuShare = summary.cpu > 0 ? hoistedSetup.cpu / summary.cpu : 0;
    if( Math.max( memShare, cpuShare ) < 0.10 ) return;
    if( hoistedSetup.mem < 10_000 && hoistedSetup.cpu < 500_000 ) return;

    const top = hoistedSetup.bindings[0];
    const topNote = top !== undefined
        ? ` Largest hoisted binding: "${top.name}" (${top.cpu.toLocaleString()} CPU, ${top.mem.toLocaleString()} mem).`
        : "";
    hints.push({
        id: "heavy-hoisted-setup",
        severity: Math.max( memShare, cpuShare ) >= 0.25 ? "high" : "medium",
        title: `Heavy one-time hoisted setup (${round1( Math.max( memShare, cpuShare ) * 100 )}% of budget)`,
        detail:
            `Top-level hoisted initialization costs ${hoistedSetup.cpu.toLocaleString()} CPU / ` +
            `${hoistedSetup.mem.toLocaleString()} mem before entering runtime code.${topNote} ` +
            `Consider precomputing constants offline or enabling delayHoists so unused branches avoid setup work.`,
        ...( top?.file !== undefined ? { file: top.file, line: top.line } : {} ),
        impact: {
            cpu: hoistedSetup.cpu,
            mem: hoistedSetup.mem,
            feeLovelace: hoistedSetup.feeLovelace,
        },
    });
}

function checkLargeConstants(
    summary: ProfileSummary,
    sizeBreakdown: ProfileSizeBreakdown,
    hints: ProfileHint[]
): void
{
    for( const c of sizeBreakdown.constants.slice( 0, 2 ) )
    {
        if( c.bytes < 512 && !( summary.scriptBytes >= 2048 && c.pct >= 15 ) ) continue;
        hints.push({
            id: "large-constant-size",
            severity: c.bytes >= 2048 ? "medium" : "low",
            title: `Large embedded ${c.type} constant (${c.bytes}B, ${c.pct}% of script)`,
            detail:
                `Constant ${c.binding ? `"${c.binding}" ` : ""}${c.preview} contributes ${c.bytes}B (${c.pct}% of ` +
                `script size). Check if it can be compressed, derived at runtime, or passed via datum/redeemer.`,
            ...( c.file !== undefined ? { file: c.file, line: c.line } : {} ),
            ...( c.function !== undefined ? { function: c.function } : {} ),
            impact: { bytes: c.bytes },
        });
    }
}

function checkWrapperLambdas( args: AnalyzeHintsArgs, hints: ProfileHint[] ): void
{
    const { index, table, termHits, hoistedRootAt, summary, root } = args;
    const n = index.terms.length;
    const minHits = Math.min( 50, Math.max( 5, Math.floor( summary.cekSteps * 0.002 ) ) );

    interface Candidate {
        termId: number;
        kind: "eta" | "identity" | "hot-redex";
        hits: number;
        estCpu: number;
        estMem: number;
    }

    const candidates: Candidate[] = [];
    for( let i = 0; i < n; i++ )
    {
        const hits = termHits[i];
        if( hits < minHits ) continue;
        const t = index.terms[i];

        if( t instanceof Lambda )
        {
            // Skip top-level hoisted let-binders (they only run once anyway, already filtered by hits)
            const body = t.body;
            if( body instanceof UPLCVar && body.deBruijn === 0 )
            {
                candidates.push({ termId: i, kind: "identity", hits, estCpu: hits * 48_000, estMem: hits * 300 });
            }
            else if(
                body instanceof Application &&
                body.arg instanceof UPLCVar &&
                body.arg.deBruijn === 0 &&
                !hasFreeVarAt( body.func, 0 )
            )
            {
                candidates.push({ termId: i, kind: "eta", hits, estCpu: hits * 48_000, estMem: hits * 300 });
            }
        }
        else if(
            t instanceof Application &&
            t.func instanceof Lambda &&
            hoistedRootAt[ index.indexOf( t.arg ) ?? -1 ] < 0
        )
        {
            // Immediate beta-redex (`(\x -> body) arg`) executed repeatedly in hot path where `x` is a trivial var/const
            const arg = t.arg;
            if( arg instanceof UPLCVar || arg instanceof UPLCConst )
            {
                candidates.push({ termId: i, kind: "hot-redex", hits, estCpu: hits * 32_000, estMem: hits * 200 });
            }
        }
    }

    candidates.sort( ( a, b ) => b.hits - a.hits );
    const seenLoc = new Set<string>();
    let emitted = 0;
    for( const c of candidates )
    {
        if( emitted >= 3 ) break;
        const range = nearestRange( c.termId, index, table );
        const pos = range !== undefined ? positionOf( range, root ) : undefined;
        const fn = nearestFn( c.termId, index, table );
        const locKey = pos !== undefined ? `${pos.file}:${pos.line}:${c.kind}` : `term:${c.termId}`;
        if( seenLoc.has( locKey ) ) continue;
        seenLoc.add( locKey );
        emitted++;

        const desc =
            c.kind === "eta" ? "Eta-reducible wrapper lambda `\\x -> f x`" :
            c.kind === "identity" ? "Identity wrapper lambda `\\x -> x`" :
            "Trivial beta-redex `(\\x -> ...) arg`";
        hints.push({
            id: "wrapper-lambda-hot-path",
            severity: c.hits >= 100 ? "high" : "medium",
            title: `${desc} executed ${c.hits}x in hot path`,
            detail:
                `${desc} evaluated ${c.hits} times${fn ? ` in ${fn.name}` : ""}, spending ~${c.estCpu.toLocaleString()} CPU / ` +
                `~${c.estMem.toLocaleString()} mem on avoidable wrapper dispatch.`,
            ...( pos !== undefined ? { file: pos.file, line: pos.line } : {} ),
            ...( fn !== undefined ? { function: fn.name } : {} ),
            impact: {
                cpu: c.estCpu,
                mem: c.estMem,
                feeLovelace: round2( executionFeeExact( c.estCpu, c.estMem ) ),
            },
        });
    }
}

/** Returns true if `term` references the de Bruijn variable `targetDbn` freely. */
function hasFreeVarAt( root: any, targetDbn: number ): boolean
{
    const stack: { term: any; depth: number }[] = [{ term: root, depth: targetDbn }];
    while( stack.length > 0 )
    {
        const { term, depth } = stack.pop()!;
        switch( term.tag )
        {
            case TERM_VAR:
                if( term.deBruijn === depth ) return true;
                break;
            case TERM_LAMBDA:
                stack.push({ term: term.body, depth: depth + 1 });
                break;
            case TERM_DELAY:
                stack.push({ term: term.delayedTerm, depth });
                break;
            case TERM_FORCE:
                stack.push({ term: term.forced, depth });
                break;
            case TERM_APPLICATION:
                stack.push({ term: term.func, depth }, { term: term.arg, depth });
                break;
            case TERM_CONSTR:
                for( const f of term.terms ) stack.push({ term: f, depth });
                break;
            case TERM_CASE:
                stack.push({ term: term.constrTerm, depth });
                for( const c of term.continuations ) stack.push({ term: c, depth });
                break;
        }
    }
    return false;
}

function checkUnhoistedInLoops( args: AnalyzeHintsArgs, hints: ProfileHint[] ): void
{
    const {
        index,
        table,
        termCpu,
        termMem,
        termBuiltinCpu,
        termBuiltinMem,
        termHits,
        hoistedLambdaIds,
        root,
    } = args;
    const n = index.terms.length;

    // Precompute subtree range [i, subtreeEnd[i]) in pre-order for O(1) subtree iteration
    const subtreeEnd = computeSubtreeEnds( index.parents );

    // Resolve the exact enclosing Lambda termId that binds `Var(dbn)` at `varTermId` (`-1` if none)
    const resolveBinderLambda = ( varTermId: number, dbn: number ): number => {
        let seen = 0;
        let cur = index.parents[varTermId];
        while( cur >= 0 )
        {
            if( index.terms[cur].tag === TERM_LAMBDA )
            {
                if( seen === dbn ) return cur;
                seen++;
            }
            cur = index.parents[cur];
        }
        return -1;
    };

    interface LoopInvCandidate {
        termId: number;
        loopFn: DebugFunction;
        hits: number;
        saveCpu: number;
        saveMem: number;
    }

    const candidates: LoopInvCandidate[] = [];

    for( let loopId = 0; loopId < n; loopId++ )
    {
        const loop = table.loopAt[loopId];
        if( loop === undefined ) continue;
        if( termHits[loopId] < 5 ) continue;

        const end = subtreeEnd[loopId];
        const depthFromLoop = new Int32Array( end - loopId );
        for( let i = loopId + 1; i < end; i++ )
        {
            const par = index.parents[i];
            const parDepth = depthFromLoop[ par - loopId ];
            depthFromLoop[ i - loopId ] = parDepth + ( index.terms[par].tag === TERM_LAMBDA ? 1 : 0 );
        }

        // Track already-reported subtrees so we only flag maximal loop-invariant expressions
        let skipUntil = -1;
        for( let i = loopId + 1; i < end; i++ )
        {
            if( i < skipUntil ) continue;
            const hits = termHits[i];
            if( hits < 5 ) continue;
            const t = index.terms[i];
            // Only flag non-trivial eager expressions (not bare vars, constants, lambdas, delays)
            if(
                t.tag !== TERM_APPLICATION &&
                t.tag !== TERM_FORCE &&
                t.tag !== TERM_CONSTR &&
                t.tag !== TERM_CASE
            ) continue;

            const subEnd = subtreeEnd[i];
            const baseDepth = depthFromLoop[ i - loopId ];
            let invariant = true;
            let hasWork = false;
            let subCpu = 0;
            let subMem = 0;

            for( let k = i; k < subEnd; k++ )
            {
                const kt = index.terms[k];
                if( kt.tag === TERM_ERROR ) { invariant = false; break; }
                if( kt.tag === TERM_APPLICATION || kt.tag === TERM_FORCE ) hasWork = true;
                if( kt.tag === TERM_VAR )
                {
                    const localDepth = depthFromLoop[ k - loopId ] - baseDepth;
                    const dbn = ( kt as UPLCVar ).deBruijn;
                    if( dbn >= localDepth )
                    {
                        // Free in candidate subtree: resolve the exact binding Lambda and verify
                        // it is strictly outside the loop (hoisted binder or enclosing non-loop const/param).
                        const binderLam = resolveBinderLambda( k, dbn );
                        if( binderLam < 0 || ( binderLam >= loopId && binderLam < end ) )
                        {
                            invariant = false;
                            break;
                        }
                        if( !hoistedLambdaIds.has( binderLam ) )
                        {
                            const binds = table.bindsAt[binderLam];
                            const isOuterNonLoop = binds !== undefined && binds.length > 0 &&
                                binds.every( b => b.kind !== "loop" && b.v.fn !== loop && b.v.fn.kind !== "loop" );
                            if( !isOuterNonLoop )
                            {
                                invariant = false;
                                break;
                            }
                        }
                    }
                }
                subCpu += termCpu[k] + termBuiltinCpu[k];
                subMem += termMem[k] + termBuiltinMem[k];
            }

            if( !invariant || !hasWork ) continue;
            const ratio = ( hits - 1 ) / hits;
            const saveCpu = Math.round( subCpu * ratio );
            const saveMem = Math.round( subMem * ratio );
            if( saveCpu < 100_000 && saveMem < 1_000 ) continue;

            candidates.push({
                termId: i,
                loopFn: enclosingNonLoop( loop ),
                hits,
                saveCpu,
                saveMem,
            });
            skipUntil = subEnd;
        }
    }

    candidates.sort( ( a, b ) => b.saveMem - a.saveMem || b.saveCpu - a.saveCpu );
    const seenLoc = new Set<string>();
    let emitted = 0;
    for( const c of candidates )
    {
        if( emitted >= 3 ) break;
        const range = nearestRange( c.termId, index, table );
        const pos = range !== undefined ? positionOf( range, root ) : undefined;
        const locKey = pos !== undefined ? `${pos.file}:${pos.line}` : `term:${c.termId}`;
        if( seenLoc.has( locKey ) ) continue;
        seenLoc.add( locKey );
        emitted++;

        const snippet = range !== undefined ? ` (\`${stmtText( range )}\`)` : "";
        hints.push({
            id: "unhoisted-in-loop",
            severity: c.saveMem >= 20_000 || c.saveCpu >= 5_000_000 ? "high" : "medium",
            title: `Loop-invariant expression evaluated ${c.hits}x in ${c.loopFn.name}`,
            detail:
                `A loop-invariant expression${snippet} is re-evaluated ${c.hits} times inside a loop in ${c.loopFn.name}. ` +
                `Hoisting it before the loop can save ~${c.saveCpu.toLocaleString()} CPU / ~${c.saveMem.toLocaleString()} mem.`,
            ...( pos !== undefined ? { file: pos.file, line: pos.line } : {} ),
            function: c.loopFn.name,
            impact: {
                cpu: c.saveCpu,
                mem: c.saveMem,
                feeLovelace: round2( executionFeeExact( c.saveCpu, c.saveMem ) ),
            },
        });
    }
}

function checkDuplicateBindingEval( args: AnalyzeHintsArgs, hints: ProfileHint[] ): void
{
    const { index, table, termCpu, termMem, termBuiltinCpu, termBuiltinMem, termHits, callsByDebugFnId, root } = args;
    const n = index.terms.length;
    const subtreeEnd = computeSubtreeEnds( index.parents );

    const termsByBinding = new Map<DebugBinding, number[]>();
    for( let i = 0; i < n; i++ )
    {
        const vals = table.valueAt[i];
        if( vals === undefined ) continue;
        for( const b of vals )
        {
            if( b.kind !== "decl" || b.v.hidden ) continue;
            let list = termsByBinding.get( b );
            if( list === undefined ) termsByBinding.set( b, list = [] );
            list.push( i );
        }
    }

    interface DupCandidate {
        binding: DebugBinding;
        evalCount: number;
        expectedCalls: number;
        sites: number;
        saveCpu: number;
        saveMem: number;
    }

    const dups: DupCandidate[] = [];
    for( const [ b, termIds ] of termsByBinding )
    {
        if( b.v.fn.kind === "loop" ) continue;
        const expectedCalls = callsByDebugFnId[ b.v.fn.id ] ?? 0;
        if( expectedCalls === 0 ) continue;

        let activeSites = 0;
        let totalHits = 0;
        let totalCpu = 0;
        let totalMem = 0;
        let hasNonTrivial = false;

        for( const tid of termIds )
        {
            const hits = termHits[tid];
            if( hits === 0 ) continue;
            const t = index.terms[tid];
            if( t instanceof UPLCConst || t instanceof UPLCVar || t instanceof Lambda || t instanceof Delay ) continue;
            hasNonTrivial = true;
            activeSites++;
            totalHits += hits;
            const end = subtreeEnd[tid];
            for( let k = tid; k < end; k++ )
            {
                totalCpu += termCpu[k] + termBuiltinCpu[k];
                totalMem += termMem[k] + termBuiltinMem[k];
            }
        }

        if( !hasNonTrivial ) continue;
        if( totalHits <= expectedCalls ) continue;
        if( activeSites < 2 && totalHits < expectedCalls * 2 ) continue;

        const ratio = ( totalHits - expectedCalls ) / totalHits;
        const saveCpu = Math.round( totalCpu * ratio );
        const saveMem = Math.round( totalMem * ratio );
        if( saveCpu < 48_000 && saveMem < 400 ) continue;

        dups.push({ binding: b, evalCount: totalHits, expectedCalls, sites: activeSites, saveCpu, saveMem });
    }

    dups.sort( ( a, b ) => b.saveMem - a.saveMem || b.saveCpu - a.saveCpu );
    for( const d of dups.slice( 0, 3 ) )
    {
        const pos = positionOf( d.binding.v.range, root );
        const fnName = enclosingNonLoop( d.binding.v.fn ).name;
        hints.push({
            id: "duplicate-binding-eval",
            severity: d.saveMem >= 10_000 || d.saveCpu >= 2_000_000 ? "high" : "medium",
            title: `Binding "${d.binding.v.name}" evaluated ${d.evalCount}x (enclosing ${fnName} called ${d.expectedCalls}x)`,
            detail:
                `Variable "${d.binding.v.name}" in ${fnName} was evaluated ${d.evalCount} times across ` +
                `${d.sites} site(s) while ${fnName} ran ${d.expectedCalls}x. Ensure it is bound once and not ` +
                `inlined/duplicated into multiple uses or a loop (~${d.saveCpu.toLocaleString()} CPU / ~${d.saveMem.toLocaleString()} mem savable).`,
            file: pos.file,
            line: pos.line,
            function: fnName,
            impact: {
                cpu: d.saveCpu,
                mem: d.saveMem,
                feeLovelace: round2( executionFeeExact( d.saveCpu, d.saveMem ) ),
            },
        });
    }
}

function checkUnexecutedCode( args: AnalyzeHintsArgs, hints: ProfileHint[] ): void
{
    const { table, termHits, coverageTermHits, callsByDebugFnId, root } = args;
    const hitsArr = coverageTermHits ?? termHits;
    const multiRun = coverageTermHits !== undefined;

    // Determine which DebugStmts have at least one mapped term and whether any executed
    const stmtHasTerm = new Set<number>();
    const stmtExecuted = new Set<number>();
    const n = table.termCount;
    for( let i = 0; i < n; i++ )
    {
        const stmt = table.stmtAt[i];
        if( stmt === undefined ) continue;
        stmtHasTerm.add( stmt.id );
        if( hitsArr[i] > 0 ) stmtExecuted.add( stmt.id );
    }

    // Collect unhit executable stop statements inside functions that WERE called
    const unhitByFn = new Map<string, { file: string; fn: string; lines: number[]; hasAssert: boolean }>();
    for( const stmt of table.structure.stmts )
    {
        if( !stmt.isStop ) continue;
        if( !stmtHasTerm.has( stmt.id ) ) continue;
        if( stmtExecuted.has( stmt.id ) ) continue;
        const ownerFn = enclosingNonLoop( stmt.fn );
        if( ( callsByDebugFnId[ ownerFn.id ] ?? 0 ) === 0 ) continue;

        const pos = positionOf( stmt.range, root );
        const key = `${pos.file}\0${ownerFn.name}`;
        let entry = unhitByFn.get( key );
        if( entry === undefined )
        {
            entry = { file: pos.file, fn: ownerFn.name, lines: [], hasAssert: false };
            unhitByFn.set( key, entry );
        }
        if( !entry.lines.includes( pos.line ) ) entry.lines.push( pos.line );
        if( stmt.kind === "assert" || stmt.kind === "fail" ) entry.hasAssert = true;
    }

    let emitted = 0;
    for( const entry of unhitByFn.values() )
    {
        if( emitted >= 3 ) break;
        entry.lines.sort( ( a, b ) => a - b );
        emitted++;
        const previewLines = entry.lines.slice( 0, 6 ).join( ", " ) + ( entry.lines.length > 6 ? ", ..." : "" );
        hints.push({
            id: "unexecuted-code",
            severity: multiRun && entry.hasAssert ? "medium" : "low",
            title: `${entry.lines.length} unexecuted line(s) in ${entry.fn} (hits == 0)`,
            detail:
                `Lines [${previewLines}] in ${entry.fn} had 0 hits${multiRun ? " across all fuzz runs" : " in this run"}. ` +
                `${entry.hasAssert ? "Includes unreached assert/fail check(s); verify test coverage or remove dead code." : "Verify branch coverage or prune dead branches to reduce script size."}`,
            file: entry.file,
            line: entry.lines[0],
            function: entry.fn,
        });
    }
}

function computeSubtreeEnds( parents: Int32Array ): Int32Array
{
    const n = parents.length;
    const end = new Int32Array( n );
    for( let i = 0; i < n; i++ ) end[i] = i + 1;
    for( let i = n - 1; i >= 1; i-- )
    {
        const p = parents[i];
        if( p >= 0 && end[i] > end[p] ) end[p] = end[i];
    }
    return end;
}

function enclosingNonLoop( fn: DebugFunction ): DebugFunction
{
    let cur = fn;
    while( cur.kind === "loop" && cur.parent !== undefined ) cur = cur.parent;
    return cur;
}

function nearestRange( termId: number, index: ProgramIndex, table: DebugTable )
{
    for( let cur = termId; cur >= 0; cur = index.parents[cur] )
    {
        if( table.rangeAt[cur] !== undefined ) return table.rangeAt[cur];
    }
    return undefined;
}

function nearestFn( termId: number, index: ProgramIndex, table: DebugTable ): DebugFunction | undefined
{
    for( let cur = termId; cur >= 0; cur = index.parents[cur] )
    {
        if( table.fnAt[cur] !== undefined ) return enclosingNonLoop( table.fnAt[cur]! );
        if( table.stmtAt[cur] !== undefined ) return enclosingNonLoop( table.stmtAt[cur]!.fn );
    }
    return undefined;
}
