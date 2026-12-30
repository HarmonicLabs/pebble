import { IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConst } from "../../IRNodes/IRConst";
import { IRConstr } from "../../IRNodes/IRConstr";
import { IRForced } from "../../IRNodes/IRForced";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRHoisted } from "../../IRNodes/IRHoisted";
import { IRLetted } from "../../IRNodes/IRLetted";
import { IRNative } from "../../IRNodes/IRNative";
import { IRNativeTag } from "../../IRNodes/IRNative/IRNativeTag";
import { IRVar } from "../../IRNodes/IRVar";
import { IRTerm } from "../../IRTerm";
import { _modifyChildFromTo } from "../_internal/_modifyChildFromTo";
import { iterTree } from "../_internal/iterTree";
import { irMeta } from "../../sourceMap/irRanges";
import type { IRTracePoint } from "../../IRNodes/BaseIRMetadata";

/**
 * Eta-reduce single-parameter lambdas into (partial) applications:
 *
 * 1. `\x -> f x`            ⟶ `f`                    (x not free in `f`)
 * 2. `\x -> op x captured`  ⟶ `op captured`          (op COMMUTATIVE)
 *
 * so a predicate closure like
 *
 * ```pebble
 * const isGreenEpoch = (e: int) => e == effectiveCurrEpoch;
 * ```
 *
 * compiles to the partial builtin application
 * `equalsInteger effectiveCurrEpoch` instead of allocating a closure per
 * evaluation — smaller, cheaper, and one less capture for the letted
 * machinery to place.
 *
 * SAFETY: the reduced form evaluates `f` / `captured` where the lambda was
 * BUILT instead of on every call, so both are restricted to terms whose
 * eager evaluation is free of effects and cheap:
 * - a variable, a constant, a hoisted value;
 * - an UNDER-saturated application of a whitelisted pure builtin (or a
 *   let-bound variable statically known to be an under-saturated pure builtin)
 *   to such values (a partial application is a value — nothing runs).
 */
export function etaReduceLambdasAndReturnRoot( term: IRTerm ): IRTerm
{
    let changed = true;
    while( changed )
    {
        changed = false;
        const knownArities = collectKnownPureArities( term );
        iterTree( term, ( node ) => {
            // -1. Case-of-case commuting eta-reduction:
            //     `case scrut of [ \p0 ... pk -> case (f p0 ... pk) of [ conts... ] ]`
            //     ⟶ `case (case scrut of [ f ]) of [ conts... ]`
            //     when `p0 ... pk` do not occur free in `f` or `conts` and `f` is eager-safe.
            //     Eliminates intermediate tuple/struct destructuring lambdas in pipelines!
            if(
                node instanceof IRCase
                && node.continuations.length === 1
                && node.continuations[0] instanceof IRFunc
                && !( irMeta( node ).tracePoints?.length )
            ) {
                const outerLam = node.continuations[0];
                const params: symbol[] = [];
                let inner: IRTerm = outerLam;
                let traced = false;
                while( inner instanceof IRFunc && inner.params.length > 0 )
                {
                    if( irMeta( inner ).tracePoints?.length ) { traced = true; break; }
                    params.push( ...inner.params );
                    inner = inner.body;
                }
                if(
                    !traced
                    && params.length > 0
                    && inner instanceof IRCase
                    && !( irMeta( inner ).tracePoints?.length )
                    && inner.constrTerm instanceof IRApp
                ) {
                    // Match `(((f p0) p1) ... pk-1)`
                    let cur: IRTerm = inner.constrTerm;
                    let matched = true;
                    for( let i = params.length - 1; i >= 0; i-- )
                    {
                        if(
                            !( cur instanceof IRApp )
                            || irMeta( cur ).tracePoints?.length
                            || !( cur.arg instanceof IRVar )
                            || cur.arg.name !== params[i]
                            || irMeta( cur.arg ).tracePoints?.length
                        ) {
                            matched = false;
                            break;
                        }
                        cur = cur.fn;
                    }
                    if(
                        matched
                        && isEagerSafeValue( cur, knownArities )
                        && !params.some( p => referencesVar( cur, p ) )
                        && !Array.from( inner.continuations ).some( c => params.some( p => referencesVar( c, p ) ) )
                    ) {
                        const newInnerCase = new IRCase( node.constrTerm, [ cur ] );
                        const newOuterCase = new IRCase( newInnerCase, Array.from( inner.continuations ) );
                        if( node.parent ) _modifyChildFromTo( node.parent, node, newOuterCase );
                        else term = newOuterCase;
                        changed = true;
                        return true;
                    }
                }
            }

            if( !( node instanceof IRFunc ) || node.params.length === 0 ) return undefined;
            if( node.parent === undefined ) return undefined; // keep the root shape
            const lastIdx = node.params.length - 1;
            const param = node.params[ lastIdx ];
            const body = node.body;

            // 0. `\p0 ... pk -> case (constr 0 [p0, ..., pk]) [fn]` ⟶ `fn`
            //    (handles both multi-param `IRFunc` and curried `IRFunc` chains).
            //    Eliminates wrapper lambdas around pair/tuple/multi-arg case forwarding.
            {
                const curriedParams: symbol[] = [ ...node.params ];
                let innerBody: IRTerm = body;
                let anyTracedLam = Boolean( irMeta( node ).tracePoints?.length );
                while( innerBody instanceof IRFunc && innerBody.params.length > 0 && !anyTracedLam )
                {
                    if( irMeta( innerBody ).tracePoints?.length ) { anyTracedLam = true; break; }
                    curriedParams.push( ...innerBody.params );
                    innerBody = innerBody.body;
                }
                if(
                    !anyTracedLam
                    && innerBody instanceof IRCase
                    && innerBody.continuations.length === 1
                    && innerBody.constrTerm instanceof IRConstr
                    && Number( innerBody.constrTerm.index ) === 0
                    && innerBody.constrTerm.fields.length === curriedParams.length
                    && !( irMeta( innerBody ).tracePoints?.length )
                    && !( irMeta( innerBody.constrTerm ).tracePoints?.length )
                ) {
                    const fields = innerBody.constrTerm.fields;
                    let allMatch = true;
                    for( let i = 0; i < curriedParams.length; i++ )
                    {
                        const f = fields[i];
                        if( !( f instanceof IRVar ) || f.name !== curriedParams[i] || irMeta( f ).tracePoints?.length )
                        {
                            allMatch = false;
                            break;
                        }
                    }
                    const targetFn = innerBody.continuations[0];
                    if(
                        allMatch
                        && ( targetFn instanceof IRFunc || isEagerSafeValue( targetFn, knownArities ) )
                        && !curriedParams.some( p => referencesVar( targetFn, p ) )
                    ) {
                        _modifyChildFromTo( node.parent, node, targetFn );
                        changed = true;
                        return true;
                    }
                }
            }

            if( !( body instanceof IRApp ) ) return undefined;

            // 1. `\... x -> f x` ⟶ `\... -> f` (or `f` if single param), when `x` not free in `f`
            //    and `f` is an eager-safe value (under-saturated builtin, var, const, hoisted).
            if(
                body.arg instanceof IRVar
                && body.arg.name === param
                && isEagerSafeValue( body.fn, knownArities )
                && !referencesVar( body.fn, param )
            )
            {
                const reduced = node.params.length === 1
                    ? body.fn
                    : new IRFunc( node.params.slice( 0, lastIdx ), body.fn );
                _modifyChildFromTo( node.parent, node, reduced );
                movePerCallTraces( [ body ], body.fn, param );
                changed = true;
                return true;
            }

            // 2. `\x -> op x captured` ⟶ `op captured` (commutative op).
            //    Skip immediate let-redexes `(\x -> op x captured) rhs` when `rhs` is a
            //    non-constant expression: swapping `x` and `captured` reverses evaluation
            //    order once `captured` is inlined, and `inlineSingleUseLetBindings`
            //    eliminates the redex directly in source order.
            if(
                node.params.length === 1
                && !( node.parent instanceof IRApp && node.parent.fn === node && !( node.parent.arg instanceof IRConst ) )
                && body.fn instanceof IRApp
                && body.fn.fn instanceof IRNative
                && commutativeBinaryNatives.has( body.fn.fn.tag )
                && body.fn.arg instanceof IRVar
                && body.fn.arg.name === param
                && isEagerSafeValue( body.arg, knownArities )
                && !referencesVar( body.arg, param )
            )
            {
                const reduced = new IRApp( new IRNative( body.fn.fn.tag ), body.arg );
                _modifyChildFromTo( node.parent, node, reduced );
                movePerCallTraces( [ body, body.fn ], reduced, param );
                changed = true;
                return true;
            }

            return undefined;
        });
    }
    return term;
}

/**
 * `nodes`, the lambda's body the reduction drops, ran on each call: the removed traces computed
 * with them now run whenever the value of `reduced` is applied (`removeTraces`), and those of
 * the value the body returned when the application returns; the lambda's parameter `param` is
 * the value it is applied to
 */
function movePerCallTraces( nodes: readonly IRTerm[], reduced: IRTerm, param: symbol ): void
{
    const points: IRTracePoint[] = [];
    for( const n of nodes )
    for( const p of irMeta( n ).tracePoints ?? [] )
    {
        if( p.when === 0 ) points.push({ trace: p.trace, when: 5, applied: param });
        else if( p.when === 3 && n === nodes[0] ) points.push({ trace: p.trace, when: 6, applied: param });
    }
    if( points.length === 0 ) return;
    const meta = irMeta( reduced );
    meta.tracePoints = [ ...( meta.tracePoints ?? [] ), ...points ];
}

/** commutative BINARY builtins: `op x y === op y x` */
const commutativeBinaryNatives: ReadonlySet<IRNativeTag> = new Set([
    IRNativeTag.addInteger,
    IRNativeTag.multiplyInteger,
    IRNativeTag.equalsInteger,
    IRNativeTag.equalsByteString,
    IRNativeTag.equalsString,
    IRNativeTag.equalsData,
]);

/**
 * pure builtins usable as the head of an under-saturated application in an
 * eta-reduced position (arity recorded to guarantee UNDER-saturation:
 * a partial application is a value; a saturated one would RUN eagerly)
 */
const pureNativeArity: ReadonlyMap<IRNativeTag, number> = new Map<IRNativeTag, number>([
    [ IRNativeTag.addInteger, 2 ],
    [ IRNativeTag.subtractInteger, 2 ],
    [ IRNativeTag.multiplyInteger, 2 ],
    [ IRNativeTag.divideInteger, 2 ],
    [ IRNativeTag.quotientInteger, 2 ],
    [ IRNativeTag.remainderInteger, 2 ],
    [ IRNativeTag.modInteger, 2 ],
    [ IRNativeTag.equalsInteger, 2 ],
    [ IRNativeTag.lessThanInteger, 2 ],
    [ IRNativeTag.lessThanEqualInteger, 2 ],
    [ IRNativeTag.appendByteString, 2 ],
    [ IRNativeTag.consByteString, 2 ],
    [ IRNativeTag.sliceByteString, 3 ],
    [ IRNativeTag.lengthOfByteString, 1 ],
    [ IRNativeTag.indexByteString, 2 ],
    [ IRNativeTag.equalsByteString, 2 ],
    [ IRNativeTag.lessThanByteString, 2 ],
    [ IRNativeTag.lessThanEqualsByteString, 2 ],
    [ IRNativeTag.andByteString, 3 ],
    [ IRNativeTag.orByteString, 3 ],
    [ IRNativeTag.xorByteString, 3 ],
    [ IRNativeTag.complementByteString, 1 ],
    [ IRNativeTag.readBit, 2 ],
    [ IRNativeTag.writeBits, 3 ],
    [ IRNativeTag.replicateByte, 2 ],
    [ IRNativeTag.shiftByteString, 2 ],
    [ IRNativeTag.rotateByteString, 2 ],
    [ IRNativeTag.countSetBits, 1 ],
    [ IRNativeTag.findFirstSetBit, 1 ],
    [ IRNativeTag.integerToByteString, 3 ],
    [ IRNativeTag.byteStringToInteger, 2 ],
    [ IRNativeTag.expModInteger, 3 ],
    [ IRNativeTag.appendString, 2 ],
    [ IRNativeTag.equalsString, 2 ],
    [ IRNativeTag.equalsData, 2 ],
    [ IRNativeTag.unBData, 1 ],
    [ IRNativeTag.bData, 1 ],
    [ IRNativeTag.unIData, 1 ],
    [ IRNativeTag.iData, 1 ],
    [ IRNativeTag.headList, 1 ],
    [ IRNativeTag.tailList, 1 ],
    [ IRNativeTag.nullList, 1 ],
    [ IRNativeTag.mkCons, 2 ],
    [ IRNativeTag.dropList, 2 ],
    [ IRNativeTag.unConstrData, 1 ],
    [ IRNativeTag.unListData, 1 ],
    [ IRNativeTag.unMapData, 1 ],
    [ IRNativeTag.constrData, 2 ],
    [ IRNativeTag.listData, 1 ],
    [ IRNativeTag.mapData, 1 ],
]);

/**
 * Collect let-bound variables whose RHS is statically known to be an
 * under-saturated pure builtin application, recording their remaining arity.
 * Any symbol bound in more than one place (e.g. cloned IR) is excluded.
 */
function collectKnownPureArities( root: IRTerm ): Map<symbol, number>
{
    const seen = new Set<symbol>();
    const ambiguous = new Set<symbol>();
    const bindings: Array<[ symbol, IRTerm ]> = [];

    const recordParam = ( sym: symbol, rhs?: IRTerm ) => {
        if( seen.has( sym ) ) { ambiguous.add( sym ); return; }
        seen.add( sym );
        if( rhs ) bindings.push([ sym, rhs ]);
    };

    iterTree( root, ( node ) => {
        if( !( node instanceof IRFunc ) || node.params.length === 0 ) return undefined;

        const p = node.parent;
        if(
            p instanceof IRCase
            && p.constrTerm instanceof IRConstr
            && p.continuations.length === 1
            && p.continuations[0] === node
            && node.params.length === p.constrTerm.fields.length
        )
        {
            for( let i = 0; i < node.params.length; i++ )
            {
                recordParam( node.params[i], p.constrTerm.fields[i] );
            }
            return undefined;
        }

        // Collect immediate arguments applied to this IRFunc via an enclosing IRApp spine
        // (covers both 1-param let-bindings and multi-param hoisted/packed bindings).
        const args: IRTerm[] = [];
        let cur: IRTerm = node;
        while(
            args.length < node.params.length
            && cur.parent instanceof IRApp
            && cur.parent.fn === cur
        )
        {
            args.push( cur.parent.arg );
            cur = cur.parent;
        }
        for( let i = 0; i < node.params.length; i++ )
        {
            recordParam( node.params[i], i < args.length ? args[i] : undefined );
        }
        return undefined;
    });

    const known = new Map<symbol, number>();
    let progress = true;
    while( progress )
    {
        progress = false;
        for( const [ sym, rhs ] of bindings )
        {
            if( ambiguous.has( sym ) || known.has( sym ) ) continue;
            const rem = remainingPureArity( rhs, known );
            if( rem > 0 )
            {
                known.set( sym, rem );
                progress = true;
                continue;
            }
            // A bound curried lambda `λp1. λp2. ... λpk. body` (k >= 2, possibly wrapped
            // in an outer let/case-constr setup preamble that already ran when `sym` was bound)
            // evaluates `sym a1 ... aj` (1 <= j < k) immediately to a closure with zero effects.
            const lamAr = leadingCurriedLamArity( rhs );
            if( lamAr >= 2 )
            {
                known.set( sym, lamAr );
                progress = true;
            }
        }
    }
    return known;
}

/**
 * Count consecutive leading lambda parameters of the value produced by `rhs`
 * (unwrapping any enclosing let / `Case(Constr 0)` setup preamble, since `rhs`
 * is already evaluated before the bound symbol can be referenced).
 * Stops at the first non-`IRFunc` body so `λa -> (let x = work in λb -> ...)`
 * reports arity 1, not 2.
 */
function leadingCurriedLamArity( rhs: IRTerm ): number
{
    let cur: IRTerm = rhs;
    while( true )
    {
        if( cur instanceof IRHoisted ) { cur = cur.hoisted; continue; }
        if( cur instanceof IRLetted ) { cur = cur.value; continue; }
        if( cur instanceof IRApp && cur.fn instanceof IRFunc && cur.fn.params.length === 1 )
        {
            cur = cur.fn.body;
            continue;
        }
        if(
            cur instanceof IRCase
            && cur.constrTerm instanceof IRConstr
            && Number( cur.constrTerm.index ) === 0
            && cur.continuations.length === 1
            && cur.continuations[0] instanceof IRFunc
            && cur.continuations[0].params.length === cur.constrTerm.fields.length
        ) {
            cur = cur.continuations[0].body;
            continue;
        }
        break;
    }
    let arity = 0;
    while( cur instanceof IRFunc && cur.params.length > 0 )
    {
        if( irMeta( cur ).tracePoints?.length ) break;
        arity += cur.params.length;
        cur = cur.body;
    }
    return arity;
}

function remainingPureArity( t: IRTerm, knownArities: ReadonlyMap<symbol, number> ): number
{
    let nArgs = 0;
    let head: IRTerm = t;
    while( head instanceof IRHoisted || head instanceof IRLetted )
    {
        head = head instanceof IRHoisted ? head.hoisted : head.value;
    }
    while( head instanceof IRApp )
    {
        if( !isEagerSafeValue( head.arg, knownArities ) ) return 0;
        nArgs++;
        head = head.fn;
        while( head instanceof IRHoisted || head instanceof IRLetted )
        {
            head = head instanceof IRHoisted ? head.hoisted : head.value;
        }
    }
    while( head instanceof IRForced )
    {
        head = head.forced;
    }
    if( head instanceof IRNative )
    {
        const arity = pureNativeArity.get( head.tag );
        return typeof arity === "number" && nArgs < arity ? arity - nArgs : 0;
    }
    if( head instanceof IRVar )
    {
        const arity = knownArities.get( head.name );
        return typeof arity === "number" && nArgs < arity ? arity - nArgs : 0;
    }
    return 0;
}

/** value-position terms whose eager evaluation cannot run user code */
function isEagerSafeValue( t: IRTerm, knownArities: ReadonlyMap<symbol, number> ): boolean
{
    if(
        t instanceof IRVar
        || t instanceof IRConst
        || t instanceof IRHoisted
    ) return true;

    if( t instanceof IRLetted )
    {
        return isEagerSafeValue( t.value, knownArities );
    }

    return remainingPureArity( t, knownArities ) > 0;
}

function referencesVar( t: IRTerm, sym: symbol ): boolean
{
    let found = false;
    iterTree( t, ( node ) => {
        if( node instanceof IRVar && node.name === sym ) found = true;
        return undefined;
    });
    return found;
}
