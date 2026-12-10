/**
 * Mainnet Cardano (Conway / Plutus V3) execution budget limits and fee parameters.
 */

export const MAINNET_TX_MAX_CPU = 10_000_000_000;
export const MAINNET_TX_MAX_MEM = 16_500_000;
export const MAINNET_TX_MAX_SCRIPT_BYTES = 16_384;

/** Mainnet Plutus execution unit prices (lovelace per unit). */
export const MAINNET_PRICE_MEM = 0.0577;
export const MAINNET_PRICE_CPU = 0.0000721;

/** Conway tiered reference-script fee parameters (15 lovelace/B base, 25,600B tiers, 1.2x growth). */
export const MAINNET_REF_SCRIPT_BASE_PRICE = BigInt( 15 );
export const MAINNET_REF_SCRIPT_TIER_BYTES = BigInt( 25_600 );

export function executionFeeExact( cpu: number, mem: number ): number
{
    return MAINNET_PRICE_MEM * mem + MAINNET_PRICE_CPU * cpu;
}

export function executionFeeLovelace( cpu: number, mem: number ): number
{
    return Math.ceil( executionFeeExact( cpu, mem ) );
}

/**
 * Conway tiered reference-script minimum fee in lovelace.
 * Splits total bytes into 25,600-byte tiers, multiplying price by 6/5 per tier,
 * kept as an exact rational and floored once at the end (matching cardano-ledger-conway).
 */
export function refScriptFeeLovelace( scriptBytes: number ): number
{
    if( scriptBytes <= 0 ) return 0;
    let left = BigInt( Math.floor( scriptBytes ) );
    let num = MAINNET_REF_SCRIPT_BASE_PRICE;
    let den = BigInt( 1 );
    let accNum = BigInt( 0 );
    let accDen = BigInt( 1 );
    const tier = MAINNET_REF_SCRIPT_TIER_BYTES;
    const six = BigInt( 6 );
    const five = BigInt( 5 );

    while( left > BigInt( 0 ) )
    {
        const chunk = left > tier ? tier : left;
        accNum = accNum * den + chunk * num * accDen;
        accDen = accDen * den;
        left -= chunk;
        num *= six;
        den *= five;
    }

    return Number( accNum / accDen );
}

export function fitsTxLimits( cpu: number, mem: number, scriptBytes: number ): boolean
{
    return (
        cpu <= MAINNET_TX_MAX_CPU &&
        mem <= MAINNET_TX_MAX_MEM &&
        scriptBytes <= MAINNET_TX_MAX_SCRIPT_BYTES
    );
}

export function round1( n: number ): number
{
    return Math.round( n * 10 ) / 10;
}

export function round2( n: number ): number
{
    return Math.round( n * 100 ) / 100;
}

export function pctOf( part: number, total: number ): number
{
    if( total <= 0 ) return 0;
    return round2( ( part / total ) * 100 );
}

export function deltaPct( delta: number, baseline: number ): number
{
    if( baseline === 0 ) return delta === 0 ? 0 : 100;
    return round2( ( delta / baseline ) * 100 );
}
