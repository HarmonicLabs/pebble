import { TirBoolT, TirIntT } from "../../../compiler/tir/types/TirNativeType";
import { equalIrHash } from "../../IRHash";
import { _ir_apps } from "../../IRNodes/IRApp";
import { IRCase } from "../../IRNodes/IRCase";
import { IRConst } from "../../IRNodes/IRConst";
import { IRFunc } from "../../IRNodes/IRFunc";
import { IRHoisted } from "../../IRNodes/IRHoisted";
import { IRLetted } from "../../IRNodes/IRLetted";
import { IRNative } from "../../IRNodes/IRNative";
import { IRNativeTag } from "../../IRNodes/IRNative/IRNativeTag";
import { IRVar } from "../../IRNodes/IRVar";
import { IRTerm } from "../../IRTerm";
import { _modifyChildFromTo } from "../_internal/_modifyChildFromTo";
import { compileWork } from "../_internal/compileWorkCounters";
import { getApplicationTerms } from "../utils/getApplicationTerms";
import { inheritRange, irMeta } from "../../sourceMap/irRanges";
import { prependTracePoints } from "../../sourceMap/irTraces";
import type { IRTracePoint } from "../../IRNodes/BaseIRMetadata";
import { _compTimeDropN } from "./_comptimeDropN";
import { hoisted_isZero, hoisted_length, hoisted_not } from "./replaceNatives/nativeToIR";
import { derivedSymbol } from "../../utils/derivedSymbol";

/**
 * The variables for the head and the tail of a list, where a test of the list (`site`) becomes
 * a `case` on it.
 *
 * They are the ones of that test, not new ones: a function called twice is twice in the tree,
 * and its two copies must be rewritten into the same term or they are no longer recognized as
 * one function, and are compiled once each (see `derivedSymbol`).
 */
function headAndTailOf( site: IRTerm ): [ head: symbol, tail: symbol ]
{
    const hash = site.hash;
    return [ derivedSymbol( "_h", hash ), derivedSymbol( "_t", hash ) ];
}

export function rewriteNativesAppliedToConstantsAndReturnRoot( term: IRTerm ): IRTerm
{
    // traverse the tree, find applications of natives to constants
    // and replace them with the optimized equivalent

    
    // WORKLIST: `pop()` from the back + `unshift()` at the front is a plain
    // FIFO queue — but `unshift` moves EVERY queued element, making the walk
    // quadratic in tree size. Measured on a 6.6 kB validator: 630k steps
    // against a worklist peaking at 11.5k entries = 5.5 BILLION element
    // moves in a single call, and this pass alone was 44% of a 4.7-minute
    // compile. Same queue, same visit order, O(1) per operation: append at
    // the tail and advance a head index (children are appended in reverse,
    // which is the order the old `unshift`+`pop` pair consumed them in).
    // The consumed prefix is deliberately NOT reclaimed: total pushes are
    // linear in program size, so the array stays the same order of magnitude
    // as the IR tree, and compacting would reintroduce bulk front-moves.
    const queue: IRTerm[] = [ term ];
    let head = 0;
    function enqueueChildren( cs: IRTerm[] ): void {
        compileWork.worklistPushes += cs.length;
        for( let i = cs.length - 1; i >= 0; i-- ) queue.push( cs[i] );
    }
    function modifyTermAndPushToReprocess( current: IRTerm, newTerm: IRTerm ): void {
        const parent = current.parent;
        if( parent ) {
            _modifyChildFromTo( parent, current, newTerm );
        } else if( current === term ) {
            term = newTerm;
            term.parent = undefined;
        } else {
            // `current` has no parent and is NOT the root: it is a STALE
            // node of a subtree an earlier rewrite already replaced (the
            // stack keeps queued descendants of replaced terms). rewriting
            // it would CLOBBER the root with a detached fragment — the
            // whole program silently became one of these fragments (e.g. a
            // bare unbound `IRVar`). ignore it.
            return;
        }
        compileWork.worklistPushes++;
        queue.push( newTerm ); // reprocess new term for further optimizations (if any)
    }

    while( head < queue.length )
    {
        compileWork.nodeVisits++;
        const current = queue[ head++ ];
        // skip stale nodes of already-replaced subtrees (see above)
        if( current !== term && current.parent === undefined ) continue;
        // const parent = current.parent;
        const appTerms = getApplicationTerms( current );

        if( !appTerms ) {
            enqueueChildren( current.children() );
            continue;
        }

        const { func, args } = appTerms;
        const [ fstArg, ...restArgs ] = args;
        const preserveTraces = ( next: IRTerm ): IRTerm => {
            prependTracePoints( next, irMeta( current ).tracePoints ?? undefined );
            return next;
        };

        if(
            isId( func )
            && restArgs.length === 0
        ) {
            modifyTermAndPushToReprocess( current, fstArg );
            continue;
        }

        if( func instanceof IRNative )
        {
            const tag = func.tag;

            if(
                tag === IRNativeTag.strictIfThenElse
                && restArgs.length === 2
            ) {
                const conditionArg = fstArg;
                const condtionAppTerms = getApplicationTerms( conditionArg );
                if( !condtionAppTerms )
                {
                    const boolValue = getConstBool( conditionArg );
                    if( typeof boolValue === "boolean" ) {
                        const newTerm = boolValue ? restArgs[0] : restArgs[1];
                        modifyTermAndPushToReprocess( current, newTerm );
                        continue;
                    }

                    enqueueChildren( current.children() ); // normal processing
                    continue;
                }
    
                const { func: condFunc, args: condArgs } = condtionAppTerms;
                const thenArg = restArgs[0];
                const elseArg = restArgs[1];
    
                if(
                    isNot( condFunc )
                    && condArgs.length === 1
                ) {
                    // replace with swapped branches
                    const newTerm = _ir_apps(
                        IRNative.strictIfThenElse,
                        rebuiltCondition( condArgs[0], conditionArg, true ),
                        elseArg,
                        thenArg
                    );
    
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
                else if(
                    isLessThanOrEqualInteger( condFunc )
                    && condArgs.length === 2
                ) {
                    const [ lhs, rhs ] = condArgs;
                    const lhsInt = getConstInt( lhs );
                    const rhsInt = getConstInt( rhs );
                    
                    if( typeof lhsInt === "bigint" && typeof rhsInt === "bigint" ) {
                        // replace with constant
                        const newTerm = ( lhsInt <= rhsInt ) ? thenArg : elseArg;
                        modifyTermAndPushToReprocess( current, newTerm );
                        continue;
                    }
                    else if( typeof lhsInt === "bigint" ) {
                        const newTerm = _ir_apps(
                            IRNative.strictIfThenElse,
                            rebuiltCondition( _ir_apps(
                                new IRHoisted(
                                    _ir_apps(
                                        IRNative.lessThanEqualInteger,
                                        lhs
                                    )
                                ),
                                rhs
                            ), conditionArg, false ),
                            thenArg,
                            elseArg
                        );
                        modifyTermAndPushToReprocess( current, newTerm );
                        continue;
                    }
                    else if( typeof rhsInt === "bigint" ) {
                        const newTerm = _ir_apps(
                            IRNative.strictIfThenElse,
                            rebuiltCondition( _ir_apps(
                                new IRHoisted(
                                    _ir_apps(
                                        IRNative.lessThanInteger,
                                        rhs,
                                    )
                                ),
                                lhs
                            ), conditionArg, true ),
                            elseArg,
                            thenArg
                        );
                        modifyTermAndPushToReprocess( current, newTerm );
                        continue;
                    }
                }
                else if(
                    isLessThanInteger( condFunc )
                    && condArgs.length === 2
                ) {
                    const [ lhs, rhs ] = condArgs;
                    const lhsInt = getConstInt( lhs );
                    const rhsInt = getConstInt( rhs );
                    
                    if( typeof lhsInt === "bigint" && typeof rhsInt === "bigint" ) {
                        // replace with constant
                        const newTerm = ( lhsInt < rhsInt ) ? thenArg : elseArg;
                        modifyTermAndPushToReprocess( current, newTerm );
                        continue;
                    }
                    else if( typeof lhsInt === "bigint" ) {
                        const newTerm = _ir_apps(
                            IRNative.strictIfThenElse,
                            rebuiltCondition( _ir_apps(
                                new IRHoisted(
                                    _ir_apps(
                                        IRNative.lessThanInteger,
                                        lhs
                                    )
                                ),
                                rhs
                            ), conditionArg, false ),
                            thenArg,
                            elseArg
                        );
                        modifyTermAndPushToReprocess( current, newTerm );
                        continue;
                    }
                    else if( typeof rhsInt === "bigint" ) {
                        const newTerm = _ir_apps(
                            IRNative.strictIfThenElse,
                            rebuiltCondition( _ir_apps(
                                new IRHoisted(
                                    _ir_apps(
                                        IRNative.lessThanEqualInteger,
                                        rhs,
                                    )
                                ),
                                lhs
                            ), conditionArg, true ),
                            elseArg,
                            thenArg
                        );
                        modifyTermAndPushToReprocess( current, newTerm );
                        continue;
                    }
                }
                else if(
                    isEqualsZero( condFunc )
                    && condArgs.length === 1
                ) {
                    const equalZeroArg = condArgs[0];
                    const equalZeroArgAppTerms = getApplicationTerms( equalZeroArg );
                    if( !equalZeroArgAppTerms ) {
                        // standard continuation
                        enqueueChildren( current.children() );
                        continue;
                    }

                    const { func: eqZeroArgFunc, args: eqZeroArgArgs } = equalZeroArgAppTerms;
                    if(
                        isListLength( eqZeroArgFunc )
                        && eqZeroArgArgs.length === 1
                    ) {
                        const listTerm = eqZeroArgArgs[0];
                        // if( list.length() === 0 ) thenArg else elseArg
                        //   →  case list of cons _h _t -> elseArg ; nil -> thenArg
                        const [ dh, dt ] = headAndTailOf( current );
                        const newTerm = new IRCase(
                            listTerm,
                            [
                                new IRFunc( [ dh, dt ], elseArg ),
                                thenArg
                            ]
                        );
                        prependTracePoints( newTerm, valueIndependentTracePoints( conditionArg ) );
                        modifyTermAndPushToReprocess( current, newTerm );
                        continue;
                    }

                    // standard continuation
                    enqueueChildren( current.children() );
                    continue;
                } // if( x.length() === 0 )
                else if (
                    isNullList( condFunc )
                    && condArgs.length === 1
                ) {
                    const listTerm = condArgs[0];
                    // if( nullList(list) ) thenArg else elseArg
                    //   →  case list of cons _h _t -> elseArg ; nil -> thenArg
                    const [ dh, dt ] = headAndTailOf( current );
                    const newTerm = new IRCase(
                        listTerm,
                        [
                            new IRFunc( [ dh, dt ], elseArg ),
                            thenArg
                        ]
                    );
                    prependTracePoints( newTerm, valueIndependentTracePoints( conditionArg ) );
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                } // if( x.isEmpty() )
            } // strictIfThenElse

            else if(
                tag === IRNativeTag.equalsInteger
                && restArgs.length === 1
            ) {
                const sndArg = restArgs[0];
                const fstInt = getConstInt( fstArg );
                const sndInt = getConstInt( sndArg );
    
                if( fstInt === BigInt( 0 ) ) {
                    // replace as `isZero( sndArg )`
                    const newTerm = _ir_apps(
                        IRNative._isZero,
                        sndArg 
                    );
    
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
                else if( sndInt === BigInt( 0 ) ) {
                    // replace as `isZero( fstArg )`
                    const newTerm = _ir_apps(
                        IRNative._isZero,
                        fstArg 
                    );
    
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
                else if( typeof fstInt === "bigint" && typeof sndInt === "bigint" ) {
                    // replace as constant
                    const newTerm = IRConst.bool( fstInt === sndInt );
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
                else if( typeof fstInt === "bigint" ) {
                    const newTerm = _ir_apps(
                        new IRHoisted(
                            _ir_apps(
                                IRNative.equalsInteger,
                                fstArg
                            )
                        ),
                        sndArg 
                    );
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
                else if( typeof sndInt === "bigint" ) {
                    const newTerm = _ir_apps(
                        new IRHoisted(
                            _ir_apps(
                                IRNative.equalsInteger,
                                sndArg
                            )
                        ),
                        fstArg 
                    );
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
            } // equalsInteger
            else if(
                tag === IRNativeTag.addInteger
                && restArgs.length === 1
            ) {
                const sndArg = restArgs[0];
                const fstInt = getConstInt( fstArg );
                const sndInt = getConstInt( sndArg );
    
                if( fstInt === BigInt( 1 ) ) {
                    // replace as `incr( sndArg )`
                    const newTerm = _ir_apps(
                        IRNative._increment,
                        sndArg 
                    );
    
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
                else if( sndInt === BigInt( 1 ) ) {
                    // replace as `incr( fstArg )`
                    const newTerm = _ir_apps(
                        IRNative._increment,
                        fstArg 
                    );
    
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
                else if( typeof fstInt === "bigint" && typeof sndInt === "bigint" ) {
                    // replace as constant
                    const newTerm = IRConst.int( fstInt + sndInt );
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
                else if( typeof fstInt === "bigint" ) {
                    const newTerm = _ir_apps(
                        new IRHoisted(
                            _ir_apps(
                                IRNative.addInteger,
                                fstArg
                            )
                        ),
                        sndArg 
                    );
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
                else if( typeof sndInt === "bigint" ) {
                    const newTerm = _ir_apps(
                        new IRHoisted(
                            _ir_apps(
                                IRNative.addInteger,
                                sndArg
                            )
                        ),
                        fstArg 
                    );
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
            } // addInteger
            else if(
                tag === IRNativeTag.subtractInteger
                && restArgs.length === 1
            ) {
                const sndArg = restArgs[0];
                const fstInt = getConstInt( fstArg );
                const sndInt = getConstInt( sndArg );

                if( typeof fstInt === "bigint" && typeof sndInt === "bigint" ) {
                    modifyTermAndPushToReprocess( current, IRConst.int( fstInt - sndInt ) );
                    continue;
                }
                else if( sndInt === BigInt( 1 ) ) {
                    // replace as `decr( fstArg )`
                    const newTerm = _ir_apps(
                        IRNative._decrement,
                        fstArg 
                    );
    
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
                else if( typeof sndInt === "bigint" ) {
                    const newTerm = _ir_apps(
                        new IRHoisted(
                            _ir_apps(
                                IRNative.addInteger,
                                IRConst.int( -sndInt )
                            )
                        ),
                        fstArg
                    );
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
            } // subtractInteger
            else if(
                tag === IRNativeTag.multiplyInteger
                && restArgs.length === 1
                && !( irMeta( current ).tracePoints?.length )
            ) {
                const sndArg = restArgs[0];
                const fstInt = getConstInt( fstArg );
                const sndInt = getConstInt( sndArg );

                if( typeof fstInt === "bigint" && typeof sndInt === "bigint" ) {
                    modifyTermAndPushToReprocess( current, preserveTraces( IRConst.int( fstInt * sndInt ) ) );
                    continue;
                }
                else if( typeof fstInt === "bigint" ) {
                    const newTerm = preserveTraces( _ir_apps(
                        new IRHoisted(
                            _ir_apps(
                                IRNative.multiplyInteger,
                                fstArg
                            )
                        ),
                        sndArg
                    ) );
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
                else if( typeof sndInt === "bigint" ) {
                    const newTerm = preserveTraces( _ir_apps(
                        new IRHoisted(
                            _ir_apps(
                                IRNative.multiplyInteger,
                                sndArg
                            )
                        ),
                        fstArg
                    ) );
                    modifyTermAndPushToReprocess( current, newTerm );
                    continue;
                }
            } // multiplyInteger
            else if(
                tag === IRNativeTag.strictChooseList
                && restArgs.length === 2
            ) {
                // strictChooseList list caseNil caseCons
                //   →  case list of (λ_h _t → caseCons) | caseNil
                // IRCase branches are naturally lazy, so wrapping caseNil/
                // caseCons in delay/force is unnecessary at the call site.
                const listTerm = fstArg;
                const caseNil  = restArgs[0];
                const caseCons = restArgs[1];
                const [ dh, dt ] = headAndTailOf( current );
                const newTerm = new IRCase(
                    listTerm,
                    [
                        new IRFunc( [ dh, dt ], caseCons ),
                        caseNil
                    ]
                );
                modifyTermAndPushToReprocess( current, newTerm );
                continue;
            }
        }

        // only optimizations if first argument is constant after this point
        if(!( fstArg instanceof IRConst )) {
            enqueueChildren( current.children() );
            continue;
        }

        if(
            isDropList( func )
            && (
                typeof fstArg.value === "bigint"
                || typeof fstArg.value === "number"
            )
        ) {
            const newTerm = restArgs.length >= 1 ? _ir_apps(
                _compTimeDropN( fstArg.value ),
                ...(restArgs as [ IRTerm, ...IRTerm[] ]),
            ) : _compTimeDropN( fstArg.value );

            modifyTermAndPushToReprocess( current, newTerm );
            continue;
        }

        // const tsEnsureExhaustiveCheck: never = func;
        enqueueChildren( current.children() );
    }

    return term;
}

function isDropList( term: IRTerm ): boolean
{
    while(
        term instanceof IRHoisted
        || term instanceof IRLetted
    ) {
        if( term instanceof IRHoisted ) term = term.hoisted;
        else if( term instanceof IRLetted ) term = term.value;
    }
    return (
        term instanceof IRNative
        && term.tag === IRNativeTag.dropList
    )
}

function isId( term: IRTerm ): boolean
{
    while(
        term instanceof IRHoisted
        || term instanceof IRLetted
    ) {
        if( term instanceof IRHoisted ) term = term.hoisted;
        else if( term instanceof IRLetted ) term = term.value;
    }
    return (
        (
            term instanceof IRNative
            && term.tag === IRNativeTag._id
        ) || (
            term instanceof IRFunc
            && term.params.length === 1
            && term.body instanceof IRVar
            && term.body.name === term.params[0]
        )
    );
}

function isNot( term: IRTerm ): boolean
{
    while(
        term instanceof IRHoisted
        || term instanceof IRLetted
    ) {
        if( term instanceof IRHoisted ) term = term.hoisted;
        else if( term instanceof IRLetted ) term = term.value;
    }
    return (
        term instanceof IRNative
        && term.tag === IRNativeTag._not
    ) || (
        equalIrHash( hoisted_not.hoisted.hash, term.hash )
    );
}

function isNullList( term: IRTerm ): boolean
{
    while(
        term instanceof IRHoisted
        || term instanceof IRLetted
    ) {
        if( term instanceof IRHoisted ) term = term.hoisted;
        else if( term instanceof IRLetted ) term = term.value;
    }
    return (
        term instanceof IRNative
        && term.tag === IRNativeTag.nullList
    );
}

function isEqualsZero( term: IRTerm ): boolean
{
    while(
        term instanceof IRHoisted
        || term instanceof IRLetted
    ) {
        if( term instanceof IRHoisted ) term = term.hoisted;
        else if( term instanceof IRLetted ) term = term.value;
    }
    return (
        term instanceof IRNative
        && term.tag === IRNativeTag._isZero
    ) || (
        equalIrHash( hoisted_isZero.hash, term.hash )
    );
}

function isLessThanOrEqualInteger( term: IRTerm ): boolean
{
    while(
        term instanceof IRHoisted
        || term instanceof IRLetted
    ) {
        if( term instanceof IRHoisted ) term = term.hoisted;
        else if( term instanceof IRLetted ) term = term.value;
    }
    return (
        term instanceof IRNative
        && term.tag === IRNativeTag.lessThanEqualInteger
    );
}

function isLessThanInteger( term: IRTerm ): boolean
{
    while(
        term instanceof IRHoisted
        || term instanceof IRLetted
    ) {
        if( term instanceof IRHoisted ) term = term.hoisted;
        else if( term instanceof IRLetted ) term = term.value;
    }
    return (
        term instanceof IRNative
        && term.tag === IRNativeTag.lessThanInteger
    );
}

function isListLength( term: IRTerm ): boolean
{
    while(
        term instanceof IRHoisted
        || term instanceof IRLetted
    ) {
        if( term instanceof IRHoisted ) term = term.hoisted;
        else if( term instanceof IRLetted ) term = term.value;
    }
    return (
        term instanceof IRNative
        && term.tag === IRNativeTag._length
    ) || equalIrHash( hoisted_length.hash, term.hash );
}

function getConstInt( term: IRTerm ): bigint | undefined
{
    if(
        term instanceof IRConst
        && term.type instanceof TirIntT
        && typeof term.value === "bigint"
    ) return term.value;

    return undefined;
}
// function isConstIntOne( term: IRTerm ): boolean
// {
//     return (
//         term instanceof IRConst
//         && term.type instanceof TirIntT
//         && term.value === BigInt( 1 )
//     );
// }

function getConstBool( term: IRTerm ): boolean | undefined
{
    if(
        term instanceof IRConst
        && term.type instanceof TirBoolT
        && typeof term.value === "boolean"
    ) return term.value;

    return undefined;
}

/**
 * `rebuilt` takes the place of `cond`, the condition of an if-then-else: it computes the same
 * truth value, or (`inverted`, the branches were swapped) the opposite one. It stands for what
 * `cond` stood for in the source map; inverted, an assert's condition is marked negated (true
 * when the assert fails), and a removed trace printed when it is false prints when it is true.
 */
function rebuiltCondition( rebuilt: IRTerm, cond: IRTerm, inverted: boolean ): IRTerm
{
    if( rebuilt === cond ) return rebuilt;
    const from = irMeta( cond );
    const negatedAssert = inverted && from.assertCond !== undefined ? !from.assertNegated : undefined;
    const points = inverted ? from.tracePoints?.map( negatedPoint ) : undefined;
    if( inverted ) from.tracePoints = undefined;
    inheritRange( rebuilt, cond );
    const to = irMeta( rebuilt );
    if( negatedAssert !== undefined && to.assertCond !== undefined ) to.assertNegated = negatedAssert ? true : undefined;
    prependTracePoints( rebuilt, points );
    return rebuilt;
}

/** a trace point of a condition, on the condition negated */
function negatedPoint( p: IRTracePoint ): IRTracePoint
{
    if( p.when === 1 ) return { ...p, when: 4 };
    if( p.when === 4 ) return { ...p, when: 1 };
    return p;
}

/**
 * the removed traces on `cond` that print whatever it computes: a condition turned into a `case`
 * on a list has no value left to be false (its assert's `error` prints the message)
 */
function valueIndependentTracePoints( cond: IRTerm ): IRTracePoint[] | undefined
{
    return irMeta( cond ).tracePoints?.filter( p => p.when !== 1 && p.when !== 4 );
}
