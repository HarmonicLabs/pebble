import { deltaPct, round2 } from "./economics";
import type {
    ProfileBuiltinDiff,
    ProfileBuiltinEntry,
    ProfileDiff,
    ProfileFunctionDiff,
    ProfileFunctionEntry,
    ProfileReport,
    ProfileSortKey,
} from "./types";

/**
 * Computes exact per-metric, per-function, and per-builtin deltas between a baseline
 * `ProfileReport` and a current `ProfileReport` for iterative optimization loops.
 */
export function diffProfiles(
    baseline: ProfileReport,
    current: ProfileReport,
    sort: ProfileSortKey = "fee"
): ProfileDiff
{
    const bs = baseline.summary;
    const cs = current.summary;

    const dCpu = cs.cpu - bs.cpu;
    const dMem = cs.mem - bs.mem;
    const dFee = cs.feeLovelace - bs.feeLovelace;
    const dRefFee = cs.refScriptFeeLovelace - bs.refScriptFeeLovelace;
    const dTotalFee = cs.totalFeeLovelace - bs.totalFeeLovelace;
    const dBytes = cs.scriptBytes - bs.scriptBytes;
    const dSteps = cs.cekSteps - bs.cekSteps;

    const summary = {
        cpu: dCpu,
        cpuPct: deltaPct( dCpu, bs.cpu ),
        mem: dMem,
        memPct: deltaPct( dMem, bs.mem ),
        feeLovelace: dFee,
        feePct: deltaPct( dFee, bs.feeLovelace ),
        refScriptFeeLovelace: dRefFee,
        totalFeeLovelace: dTotalFee,
        totalFeePct: deltaPct( dTotalFee, bs.totalFeeLovelace ),
        scriptBytes: dBytes,
        scriptBytesPct: deltaPct( dBytes, bs.scriptBytes ),
        cekSteps: dSteps,
        cekStepsPct: deltaPct( dSteps, bs.cekSteps ),
    };

    const hoistedSetup = {
        cpu: current.hoistedSetup.cpu - baseline.hoistedSetup.cpu,
        mem: current.hoistedSetup.mem - baseline.hoistedSetup.mem,
        feeLovelace: round2( current.hoistedSetup.feeLovelace - baseline.hoistedSetup.feeLovelace ),
    };

    // Match functions by `name + file` (falling back to unique `name`)
    const baseByKey = new Map<string, ProfileFunctionEntry>();
    const baseByName = new Map<string, ProfileFunctionEntry[]>();
    for( const fn of baseline.functions )
    {
        baseByKey.set( `${fn.name}\0${fn.file}`, fn );
        let list = baseByName.get( fn.name );
        if( list === undefined ) baseByName.set( fn.name, list = [] );
        list.push( fn );
    }

    const matchedBase = new Set<ProfileFunctionEntry>();
    const functions: ProfileFunctionDiff[] = [];

    for( const cur of current.functions )
    {
        let prev = baseByKey.get( `${cur.name}\0${cur.file}` );
        if( prev === undefined )
        {
            const byName = baseByName.get( cur.name );
            if( byName !== undefined && byName.length === 1 && !matchedBase.has( byName[0] ) )
            {
                prev = byName[0];
            }
        }

        if( prev !== undefined )
        {
            matchedBase.add( prev );
            functions.push({
                name: cur.name,
                file: cur.file,
                line: cur.line,
                status: "changed",
                calls: cur.calls,
                deltaCalls: cur.calls - prev.calls,
                selfCpu: cur.selfCpu,
                deltaSelfCpu: cur.selfCpu - prev.selfCpu,
                selfMem: cur.selfMem,
                deltaSelfMem: cur.selfMem - prev.selfMem,
                totalCpu: cur.totalCpu,
                deltaTotalCpu: cur.totalCpu - prev.totalCpu,
                totalMem: cur.totalMem,
                deltaTotalMem: cur.totalMem - prev.totalMem,
                selfFeeLovelace: cur.selfFeeLovelace,
                deltaSelfFeeLovelace: round2( cur.selfFeeLovelace - prev.selfFeeLovelace ),
            });
        }
        else
        {
            functions.push({
                name: cur.name,
                file: cur.file,
                line: cur.line,
                status: "added",
                calls: cur.calls,
                deltaCalls: cur.calls,
                selfCpu: cur.selfCpu,
                deltaSelfCpu: cur.selfCpu,
                selfMem: cur.selfMem,
                deltaSelfMem: cur.selfMem,
                totalCpu: cur.totalCpu,
                deltaTotalCpu: cur.totalCpu,
                totalMem: cur.totalMem,
                deltaTotalMem: cur.totalMem,
                selfFeeLovelace: cur.selfFeeLovelace,
                deltaSelfFeeLovelace: cur.selfFeeLovelace,
            });
        }
    }

    for( const prev of baseline.functions )
    {
        if( matchedBase.has( prev ) ) continue;
        functions.push({
            name: prev.name,
            file: prev.file,
            line: prev.line,
            status: "removed",
            calls: 0,
            deltaCalls: -prev.calls,
            selfCpu: 0,
            deltaSelfCpu: -prev.selfCpu,
            selfMem: 0,
            deltaSelfMem: -prev.selfMem,
            totalCpu: 0,
            deltaTotalCpu: -prev.totalCpu,
            totalMem: 0,
            deltaTotalMem: -prev.totalMem,
            selfFeeLovelace: 0,
            deltaSelfFeeLovelace: round2( -prev.selfFeeLovelace ),
        });
    }

    functions.sort( ( a, b ) => {
        if( sort === "cpu" ) return Math.abs( b.deltaSelfCpu ) - Math.abs( a.deltaSelfCpu ) || a.name.localeCompare( b.name );
        if( sort === "mem" ) return Math.abs( b.deltaSelfMem ) - Math.abs( a.deltaSelfMem ) || a.name.localeCompare( b.name );
        return Math.abs( b.deltaSelfFeeLovelace ) - Math.abs( a.deltaSelfFeeLovelace ) || a.name.localeCompare( b.name );
    });

    // Builtins diff (including CEK overhead)
    const baseBuiltins = new Map<string, ProfileBuiltinEntry>();
    for( const b of baseline.builtins ) baseBuiltins.set( b.name, b );
    const curBuiltins = new Map<string, ProfileBuiltinEntry>();
    for( const b of current.builtins ) curBuiltins.set( b.name, b );

    const allBuiltinNames = new Set<string>([ ...baseBuiltins.keys(), ...curBuiltins.keys() ]);
    const builtins: ProfileBuiltinDiff[] = [];
    for( const name of allBuiltinNames )
    {
        const prev = baseBuiltins.get( name );
        const cur = curBuiltins.get( name );
        builtins.push({
            name,
            calls: cur?.calls ?? 0,
            deltaCalls: ( cur?.calls ?? 0 ) - ( prev?.calls ?? 0 ),
            cpu: cur?.cpu ?? 0,
            deltaCpu: ( cur?.cpu ?? 0 ) - ( prev?.cpu ?? 0 ),
            mem: cur?.mem ?? 0,
            deltaMem: ( cur?.mem ?? 0 ) - ( prev?.mem ?? 0 ),
            maxArgWords: cur?.maxArgWords ?? 0,
            deltaMaxArgWords: ( cur?.maxArgWords ?? 0 ) - ( prev?.maxArgWords ?? 0 ),
        });
    }
    builtins.sort( ( a, b ) => {
        if( sort === "cpu" ) return Math.abs( b.deltaCpu ) - Math.abs( a.deltaCpu ) || a.name.localeCompare( b.name );
        return Math.abs( b.deltaMem ) - Math.abs( a.deltaMem ) || Math.abs( b.deltaCpu ) - Math.abs( a.deltaCpu ) || a.name.localeCompare( b.name );
    });

    return {
        summary,
        hoistedSetup,
        functions,
        builtins,
    };
}
