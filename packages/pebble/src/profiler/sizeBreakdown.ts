import {
    Application,
    Case,
    ConstTyTag,
    Constr,
    Delay,
    Lambda,
    UPLCConst,
    UPLCEncoder,
    UPLCTerm,
    UPLCTermObj,
    constTypeToStirng,
} from "@harmoniclabs/uplc";
import { ProgramIndex } from "@harmoniclabs/plutus-machine";
import { toHex } from "@harmoniclabs/uint8array-utils";
import { Data, dataToCbor } from "@harmoniclabs/plutus-data";
import type { DebugFunction } from "../compiler/debug/DebugInfo";
import type { DebugTable } from "../compiler/debug/buildDebugTable";
import { positionOf } from "../debugger/report";
import { pctOf, round1 } from "./economics";
import type { ProfileConstantSize, ProfileFunctionSize, ProfileSizeBreakdown } from "./types";

const TERM_DELAY = 1;
const TERM_LAMBDA = 2;
const TERM_APPLICATION = 3;

export interface MeasuredTermBits {
    totalBits: number;
    subtreeBits: Uint32Array;
    ownBits: Uint32Array;
}

/**
 * Single-pass flat encoder subclass that records exact bit lengths of every term
 * in pre-order (matching `indexProgram`).
 */
class MeasuringUPLCEncoder extends UPLCEncoder
{
    bits: number = 0;
    pos: number = 0;
    readonly subtreeBits: Uint32Array;

    constructor( termCount: number )
    {
        super();
        this.subtreeBits = new Uint32Array( termCount );
    }

    override pushBit( bit: 0 | 1 ): void
    {
        this.bits += 1;
        super.pushBit( bit );
    }

    override pushByte( byte: number ): void
    {
        this.bits += 8;
        super.pushByte( byte );
    }

    override pushBytes( bytes: Uint8Array ): void
    {
        this.bits += bytes.length * 8;
        super.pushBytes( bytes );
    }

    override encodeTerm( term: UPLCTermObj ): void
    {
        const id = this.pos++;
        const start = this.bits;
        super.encodeTerm( term );
        if( id < this.subtreeBits.length )
        {
            this.subtreeBits[id] = this.bits - start;
        }
    }
}

export function measureTermBits( program: UPLCTerm, index: ProgramIndex ): MeasuredTermBits
{
    const n = index.terms.length;
    const enc = new MeasuringUPLCEncoder( n );
    // 3-byte version header mirrors UPLCProgram flat alignment before body
    enc.pushByte( 1 );
    enc.pushByte( 1 );
    enc.pushByte( 0 );
    enc.encodeTerm( program );
    enc.pad();

    const subtreeBits = enc.subtreeBits;
    const childSum = new Uint32Array( n );
    for( let i = 1; i < n; i++ )
    {
        const p = index.parents[i];
        if( p >= 0 ) childSum[p] += subtreeBits[i];
    }
    const ownBits = new Uint32Array( n );
    for( let i = 0; i < n; i++ )
    {
        const s = subtreeBits[i];
        const c = childSum[i];
        ownBits[i] = s >= c ? s - c : 0;
    }

    return { totalBits: enc.bits, subtreeBits, ownBits };
}

export interface HoistedBindingMeta {
    readonly index: number;
    readonly valTermId: number;
    readonly lamTermId: number;
    readonly name: string;
    readonly file?: string;
    readonly line?: number;
    readonly flatBytes: number;
}

export interface HoistedSpineInfo {
    readonly bindings: readonly HoistedBindingMeta[];
    readonly hoistedRootAt: Int32Array;
}

/**
 * Identifies top-level hoisted bindings in `program` across both:
 * - `App(Lam(x, body), val)`
 * - `Case(Constr(0, vals), [Lam... body])` (packed independent applications)
 * - V3 marker `Case(Constr(0, []), [inner, _])`
 * Walks through outer entry lambdas/delays before the first `fnAt` so both
 * `delayHoists: false` and `delayHoists: true` are handled cleanly.
 */
export function extractHoistedSpine(
    program: UPLCTerm,
    index: ProgramIndex,
    table: DebugTable,
    measured: MeasuredTermBits,
    root?: string
): HoistedSpineInfo
{
    const n = index.terms.length;
    const hoistedRootAt = new Int32Array( n ).fill( -1 );
    const bindings: HoistedBindingMeta[] = [];

    const addBinding = ( lamTerm: UPLCTerm | undefined, valTerm: UPLCTerm ): void => {
        const valId = index.indexOf( valTerm );
        if( valId === undefined || hoistedRootAt[valId] >= 0 ) return;
        const lamId = lamTerm !== undefined ? ( index.indexOf( lamTerm ) ?? -1 ) : -1;
        const idx = bindings.length;
        hoistedRootAt[valId] = idx;

        const name = inferHoistedName( valId, lamId, index, table, idx );
        const range = firstRangeInSubtree( valId, index, table );
        const pos = range !== undefined ? positionOf( range, root ) : undefined;
        bindings.push({
            index: idx,
            valTermId: valId,
            lamTermId: lamId,
            name,
            ...( pos !== undefined ? { file: pos.file, line: pos.line } : {} ),
            flatBytes: round1( measured.subtreeBits[valId] / 8 ),
        });
    };

    let cur: UPLCTerm | undefined = program;
    const visited = new Set<UPLCTerm>();
    while( cur !== undefined && !visited.has( cur ) )
    {
        visited.add( cur );
        const curId = index.indexOf( cur );
        if( curId !== undefined && table.fnAt[curId] !== undefined ) break;

        // V3 marker: Case(Constr(0, []), [inner, 42])
        if(
            cur instanceof Case &&
            cur.constrTerm instanceof Constr &&
            cur.constrTerm.index === BigInt( 0 ) &&
            cur.constrTerm.terms.length === 0 &&
            cur.continuations.length >= 1
        )
        {
            cur = cur.continuations[0];
            continue;
        }

        // Single hoisted let-redex: App(Lam(body), val)
        if( cur instanceof Application && cur.func instanceof Lambda )
        {
            addBinding( cur.func, cur.arg );
            cur = cur.func.body;
            continue;
        }

        // Packed independent hoisted bindings: Case(Constr(0, vals), [Lam(x0, Lam(x1, ... body))])
        if(
            cur instanceof Case &&
            cur.constrTerm instanceof Constr &&
            cur.constrTerm.index === BigInt( 0 ) &&
            cur.constrTerm.terms.length > 0 &&
            cur.continuations.length === 1
        )
        {
            const vals = cur.constrTerm.terms;
            const lams: ( Lambda | undefined )[] = [];
            let inner: UPLCTerm = cur.continuations[0];
            for( let k = 0; k < vals.length; k++ )
            {
                if( inner instanceof Lambda )
                {
                    lams.push( inner );
                    inner = inner.body;
                }
                else
                {
                    lams.push( undefined );
                }
            }
            for( let k = 0; k < vals.length; k++ ) addBinding( lams[k], vals[k] );
            cur = inner;
            continue;
        }

        // With `delayHoists: true`, hoisted/letted bindings can sit right inside
        // the outermost parameter lambdas / delay before the entry `fnAt` term.
        if( cur instanceof Lambda )
        {
            cur = cur.body;
            continue;
        }
        if( cur instanceof Delay )
        {
            cur = cur.delayedTerm;
            continue;
        }

        break;
    }

    return { bindings, hoistedRootAt };
}

function inferHoistedName(
    valId: number,
    lamId: number,
    index: ProgramIndex,
    table: DebugTable,
    ordinal: number
): string
{
    if( lamId >= 0 )
    {
        const binds = table.bindsAt[lamId];
        if( binds !== undefined && binds.length > 0 ) return binds[0].v.name;
    }
    const vals = table.valueAt[valId];
    if( vals !== undefined && vals.length > 0 ) return vals[0].v.name;

    // Hoisted user function: check leading Lambdas/Delay for `fnAt`
    let probe: UPLCTerm | undefined = index.terms[valId];
    for( let depth = 0; depth < 16 && probe !== undefined; depth++ )
    {
        const pid = index.indexOf( probe );
        if( pid !== undefined && table.fnAt[pid] !== undefined )
        {
            return `fn ${table.fnAt[pid]!.name}`;
        }
        if( probe instanceof Lambda ) probe = probe.body;
        else if( probe instanceof Delay ) probe = probe.delayedTerm;
        else break;
    }

    if( lamId >= 0 )
    {
        const raw = table.lambdaNameAt[lamId];
        if( raw !== undefined && raw.length > 0 ) return cleanSymbolName( raw );
    }

    const term = index.terms[valId];
    if( term instanceof UPLCConst )
    {
        return `const ${describeConstType( term )}(${previewConst( term, 16 )})`;
    }
    return `hoisted#${ordinal}`;
}

function cleanSymbolName( raw: string ): string
{
    // Strip trailing internal hashes/counters where safe, keep readable identifier
    const trimmed = raw.trim();
    if( trimmed.length <= 40 ) return trimmed;
    return trimmed.slice( 0, 37 ) + "...";
}

function firstRangeInSubtree( rootId: number, index: ProgramIndex, table: DebugTable )
{
    if( table.rangeAt[rootId] !== undefined ) return table.rangeAt[rootId];
    // Pre-order scan bounded to subtree of `rootId`
    const n = index.terms.length;
    for( let i = rootId + 1; i < n; i++ )
    {
        if( !isDescendantOf( i, rootId, index.parents ) ) break;
        if( table.rangeAt[i] !== undefined ) return table.rangeAt[i];
    }
    return undefined;
}

function isDescendantOf( id: number, ancestor: number, parents: Int32Array ): boolean
{
    let cur = parents[id];
    while( cur >= 0 )
    {
        if( cur === ancestor ) return true;
        if( cur < ancestor ) return false;
        cur = parents[cur];
    }
    return false;
}

export interface SizeBreakdownOptions {
    root?: string;
    /** Minimum flat bytes for a constant literal to be listed (default 16) */
    minConstantBytes?: number;
    /** Maximum constants listed (default 20) */
    maxConstants?: number;
}

/**
 * Computes flat-byte size contribution per top-level function (and contract method region)
 * plus large constant literals.
 */
export function buildSizeBreakdown(
    program: UPLCTerm,
    bytes: Uint8Array,
    index: ProgramIndex,
    table: DebugTable,
    measured: MeasuredTermBits,
    spine: HoistedSpineInfo,
    opts: SizeBreakdownOptions = {}
): ProfileSizeBreakdown
{
    const totalBytes = bytes.length;
    const n = index.terms.length;
    const minConstBytes = opts.minConstantBytes ?? 16;
    const maxConstants = opts.maxConstants ?? 20;

    // Map each term -> owning top-level function key (or "<runtime/hoisted>")
    const fnOwnerId = new Int32Array( n ).fill( -1 );
    const ownerMeta: { key: string; name: string; file?: string; line?: number }[] = [];
    const ownerKeyToId = new Map<string, number>();

    const getOwnerId = ( name: string, file?: string, line?: number ): number => {
        const key = `${name}\0${file ?? ""}\0${line ?? 0}`;
        let id = ownerKeyToId.get( key );
        if( id === undefined )
        {
            id = ownerMeta.length;
            ownerKeyToId.set( key, id );
            ownerMeta.push({ key, name, file, line });
        }
        return id;
    };

    const topFunctionOf = ( fn: DebugFunction ): DebugFunction => {
        let cur = fn;
        while( cur.parent !== undefined ) cur = cur.parent;
        return cur;
    };

    const ownerForFn = ( fn: DebugFunction ): number => {
        const top = topFunctionOf( fn );
        const pos = positionOf( top.range, opts.root );
        return getOwnerId( top.name, pos.file, pos.line );
    };

    // Pass 1: seed ownership from `fnAt` (propagating up immediate parameter lambdas/delays)
    for( let i = 0; i < n; i++ )
    {
        const fn = table.fnAt[i];
        if( fn === undefined ) continue;
        const oid = ownerForFn( fn );
        fnOwnerId[i] = oid;
        // Parameter lambdas wrapping a function body belong to that function
        let p = index.parents[i];
        while( p >= 0 && fnOwnerId[p] < 0 )
        {
            const pt = index.terms[p];
            if( pt.tag === TERM_LAMBDA || pt.tag === TERM_DELAY )
            {
                // Stop if this lambda is actually a top-level hoisted let-binder (`App(Lam, val)`)
                const gp = index.parents[p];
                if( gp >= 0 && index.terms[gp].tag === TERM_APPLICATION )
                {
                    const app = index.terms[gp] as Application;
                    if( app.func === pt ) break;
                }
                fnOwnerId[p] = oid;
                p = index.parents[p];
            }
            else break;
        }
    }

    // Pass 2: propagate top-down from parents, falling back to `stmtAt[i]?.fn`
    const runtimeId = getOwnerId( "<runtime/hoisted>" );
    for( let i = 0; i < n; i++ )
    {
        if( fnOwnerId[i] >= 0 ) continue;
        const p = index.parents[i];
        if( p >= 0 && fnOwnerId[p] >= 0 )
        {
            fnOwnerId[i] = fnOwnerId[p];
            continue;
        }
        const stmt = table.stmtAt[i];
        if( stmt !== undefined )
        {
            fnOwnerId[i] = ownerForFn( stmt.fn );
            continue;
        }
        fnOwnerId[i] = runtimeId;
    }

    // Accumulate exact own bits per owner bucket
    const ownerBits = new Float64Array( ownerMeta.length );
    for( let i = 0; i < n; i++ )
    {
        ownerBits[ fnOwnerId[i] ] += measured.ownBits[i];
    }
    // Header (24 bits) + final padding bits go to `<runtime/hoisted>`
    let accountedBits = 0;
    for( let i = 0; i < ownerBits.length; i++ ) accountedBits += ownerBits[i];
    const extraBits = Math.max( 0, totalBytes * 8 - accountedBits );
    ownerBits[runtimeId] += extraBits;

    const functions: ProfileFunctionSize[] = [];
    for( let i = 0; i < ownerMeta.length; i++ )
    {
        const b = round1( ownerBits[i] / 8 );
        if( b <= 0 ) continue;
        const m = ownerMeta[i];
        functions.push({
            name: m.name,
            ...( m.file !== undefined ? { file: m.file, line: m.line } : {} ),
            bytes: b,
            pct: pctOf( b, totalBytes ),
        });
    }
    functions.sort( ( a, b ) => b.bytes - a.bytes || a.name.localeCompare( b.name ) );

    // Map hoisted value roots -> binding name for constant attribution
    const hoistedNameByTerm = new Map<number, string>();
    for( const b of spine.bindings ) hoistedNameByTerm.set( b.valTermId, b.name );

    // Scan large constant literals
    const constants: ProfileConstantSize[] = [];
    for( let i = 0; i < n; i++ )
    {
        const term = index.terms[i];
        if( !( term instanceof UPLCConst ) ) continue;
        const cBytes = round1( measured.subtreeBits[i] / 8 );
        if( cBytes < minConstBytes ) continue;

        const range = table.rangeAt[i];
        const pos = range !== undefined ? positionOf( range, opts.root ) : undefined;
        const owner = ownerMeta[ fnOwnerId[i] ];
        const binding = hoistedNameByTerm.get( i ) ?? table.valueAt[i]?.[0]?.v.name;

        constants.push({
            bytes: cBytes,
            pct: pctOf( cBytes, totalBytes ),
            type: describeConstType( term ),
            preview: previewConst( term, 24 ),
            ...( pos !== undefined ? { file: pos.file, line: pos.line } : {} ),
            ...( owner !== undefined && owner.name !== "<runtime/hoisted>" ? { function: owner.name } : {} ),
            ...( binding !== undefined ? { binding } : {} ),
        });
    }
    constants.sort( ( a, b ) => b.bytes - a.bytes );
    if( constants.length > maxConstants ) constants.length = maxConstants;

    return {
        totalBytes,
        functions,
        constants,
    };
}

function describeConstType( c: UPLCConst ): string
{
    const tag = c.type[0];
    switch( tag )
    {
        case ConstTyTag.byteStr: return "bytes";
        case ConstTyTag.int: return "int";
        case ConstTyTag.str: return "string";
        case ConstTyTag.data: return "data";
        case ConstTyTag.bool: return "bool";
        case ConstTyTag.unit: return "unit";
        case ConstTyTag.list: return "list";
        case ConstTyTag.pair: return "pair";
        default:
            try { return constTypeToStirng( c.type ); }
            catch { return "const"; }
    }
}

function previewConst( c: UPLCConst, maxBytes: number ): string
{
    const v: any = c.value;
    if( v instanceof Uint8Array )
    {
        const hex = toHex( v.length <= maxBytes ? v : v.subarray( 0, maxBytes ) );
        return v.length <= maxBytes ? `#${hex} (${v.length}B)` : `#${hex}... (${v.length}B)`;
    }
    if( typeof v === "bigint" || typeof v === "number" )
    {
        const s = v.toString();
        return s.length <= 32 ? s : s.slice( 0, 29 ) + "...";
    }
    if( typeof v === "string" )
    {
        const clipped = v.length <= 32 ? v : v.slice( 0, 29 ) + "...";
        return JSON.stringify( clipped );
    }
    if( typeof v === "boolean" ) return String( v );
    if( v === undefined ) return "()";
    if( Array.isArray( v ) ) return `[${v.length} items]`;
    try {
        const cbor = dataToCbor( v as Data );
        const hex = toHex( cbor.length <= maxBytes ? cbor : cbor.subarray( 0, maxBytes ) );
        return `data(#${hex}${cbor.length > maxBytes ? "..." : ""}, ${cbor.length}B)`;
    } catch {
        return describeConstType( c );
    }
}
