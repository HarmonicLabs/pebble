import {
    AnyV1CostModel,
    AnyV2CostModel,
    AnyV3CostModel,
    AnyV4CostModel,
    defaultV4Costs,
} from "@harmoniclabs/cardano-costmodels-ts";
import { getNRequiredForces, UPLCBuiltinTag, UPLCTerm } from "@harmoniclabs/uplc";
import {
    CEKError,
    CEKValueObj,
    costModelToMachineCosts,
    ExBudget,
    indexProgram,
    Machine,
    MachineContext,
    MachineState,
    ProgramIndex,
} from "@harmoniclabs/plutus-machine";
import { Data, DataB, DataConstr, DataI, DataList, DataMap, isData } from "@harmoniclabs/plutus-data";
import { isBlsG1, isBlsG2, isBlsResult } from "@harmoniclabs/crypto";
import type { DebugFunction, DebugRegion } from "../compiler/debug/DebugInfo";
import type { DebugTable } from "../compiler/debug/buildDebugTable";
import { positionOf } from "../debugger/report";
import {
    executionFeeExact,
    executionFeeLovelace,
    fitsTxLimits,
    MAINNET_TX_MAX_CPU,
    MAINNET_TX_MAX_MEM,
    pctOf,
    refScriptFeeLovelace,
    round1,
    round2,
} from "./economics";
import {
    buildSizeBreakdown,
    extractHoistedSpine,
    HoistedSpineInfo,
    MeasuredTermBits,
    measureTermBits,
} from "./sizeBreakdown";
import { analyzeHints } from "./hints";
import type {
    ProfileBuiltinEntry,
    ProfileFunctionBuiltin,
    ProfileFunctionEntry,
    ProfileHoistedBinding,
    ProfileHoistedSetup,
    ProfileHotLine,
    ProfileReport,
    ProfileSizeBreakdown,
    ProfileSortKey,
    ProfileSummary,
} from "./types";

// Internal const enum values in `@harmoniclabs/plutus-machine`
const STATE_COMPUTE = 0;
const STATE_RETURN = 1;

const CTX_AWAIT_ARG = 1;
const CTX_AWAIT_FUN_VALUE = 3;

const VAL_CONST = 0;
const VAL_PARTIAL_BUILTIN = 4;
const VAL_ERROR = 5;

const STARTUP_CPU = 100;
const STARTUP_MEM = 100;

export const CEK_OVERHEAD_BUILTIN_NAME = "CEK overhead";

type MachineBuiltinHookFn = (
    tag: UPLCBuiltinTag,
    args: readonly CEKValueObj[],
    cpu: bigint,
    mem: bigint
) => void;

interface MachineWithStreamingHooks extends Machine {
    setBuiltinHook?: ( hook: MachineBuiltinHookFn | undefined ) => void;
    getMachineCosts?: () => Record<number, { cpu: bigint; mem: bigint }>;
}

export interface ProfilePrecomputed {
    readonly index: ProgramIndex;
    readonly measured: MeasuredTermBits;
    readonly spine: HoistedSpineInfo;
    readonly sizeBreakdown: ProfileSizeBreakdown;
}

export function precomputeProfileData(
    program: UPLCTerm,
    bytes: Uint8Array,
    table: DebugTable,
    root?: string
): ProfilePrecomputed
{
    const index = indexProgram( program );
    const measured = measureTermBits( program, index );
    const spine = extractHoistedSpine( program, index, table, measured, root );
    const sizeBreakdown = buildSizeBreakdown( program, bytes, index, table, measured, spine, { root } );
    return { index, measured, spine, sizeBreakdown };
}

export interface ProfileEvaluationArgs {
    /** Evaluated UPLC term (e.g. `Force(program)` or `Application(program, arg)`) */
    term: UPLCTerm;
    /** Compiled program body that `debugTable` describes */
    program: UPLCTerm;
    /** Flat-encoded program bytes */
    bytes: Uint8Array;
    debugTable: DebugTable;
    /** Cost model (default `defaultV4Costs`, matching `Machine.eval` and `pebble test`) */
    costModel?: AnyV1CostModel | AnyV2CostModel | AnyV3CostModel | AnyV4CostModel;
    budget?: ExBudget;
    strictV3?: boolean;
    /** Project root for project-relative file paths */
    root?: string;
    /** Optional title stored on the returned report */
    title?: string;
    /** Sort order for functions/builtins (default `"fee"`) */
    sort?: ProfileSortKey;
    /** Maximum hot lines in the report (default `15`) */
    topHotLines?: number;
    /** Reuse precomputed static tables across multi-run fuzz iterations */
    precomputed?: ProfilePrecomputed;
    /** Optional aggregated hits across multiple fuzz runs (passed to hint analyzer) */
    coverageTermHits?: Uint32Array;
    /** Force fallback builtin tracking without `Machine.setBuiltinHook` (for testing) */
    forceFallback?: boolean;
}

export interface ProfileEvaluationResult {
    report: ProfileReport;
    /** Per-term hit counts from this single run (length `debugTable.termCount`) */
    termHits: Uint32Array;
    /** Logs emitted during evaluation */
    logs: string[];
    /** True when `Machine.setBuiltinHook` fast path was used */
    usedFastBuiltinHook: boolean;
}

interface BucketMeta {
    readonly id: number;
    readonly name: string;
    readonly file: string;
    readonly line: number;
    readonly debugFn: DebugFunction;
    readonly isContractRoot: boolean;
}

interface OpenFrame {
    readonly bucketId: number;
    readonly entryCtx: MachineContext;
    readonly enterCpu: number;
    readonly enterMem: number;
    readonly isRecursiveRoot: boolean;
    lastTermId: number;
}

interface OpenHoistedFrame {
    readonly bindingIdx: number;
    readonly entryCtx: MachineContext;
}

interface BuiltinStats {
    calls: number;
    cpu: number;
    mem: number;
    maxArgWords: number;
}

/**
 * Profiles one evaluation of `term` using streaming CEK hooks with `O(termCount + callDepth)`
 * memory (zero `CEKEnv` snapshots, zero retained `MachineContext` maps).
 */
export function profileEvaluation( args: ProfileEvaluationArgs ): ProfileEvaluationResult
{
    const {
        term,
        program,
        bytes,
        debugTable: table,
        costModel = defaultV4Costs,
        budget,
        strictV3,
        root,
        title,
        sort = "fee",
        topHotLines = 15,
        coverageTermHits,
        forceFallback = false,
    } = args;

    const pre = args.precomputed ?? precomputeProfileData( program, bytes, table, root );
    const { index, spine, sizeBreakdown } = pre;
    const termCount = index.terms.length;

    // -------------------------------------------------------------------------
    // Build function buckets (user functions + contract method regions)
    // -------------------------------------------------------------------------
    const buckets: BucketMeta[] = [];
    const debugFnToBucket = new Int32Array( table.structure.functions.length ).fill( -1 );
    const regionToBucket = new Int32Array( table.structure.regions.length ).fill( -1 );
    const contractRootIds = new Set<number>();

    for( const fn of table.structure.functions )
    {
        if( fn.kind === "loop" ) continue;
        const pos = positionOf( fn.range, root );
        const hasRegions = fn.parent === undefined && table.structure.regions.some( r => rangeContains( fn.range, r.range ) );
        const id = buckets.length;
        buckets.push({
            id,
            name: fn.name,
            file: pos.file,
            line: pos.line,
            debugFn: fn,
            isContractRoot: hasRegions,
        });
        debugFnToBucket[ fn.id ] = id;
        if( hasRegions ) contractRootIds.add( id );
    }

    for( let rIdx = 0; rIdx < table.structure.regions.length; rIdx++ )
    {
        const region = table.structure.regions[rIdx];
        const ownerFn = table.structure.functions.find(
            f => f.kind === "function" && f.parent === undefined && rangeContains( f.range, region.range )
        );
        if( ownerFn === undefined ) continue;
        const pos = positionOf( region.range, root );
        const id = buckets.length;
        buckets.push({
            id,
            name: region.name,
            file: pos.file,
            line: pos.line,
            debugFn: ownerFn,
            isContractRoot: false,
        });
        regionToBucket[ rIdx ] = id;
    }

    const entryBucketAt = new Int32Array( termCount ).fill( -1 );
    const regionBucketAt = new Int32Array( termCount ).fill( -1 );
    const regions = table.structure.regions;

    for( let i = 0; i < termCount; i++ )
    {
        const fn = table.fnAt[i];
        if( fn !== undefined )
        {
            const nonLoop = enclosingNonLoop( fn );
            entryBucketAt[i] = debugFnToBucket[ nonLoop.id ];
        }
        if( regions.length > 0 )
        {
            const range = table.stmtAt[i]?.range ?? table.rangeAt[i];
            if( range !== undefined )
            {
                for( let rIdx = 0; rIdx < regions.length; rIdx++ )
                {
                    if( rangeContains( regions[rIdx].range, range ) )
                    {
                        regionBucketAt[i] = regionToBucket[rIdx];
                        break;
                    }
                }
            }
        }
    }

    const bucketCount = buckets.length;
    const calls = new Uint32Array( bucketCount );
    /** Total calls per bucket including calls executed during top-level hoisted setup */
    const allCalls = new Uint32Array( bucketCount );
    const selfCekCpu = new Float64Array( bucketCount );
    const selfCekMem = new Float64Array( bucketCount );
    const selfBuiltinCpu = new Float64Array( bucketCount );
    const selfBuiltinMem = new Float64Array( bucketCount );
    const totalCpu = new Float64Array( bucketCount );
    const totalMem = new Float64Array( bucketCount );
    const activeCount = new Int32Array( bucketCount );
    const fnBuiltins: Map<number, { calls: number; cpu: number; mem: number }>[] =
        Array.from( { length: bucketCount }, () => new Map() );

    // Flat O(termCount) arrays
    const termCpu = new Float64Array( termCount );
    const termMem = new Float64Array( termCount );
    const termBuiltinCpu = new Float64Array( termCount );
    const termBuiltinMem = new Float64Array( termCount );
    const termHits = new Uint32Array( termCount );

    // Hoisted setup accounting
    const hoistedBindingCount = spine.bindings.length;
    const hoistedBindingCpu = new Float64Array( hoistedBindingCount );
    const hoistedBindingMem = new Float64Array( hoistedBindingCount );
    let hoistedCpu = STARTUP_CPU;
    let hoistedMem = STARTUP_MEM;
    let hoistedSteps = 0;

    // Aggregate CEK vs builtin counters
    let cumCpu = STARTUP_CPU;
    let cumMem = STARTUP_MEM;
    let cekSteps = 0;
    let cekTotalCpu = STARTUP_CPU;
    let cekTotalMem = STARTUP_MEM;
    const builtinMap = new Map<number, BuiltinStats>();

    // Lightweight O(callDepth) open stacks
    const open: OpenFrame[] = [];
    const activeHoisted: OpenHoistedFrame[] = [];
    let enteredEntry = false;

    // -------------------------------------------------------------------------
    // Set up machine + precomputed step cost arrays (zero BigInt on hot path)
    // -------------------------------------------------------------------------
    const machine = new Machine( costModel, budget ) as MachineWithStreamingHooks;
    if( strictV3 === true ) machine.setStrictV3( true );

    const machineCosts = typeof machine.getMachineCosts === "function"
        ? machine.getMachineCosts()
        : ( costModelToMachineCosts( costModel as any ) as any );
    const stepCpuByTag = new Float64Array( 16 );
    const stepMemByTag = new Float64Array( 16 );
    for( let tag = 0; tag < 16; tag++ )
    {
        const c = machineCosts[tag];
        if( c !== undefined )
        {
            stepCpuByTag[tag] = Number( c.cpu );
            stepMemByTag[tag] = Number( c.mem );
        }
    }

    const recordBuiltinCost = (
        tag: UPLCBuiltinTag,
        bArgs: readonly CEKValueObj[],
        bCpu: number,
        bMem: number,
        targetBucket: number,
        targetTermId: number,
        targetHoistedIdx: number
    ): void => {
        cumCpu += bCpu;
        cumMem += bMem;

        const maxWords = maxArgWordsOf( tag, bArgs );
        let bs = builtinMap.get( tag );
        if( bs === undefined )
        {
            bs = { calls: 0, cpu: 0, mem: 0, maxArgWords: 0 };
            builtinMap.set( tag, bs );
        }
        bs.calls++;
        bs.cpu += bCpu;
        bs.mem += bMem;
        if( maxWords > bs.maxArgWords ) bs.maxArgWords = maxWords;

        if( targetBucket >= 0 )
        {
            selfBuiltinCpu[targetBucket] += bCpu;
            selfBuiltinMem[targetBucket] += bMem;
            const fbMap = fnBuiltins[targetBucket];
            let fb = fbMap.get( tag );
            if( fb === undefined ) fbMap.set( tag, fb = { calls: 0, cpu: 0, mem: 0 } );
            fb.calls++;
            fb.cpu += bCpu;
            fb.mem += bMem;
            if( targetTermId >= 0 )
            {
                termBuiltinCpu[targetTermId] += bCpu;
                termBuiltinMem[targetTermId] += bMem;
            }
        }
        else
        {
            hoistedCpu += bCpu;
            hoistedMem += bMem;
            if( targetHoistedIdx >= 0 )
            {
                hoistedBindingCpu[targetHoistedIdx] += bCpu;
                hoistedBindingMem[targetHoistedIdx] += bMem;
            }
        }
    };

    const pushFunctionFrame = ( bucketId: number, ctx: MachineContext ): void => {
        // Tail-call coalescing: avoid unbounded stack growth on tail-recursive calls sharing `ctx`
        if( open.length > 0 )
        {
            const top = open[ open.length - 1 ];
            if( top.entryCtx === ctx )
            {
                if( top.bucketId === bucketId )
                {
                    calls[bucketId]++;
                    return;
                }
                // Check mutual tail-call cycle sharing the same `entryCtx`
                for( let k = open.length - 2; k >= 0 && open[k].entryCtx === ctx; k-- )
                {
                    if( open[k].bucketId === bucketId )
                    {
                        // Rotate existing frame to top without duplicating it
                        const existing = open.splice( k, 1 )[0];
                        open.push( existing );
                        calls[bucketId]++;
                        return;
                    }
                }
            }
        }

        const isRoot = activeCount[bucketId] === 0;
        activeCount[bucketId]++;
        calls[bucketId]++;
        open.push({
            bucketId,
            entryCtx: ctx,
            enterCpu: cumCpu,
            enterMem: cumMem,
            isRecursiveRoot: isRoot,
            lastTermId: -1,
        });
    };

    const popFrame = (): void => {
        const f = open.pop()!;
        const bid = f.bucketId;
        activeCount[bid]--;
        if( f.isRecursiveRoot )
        {
            totalCpu[bid] += cumCpu - f.enterCpu;
            totalMem[bid] += cumMem - f.enterMem;
        }
    };

    const useFastBuiltinHook = !forceFallback && typeof machine.setBuiltinHook === "function";

    // Fallback pending builtin tracker (only used when `setBuiltinHook` is unavailable)
    let hasPendingBuiltin = false;
    let pendingTag: UPLCBuiltinTag = 0 as UPLCBuiltinTag;
    let pendingArgs: CEKValueObj[] = [];
    let pendingBeforeCpu = BigInt( 0 );
    let pendingBeforeMem = BigInt( 0 );
    let pendingBucket = -1;
    let pendingTermId = -1;
    let pendingHoistedIdx = -1;

    const flushPendingBuiltin = (): void => {
        if( !hasPendingBuiltin ) return;
        const after = machine.peekRemainingBudget();
        const bCpu = Number( pendingBeforeCpu - after.cpu );
        const bMem = Number( pendingBeforeMem - after.mem );
        hasPendingBuiltin = false;
        recordBuiltinCost(
            pendingTag,
            pendingArgs,
            bCpu,
            bMem,
            pendingBucket,
            pendingTermId,
            pendingHoistedIdx
        );
        pendingArgs = [];
    };

    if( useFastBuiltinHook )
    {
        machine.setBuiltinHook!( ( tag, bArgs, cpu, mem ) => {
            const top = open.length > 0 ? open[ open.length - 1 ] : undefined;
            const hTop = activeHoisted.length > 0 ? activeHoisted[ activeHoisted.length - 1 ] : undefined;
            recordBuiltinCost(
                tag,
                bArgs,
                Number( cpu ),
                Number( mem ),
                top !== undefined ? top.bucketId : -1,
                top !== undefined ? top.lastTermId : -1,
                hTop !== undefined ? hTop.bindingIdx : -1
            );
        });
    }

    const hoistedRootAt = spine.hoistedRootAt;

    machine.setStepHook( ( state: Readonly<MachineState> ) => {
        if( hasPendingBuiltin ) flushPendingBuiltin();

        if( state.tag === STATE_COMPUTE )
        {
            const tTag = state.term.tag;
            const sCpu = stepCpuByTag[tTag];
            const sMem = stepMemByTag[tTag];

            const termId = index.indexOf( state.term );

            if( termId !== undefined )
            {
                // Detect top-level hoisted binding initialization before entrypoint runs
                if( !enteredEntry && activeHoisted.length === 0 )
                {
                    const hIdx = hoistedRootAt[termId];
                    if( hIdx >= 0 )
                    {
                        activeHoisted.push({ bindingIdx: hIdx, entryCtx: state.ctx });
                    }
                }

                // Function / contract-region entry (only when NOT initializing a hoisted binding)
                if( activeHoisted.length === 0 )
                {
                    const entryBid = entryBucketAt[termId];
                    if( entryBid >= 0 )
                    {
                        enteredEntry = true;
                        allCalls[entryBid]++;
                        pushFunctionFrame( entryBid, state.ctx );
                    }
                    else if( open.length > 0 )
                    {
                        const top = open[ open.length - 1 ];
                        if( contractRootIds.has( top.bucketId ) )
                        {
                            const rBid = regionBucketAt[termId];
                            if( rBid >= 0 )
                            {
                                // Contract method shares the contract dispatch frame's return continuation
                                allCalls[rBid]++;
                                pushFunctionFrame( rBid, top.entryCtx );
                            }
                        }
                    }
                }
                else
                {
                    const entryBid = entryBucketAt[termId];
                    if( entryBid >= 0 ) allCalls[entryBid]++;
                }
            }

            // Charge this CEK step
            cumCpu += sCpu;
            cumMem += sMem;
            cekSteps++;
            cekTotalCpu += sCpu;
            cekTotalMem += sMem;

            if( open.length > 0 && activeHoisted.length === 0 )
            {
                const top = open[ open.length - 1 ];
                selfCekCpu[ top.bucketId ] += sCpu;
                selfCekMem[ top.bucketId ] += sMem;
                if( termId !== undefined )
                {
                    termCpu[termId] += sCpu;
                    termMem[termId] += sMem;
                    termHits[termId] += 1;
                    top.lastTermId = termId;
                }
            }
            else
            {
                hoistedCpu += sCpu;
                hoistedMem += sMem;
                hoistedSteps++;
                if( activeHoisted.length > 0 )
                {
                    const hIdx = activeHoisted[ activeHoisted.length - 1 ].bindingIdx;
                    hoistedBindingCpu[hIdx] += sCpu;
                    hoistedBindingMem[hIdx] += sMem;
                }
                if( termId !== undefined )
                {
                    termCpu[termId] += sCpu;
                    termMem[termId] += sMem;
                    termHits[termId] += 1;
                }
            }
        }
        else if( state.tag === STATE_RETURN )
        {
            if( state.term.tag === VAL_ERROR ) return;
            const ctx = state.ctx;

            while( activeHoisted.length > 0 && activeHoisted[ activeHoisted.length - 1 ].entryCtx === ctx )
            {
                activeHoisted.pop();
            }
            while( open.length > 0 && open[ open.length - 1 ].entryCtx === ctx )
            {
                popFrame();
            }

            // Fallback mode: detect imminent saturated builtin evaluation on this Return transition
            if( !useFastBuiltinHook )
            {
                let fun: CEKValueObj | undefined = undefined;
                let arg: CEKValueObj | undefined = undefined;
                if( ctx.tag === CTX_AWAIT_ARG )
                {
                    fun = ctx.value as CEKValueObj;
                    arg = state.term;
                }
                else if( ctx.tag === CTX_AWAIT_FUN_VALUE )
                {
                    fun = state.term;
                    arg = ctx.value as CEKValueObj;
                }

                if( fun !== undefined && fun.tag === VAL_PARTIAL_BUILTIN )
                {
                    const pb = fun as any;
                    const expectedForces = getNRequiredForces( pb.builtinTag );
                    if( pb.forces >= expectedForces && pb.args.length + 1 === pb.nRequiredArgs )
                    {
                        const before = machine.peekRemainingBudget();
                        const top = open.length > 0 ? open[ open.length - 1 ] : undefined;
                        const hTop = activeHoisted.length > 0 ? activeHoisted[ activeHoisted.length - 1 ] : undefined;
                        hasPendingBuiltin = true;
                        pendingTag = pb.builtinTag;
                        pendingArgs = pb.args.concat( arg );
                        pendingBeforeCpu = before.cpu;
                        pendingBeforeMem = before.mem;
                        pendingBucket = top !== undefined && activeHoisted.length === 0 ? top.bucketId : -1;
                        pendingTermId = top !== undefined ? top.lastTermId : -1;
                        pendingHoistedIdx = hTop !== undefined ? hTop.bindingIdx : -1;
                    }
                }
            }
        }
    });

    const evalResult = machine.eval( term );
    machine.setStepHook( undefined );
    if( useFastBuiltinHook ) machine.setBuiltinHook!( undefined );
    if( hasPendingBuiltin ) flushPendingBuiltin();

    // Unwind any still-open frames (e.g. on error / out-of-budget) so inclusive totals close cleanly
    while( open.length > 0 ) popFrame();

    // -------------------------------------------------------------------------
    // Assemble structured ProfileReport
    // -------------------------------------------------------------------------
    const totalBudgetCpu = Number( evalResult.budgetSpent.cpu );
    const totalBudgetMem = Number( evalResult.budgetSpent.mem );
    const passed = !( evalResult.result instanceof CEKError );
    const errorMsg = evalResult.result instanceof CEKError
        ? ( evalResult.result.msg ?? "error" )
        : undefined;

    const scriptBytes = bytes.length;
    const feeLovelace = executionFeeLovelace( totalBudgetCpu, totalBudgetMem );
    const refFee = refScriptFeeLovelace( scriptBytes );

    const summary: ProfileSummary = {
        passed,
        ...( errorMsg !== undefined ? { error: errorMsg } : {} ),
        cpu: totalBudgetCpu,
        mem: totalBudgetMem,
        feeLovelace,
        refScriptFeeLovelace: refFee,
        totalFeeLovelace: feeLovelace + refFee,
        scriptBytes,
        txCpuPct: pctOf( totalBudgetCpu, MAINNET_TX_MAX_CPU ),
        txMemPct: pctOf( totalBudgetMem, MAINNET_TX_MAX_MEM ),
        fitsTx: fitsTxLimits( totalBudgetCpu, totalBudgetMem, scriptBytes ),
        cekSteps,
    };

    // Hoisted setup
    const hoistedBindings: ProfileHoistedBinding[] = [];
    for( let k = 0; k < hoistedBindingCount; k++ )
    {
        const bCpu = hoistedBindingCpu[k];
        const bMem = hoistedBindingMem[k];
        if( bCpu === 0 && bMem === 0 ) continue;
        const meta = spine.bindings[k];
        hoistedBindings.push({
            name: meta.name,
            ...( meta.file !== undefined ? { file: meta.file, line: meta.line } : {} ),
            cpu: bCpu,
            mem: bMem,
            feeLovelace: round2( executionFeeExact( bCpu, bMem ) ),
            flatBytes: meta.flatBytes,
        });
    }
    hoistedBindings.sort( ( a, b ) => compareBySort( a, b, sort ) );

    const hoistedSetup: ProfileHoistedSetup = {
        cpu: hoistedCpu,
        mem: hoistedMem,
        feeLovelace: round2( executionFeeExact( hoistedCpu, hoistedMem ) ),
        cekSteps: hoistedSteps,
        bindings: hoistedBindings.slice( 0, 10 ),
    };

    // Per-function entries
    const fnSizeByKey = new Map<string, number>();
    for( const fs of sizeBreakdown.functions )
    {
        fnSizeByKey.set( `${fs.name}\0${fs.file ?? ""}`, fs.bytes );
    }

    const callsByDebugFnId = new Uint32Array( table.structure.functions.length );
    const functions: ProfileFunctionEntry[] = [];
    for( let bid = 0; bid < bucketCount; bid++ )
    {
        const meta = buckets[bid];
        callsByDebugFnId[ meta.debugFn.id ] += allCalls[bid];
        const sCpu = selfCekCpu[bid] + selfBuiltinCpu[bid];
        const sMem = selfCekMem[bid] + selfBuiltinMem[bid];
        const c = calls[bid];
        if( c === 0 && sCpu === 0 && sMem === 0 ) continue;

        const topBuiltins: ProfileFunctionBuiltin[] = [];
        for( const [ tag, stats ] of fnBuiltins[bid] )
        {
            topBuiltins.push({
                name: builtinTagName( tag ),
                calls: stats.calls,
                cpu: stats.cpu,
                mem: stats.mem,
            });
        }
        topBuiltins.sort( ( a, b ) => b.mem - a.mem || b.cpu - a.cpu );

        const cekPct = sMem > 0 ? round1( ( selfCekMem[bid] / sMem ) * 100 ) : 0;
        const bnPct = sMem > 0 ? round1( ( selfBuiltinMem[bid] / sMem ) * 100 ) : 0;

        functions.push({
            name: meta.name,
            file: meta.file,
            line: meta.line,
            calls: c,
            selfCpu: sCpu,
            selfMem: sMem,
            totalCpu: totalCpu[bid],
            totalMem: totalMem[bid],
            selfFeeLovelace: round2( executionFeeExact( sCpu, sMem ) ),
            cekMemPct: cekPct,
            builtinMemPct: bnPct,
            topBuiltins: topBuiltins.slice( 0, 3 ),
        });
    }

    functions.sort( ( a, b ) => {
        if( sort === "size" )
        {
            const sa = fnSizeByKey.get( `${a.name}\0${a.file}` ) ?? 0;
            const sb = fnSizeByKey.get( `${b.name}\0${b.file}` ) ?? 0;
            if( sb !== sa ) return sb - sa;
        }
        return compareFnBySort( a, b, sort );
    });

    // Builtins + aggregate CEK overhead bucket
    const builtins: ProfileBuiltinEntry[] = [
        {
            name: CEK_OVERHEAD_BUILTIN_NAME,
            calls: cekSteps,
            cpu: cekTotalCpu,
            mem: cekTotalMem,
            maxArgWords: 0,
        },
    ];
    for( const [ tag, stats ] of builtinMap )
    {
        builtins.push({
            name: builtinTagName( tag ),
            calls: stats.calls,
            cpu: stats.cpu,
            mem: stats.mem,
            maxArgWords: stats.maxArgWords,
        });
    }
    builtins.sort( ( a, b ) => compareBySort( a, b, sort ) );

    // Hot lines (aggregated by file:line)
    const hotLines = buildHotLines(
        index,
        table,
        termCpu,
        termMem,
        termBuiltinCpu,
        termBuiltinMem,
        termHits,
        root,
        sort,
        topHotLines
    );

    const hoistedLambdaIds = new Set<number>();
    for( const b of spine.bindings )
    {
        if( b.lamTermId >= 0 ) hoistedLambdaIds.add( b.lamTermId );
    }

    // Automated actionable hints
    const hints = analyzeHints({
        summary,
        hoistedSetup,
        functions,
        builtins,
        sizeBreakdown,
        index,
        table,
        termCpu,
        termMem,
        termBuiltinCpu,
        termBuiltinMem,
        termHits,
        coverageTermHits,
        callsByDebugFnId,
        hoistedRootAt,
        hoistedLambdaIds,
        root,
    });

    const report: ProfileReport = {
        ...( title !== undefined ? { title } : {} ),
        summary,
        hoistedSetup,
        functions,
        builtins,
        hotLines,
        sizeBreakdown,
        hints,
    };

    return {
        report,
        termHits,
        logs: evalResult.logs.slice(),
        usedFastBuiltinHook: useFastBuiltinHook,
    };
}

function buildHotLines(
    index: ProgramIndex,
    table: DebugTable,
    termCpu: Float64Array,
    termMem: Float64Array,
    termBuiltinCpu: Float64Array,
    termBuiltinMem: Float64Array,
    termHits: Uint32Array,
    root: string | undefined,
    sort: ProfileSortKey,
    topN: number
): ProfileHotLine[]
{
    const n = index.terms.length;
    const byLine = new Map<string, {
        file: string;
        line: number;
        fn: string;
        hits: number;
        selfCpu: number;
        selfMem: number;
        source: string;
    }>();

    const regions = table.structure.regions;

    for( let i = 0; i < n; i++ )
    {
        const cpu = termCpu[i] + termBuiltinCpu[i];
        const mem = termMem[i] + termBuiltinMem[i];
        const hits = termHits[i];
        if( hits === 0 && cpu === 0 && mem === 0 ) continue;

        const range = table.rangeAt[i] ?? table.stmtAt[i]?.range;
        if( range === undefined ) continue;
        const pos = positionOf( range, root );
        const key = `${pos.file}:${pos.line}`;
        let entry = byLine.get( key );
        if( entry === undefined )
        {
            const fnName = lineFunctionName( i, table, regions );
            entry = {
                file: pos.file,
                line: pos.line,
                fn: fnName,
                hits: 0,
                selfCpu: 0,
                selfMem: 0,
                source: sourceLineAt( range.source.text, pos.line ),
            };
            byLine.set( key, entry );
        }
        entry.selfCpu += cpu;
        entry.selfMem += mem;
        if( hits > entry.hits ) entry.hits = hits;
    }

    const lines: ProfileHotLine[] = [];
    for( const e of byLine.values() )
    {
        if( e.selfCpu === 0 && e.selfMem === 0 ) continue;
        lines.push({
            file: e.file,
            line: e.line,
            function: e.fn,
            hits: e.hits,
            selfCpu: e.selfCpu,
            selfMem: e.selfMem,
            source: e.source,
        });
    }

    lines.sort( ( a, b ) => {
        if( sort === "cpu" ) return b.selfCpu - a.selfCpu || b.selfMem - a.selfMem;
        if( sort === "mem" ) return b.selfMem - a.selfMem || b.selfCpu - a.selfCpu;
        const fa = executionFeeExact( a.selfCpu, a.selfMem );
        const fb = executionFeeExact( b.selfCpu, b.selfMem );
        return fb - fa || b.selfMem - a.selfMem;
    });

    return topN > 0 && lines.length > topN ? lines.slice( 0, topN ) : lines;
}

function lineFunctionName(
    termId: number,
    table: DebugTable,
    regions: readonly DebugRegion[]
): string
{
    const range = table.stmtAt[termId]?.range ?? table.rangeAt[termId];
    if( range !== undefined )
    {
        for( const r of regions )
        {
            if( rangeContains( r.range, range ) ) return r.name;
        }
    }
    const stmt = table.stmtAt[termId];
    if( stmt !== undefined ) return enclosingNonLoop( stmt.fn ).name;
    const fn = table.fnAt[termId];
    if( fn !== undefined ) return enclosingNonLoop( fn ).name;
    return "<top-level>";
}

export function sourceLineAt( text: string, line1Based: number ): string
{
    let curLine = 1;
    let start = 0;
    while( curLine < line1Based && start < text.length )
    {
        const nl = text.indexOf( "\n", start );
        if( nl < 0 ) return "";
        start = nl + 1;
        curLine++;
    }
    const end = text.indexOf( "\n", start );
    const raw = end < 0 ? text.slice( start ) : text.slice( start, end );
    return raw.trim();
}

function enclosingNonLoop( fn: DebugFunction ): DebugFunction
{
    let cur = fn;
    while( cur.kind === "loop" && cur.parent !== undefined ) cur = cur.parent;
    return cur;
}

function rangeContains(
    outer: { source: object; start: number; end: number },
    inner: { source: object; start: number; end: number }
): boolean
{
    return outer.source === inner.source && outer.start <= inner.start && inner.end <= outer.end;
}

function builtinTagName( tag: UPLCBuiltinTag ): string
{
    return UPLCBuiltinTag[tag] ?? `builtin#${tag}`;
}

function compareBySort(
    a: { cpu: number; mem: number; name: string },
    b: { cpu: number; mem: number; name: string },
    sort: ProfileSortKey
): number
{
    if( sort === "cpu" ) return b.cpu - a.cpu || b.mem - a.mem || a.name.localeCompare( b.name );
    if( sort === "mem" ) return b.mem - a.mem || b.cpu - a.cpu || a.name.localeCompare( b.name );
    const fa = executionFeeExact( a.cpu, a.mem );
    const fb = executionFeeExact( b.cpu, b.mem );
    return fb - fa || b.mem - a.mem || a.name.localeCompare( b.name );
}

function compareFnBySort(
    a: ProfileFunctionEntry,
    b: ProfileFunctionEntry,
    sort: ProfileSortKey
): number
{
    if( sort === "cpu" ) return b.selfCpu - a.selfCpu || b.selfMem - a.selfMem || a.name.localeCompare( b.name );
    if( sort === "mem" ) return b.selfMem - a.selfMem || b.selfCpu - a.selfCpu || a.name.localeCompare( b.name );
    return b.selfFeeLovelace - a.selfFeeLovelace || b.selfMem - a.selfMem || a.name.localeCompare( b.name );
}

// -----------------------------------------------------------------------------
// Fast Plutus ExMemoryUsage (64-bit words) calculation for `maxArgWords`
// -----------------------------------------------------------------------------

function maxArgWordsOf( tag: UPLCBuiltinTag, args: readonly CEKValueObj[] ): number
{
    let maxW = 0;
    for( let i = 0; i < args.length; i++ )
    {
        const w = cekValueWords( args[i] );
        if( w > maxW ) maxW = w;
    }
    // Width-parameterized builtins: count target output words too (`integerToByteString`, `replicateByte`)
    if( tag === UPLCBuiltinTag.integerToByteString && args.length >= 2 && args[1].tag === VAL_CONST )
    {
        const width = ( args[1] as any ).value;
        if( typeof width === "bigint" && width > BigInt( 0 ) )
        {
            const w = Number( ( width - BigInt( 1 ) ) / BigInt( 8 ) + BigInt( 1 ) );
            if( w > maxW ) maxW = w;
        }
    }
    else if( tag === UPLCBuiltinTag.replicateByte && args.length >= 1 && args[0].tag === VAL_CONST )
    {
        const len = ( args[0] as any ).value;
        if( typeof len === "bigint" && len > BigInt( 0 ) )
        {
            const w = Number( ( len - BigInt( 1 ) ) / BigInt( 8 ) + BigInt( 1 ) );
            if( w > maxW ) maxW = w;
        }
    }
    return maxW;
}

function cekValueWords( v: CEKValueObj ): number
{
    if( v.tag !== VAL_CONST ) return 1;
    return constValueWords( ( v as any ).value );
}

function constValueWords( val: unknown ): number
{
    if( typeof val === "bigint" ) return intWords( val );
    if( typeof val === "number" ) return intWords( BigInt( val ) );
    if( val instanceof Uint8Array )
    {
        const len = val.length;
        return len === 0 ? 1 : ( ( len - 1 ) >>> 3 ) + 1;
    }
    if( typeof val === "string" ) return Math.max( 1, val.length );
    if( typeof val === "boolean" || val === undefined ) return 1;
    if( isData( val ) ) return dataWords( val );
    if( Array.isArray( val ) )
    {
        let tot = 0;
        for( let i = 0; i < val.length; i++ ) tot += constValueWords( val[i] );
        return Math.max( 1, tot );
    }
    if( val !== null && typeof val === "object" && "fst" in val && "snd" in val )
    {
        const p = val as { fst: unknown; snd: unknown };
        return 1 + constValueWords( p.fst ) + constValueWords( p.snd );
    }
    if( isBlsG1( val ) ) return 18;
    if( isBlsG2( val ) ) return 36;
    if( isBlsResult( val ) ) return 72;
    return 1;
}

const ZERO_N = BigInt( 0 );
function intWords( n: bigint ): number
{
    if( n === ZERO_N ) return 1;
    const abs = n < ZERO_N ? -n : n;
    // Fast exact 64-bit word count: floor(log2(abs) / 64) + 1
    // Hex string has 16 hex digits per 64-bit word; exact bit length from leading hex digit
    const hex = abs.toString( 16 );
    const first = parseInt( hex[0], 16 );
    const leadingBits = first >= 8 ? 4 : first >= 4 ? 3 : first >= 2 ? 2 : 1;
    const bitLen = ( hex.length - 1 ) * 4 + leadingBits;
    return ( ( bitLen - 1 ) >> 6 ) + 1;
}

function dataWords( root: Data ): number
{
    const stack: Data[] = [ root ];
    let tot = 0;
    while( stack.length > 0 )
    {
        const top = stack.pop()!;
        tot += 4;
        if( top instanceof DataConstr )
        {
            for( let i = 0; i < top.fields.length; i++ ) stack.push( top.fields[i] );
        }
        else if( top instanceof DataMap )
        {
            for( let i = 0; i < top.map.length; i++ )
            {
                stack.push( top.map[i].fst, top.map[i].snd );
            }
        }
        else if( top instanceof DataList )
        {
            for( let i = 0; i < top.list.length; i++ ) stack.push( top.list[i] );
        }
        else if( top instanceof DataI )
        {
            tot += intWords( top.int );
        }
        else if( top instanceof DataB )
        {
            const len = top.bytes.length;
            tot += len === 0 ? 1 : ( ( len - 1 ) >>> 3 ) + 1;
        }
    }
    return tot;
}
