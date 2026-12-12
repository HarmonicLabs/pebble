import { IRApp, _ir_apps } from "../../../IRNodes/IRApp";
import { IRConst } from "../../../IRNodes/IRConst";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { IRNative } from "../../../IRNodes/IRNative";
import { IRVar } from "../../../IRNodes/IRVar";
import type { IRTerm } from "../../../IRTerm";
import { ToUplcCtx } from "../../ctx/ToUplcCtx";
import { Machine } from "@harmoniclabs/plutus-machine";
import { Application, UPLCConst } from "@harmoniclabs/uplc";
import { factorColdBuiltinArgsAndReturnRoot } from "../factorColdBuiltinArgsAndReturnRoot";

describe("factorColdBuiltinArgsAndReturnRoot", () => {

    test("fuses single-head local let-binding into partial builtin application (e.g. modInteger(prod))", () => {
        const x = Symbol("x");
        const prod = Symbol("prod");

        // \x -> let prod = x * 17 in modInteger(prod, 3) + modInteger(prod, 5) + modInteger(prod, 7)
        const root = new IRFunc(
            [ x ],
            new IRApp(
                new IRFunc(
                    [ prod ],
                    _ir_apps(
                        IRNative.addInteger,
                        _ir_apps( IRNative.modInteger, new IRVar( prod ), IRConst.int( 3 ) ),
                        _ir_apps(
                            IRNative.addInteger,
                            _ir_apps( IRNative.modInteger, new IRVar( prod ), IRConst.int( 5 ) ),
                            _ir_apps( IRNative.modInteger, new IRVar( prod ), IRConst.int( 7 ) )
                        )
                    )
                ),
                _ir_apps( IRNative.multiplyInteger, new IRVar( x ), IRConst.int( 17 ) )
            )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = factorColdBuiltinArgsAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 10 ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 10 ) ) );
        expect( r2.result ).toEqual( r1.result );
        expect( ( r2.result as any ).value ).toBe( 4n );
        expect( r2.budgetSpent.cpu ).toBeLessThan( r1.budgetSpent.cpu );
    });

    test("hoists local 1st-arg partial builtin when used >= 3 times alongside other uses", () => {
        const x = Symbol("x");

        // \x -> x + modInteger(x, 3) + modInteger(x, 5) + modInteger(x, 7)
        const root = new IRFunc(
            [ x ],
            _ir_apps(
                IRNative.addInteger,
                new IRVar( x ),
                _ir_apps(
                    IRNative.addInteger,
                    _ir_apps( IRNative.modInteger, new IRVar( x ), IRConst.int( 3 ) ),
                    _ir_apps(
                        IRNative.addInteger,
                        _ir_apps( IRNative.modInteger, new IRVar( x ), IRConst.int( 5 ) ),
                        _ir_apps( IRNative.modInteger, new IRVar( x ), IRConst.int( 7 ) )
                    )
                )
            )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = factorColdBuiltinArgsAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 100 ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 100 ) ) );
        expect( r2.result ).toEqual( r1.result );
        expect( ( r2.result as any ).value ).toBe( 103n );
        expect( r2.budgetSpent.cpu ).toBeLessThan( r1.budgetSpent.cpu );
    });

    test("cold 2nd-arg factoring respects exact +3 CEK step lovelace break-even (skips unprofitable var factoring)", () => {
        const k = Symbol("k");
        const x = Symbol("x");

        // 6 cold 2-arg calls `multiplyInteger(x + i, k)` where `k` is a 12-bit IRVar:
        // 6 * (15 * 1.875 - 3 * 6.9236) = 44.1 lv < defLv (~102 lv) -> MUST NOT factor!
        let expr: IRTerm = _ir_apps(
            IRNative.multiplyInteger,
            _ir_apps( IRNative.addInteger, new IRVar( x ), IRConst.int( 1 ) ),
            new IRVar( k )
        );
        for( let i = 2; i <= 6; i++ )
        {
            expr = _ir_apps(
                IRNative.addInteger,
                expr,
                _ir_apps(
                    IRNative.multiplyInteger,
                    _ir_apps( IRNative.addInteger, new IRVar( x ), IRConst.int( i ) ),
                    new IRVar( k )
                )
            );
        }
        const root = new IRApp(
            new IRFunc( [ k ], new IRFunc( [ x ], expr ) ),
            IRConst.int( 7 )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = factorColdBuiltinArgsAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 10 ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 10 ) ) );
        expect( r2.result ).toEqual( r1.result );
        // Must NOT have added a net-losing `\a -> multiplyInteger(a, k)` wrapper
        expect( r2.budgetSpent.cpu ).toBeLessThanOrEqual( r1.budgetSpent.cpu );
    });

});
