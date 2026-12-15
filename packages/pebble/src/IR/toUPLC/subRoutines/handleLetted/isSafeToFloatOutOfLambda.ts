import { IRApp } from "../../../IRNodes/IRApp";
import { IRCase } from "../../../IRNodes/IRCase";
import { IRConst } from "../../../IRNodes/IRConst";
import { IRConstr } from "../../../IRNodes/IRConstr";
import { IRDelayed } from "../../../IRNodes/IRDelayed";
import { IRForced } from "../../../IRNodes/IRForced";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { IRHoisted } from "../../../IRNodes/IRHoisted";
import { IRLetted } from "../../../IRNodes/IRLetted";
import { IRNative } from "../../../IRNodes/IRNative";
import { IRNativeTag } from "../../../IRNodes/IRNative/IRNativeTag";
import { isForcedNativeTag } from "../../../IRNodes/IRNative/isForcedNative";
import { IRRecursive } from "../../../IRNodes/IRRecursive";
import { IRSelfCall } from "../../../IRNodes/IRSelfCall";
import { IRVar } from "../../../IRNodes/IRVar";
import { IRTerm } from "../../../IRTerm";

/**
 * Builtins that can NEVER fail, whatever (well-typed) arguments they get.
 * Anything not listed is treated as potentially failing (head/tail on
 * empty lists, un*Data on the wrong shape, division by zero, ...).
 */
const TOTAL_NATIVE_TAGS: ReadonlySet<number> = new Set<number>([
    IRNativeTag.addInteger,
    IRNativeTag.subtractInteger,
    IRNativeTag.multiplyInteger,
    IRNativeTag.equalsInteger,
    IRNativeTag.lessThanInteger,
    IRNativeTag.lessThanEqualInteger,
    IRNativeTag.appendByteString,
    IRNativeTag.sliceByteString,
    IRNativeTag.lengthOfByteString,
    IRNativeTag.equalsByteString,
    IRNativeTag.lessThanByteString,
    IRNativeTag.lessThanEqualsByteString,
    IRNativeTag.andByteString,
    IRNativeTag.orByteString,
    IRNativeTag.xorByteString,
    IRNativeTag.complementByteString,
    IRNativeTag.shiftByteString,
    IRNativeTag.rotateByteString,
    IRNativeTag.countSetBits,
    IRNativeTag.findFirstSetBit,
    IRNativeTag.byteStringToInteger,
    IRNativeTag.sha2_256,
    IRNativeTag.sha3_256,
    IRNativeTag.blake2b_256,
    IRNativeTag.blake2b_224,
    IRNativeTag.keccak_256,
    IRNativeTag.ripemd_160,
    IRNativeTag.appendString,
    IRNativeTag.equalsString,
    IRNativeTag.encodeUtf8,
    IRNativeTag.strictIfThenElse,
    IRNativeTag.fstPair,
    IRNativeTag.sndPair,
    IRNativeTag.mkCons,
    IRNativeTag.nullList,
    IRNativeTag.chooseUnit,
    IRNativeTag.constrData,
    IRNativeTag.mapData,
    IRNativeTag.listData,
    IRNativeTag.iData,
    IRNativeTag.bData,
    IRNativeTag.equalsData,
    IRNativeTag.serialiseData,
    IRNativeTag.mkPairData,
    IRNativeTag.mkNilData,
    IRNativeTag.mkNilPairData,
].filter( t => typeof t === "number" ));

/** Arities of non-total monomorphic builtins whose under-saturated applications are pure values */
const PARTIAL_NATIVE_ARITY: ReadonlyMap<number, number> = new Map<number, number>([
    [ IRNativeTag.consByteString, 2 ],
    [ IRNativeTag.indexByteString, 2 ],
    [ IRNativeTag.integerToByteString, 3 ],
    [ IRNativeTag.replicateByte, 2 ],
    [ IRNativeTag.divideInteger, 2 ],
    [ IRNativeTag.quotientInteger, 2 ],
    [ IRNativeTag.remainderInteger, 2 ],
    [ IRNativeTag.modInteger, 2 ],
]);

/** hash-grade work: floating one of these out of a per-element closure is a real win */
const EXPENSIVE_NATIVE_TAGS: ReadonlySet<number> = new Set<number>([
    IRNativeTag.sha2_256,
    IRNativeTag.sha3_256,
    IRNativeTag.blake2b_256,
    IRNativeTag.blake2b_224,
    IRNativeTag.keccak_256,
    IRNativeTag.ripemd_160,
    IRNativeTag.serialiseData,
].filter( t => typeof t === "number" ));

function spineHead( term: IRTerm ): { head: IRTerm, args: IRTerm[] } {
    // built with `push` + a single `reverse` rather than `unshift` per
    // argument: `unshift` moves the whole array each time, making spine
    // collection quadratic in the spine length (and spines grow with the
    // program, so this showed up as super-linear compile work).
    const args: IRTerm[] = [];
    let head: IRTerm = term;
    while( head instanceof IRApp ) {
        args.push( head.arg );
        head = head.fn;
    }
    args.reverse();
    return { head, args };
}

function unwrapValueLike( t: IRTerm ): IRTerm {
    while( t instanceof IRLetted || t instanceof IRHoisted )
        t = t instanceof IRLetted ? t.value : t.hoisted;
    return t;
}

/**
 * compile-time value of an integer expression built from constants and
 * total integer arithmetic (named consts arrive as `IRLetted( ... )` and
 * derived consts as applications, e.g. `CHUNK_SIZE = LINE_LENGTH * 8`).
 * `undefined` when the value cannot be known at compile time.
 */
function comptimeInt( term: IRTerm ): bigint | undefined {
    const t = unwrapValueLike( term );
    if( t instanceof IRConst && typeof t.value === "bigint" ) return t.value;
    if( t instanceof IRApp ) {
        const { head, args } = spineHead( t );
        const h = unwrapValueLike( head );
        if( h instanceof IRNative && args.length === 2 ) {
            const a = comptimeInt( args[0] );
            if( a === undefined ) return undefined;
            const b = comptimeInt( args[1] );
            if( b === undefined ) return undefined;
            switch( h.tag ) {
                case IRNativeTag.addInteger: return a + b;
                case IRNativeTag.subtractInteger: return a - b;
                case IRNativeTag.multiplyInteger: return a * b;
                // division on constants is comptime-computable when the
                // divisor is provably non-zero (`CHUNK_SIZE / 2` — BUG 24)
                case IRNativeTag.divideInteger: {
                    if( b === BigInt(0) ) return undefined;
                    let q = a / b; // bigint division truncates
                    if( ( a % b ) !== BigInt(0) && ( a < BigInt(0) ) !== ( b < BigInt(0) ) )
                        q -= BigInt(1); // divideInteger floors
                    return q;
                }
                case IRNativeTag.quotientInteger:
                    return b === BigInt(0) ? undefined : a / b;
                case IRNativeTag.modInteger: {
                    if( b === BigInt(0) ) return undefined;
                    const m = a % b;
                    return m !== BigInt(0) && ( a < BigInt(0) ) !== ( b < BigInt(0) ) ? m + b : m;
                }
                case IRNativeTag.remainderInteger:
                    return b === BigInt(0) ? undefined : a % b;
            }
        }
    }
    return undefined;
}

/**
 * `true` if evaluating `term` can NEVER fail (it may still cost budget).
 *
 * Used to decide whether a letted binding may be FLOATED OUT of a lambda /
 * loop body: evaluating it eagerly (possibly more often than the closure
 * would have, e.g. zero times) must not introduce a crash that the lazy
 * placement would have avoided.
 *
 * KNOWN OVER-APPROXIMATION (higher-order redexes): the walk pushes a
 * redex's body and args separately without substituting, so an argument
 * that is itself a closure is treated as an unapplied "never runs" value.
 * A loop is a fixpoint `(λrecBody. … recBody …) loopBodyFunc`, so a loop
 * CALL is reported total even when its body can fail. Do NOT rely on this
 * predicate to prove a loop call's totality (that mistake let dead-code
 * elimination delete a whole ownership-check loop — masterpiece BUG 26,
 * fixed at the source in `expressify`'s bare-loop lowering instead).
 * Tightening it here is unsafe for PERFORMANCE: `const`s whose value is a
 * recursive helper call would stop floating out of closures and be
 * re-evaluated per call — the BUG 16 / BUG 24 compute-once regressions.
 */
export function isSafeToEagerlyEvaluate( term: IRTerm, maxSteps: number = Infinity ): boolean {
    const emptyEnv: ReadonlyMap<symbol, IRTerm> = new Map();
    const stack: Array<{ term: IRTerm; env: ReadonlyMap<symbol, IRTerm>; depth: number }> = [
        { term, env: emptyEnv, depth: 0 }
    ];
    let steps = 0;
    while( stack.length > 0 )
    {
        if( ++steps > maxSteps ) return false;
        const frame = stack.pop()!;
        const { env, depth } = frame;
        let t = unwrapValueLike( frame.term );

        if(
            t instanceof IRConst
            || t instanceof IRVar
            || t instanceof IRSelfCall
            // unapplied values: never evaluated here
            || t instanceof IRFunc
            || t instanceof IRDelayed
            || t instanceof IRRecursive
            || t instanceof IRNative // a builtin VALUE (not applied)
        ) continue;

        if( t instanceof IRForced ) {
            const inner = unwrapValueLike( t.forced );
            // pre-forced builtin value convention
            if( inner instanceof IRNative && isForcedNativeTag( inner.tag ) ) continue;
            if( inner instanceof IRDelayed ) { stack.push({ term: inner.delayed, env, depth }); continue; }
            return false; // forcing anything else: unknown
        }

        if( t instanceof IRConstr ) {
            for( const c of t.children() ) stack.push({ term: c, env, depth });
            continue;
        }

        if( t instanceof IRCase ) {
            // Multi-let `case (constr 0 f0..fk) [\p0..pk -> body]`: propagate param bindings
            if(
                t.constrTerm instanceof IRConstr
                && Number( t.constrTerm.index ) === 0
                && t.continuations.length === 1
                && t.continuations[0] instanceof IRFunc
                && depth < 16
            ) {
                const fn = t.continuations[0];
                const fields = t.constrTerm.fields;
                for( const f of fields ) stack.push({ term: f, env, depth });
                const nextEnv = new Map( env );
                const n = Math.min( fn.params.length, fields.length );
                for( let i = 0; i < n; i++ ) nextEnv.set( fn.params[i], fields[i] );
                if( fields.length >= fn.params.length ) {
                    stack.push({ term: fn.body, env: nextEnv, depth: depth + 1 });
                }
                continue;
            }
            // branch selection is unknown -> require everything safe.
            // Note: the selected `IRCase` continuation is APPLIED to the constructor's
            // fields, so an `IRFunc` continuation's body actually EXECUTES (unlike an
            // unapplied lambda value skipped above). Unwrap one `IRFunc` layer per branch
            // (matching `containsExpensiveWork`) so failing `match` arms with >= 1 field
            // are never misclassified as total / safe to float out of closures or branches!
            if( t.continuations.length === 0 ) return false;
            stack.push({ term: t.constrTerm, env, depth });
            for( const branch of t.continuations ) {
                const b = unwrapValueLike( branch );
                if( b instanceof IRFunc ) {
                    let branchEnv = env;
                    if( env.size > 0 ) {
                        const copied = new Map( env );
                        for( const p of b.params ) copied.delete( p );
                        branchEnv = copied;
                    }
                    stack.push({ term: b.body, env: branchEnv, depth });
                } else {
                    stack.push({ term: b, env, depth });
                }
            }
            continue;
        }

        if( t instanceof IRApp ) {
            const { head, args } = spineHead( t );
            // Resolve chained variable heads bound by enclosing beta-redexes
            // (e.g. higher-order factory params like `roundFn` -> `k1Round` or bound partial builtins).
            let h = unwrapValueLike( head );
            const allArgs = args.slice();
            let hops = 0;
            while( h instanceof IRVar && env.has( h.name ) && hops < 8 ) {
                hops++;
                const resolved = unwrapValueLike( env.get( h.name )! );
                if( resolved instanceof IRApp ) {
                    const sub = spineHead( resolved );
                    allArgs.unshift( ...sub.args );
                    h = unwrapValueLike( sub.head );
                } else {
                    h = resolved;
                }
            }
            const hInner = h instanceof IRForced ? unwrapValueLike( h.forced ) : h;
            if( hInner instanceof IRNative ) {
                if( hInner.tag < 0 ) return false; // custom natives may hide partial builtins
                if( !TOTAL_NATIVE_TAGS.has( hInner.tag ) ) {
                    if(
                        ( hInner.tag === IRNativeTag.divideInteger
                        || hInner.tag === IRNativeTag.quotientInteger
                        || hInner.tag === IRNativeTag.modInteger
                        || hInner.tag === IRNativeTag.remainderInteger
                        )
                        && allArgs.length === 2
                    ) {
                        const d = comptimeInt( allArgs[1] );
                        if( d !== undefined && d !== BigInt(0) ) {
                            stack.push({ term: allArgs[0], env, depth });
                            continue;
                        }
                        return false;
                    }
                    if( hInner.tag === IRNativeTag.replicateByte && allArgs.length === 2 ) {
                        const n = comptimeInt( allArgs[0] );
                        const w = n === undefined ? undefined : comptimeInt( allArgs[1] );
                        if(
                            n !== undefined && n >= BigInt(0) && n <= BigInt(8192)
                            && w !== undefined && w >= BigInt(0) && w <= BigInt(255)
                        ) continue; // args are consts + total arithmetic by construction
                    }
                    // An under-saturated application of any builtin only constructs
                    // a partial-application value; the builtin itself does not run yet.
                    const partialArity = PARTIAL_NATIVE_ARITY.get( hInner.tag );
                    if( typeof partialArity === "number" && allArgs.length < partialArity ) {
                        for( const a of allArgs ) stack.push({ term: a, env, depth });
                        continue;
                    }
                    return false;
                }
                for( const a of allArgs ) stack.push({ term: a, env, depth });
                continue;
            }
            if( hInner instanceof IRFunc ) {
                for( const a of allArgs ) stack.push({ term: a, env, depth });
                if( allArgs.length < hInner.params.length ) {
                    // Under-saturated function call: closure value only, body does not run.
                    continue;
                }
                if( depth >= 16 ) return false;
                let curFn: IRFunc = hInner;
                let consumed = 0;
                const nextEnv = new Map( env );
                while( true ) {
                    for( let i = 0; i < curFn.params.length; i++ ) {
                        nextEnv.set( curFn.params[i], allArgs[ consumed + i ] );
                    }
                    consumed += curFn.params.length;
                    if( consumed === allArgs.length ) {
                        stack.push({ term: curFn.body, env: nextEnv, depth: depth + 1 });
                        break;
                    }
                    const nextBody = unwrapValueLike( curFn.body );
                    if( nextBody instanceof IRFunc ) {
                        if( allArgs.length - consumed < nextBody.params.length ) {
                            break;
                        }
                        curFn = nextBody;
                    } else {
                        // Conservative: extra args applied to non-literal function body
                        stack.push({ term: curFn.body, env: nextEnv, depth: depth + 1 });
                        break;
                    }
                }
                continue;
            }
            if( hInner instanceof IRRecursive ) {
                // beta redex: the body runs with the given args
                stack.push({ term: hInner.body, env, depth: depth + 1 });
                for( const a of allArgs ) stack.push({ term: a, env, depth });
                continue;
            }
            return false; // unknown function (variable-headed application etc.)
        }

        // IRError and anything unrecognized
        return false;
    }
    return true;
}

/**
 * what runs when `head` is applied to `nArgs` arguments: the body of the function it is, if the
 * arguments are all there (with fewer the result is a function still, and nothing ran), or
 * `head` itself when it is not a function written out here
 */
function ranByApplying( head: IRTerm, nArgs: number ): IRTerm | undefined {
    let h = unwrapValueLike( head );
    while( true )
    {
        // a recursive function is the function it holds, which can call itself
        while( h instanceof IRRecursive ) h = unwrapValueLike( h.body );
        if( !( h instanceof IRFunc ) ) return h;
        if( nArgs < h.params.length ) return undefined;
        nArgs -= h.params.length;
        h = unwrapValueLike( h.body );
        // (the arguments left over are for what the body gives back)
        if( nArgs === 0 ) return h;
    }
}

/**
 * `true` if EVALUATING `term` does hash-grade work — the only case where floating a binding
 * out of a closure is worth perturbing placement for, and where a closed value is better
 * bound in each branch that reads it than once above them all.
 *
 * Evaluating, not holding: a function does nothing where it is built, however much it does
 * when called, and neither does a delayed term until it is forced. So the body of a function
 * counts only where the function is applied (to all its parameters), and a delayed term only
 * where it is forced. (This used to look for a hash anywhere in the term: every FUNCTION that
 * hashes passed for expensive work, and — being closed — was bound again in each branch of
 * each `case` it was called from, a copy of its body per branch.)
 */
export function containsExpensiveWork( term: IRTerm ): boolean {
    const stack: IRTerm[] = [ term ];
    while( stack.length > 0 )
    {
        const t = unwrapValueLike( stack.pop()! );

        // (a hash that is not applied does no work either, but whoever it is given to
        // is going to apply it)
        if( t instanceof IRNative ) {
            if( EXPENSIVE_NATIVE_TAGS.has( t.tag ) ) return true;
            continue;
        }

        // built here, not run here
        if(
            t instanceof IRFunc
            || t instanceof IRRecursive
            || t instanceof IRDelayed
        ) continue;

        if( t instanceof IRApp ) {
            const { head, args } = spineHead( t );
            const ran = ranByApplying( head, args.length );
            if( ran !== undefined ) stack.push( ran );
            stack.push( ...args );
            continue;
        }

        if( t instanceof IRForced ) {
            const forced = unwrapValueLike( t.forced );
            stack.push( forced instanceof IRDelayed ? forced.delayed : forced );
            continue;
        }

        if( t instanceof IRCase ) {
            stack.push( t.constrTerm );
            // the branch taken is applied to the fields of what the `case` is on
            for( const branch of t.continuations ) {
                const b = unwrapValueLike( branch );
                stack.push( b instanceof IRFunc ? b.body : b );
            }
            continue;
        }

        if( typeof (t as any).children === "function" ) stack.push( ...(t as any).children() );
    }
    return false;
}
