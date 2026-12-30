import { IRApp } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConstr } from "../../IRNodes/IRConstr";
import { IRError } from "../../IRNodes/IRError";
import { IRForced } from "../../IRNodes/IRForced";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRNative } from "../../IRNodes/IRNative";
import { IRNativeTag } from "../../IRNodes/IRNative/IRNativeTag";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRVar } from "../../IRNodes/IRVar";
import { IRTerm } from "../../IRTerm";
import { _modifyChildFromTo } from "../_internal/_modifyChildFromTo";
import { hasTracePoints } from "../_internal/builtinInfo";
import { sanifyTree } from "./sanifyTree";

/**
 * Post-`handleLetted` PV11 `case`-over-constant lowering for builtin Pairs and Lists.
 *
 * After `handleLettedAndReturnRoot` lowers `IRLetted`/`IRHoisted` bindings into plain
 * `IRApp(IRFunc, rhs)` and `IRCase(IRConstr(0, ...), [IRFunc])` nodes, forced builtins
 * (`fstPair`, `sndPair`, `headList`, `tailList`) are typically bound to lexical `IRVar`s.
 * This pass tracks those lexical builtin aliases and lowers pair/list projections into
 * PV11 single-branch `case` terms:
 *
 *   1. Post-let `headList(L)` / `tailList(L)` substitution inside `case L [\h t -> ...]`.
 *   2. Post-let dual `headList(L)` + `tailList(L)` destructuring on any bound list var `L`
 *      (including `let`-bound lists and function parameters) -> `case L [\h t -> ..., error]`.
 *   3. Pair unpacking:
 *      - `((λp. body) rhs)` where `p` only appears inside `fstPair(p)` / `sndPair(p)`
 *        (and `rhs` is known to produce a pair or a projection is strictly evaluated)
 *        -> `case rhs [\a b -> body']`.
 *      - Function parameter `p` with dual `fstPair(p)` + `sndPair(p)` -> `case p [\a b -> ...]`.
 *      - `((λx. body) (fstPair expr))` -> `case expr [\x _ -> body]`.
 *      - `((λx. body) (sndPair expr))` -> `case expr [\_ x -> body]`.
 *      - `f (sndPair expr)` (pure value `f`) -> `case expr [\_ s -> f s]` (eta-reduces to `case expr [\_ -> f]`).
 *      - `case (sndPair expr) [conts...]` -> `case expr [\_ s -> case s [conts...]]`.
 *   4. Single-sided tail continuation:
 *      - `((λt. body) (tailList expr))` -> `case expr [\_ t -> body]`.
 *      - `f (tailList expr)` (pure value `f`, e.g. `headList (tailList expr)`)
 *        -> `case expr [\_ t -> f t]` (eta-reduces to `case expr [\_ -> f]`).
 *
 * Every list/pair `case` emitted here keeps explicit arity 2 (`[\a b -> ...]`) so
 * downstream `coalesceSingleBranchCasesAndReturnRoot` sees exact field counts, and
 * `etaReduceLambdasAndReturnRoot` subsequently eta-reduces `[\_ b -> f b]` to `[\_ -> f]`.
 */
export function lowerPairsAndListsToCaseAndReturnRoot( root: IRTerm ): IRTerm
{
    for( let iter = 0; iter < 8; iter++ )
    {
        sanifyTree( root );
        let changed = false;

        if( substituteHeadTailInCaseConsPostLet( root ) )
        {
            changed = true;
            sanifyTree( root );
        }

        if( lowerDualHeadTailPostLet( root ) )
        {
            changed = true;
            sanifyTree( root );
        }

        const rPairs = lowerLetAndParamPairs( root );
        root = rPairs.root;
        if( rPairs.changed )
        {
            changed = true;
            sanifyTree( root );
        }

        const rDirect = lowerDirectPairAndTailApps( root );
        root = rDirect.root;
        if( rDirect.changed )
        {
            changed = true;
            sanifyTree( root );
        }

        if( !changed ) break;
    }

    sanifyTree( root );
    const rFew = eliminateFewBarePairProjections( root );
    root = rFew.root;
    if( rFew.changed ) sanifyTree( root );

    return root;
}

type BuiltinEnv = ReadonlyMap<symbol, IRNativeTag>;

const TRACKED_BUILTINS = new Set<IRNativeTag>([
    IRNativeTag.fstPair,
    IRNativeTag.sndPair,
    IRNativeTag.headList,
    IRNativeTag.tailList,
    IRNativeTag.unConstrData,
    IRNativeTag.mkPairData,
]);

function unwrapForced( t: IRTerm ): IRTerm
{
    while( t instanceof IRForced ) t = t.forced;
    return t;
}

function resolveBuiltinTag( t: IRTerm, env: BuiltinEnv ): IRNativeTag | undefined
{
    const inner = unwrapForced( t );
    if( inner instanceof IRNative ) return inner.tag;
    if( inner instanceof IRVar ) return env.get( inner.name );
    return undefined;
}

function isKnownPairExpr( t: IRTerm, env: BuiltinEnv ): boolean
{
    if( !( t instanceof IRApp ) ) return false;
    const tag1 = resolveBuiltinTag( t.fn, env );
    if( tag1 === IRNativeTag.unConstrData ) return true;
    if( t.fn instanceof IRApp )
    {
        const tag2 = resolveBuiltinTag( t.fn.fn, env );
        if( tag2 === IRNativeTag.mkPairData ) return true;
    }
    return false;
}

function isPureDirectCallee( f: IRTerm ): boolean
{
    if( hasTracePoints( f ) ) return false;
    if( f instanceof IRVar || f instanceof IRNative ) return true;
    if( f instanceof IRForced )
    {
        let cur: IRTerm = f;
        while( cur instanceof IRForced )
        {
            if( hasTracePoints( cur ) ) return false;
            cur = cur.forced;
        }
        return cur instanceof IRNative && !hasTracePoints( cur );
    }
    return false;
}

function extendEnvForLet( env: BuiltinEnv, sym: symbol, rhs: IRTerm ): BuiltinEnv
{
    const tag = resolveBuiltinTag( rhs, env );
    if( tag !== undefined && TRACKED_BUILTINS.has( tag ) )
    {
        const next = new Map( env );
        next.set( sym, tag );
        return next;
    }
    if( env.has( sym ) )
    {
        const next = new Map( env );
        next.delete( sym );
        return next;
    }
    return env;
}

function extendEnvForParams( env: BuiltinEnv, params: readonly symbol[], vals?: ArrayLike<IRTerm> ): BuiltinEnv
{
    let next: Map<symbol, IRNativeTag> | undefined = undefined;
    for( let i = 0; i < params.length; i++ )
    {
        const p = params[i];
        const tag = vals && i < vals.length ? resolveBuiltinTag( vals[i], env ) : undefined;
        if( tag !== undefined && TRACKED_BUILTINS.has( tag ) )
        {
            if( !next ) next = new Map( env );
            next.set( p, tag );
        }
        else if( ( next ?? env ).has( p ) )
        {
            if( !next ) next = new Map( env );
            next.delete( p );
        }
    }
    return next ?? env;
}

function childEnvFor( parent: IRTerm, child: IRTerm, env: BuiltinEnv ): BuiltinEnv
{
    if( parent instanceof IRApp && parent.fn instanceof IRFunc && parent.fn.params.length === 1 && child === parent.fn )
    {
        // When stepping into `parent.fn`, we'll bind `parent.fn.params[0]` -> `parent.arg`
        // (handled when stepping from `parent.fn` into `parent.fn.body` below, or directly here).
        return env;
    }
    if( parent instanceof IRFunc && child === parent.body )
    {
        const gp = parent.parent;
        if( gp instanceof IRApp && gp.fn === parent && parent.params.length === 1 )
        {
            return extendEnvForLet( env, parent.params[0], gp.arg );
        }
        if(
            gp instanceof IRCase
            && gp.constrTerm instanceof IRConstr
            && Number( gp.constrTerm.index ) === 0
            && gp.continuations.length === 1
            && gp.continuations[0] === parent
            && parent.params.length === gp.constrTerm.fields.length
        ) {
            return extendEnvForParams( env, parent.params, gp.constrTerm.fields );
        }
        return extendEnvForParams( env, parent.params );
    }
    if( parent instanceof IRRecursive && child === parent.body )
    {
        return extendEnvForParams( env, [ parent.name ] );
    }
    return env;
}

// ---------------------------------------------------------------------------
// 1. Post-let headList(L) / tailList(L) substitution inside `case L [\h t -> ...]`
// ---------------------------------------------------------------------------

function substituteHeadTailInCaseConsPostLet( root: IRTerm ): boolean
{
    let changed = false;
    const stack: { node: IRTerm; env: BuiltinEnv }[] = [ { node: root, env: new Map() } ];
    while( stack.length > 0 )
    {
        const { node, env } = stack.pop()!;

        if(
            node instanceof IRCase
            && node.constrTerm instanceof IRVar
            && node.continuations.length >= 1
            && node.continuations[0] instanceof IRFunc
            && node.continuations[0].params.length === 2
        ) {
            const listSym = node.constrTerm.name;
            const consBranch = node.continuations[0];
            const [ hSym, tSym ] = consBranch.params;
            const bodyEnv = extendEnvForParams( env, consBranch.params );
            if( substituteProjInSubtree(
                consBranch.body,
                listSym,
                IRNativeTag.headList,
                IRNativeTag.tailList,
                hSym,
                tSym,
                bodyEnv
            ) ) {
                changed = true;
            }
        }

        const children = node.children();
        for( let i = children.length - 1; i >= 0; i-- )
        {
            const c = children[i];
            stack.push({ node: c, env: childEnvFor( node, c, env ) });
        }
    }
    return changed;
}

function substituteProjInSubtree(
    root: IRTerm,
    targetSym: symbol,
    firstTag: IRNativeTag,
    secondTag: IRNativeTag,
    firstSym: symbol,
    secondSym: symbol,
    initialEnv: BuiltinEnv
): boolean
{
    let changed = false;
    const stack: { node: IRTerm; env: BuiltinEnv }[] = [ { node: root, env: initialEnv } ];
    while( stack.length > 0 )
    {
        const { node, env } = stack.pop()!;

        if( node instanceof IRFunc || node instanceof IRRecursive )
        {
            const params = node instanceof IRFunc ? node.params : [ node.name ];
            if(
                params.includes( targetSym )
                || params.includes( firstSym )
                || params.includes( secondSym )
            ) continue;
        }

        if( node instanceof IRApp && !hasTracePoints( node ) )
        {
            const tag = resolveBuiltinTag( node.fn, env );
            if(
                ( tag === firstTag || tag === secondTag )
                && node.arg instanceof IRVar
                && node.arg.name === targetSym
                && !hasTracePoints( node.arg )
            ) {
                const replSym = tag === firstTag ? firstSym : secondSym;
                if( node.parent !== undefined )
                {
                    _modifyChildFromTo( node.parent, node, new IRVar( replSym ) );
                    changed = true;
                }
                continue;
            }
        }

        const children = node.children();
        for( let i = children.length - 1; i >= 0; i-- )
        {
            const c = children[i];
            stack.push({ node: c, env: childEnvFor( node, c, env ) });
        }
    }
    return changed;
}

// ---------------------------------------------------------------------------
// 2. Post-let dual headList(L) + tailList(L) -> `case L [\h t -> ..., error]`
// ---------------------------------------------------------------------------

interface ProjUse {
    isFirst: boolean;
    path: IRTerm[];
}

function alwaysEvaluates( parent: IRTerm, child: IRTerm ): boolean
{
    if(
        parent instanceof IRApp
        || parent instanceof IRConstr
        || parent instanceof IRForced
    ) return true;
    if( parent instanceof IRCase ) return parent.constrTerm === child;
    return false;
}

function runsWhenever( use: ProjUse, from: number ): boolean
{
    for( let i = from; i < use.path.length - 1; i++ )
    {
        if( !alwaysEvaluates( use.path[i], use.path[i + 1] ) ) return false;
    }
    return true;
}

function wrapTarget( uses: ProjUse[] ): IRTerm | undefined
{
    if( uses.some( u => runsWhenever( u, 0 ) ) ) return uses[0].path[0];

    let depth = 0;
    const first = uses[0].path;
    while(
        depth + 1 < first.length
        && uses.every( u => depth + 1 < u.path.length && u.path[ depth + 1 ] === first[ depth + 1 ] )
    ) depth++;

    if( uses.some( u => u.path.length - 1 === depth ) ) return undefined;

    return uses.some( u => runsWhenever( u, depth ) ) ? first[ depth ] : undefined;
}

function collectDualProjUses(
    root: IRTerm,
    firstTag: IRNativeTag,
    secondTag: IRNativeTag,
    initialEnv: BuiltinEnv
): Map<symbol, ProjUse[]>
{
    const uses = new Map<symbol, ProjUse[]>();
    const path: IRTerm[] = [];

    const stack: { node: IRTerm; env: BuiltinEnv; locallyBound: ReadonlySet<symbol>; leave?: true }[] = [
        { node: root, env: initialEnv, locallyBound: new Set() }
    ];

    while( stack.length > 0 )
    {
        const { node, env, locallyBound, leave } = stack.pop()!;
        if( leave ) { path.pop(); continue; }

        path.push( node );
        stack.push({ node, env, locallyBound, leave: true });

        if( node instanceof IRFunc )
        {
            const nextBound = new Set( locallyBound );
            for( const p of node.params ) nextBound.add( p );
            stack.push({
                node: node.body,
                env: childEnvFor( node, node.body, env ),
                locallyBound: nextBound
            });
            continue;
        }
        if( node instanceof IRRecursive )
        {
            const nextBound = new Set( locallyBound );
            nextBound.add( node.name );
            stack.push({
                node: node.body,
                env: childEnvFor( node, node.body, env ),
                locallyBound: nextBound
            });
            continue;
        }
        if( node instanceof IRApp && !hasTracePoints( node ) )
        {
            const tag = resolveBuiltinTag( node.fn, env );
            if(
                ( tag === firstTag || tag === secondTag )
                && node.arg instanceof IRVar
                && !locallyBound.has( node.arg.name )
                && !hasTracePoints( node.arg )
            ) {
                let list = uses.get( node.arg.name );
                if( !list ) uses.set( node.arg.name, list = [] );
                list.push({ isFirst: tag === firstTag, path: path.slice() });
                continue;
            }
        }

        const children = node.children();
        for( let i = children.length - 1; i >= 0; i-- )
        {
            const c = children[i];
            stack.push({ node: c, env: childEnvFor( node, c, env ), locallyBound });
        }
    }
    return uses;
}

function lowerDualHeadTailPostLet( root: IRTerm ): boolean
{
    let changed = false;
    // Post-order traversal with lexical env
    const stack: { node: IRTerm; env: BuiltinEnv; open: boolean }[] = [
        { node: root, env: new Map(), open: false }
    ];
    while( stack.length > 0 )
    {
        const top = stack[ stack.length - 1 ];
        if( !top.open )
        {
            top.open = true;
            const children = top.node.children();
            for( let i = children.length - 1; i >= 0; i-- )
            {
                const c = children[i];
                stack.push({ node: c, env: childEnvFor( top.node, c, top.env ), open: false });
            }
            continue;
        }
        stack.pop();
        const { node, env } = top;
        if( !( node instanceof IRFunc ) ) continue;

        const bodyEnv = childEnvFor( node, node.body, env );
        const leftAlone = new Set<symbol>();
        while( true )
        {
            const usesByList = collectDualProjUses(
                node.body,
                IRNativeTag.headList,
                IRNativeTag.tailList,
                bodyEnv
            );

            let listSym: symbol | undefined = undefined;
            let target: IRTerm | undefined = undefined;
            for( const [ sym, uses ] of usesByList )
            {
                if( leftAlone.has( sym ) ) continue;
                if( !uses.some( u => u.isFirst ) || !uses.some( u => !u.isFirst ) ) continue;
                target = wrapTarget( uses );
                if( target === undefined ) { leftAlone.add( sym ); continue; }
                listSym = sym;
                break;
            }
            if( listSym === undefined || target === undefined ) break;

            const desc = listSym.description ?? "L";
            const hSym = Symbol( "h_" + desc );
            const tSym = Symbol( "t_" + desc );

            // Compute env at `target` (safe approximation: `bodyEnv`, since `target` is inside
            // `node.body` and any shadowing stops in `substituteProjInSubtree`).
            substituteProjInSubtree(
                target,
                listSym,
                IRNativeTag.headList,
                IRNativeTag.tailList,
                hSym,
                tSym,
                bodyEnv
            );

            const isBody = target === node.body;
            const parent = target.parent;
            const wrapped = new IRCase(
                new IRVar( listSym ),
                [ new IRFunc( [ hSym, tSym ], target ), new IRError() ]
            );
            if( isBody ) node.body = wrapped;
            else if( parent ) _modifyChildFromTo( parent, target, wrapped );
            changed = true;
        }
    }
    return changed;
}

// ---------------------------------------------------------------------------
// 3. Pair unpacking: let-bound pairs and dual-projected pair params -> `case`
// ---------------------------------------------------------------------------

interface PairBodyScan {
    allProjected: boolean;
    hasFst: boolean;
    hasSnd: boolean;
    hasStrictProj: boolean;
}

function scanPairVarInBody( body: IRTerm, sym: symbol, initialEnv: BuiltinEnv ): PairBodyScan
{
    let allProjected = true;
    let hasFst = false;
    let hasSnd = false;
    let hasStrictProj = false;

    const stack: { node: IRTerm; env: BuiltinEnv; strict: boolean }[] = [
        { node: body, env: initialEnv, strict: true }
    ];
    while( stack.length > 0 )
    {
        const { node, env, strict } = stack.pop()!;

        if( node instanceof IRFunc || node instanceof IRRecursive )
        {
            const params = node instanceof IRFunc ? node.params : [ node.name ];
            if( params.includes( sym ) ) continue;
            // Inside a closure body: not strictly evaluated (unless immediately applied let, handled below)
            const bodyStrict = strict
                && node instanceof IRFunc
                && node.params.length === 1
                && node.parent instanceof IRApp
                && node.parent.fn === node;
            stack.push({
                node: node.body,
                env: childEnvFor( node, node.body, env ),
                strict: bodyStrict
            });
            continue;
        }

        if( node instanceof IRApp )
        {
            const tag = resolveBuiltinTag( node.fn, env );
            if(
                ( tag === IRNativeTag.fstPair || tag === IRNativeTag.sndPair )
                && node.arg instanceof IRVar
                && node.arg.name === sym
            ) {
                if( hasTracePoints( node ) || hasTracePoints( node.arg ) )
                {
                    allProjected = false;
                    break;
                }
                if( tag === IRNativeTag.fstPair ) hasFst = true;
                else hasSnd = true;
                if( strict ) hasStrictProj = true;
                continue;
            }
        }

        if( node instanceof IRVar && node.name === sym )
        {
            allProjected = false;
            break;
        }

        const children = node.children();
        for( let i = children.length - 1; i >= 0; i-- )
        {
            const c = children[i];
            const childStrict = strict && alwaysEvaluates( node, c );
            stack.push({ node: c, env: childEnvFor( node, c, env ), strict: childStrict });
        }
    }

    return { allProjected, hasFst, hasSnd, hasStrictProj };
}

function lowerLetAndParamPairs( root: IRTerm ): { root: IRTerm; changed: boolean }
{
    let changed = false;

    // 3a. Let-bound pairs: `((λp. body) rhs)` -> `case rhs [\a b -> body']`
    const stack: { node: IRTerm; env: BuiltinEnv }[] = [ { node: root, env: new Map() } ];
    while( stack.length > 0 )
    {
        const { node, env } = stack.pop()!;

        if(
            node instanceof IRApp
            && !hasTracePoints( node )
            && node.fn instanceof IRFunc
            && node.fn.params.length === 1
            && !hasTracePoints( node.fn )
        ) {
            const pSym = node.fn.params[0];
            const rhs = node.arg;
            const body = node.fn.body;
            const bodyEnv = extendEnvForLet( env, pSym, rhs );
            const scan = scanPairVarInBody( body, pSym, bodyEnv );
            if(
                scan.allProjected
                && ( scan.hasFst || scan.hasSnd )
                && ( scan.hasStrictProj || isKnownPairExpr( rhs, env ) )
            ) {
                const desc = pSym.description ?? "p";
                const aSym = Symbol( "fst_" + desc );
                const bSym = Symbol( "snd_" + desc );
                substituteProjInSubtree(
                    body,
                    pSym,
                    IRNativeTag.fstPair,
                    IRNativeTag.sndPair,
                    aSym,
                    bSym,
                    bodyEnv
                );
                const newCase = new IRCase( rhs, [ new IRFunc( [ aSym, bSym ], body ) ] );
                if( node.parent ) _modifyChildFromTo( node.parent, node, newCase );
                else root = newCase;
                changed = true;
                stack.push({ node: newCase, env });
                continue;
            }
        }

        const children = node.children();
        for( let i = children.length - 1; i >= 0; i-- )
        {
            const c = children[i];
            stack.push({ node: c, env: childEnvFor( node, c, env ) });
        }
    }

    // 3b. Function parameters with dual `fstPair(p)` + `sndPair(p)` -> `case p [\a b -> ...]`
    if( changed ) sanifyTree( root );
    const postStack: { node: IRTerm; env: BuiltinEnv; open: boolean }[] = [
        { node: root, env: new Map(), open: false }
    ];
    while( postStack.length > 0 )
    {
        const top = postStack[ postStack.length - 1 ];
        if( !top.open )
        {
            top.open = true;
            const children = top.node.children();
            for( let i = children.length - 1; i >= 0; i-- )
            {
                const c = children[i];
                postStack.push({ node: c, env: childEnvFor( top.node, c, top.env ), open: false });
            }
            continue;
        }
        postStack.pop();
        const { node, env } = top;
        if( !( node instanceof IRFunc ) ) continue;

        const bodyEnv = childEnvFor( node, node.body, env );
        const leftAlone = new Set<symbol>();
        while( true )
        {
            const usesByPair = collectDualProjUses(
                node.body,
                IRNativeTag.fstPair,
                IRNativeTag.sndPair,
                bodyEnv
            );

            let pairSym: symbol | undefined = undefined;
            let target: IRTerm | undefined = undefined;
            for( const [ sym, uses ] of usesByPair )
            {
                if( leftAlone.has( sym ) ) continue;
                if( !uses.some( u => u.isFirst ) || !uses.some( u => !u.isFirst ) ) continue;
                target = wrapTarget( uses );
                if( target === undefined ) { leftAlone.add( sym ); continue; }
                pairSym = sym;
                break;
            }
            if( pairSym === undefined || target === undefined ) break;

            const desc = pairSym.description ?? "p";
            const aSym = Symbol( "fst_" + desc );
            const bSym = Symbol( "snd_" + desc );
            substituteProjInSubtree(
                target,
                pairSym,
                IRNativeTag.fstPair,
                IRNativeTag.sndPair,
                aSym,
                bSym,
                bodyEnv
            );

            const isBody = target === node.body;
            const parent = target.parent;
            const wrapped = new IRCase(
                new IRVar( pairSym ),
                [ new IRFunc( [ aSym, bSym ], target ) ]
            );
            if( isBody ) node.body = wrapped;
            else if( parent ) _modifyChildFromTo( parent, target, wrapped );
            changed = true;
        }
    }

    return { root, changed };
}

// ---------------------------------------------------------------------------
// 4. Direct `f(sndPair expr)`, `let x = fst/sndPair expr`, `f(tailList expr)`
// ---------------------------------------------------------------------------

function lowerDirectPairAndTailApps( root: IRTerm ): { root: IRTerm; changed: boolean }
{
    let changed = false;
    const stack: { node: IRTerm; env: BuiltinEnv }[] = [ { node: root, env: new Map() } ];
    while( stack.length > 0 )
    {
        const { node, env } = stack.pop()!;

        // 4a. `case (sndPair expr) [conts...]` -> `case expr [\_ s -> case s [conts...]]`
        if(
            node instanceof IRCase
            && !hasTracePoints( node )
            && node.constrTerm instanceof IRApp
            && !hasTracePoints( node.constrTerm )
            && resolveBuiltinTag( node.constrTerm.fn, env ) === IRNativeTag.sndPair
        ) {
            const expr = node.constrTerm.arg;
            const unused = Symbol( "_fst" );
            const sndSym = Symbol( "_snd" );
            const innerCase = new IRCase( new IRVar( sndSym ), Array.from( node.continuations ) );
            const newCase = new IRCase( expr, [ new IRFunc( [ unused, sndSym ], innerCase ) ] );
            if( node.parent ) _modifyChildFromTo( node.parent, node, newCase );
            else root = newCase;
            changed = true;
            stack.push({ node: newCase, env });
            continue;
        }

        // 4b. `f (op expr)` where `op` is `fstPair`, `sndPair`, or `tailList`
        if(
            node instanceof IRApp
            && !hasTracePoints( node )
            && node.arg instanceof IRApp
            && !hasTracePoints( node.arg )
        ) {
            const opTag = resolveBuiltinTag( node.arg.fn, env );
            const expr = node.arg.arg;
            const f = node.fn;

            if( opTag === IRNativeTag.fstPair )
            {
                if( f instanceof IRFunc && f.params.length === 1 && !hasTracePoints( f ) )
                {
                    const newCase = new IRCase(
                        expr,
                        [ new IRFunc( [ f.params[0], Symbol( "_snd" ) ], f.body ) ]
                    );
                    if( node.parent ) _modifyChildFromTo( node.parent, node, newCase );
                    else root = newCase;
                    changed = true;
                    stack.push({ node: newCase, env });
                    continue;
                }
            }
            else if( opTag === IRNativeTag.sndPair || opTag === IRNativeTag.tailList )
            {
                const firstUnused = Symbol( opTag === IRNativeTag.sndPair ? "_fst" : "_hd" );
                if( f instanceof IRFunc && f.params.length === 1 && !hasTracePoints( f ) )
                {
                    const newCase = new IRCase(
                        expr,
                        [ new IRFunc( [ firstUnused, f.params[0] ], f.body ) ]
                    );
                    if( node.parent ) _modifyChildFromTo( node.parent, node, newCase );
                    else root = newCase;
                    changed = true;
                    stack.push({ node: newCase, env });
                    continue;
                }
                if( isPureDirectCallee( f ) )
                {
                    const secondSym = Symbol( opTag === IRNativeTag.sndPair ? "_snd" : "_tl" );
                    const newCase = new IRCase(
                        expr,
                        [ new IRFunc( [ firstUnused, secondSym ], new IRApp( f, new IRVar( secondSym ) ) ) ]
                    );
                    if( node.parent ) _modifyChildFromTo( node.parent, node, newCase );
                    else root = newCase;
                    changed = true;
                    stack.push({ node: newCase, env });
                    continue;
                }
            }
        }

        const children = node.children();
        for( let i = children.length - 1; i >= 0; i-- )
        {
            const c = children[i];
            stack.push({ node: c, env: childEnvFor( node, c, env ) });
        }
    }

    return { root, changed };
}

// ---------------------------------------------------------------------------
// 5. Eliminate remaining <= 3 bare `fstPair`/`sndPair` apps so the hoisted
//    `(force (force (builtin fstPair/sndPair)))` prologue becomes dead.
// ---------------------------------------------------------------------------

function eliminateFewBarePairProjections( root: IRTerm ): { root: IRTerm; changed: boolean }
{
    const stats = new Map<IRNativeTag, { sites: IRApp[]; hasOtherUse: boolean }>([
        [ IRNativeTag.fstPair, { sites: [], hasOtherUse: false } ],
        [ IRNativeTag.sndPair, { sites: [], hasOtherUse: false } ],
    ]);

    const bindingRhsNodes = new Set<IRTerm>();
    const appliedFnNodes = new Set<IRTerm>();

    const stack: { node: IRTerm; env: BuiltinEnv }[] = [ { node: root, env: new Map() } ];
    while( stack.length > 0 )
    {
        const { node, env } = stack.pop()!;

        if( node instanceof IRApp && node.fn instanceof IRFunc && node.fn.params.length === 1 )
        {
            const rhsTag = resolveBuiltinTag( node.arg, env );
            if( rhsTag === IRNativeTag.fstPair || rhsTag === IRNativeTag.sndPair )
            {
                markSubtreeNodes( node.arg, bindingRhsNodes );
            }
        }
        else if(
            node instanceof IRCase
            && node.constrTerm instanceof IRConstr
            && Number( node.constrTerm.index ) === 0
            && node.continuations.length === 1
            && node.continuations[0] instanceof IRFunc
            && node.continuations[0].params.length === node.constrTerm.fields.length
        ) {
            for( let i = 0; i < node.constrTerm.fields.length; i++ )
            {
                const f = node.constrTerm.fields[i];
                const rhsTag = resolveBuiltinTag( f, env );
                if( rhsTag === IRNativeTag.fstPair || rhsTag === IRNativeTag.sndPair )
                {
                    markSubtreeNodes( f, bindingRhsNodes );
                }
            }
        }

        if( node instanceof IRApp )
        {
            const tag = resolveBuiltinTag( node.fn, env );
            if( tag === IRNativeTag.fstPair || tag === IRNativeTag.sndPair )
            {
                const st = stats.get( tag )!;
                if( !hasTracePoints( node ) && !hasTracePoints( node.fn ) )
                {
                    st.sites.push( node );
                    markSubtreeNodes( node.fn, appliedFnNodes );
                }
                else
                {
                    st.hasOtherUse = true;
                }
            }
        }
        else if( !bindingRhsNodes.has( node ) && !appliedFnNodes.has( node ) )
        {
            if( node instanceof IRVar )
            {
                const tag = env.get( node.name );
                if( tag === IRNativeTag.fstPair || tag === IRNativeTag.sndPair )
                {
                    stats.get( tag )!.hasOtherUse = true;
                }
            }
            else if( node instanceof IRNative )
            {
                if( node.tag === IRNativeTag.fstPair || node.tag === IRNativeTag.sndPair )
                {
                    stats.get( node.tag )!.hasOtherUse = true;
                }
            }
        }

        const children = node.children();
        for( let i = children.length - 1; i >= 0; i-- )
        {
            const c = children[i];
            stack.push({ node: c, env: childEnvFor( node, c, env ) });
        }
    }

    let changed = false;
    for( const [ tag, st ] of stats )
    {
        if( st.hasOtherUse || st.sites.length === 0 || st.sites.length > 3 ) continue;
        for( const app of st.sites )
        {
            const aSym = Symbol( "_fst" );
            const bSym = Symbol( "_snd" );
            const retSym = tag === IRNativeTag.fstPair ? aSym : bSym;
            const newCase = new IRCase(
                app.arg,
                [ new IRFunc( [ aSym, bSym ], new IRVar( retSym ) ) ]
            );
            if( app.parent ) _modifyChildFromTo( app.parent, app, newCase );
            else root = newCase;
            changed = true;
        }
    }

    return { root, changed };
}

function markSubtreeNodes( root: IRTerm, set: Set<IRTerm> ): void
{
    const st: IRTerm[] = [ root ];
    while( st.length > 0 )
    {
        const n = st.pop()!;
        set.add( n );
        for( const c of n.children() ) st.push( c );
    }
}
