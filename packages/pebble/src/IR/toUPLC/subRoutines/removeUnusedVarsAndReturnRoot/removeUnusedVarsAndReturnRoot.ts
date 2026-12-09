import { _ir_apps, IRFunc, IRHoisted, IRLetted } from "../../../IRNodes";
import { IRSelfCall } from "../../../IRNodes/IRSelfCall";
import { IRVar } from "../../../IRNodes/IRVar";
import { IRTerm } from "../../../IRTerm";
import { _modifyChildFromTo } from "../../_internal/_modifyChildFromTo";
import { collectEnvBuiltins, EnvBuiltinInfo, isEffectFree } from "../../_internal/isEffectFree";
import { getApplicationTerms } from "../../utils/getApplicationTerms";
import { RemoveUnusedVarsCtx } from "./RemoveUnusedVarsCtx";
import { substituteInTracePoints } from "../../../sourceMap/irTraces";

export function removeUnusedVarsAndReturnRoot( term: IRTerm ): IRTerm
{
    // Bottom-up removal of unused lambda parameters, ONLY when the corresponding
    // argument expression is provably effect-free (cannot error or trace).
    const envBuiltins = collectEnvBuiltins( term );
    return _removeUnusedVars( term, RemoveUnusedVarsCtx.root(), envBuiltins );
}

/**
 * the steps of the walk: visit a term; once the body of an applied function is visited,
 * drop its unused effect-free parameters (and visit the arguments); once those are visited,
 * put the application rebuilt in its place
 */
type Step =
    | { kind: "visit", term: IRTerm, ctx: RemoveUnusedVarsCtx }
    | { kind: "afterBody", term: IRTerm, func: IRFunc, args: IRTerm[], ctx: RemoveUnusedVarsCtx, funcCtx: RemoveUnusedVarsCtx }
    | { kind: "afterArgs", term: IRTerm, func: IRFunc, keptArgs: IRTerm[], extraArgs: IRTerm[] };

/**
 * Removes the parameters an applied function does not use (when the corresponding argument
 * is provably effect-free), with their arguments; returns the term, or what took its place.
 *
 * The walk keeps its own stack: it was a recursion one call deep per term, and a term
 * thousands of terms deep overflowed the JavaScript stack (PEBBLE_BUGS 95). The steps are
 * the recursion's, in its order: a term's children are visited in order, the body of an
 * applied function before its arguments, which are visited before the application is rebuilt
 * (from those same argument terms).
 */
function _removeUnusedVars(
    root: IRTerm,
    rootCtx: RemoveUnusedVarsCtx,
    envBuiltins: ReadonlyMap<symbol, EnvBuiltinInfo>
): IRTerm
{
    let result: IRTerm = root;
    const stack: Step[] = [{ kind: "visit", term: root, ctx: rootCtx }];
    while( stack.length > 0 )
    {
        const step = stack.pop()!;

        if( step.kind === "visit" )
        {
            const { term, ctx } = step;
            if( term instanceof IRVar ) {
                // increment used
                ctx.incrementVarUse( term.name );
                continue;
            }

            const applicationTerms = getApplicationTerms( term );

            if( !applicationTerms )
            {
                const childrens = term.children();
                const nextCtx = term instanceof IRFunc
                    ? ctx.newChild( term.params )
                    : ctx;
                for( let i = childrens.length - 1; i >= 0; i-- )
                    stack.push({ kind: "visit", term: childrens[i], ctx: nextCtx });
                continue;
            }

            const { func, args } = applicationTerms;

            if(!( func instanceof IRFunc )) {
                // same as parent ctx
                const childrens = term.children();
                for( let i = childrens.length - 1; i >= 0; i-- )
                    stack.push({ kind: "visit", term: childrens[i], ctx });
                continue;
            }

            const funcCtx = ctx.newChild( func.params );
            stack.push({ kind: "afterBody", term, func, args, ctx, funcCtx });
            stack.push({ kind: "visit", term: func.body, ctx: funcCtx });
            continue;
        }

        if( step.kind === "afterBody" )
        {
            const { term, func, args, ctx, funcCtx } = step;
            // the body, or what took its place in `func` (as the recursion assigned it)
            func.body = func.body;

            const unusedVars = funcCtx.getUnusedVars();
            // if all variables are used, keep as is
            if( unusedVars.length <= 0 )
            {
                // arguments passed have the same context of the function called
                for( let i = args.length - 1; i >= 0; i-- )
                    stack.push({ kind: "visit", term: args[i], ctx });
                continue;
            }

            // the arguments do not always match the parameters one to one:
            // - more arguments than parameters: `func` returns a function, which gets the rest
            //   (`[[(λa. λb. body) A] B]`); those arguments stay, after the ones kept here
            // - fewer: `func` is applied to its first parameters only, and is still a function of the
            //   others, used or not; only a parameter that has an argument can go
            const originalParams = func.params.slice();
            const nApplied = Math.min( originalParams.length, args.length );
            const keptArgs: IRTerm[] = [];
            const removedParams: symbol[] = [];
            for( let i = 0; i < nApplied; i++ ) {
                const p = originalParams[i];
                if( unusedVars.includes( p ) && isEffectFree( args[i], envBuiltins ) ) {
                    removedParams.push( p );
                    // removed traces may still read it: they compute it from its argument
                    substituteInTracePoints( func.body, p, args[i] );
                }
                else keptArgs.push( args[i] );
            }
            const extraArgs = args.slice( nApplied );

            if( removedParams.length === 0 )
            {
                for( let i = args.length - 1; i >= 0; i-- )
                    stack.push({ kind: "visit", term: args[i], ctx });
                continue;
            }

            // remove vars here
            filterParamsInplace( func.params, removedParams );
            // (the hash of a function says how many parameters it has)
            func.markHashAsInvalid();

            // then the arguments kept (with the context of the function called), and those
            // of the function it returns; then the application, rebuilt
            stack.push({ kind: "afterArgs", term, func, keptArgs, extraArgs });
            for( let i = extraArgs.length - 1; i >= 0; i-- )
                stack.push({ kind: "visit", term: extraArgs[i], ctx });
            for( let i = keptArgs.length - 1; i >= 0; i-- )
                stack.push({ kind: "visit", term: keptArgs[i], ctx });
            continue;
        }

        // afterArgs
        {
            const { term, func, keptArgs, extraArgs } = step;
            // all parameters removed: the body, applied to the arguments of the function it is
            const fn = func.params.length > 0 ? func : func.body;
            const allArgs = keptArgs.concat( extraArgs );
            const newTerm = allArgs.length > 0
                ? _ir_apps( fn, ...(allArgs as [IRTerm, ...IRTerm[]]) )
                : fn;

            const parent = term.parent;
            if( parent ) _modifyChildFromTo( parent, term, newTerm );
            if( term === root ) result = newTerm;
        }
    }
    return result;
}

function filterParamsInplace( params: symbol[], unusedVars: symbol[] ): void
{
    let writeIdx = 0;
    for( let readIdx = 0; readIdx < params.length; readIdx++ )
    {
        const p = params[ readIdx ];
        if( !unusedVars.includes( p ) ) {
            params[ writeIdx ] = p;
            writeIdx++;
        }
    }
    params.length = writeIdx;
}