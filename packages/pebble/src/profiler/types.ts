export type ProfileSortKey = "fee" | "cpu" | "mem" | "size";

export interface ProfileSummary {
    passed: boolean;
    error?: string;
    cpu: number;
    mem: number;
    feeLovelace: number;
    refScriptFeeLovelace: number;
    totalFeeLovelace: number;
    scriptBytes: number;
    txCpuPct: number;
    txMemPct: number;
    fitsTx: boolean;
    cekSteps: number;
}

export interface ProfileHoistedBinding {
    name: string;
    file?: string;
    line?: number;
    cpu: number;
    mem: number;
    feeLovelace: number;
    flatBytes: number;
}

export interface ProfileHoistedSetup {
    cpu: number;
    mem: number;
    feeLovelace: number;
    cekSteps: number;
    bindings: ProfileHoistedBinding[];
}

export interface ProfileFunctionBuiltin {
    name: string;
    calls: number;
    cpu: number;
    mem: number;
}

export interface ProfileFunctionEntry {
    name: string;
    file: string;
    line: number;
    calls: number;
    selfCpu: number;
    selfMem: number;
    totalCpu: number;
    totalMem: number;
    selfFeeLovelace: number;
    cekMemPct: number;
    builtinMemPct: number;
    topBuiltins: ProfileFunctionBuiltin[];
}

export interface ProfileBuiltinEntry {
    /** Builtin name, or `"CEK overhead"` for the aggregate CEK machine step + startup cost */
    name: string;
    calls: number;
    cpu: number;
    mem: number;
    maxArgWords: number;
}

export interface ProfileHotLine {
    file: string;
    line: number;
    function: string;
    hits: number;
    selfCpu: number;
    selfMem: number;
    source: string;
}

export interface ProfileFunctionSize {
    name: string;
    file?: string;
    line?: number;
    bytes: number;
    pct: number;
}

export interface ProfileConstantSize {
    bytes: number;
    pct: number;
    type: string;
    preview: string;
    file?: string;
    line?: number;
    function?: string;
    binding?: string;
}

export interface ProfileSizeBreakdown {
    totalBytes: number;
    functions: ProfileFunctionSize[];
    constants: ProfileConstantSize[];
}

export type ProfileHintSeverity = "high" | "medium" | "low";

export interface ProfileHintImpact {
    cpu?: number;
    mem?: number;
    bytes?: number;
    feeLovelace?: number;
}

export interface ProfileHint {
    id: string;
    severity: ProfileHintSeverity;
    title: string;
    detail: string;
    file?: string;
    line?: number;
    function?: string;
    impact?: ProfileHintImpact;
}

export interface ProfileCoverageInput {
    name: string;
    value: unknown;
}

export interface ProfileCoverageWorst {
    cpu: number;
    mem: number;
    runIndex: number;
    seed: number;
    inputs?: ProfileCoverageInput[];
}

export interface ProfileUnhitLine {
    file: string;
    line: number;
    function: string;
    source: string;
}

export interface ProfileCoverage {
    runs: number;
    seed: number;
    passedRuns: number;
    failedRuns: number;
    maxCpu: number;
    maxMem: number;
    avgCpu: number;
    avgMem: number;
    worstRunIndex: number;
    worstSeed: number;
    worstInputs?: ProfileCoverageInput[];
    worstCpu: ProfileCoverageWorst;
    worstMem: ProfileCoverageWorst;
    hitLines: number;
    totalLines: number;
    lineCoveragePct: number;
    unhitLines: ProfileUnhitLine[];
}

export interface ProfileReport {
    title?: string;
    summary: ProfileSummary;
    hoistedSetup: ProfileHoistedSetup;
    functions: ProfileFunctionEntry[];
    builtins: ProfileBuiltinEntry[];
    hotLines: ProfileHotLine[];
    sizeBreakdown: ProfileSizeBreakdown;
    hints: ProfileHint[];
    coverage?: ProfileCoverage;
}

export interface ProfileDiffSummary {
    cpu: number;
    cpuPct: number;
    mem: number;
    memPct: number;
    feeLovelace: number;
    feePct: number;
    refScriptFeeLovelace: number;
    totalFeeLovelace: number;
    totalFeePct: number;
    scriptBytes: number;
    scriptBytesPct: number;
    cekSteps: number;
    cekStepsPct: number;
}

export interface ProfileFunctionDiff {
    name: string;
    file: string;
    line: number;
    status: "changed" | "added" | "removed";
    calls: number;
    deltaCalls: number;
    selfCpu: number;
    deltaSelfCpu: number;
    selfMem: number;
    deltaSelfMem: number;
    totalCpu: number;
    deltaTotalCpu: number;
    totalMem: number;
    deltaTotalMem: number;
    selfFeeLovelace: number;
    deltaSelfFeeLovelace: number;
}

export interface ProfileBuiltinDiff {
    name: string;
    calls: number;
    deltaCalls: number;
    cpu: number;
    deltaCpu: number;
    mem: number;
    deltaMem: number;
    maxArgWords: number;
    deltaMaxArgWords: number;
}

export interface ProfileDiff {
    summary: ProfileDiffSummary;
    hoistedSetup: {
        cpu: number;
        mem: number;
        feeLovelace: number;
    };
    functions: ProfileFunctionDiff[];
    builtins: ProfileBuiltinDiff[];
}
