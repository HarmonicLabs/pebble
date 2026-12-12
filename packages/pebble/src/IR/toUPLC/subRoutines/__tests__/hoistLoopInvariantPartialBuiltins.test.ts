import { IRApp, _ir_apps } from "../../../IRNodes/IRApp";
import { IRConst } from "../../../IRNodes/IRConst";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { IRNative } from "../../../IRNodes/IRNative";
import { IRVar } from "../../../IRNodes/IRVar";
import type { IRTerm } from "../../../IRTerm";
import { ToUplcCtx } from "../../ctx/ToUplcCtx";
import { Machine } from "@harmoniclabs/plutus-machine";
import { Application, UPLCConst } from "@harmoniclabs/uplc";
import { hoistLoopInvariantPartialBuiltinsAndReturnRoot } from "../hoistLoopInvariantPartialBuiltinsAndReturnRoot";

describe("hoistLoopInvariantPartialBuiltinsAndReturnRoot", () => {

    test("hoists multi-stage partial builtin through let-bound var out of reusable function", () => {
        const i2bs = Symbol("i2bs");
        const helper = Symbol("helper");
        const x = Symbol("x");
        const a = Symbol("a");

        // let i2bs = integerToByteString(false) in
        // let helper = \x -> appendByteString(i2bs(4)(x), i2bs(4)(x + 1)) in
        // \a -> appendByteString(helper(a), appendByteString(helper(a + 1), helper(a + 2)))
        const root = new IRApp(
            new IRFunc(
                [ i2bs ],
                new IRApp(
                    new IRFunc(
                        [ helper ],
                        new IRFunc(
                            [ a ],
                            _ir_apps(
                                IRNative.appendByteString,
                                new IRApp( new IRVar( helper ), new IRVar( a ) ),
                                _ir_apps(
                                    IRNative.appendByteString,
                                    new IRApp( new IRVar( helper ), _ir_apps( IRNative.addInteger, new IRVar( a ), IRConst.int( 1 ) ) ),
                                    new IRApp( new IRVar( helper ), _ir_apps( IRNative.addInteger, new IRVar( a ), IRConst.int( 2 ) ) )
                                )
                            )
                        )
                    ),
                    new IRFunc(
                        [ x ],
                        _ir_apps(
                            IRNative.appendByteString,
                            _ir_apps( new IRVar( i2bs ), IRConst.int( 4 ), new IRVar( x ) ),
                            _ir_apps( new IRVar( i2bs ), IRConst.int( 4 ), _ir_apps( IRNative.addInteger, new IRVar( x ), IRConst.int( 1 ) ) )
                        )
                    )
                )
            ),
            new IRApp( IRNative.integerToByteString, IRConst.bool( false ) )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = hoistLoopInvariantPartialBuiltinsAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 42 ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 42 ) ) );
        expect( r2.result ).toEqual( r1.result );
        // Hoisting `i2bs 4` outside `helper` strictly reduces execution memory & CPU across >= 3 calls
        expect( r2.budgetSpent.mem ).toBeLessThan( r1.budgetSpent.mem );
    });

    test("hoists loop-invariant indexByteString(bs) out of self-passing recursive loop", () => {
        const bs = Symbol("bs");
        const self = Symbol("self");
        const i = Symbol("i");
        const acc = Symbol("acc");

        // \bs -> (\g -> g g 0 0) (\self i acc -> if i >= 4 then acc else self self (i + 1) (acc + indexByteString(bs, i)))
        const g = Symbol("rec");
        const loopBody: IRTerm = new IRFunc(
            [ self, i, acc ],
            _ir_apps(
                IRNative.strictIfThenElse,
                _ir_apps( IRNative.lessThanInteger, new IRVar( i ), IRConst.int( 4 ) ),
                _ir_apps(
                    new IRVar( self ),
                    new IRVar( self ),
                    _ir_apps( IRNative.addInteger, new IRVar( i ), IRConst.int( 1 ) ),
                    _ir_apps(
                        IRNative.addInteger,
                        new IRVar( acc ),
                        _ir_apps( IRNative.indexByteString, new IRVar( bs ), new IRVar( i ) )
                    )
                ),
                new IRVar( acc )
            )
        );
        const root = new IRFunc(
            [ bs ],
            new IRApp(
                new IRFunc( [ g ], _ir_apps( new IRVar( g ), new IRVar( g ), IRConst.int( 0 ), IRConst.int( 0 ) ) ),
                loopBody
            )
        );

        const out = hoistLoopInvariantPartialBuiltinsAndReturnRoot( root );
        // Verify `indexByteString bs` was hoisted outside `loopBody` (wrapped in an outer IRApp(IRFunc))
        const innerApp = ( out as IRFunc ).body as IRApp;
        expect( innerApp.arg ).toBeInstanceOf( IRApp );
        expect( ( ( innerApp.arg as IRApp ).arg as IRApp ).fn ).toBeInstanceOf( IRNative );
    });

    test("does not hoist single-use partial builtins out of 1-shot CPS callbacks inside hot functions", () => {
        const hot = Symbol("hot");
        const cps = Symbol("cps");
        const x = Symbol("x");
        const y = Symbol("y");
        const a = Symbol("a");

        // let hot = \x -> cps(x, \y -> addInteger(x, y)) in
        // \a -> hot(a) + hot(a) + hot(a) + hot(a) + hot(a) + hot(a)
        const callback = new IRFunc(
            [ y ],
            _ir_apps( IRNative.addInteger, new IRVar( x ), new IRVar( y ) )
        );
        const hotFn = new IRFunc(
            [ x ],
            _ir_apps( new IRVar( cps ), new IRVar( x ), callback )
        );
        const calls = [0, 1, 2, 3, 4, 5].map( () => new IRApp( new IRVar( hot ), new IRVar( a ) ) );
        const sumCalls = calls.reduce( ( acc, c ) => _ir_apps( IRNative.addInteger, acc, c ) );
        const root = new IRFunc(
            [ cps, a ],
            new IRApp( new IRFunc( [ hot ], sumCalls ), hotFn )
        );

        const out = hoistLoopInvariantPartialBuiltinsAndReturnRoot( root );
        // `callback` must remain directly passed to `cps`, NOT wrapped in `(\pb -> \y -> pb y) (addInteger x)`
        const outHot = ( ( ( out as IRFunc ).body as IRApp ).arg as IRFunc );
        expect( ( outHot.body as IRApp ).arg ).toBeInstanceOf( IRFunc );
    });

    test("does not hoist single-use partial builtins from 3rd+ lambda of a single-call curried function", () => {
        const helper = Symbol("helper");
        const a = Symbol("a");
        const b = Symbol("b");
        const c = Symbol("c");
        const d = Symbol("d");
        const p = Symbol("p");

        // let helper = \a -> \b -> \c -> \d -> addInteger(multiplyInteger(95232, a), multiplyInteger(12345, b + c + d))
        // in \p -> helper p p p p
        const curried = new IRFunc(
            [ a ],
            new IRFunc(
                [ b ],
                new IRFunc(
                    [ c ],
                    new IRFunc(
                        [ d ],
                        _ir_apps(
                            IRNative.addInteger,
                            _ir_apps( IRNative.multiplyInteger, IRConst.int( 95232 ), new IRVar( a ) ),
                            _ir_apps(
                                IRNative.multiplyInteger,
                                IRConst.int( 12345 ),
                                _ir_apps( IRNative.addInteger, new IRVar( b ), _ir_apps( IRNative.addInteger, new IRVar( c ), new IRVar( d ) ) )
                            )
                        )
                    )
                )
            )
        );
        const root = new IRApp(
            new IRFunc(
                [ helper ],
                new IRFunc( [ p ], _ir_apps( new IRVar( helper ), new IRVar( p ), new IRVar( p ), new IRVar( p ), new IRVar( p ) ) )
            ),
            curried
        );

        const out = hoistLoopInvariantPartialBuiltinsAndReturnRoot( root );
        // Helper is called once -> inner curried lambdas (\c, \d) must NOT be treated as hot factories
        const outHelper = ( out as IRApp ).arg as IRFunc;
        const lamB = outHelper.body as IRFunc;
        const lamC = lamB.body as IRFunc;
        expect( lamC ).toBeInstanceOf( IRFunc );
        expect( lamC.body ).toBeInstanceOf( IRFunc );
    });

    test("does not treat multi-binding curried let-redex lambdas as hot factories", () => {
        const h1 = Symbol("h1");
        const h2 = Symbol("h2");
        const pk = Symbol("pk");
        const msg = Symbol("msg");
        const sig = Symbol("sig");

        // ((\h1 -> \h2 -> \pk msg sig -> addInteger(multiplyInteger(95232, pk), addInteger(h1, h2 + msg + sig))) 1) 2
        const entry = new IRFunc(
            [ pk, msg, sig ],
            _ir_apps(
                IRNative.addInteger,
                _ir_apps( IRNative.multiplyInteger, IRConst.int( 95232 ), new IRVar( pk ) ),
                _ir_apps(
                    IRNative.addInteger,
                    new IRVar( h1 ),
                    _ir_apps( IRNative.addInteger, new IRVar( h2 ), _ir_apps( IRNative.addInteger, new IRVar( msg ), new IRVar( sig ) ) )
                )
            )
        );
        const root = new IRApp(
            new IRApp(
                new IRFunc( [ h1 ], new IRFunc( [ h2 ], entry ) ),
                IRConst.int( 1 )
            ),
            IRConst.int( 2 )
        );

        const out = hoistLoopInvariantPartialBuiltinsAndReturnRoot( root );
        // Neither `\h2` nor `\pk msg sig` should be wrapped in hoisted single-use partial builtins
        const innerApp = ( out as IRApp ).fn as IRApp;
        const lamH1 = innerApp.fn as IRFunc;
        const lamH2 = lamH1.body as IRFunc;
        expect( lamH2 ).toBeInstanceOf( IRFunc );
        expect( lamH2.body ).toBeInstanceOf( IRFunc );
    });

    test("does not treat interleaved curried let-redexes as hot factories", () => {
        const h1 = Symbol("h1");
        const h2 = Symbol("h2");
        const h3 = Symbol("h3");
        const pk = Symbol("pk");
        const msg = Symbol("msg");
        const sig = Symbol("sig");

        // ((((\h1 -> ((\h2 -> \h3 -> \pk msg sig -> multiplyInteger(95232, pk) + h1 + h2 + h3 + msg + sig) 2)) 1) 3))
        const entry = new IRFunc(
            [ pk, msg, sig ],
            _ir_apps(
                IRNative.addInteger,
                _ir_apps( IRNative.multiplyInteger, IRConst.int( 95232 ), new IRVar( pk ) ),
                _ir_apps(
                    IRNative.addInteger,
                    new IRVar( h1 ),
                    _ir_apps(
                        IRNative.addInteger,
                        new IRVar( h2 ),
                        _ir_apps( IRNative.addInteger, new IRVar( h3 ), _ir_apps( IRNative.addInteger, new IRVar( msg ), new IRVar( sig ) ) )
                    )
                )
            )
        );
        const innerLet = new IRApp(
            new IRFunc( [ h2 ], new IRFunc( [ h3 ], entry ) ),
            IRConst.int( 2 )
        );
        const root = new IRApp(
            new IRApp(
                new IRFunc( [ h1 ], innerLet ),
                IRConst.int( 1 )
            ),
            IRConst.int( 3 )
        );

        const out = hoistLoopInvariantPartialBuiltinsAndReturnRoot( root );
        const outerFn = ( ( out as IRApp ).fn as IRApp ).fn as IRFunc;
        const innerApp = outerFn.body as IRApp;
        const lamH2 = innerApp.fn as IRFunc;
        const lamH3 = lamH2.body as IRFunc;
        expect( lamH3 ).toBeInstanceOf( IRFunc );
        expect( lamH3.body ).toBeInstanceOf( IRFunc );
    });

    test("propagates indirect closure call multiplicity through derived partial applications", () => {
        const mk = Symbol("mk");
        const k = Symbol("k");
        const x = Symbol("x");
        const p1 = Symbol("p1");
        const p2 = Symbol("p2");
        const arg = Symbol("arg");

        // let mk = \k -> \x -> addInteger(multiplyInteger(95232, x), k);
        // let p1 = mk(10);
        // let p2 = mk(20);
        // in \arg -> p1(arg) + p1(arg + 1) + p2(arg) + p2(arg + 1)
        const factory = new IRFunc(
            [ k ],
            new IRFunc(
                [ x ],
                _ir_apps(
                    IRNative.addInteger,
                    _ir_apps( IRNative.multiplyInteger, IRConst.int( 95232 ), new IRVar( x ) ),
                    new IRVar( k )
                )
            )
        );
        const body = new IRFunc(
            [ arg ],
            _ir_apps(
                IRNative.addInteger,
                _ir_apps(
                    IRNative.addInteger,
                    new IRApp( new IRVar( p1 ), new IRVar( arg ) ),
                    new IRApp( new IRVar( p1 ), _ir_apps( IRNative.addInteger, new IRVar( arg ), IRConst.int( 1 ) ) )
                ),
                _ir_apps(
                    IRNative.addInteger,
                    new IRApp( new IRVar( p2 ), new IRVar( arg ) ),
                    new IRApp( new IRVar( p2 ), _ir_apps( IRNative.addInteger, new IRVar( arg ), IRConst.int( 1 ) ) )
                )
            )
        );
        const root = new IRApp(
            new IRFunc(
                [ mk ],
                new IRApp(
                    new IRFunc(
                        [ p1 ],
                        new IRApp(
                            new IRFunc( [ p2 ], body ),
                            new IRApp( new IRVar( mk ), IRConst.int( 20 ) )
                        )
                    ),
                    new IRApp( new IRVar( mk ), IRConst.int( 10 ) )
                )
            ),
            factory
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = hoistLoopInvariantPartialBuiltinsAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        // Semantics preserved
        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 3 ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 3 ) ) );
        expect( r2.result ).toEqual( r1.result );
        // `multiplyInteger(95232)` hoisted outside the inner `\x` lambda -> strictly fewer CPU steps!
        expect( r2.budgetSpent.cpu ).toBeLessThan( r1.budgetSpent.cpu );
    });

});
