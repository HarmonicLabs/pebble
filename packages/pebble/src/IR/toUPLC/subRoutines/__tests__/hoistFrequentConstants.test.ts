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

    test("uses exact 26-bit flat size for 2-byte ints (hoists at 4 uses) and 18-bit size for 1-byte ints (hoists at 12 uses)", () => {
        // 2-byte int `6800` (26 bits inline) at 4 uses: saving = (26 - 12) * 4 - (26 + 8) = 22 >= 16 -> hoisted
        const x = Symbol("x");
        let body2b: IRTerm = new IRVar( x );
        for( let i = 0; i < 4; i++ )
        {
            body2b = _ir_apps( IRNative.addInteger, body2b, IRConst.int( 6800 ) );
        }
        const root2b = new IRFunc( [ x ], body2b );
        const orig2b = ToUplcCtx.root().convert( root2b.clone() );
        const out2b = hoistFrequentConstantsAndReturnRoot( root2b );
        const opt2b = ToUplcCtx.root().convert( out2b );
        expect( out2b ).toBeInstanceOf( IRApp );
        expect( encodedUplcBitLength( opt2b ) ).toBeLessThan( encodedUplcBitLength( orig2b ) );

        // 1-byte int `4` (18 bits inline) at 12 uses -> hoisted globally
        const y = Symbol("y");
        let body1b: IRTerm = new IRVar( y );
        for( let i = 0; i < 12; i++ )
        {
            body1b = _ir_apps( IRNative.addInteger, body1b, IRConst.int( 4 ) );
        }
        const root1b = new IRFunc( [ y ], body1b );
        const orig1b = ToUplcCtx.root().convert( root1b.clone() );
        const out1b = hoistFrequentConstantsAndReturnRoot( root1b );
        const opt1b = ToUplcCtx.root().convert( out1b );
        expect( out1b ).toBeInstanceOf( IRApp );
        expect( encodedUplcBitLength( opt1b ) ).toBeLessThan( encodedUplcBitLength( orig1b ) );
        const r1 = Machine.eval( new Application( orig1b, UPLCConst.int( 5 ) ) );
        const r2 = Machine.eval( new Application( opt1b, UPLCConst.int( 5 ) ) );
        expect( r2.result ).toEqual( r1.result );
    });

});
