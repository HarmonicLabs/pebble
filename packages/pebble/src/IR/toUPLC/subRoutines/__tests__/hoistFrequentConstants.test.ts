import { IRApp, _ir_apps } from "../../../IRNodes/IRApp";
import { IRConst } from "../../../IRNodes/IRConst";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { IRNative } from "../../../IRNodes/IRNative";
import { IRVar } from "../../../IRNodes/IRVar";
import type { IRTerm } from "../../../IRTerm";
import { ToUplcCtx } from "../../ctx/ToUplcCtx";
import { Application, UPLCConst } from "@harmoniclabs/uplc";
import { Machine } from "@harmoniclabs/plutus-machine";
import { encodedUplcBitLength } from "../foldClosedConstantsAndReturnRoot";
import { hoistFrequentConstantsAndReturnRoot } from "../hoistFrequentConstantsAndReturnRoot";

describe("hoistFrequentConstantsAndReturnRoot", () => {

    test("hoists repeated multi-byte integer literal and shrinks flat encoding size", () => {
        const x = Symbol("x");
        let body: IRTerm = new IRVar( x );
        for( let i = 0; i < 8; i++ )
        {
            body = _ir_apps( IRNative.addInteger, body, IRConst.int( 896 ) );
        }
        const root = new IRFunc( [ x ], body );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = hoistFrequentConstantsAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        expect( out ).toBeInstanceOf( IRApp );
        expect( encodedUplcBitLength( optUplc ) ).toBeLessThan( encodedUplcBitLength( origUplc ) );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 10 ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 10 ) ) );
        expect( r2.result ).toEqual( r1.result );
    });

    test("does NOT hoist infrequent small integer literals", () => {
        const x = Symbol("x");
        const root = new IRFunc(
            [ x ],
            _ir_apps(
                IRNative.addInteger,
                _ir_apps( IRNative.addInteger, new IRVar( x ), IRConst.int( 1 ) ),
                IRConst.int( 1 )
            )
        );

        const out = hoistFrequentConstantsAndReturnRoot( root );
        expect( out ).toBe( root );
    });

});
