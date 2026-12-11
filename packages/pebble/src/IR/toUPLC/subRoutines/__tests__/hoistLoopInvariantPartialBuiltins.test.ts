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
        // let helper = \x -> i2bs(4)(x) in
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
                    new IRFunc( [ x ], _ir_apps( new IRVar( i2bs ), IRConst.int( 4 ), new IRVar( x ) ) )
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

});
