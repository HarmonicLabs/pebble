import { Application, Builtin, Case, Constr, Lambda, UPLCConst, UPLCVar } from "@harmoniclabs/uplc";
import { Machine } from "@harmoniclabs/plutus-machine";
import { encodedUplcBitLength, foldClosedConstantsAndReturnRoot } from "../foldClosedConstantsAndReturnRoot";

describe("foldClosedConstantsAndReturnRoot", () => {

    test("folds closed arithmetic redex when result encodes smaller", () => {
        const redex = new Application(
            new Application( Builtin.addInteger, UPLCConst.int( 100 ) ),
            UPLCConst.int( 200 )
        );
        const term = new Lambda(
            new Application(
                new Application( Builtin.addInteger, new UPLCVar( 0 ) ),
                redex
            )
        );
        const beforeBits = encodedUplcBitLength( term );

        const out = foldClosedConstantsAndReturnRoot( term ) as Lambda;
        const app = out.body as Application;
        expect( app.arg ).toBeInstanceOf( UPLCConst );
        expect( ( app.arg as UPLCConst ).value ).toBe( 300n );
        expect( encodedUplcBitLength( out ) ).toBeLessThan( beforeBits );
    });

    test("drops dead pure top-level spine binding", () => {
        const term = new Application(
            new Lambda( UPLCConst.int( 99 ) ),
            new Application(
                new Application( Builtin.addInteger, UPLCConst.int( 10 ) ),
                UPLCConst.int( 20 )
            )
        );

        const out = foldClosedConstantsAndReturnRoot( term );
        expect( out ).toBeInstanceOf( UPLCConst );
        expect( ( out as UPLCConst ).value ).toBe( 99n );
        expect( Machine.eval( out ).result ).toEqual( Machine.eval( term ).result );
    });

    test("inlines single-use closed top-level binding when smaller and preserves semantics", () => {
        const term = new Application(
            new Lambda(
                new Lambda(
                    new Application(
                        new Application( Builtin.addInteger, new UPLCVar( 0 ) ),
                        new UPLCVar( 1 )
                    )
                )
            ),
            new Application(
                new Application( Builtin.addInteger, UPLCConst.int( 1000 ) ),
                UPLCConst.int( 234 )
            )
        );
        const beforeBits = encodedUplcBitLength( term );
        const evalOrig = Machine.eval( new Application( term.clone(), UPLCConst.int( 5 ) ) );

        const out = foldClosedConstantsAndReturnRoot( term ) as Lambda;
        expect( out ).toBeInstanceOf( Lambda );
        const evalFolded = Machine.eval( new Application( out, UPLCConst.int( 5 ) ) );
        expect( evalFolded.result ).toEqual( evalOrig.result );
        expect( encodedUplcBitLength( out ) ).toBeLessThan( beforeBits );
    });

    test("uses closed Case-Constr spine values to fold downstream redexes", () => {
        const term = new Case(
            new Constr( 0, [
                new Application(
                    new Application( Builtin.addInteger, UPLCConst.int( 10 ) ),
                    UPLCConst.int( 20 )
                )
            ]),
            [
                new Lambda(
                    new Lambda(
                        new Application(
                            new Application( Builtin.addInteger, new UPLCVar( 0 ) ),
                            new Application(
                                new Application( Builtin.multiplyInteger, new UPLCVar( 1 ) ),
                                UPLCConst.int( 3 )
                            )
                        )
                    )
                )
            ]
        );
        const evalOrig = Machine.eval( new Application( term.clone(), UPLCConst.int( 5 ) ) );

        const out = foldClosedConstantsAndReturnRoot( term );
        const evalFolded = Machine.eval( new Application( out, UPLCConst.int( 5 ) ) );
        expect( evalFolded.result ).toEqual( evalOrig.result );
        // Folding `v1 * 3` -> `90` leaves the Case-Constr binding dead, so the wrapper is pruned too
        expect( out ).toBeInstanceOf( Lambda );
        const innerApp = ( out as Lambda ).body as Application;
        expect( innerApp.arg ).toBeInstanceOf( UPLCConst );
        expect( ( innerApp.arg as UPLCConst ).value ).toBe( 90n );
    });

    test("shares identical closed ByteString values across distinct expressions via UPLCVar", () => {
        // let a = replicateByte 32 0 in
        // let b = appendByteString (replicateByte 16 0) (replicateByte 16 0) in
        // appendByteString a b
        const zeros32 = new Application(
            new Application( Builtin.replicateByte, UPLCConst.int( 32 ) ),
            UPLCConst.int( 0 )
        );
        const zeros16 = new Application(
            new Application( Builtin.replicateByte, UPLCConst.int( 16 ) ),
            UPLCConst.int( 0 )
        );
        const zeros32Alt = new Application(
            new Application( Builtin.appendByteString, zeros16 ),
            zeros16.clone()
        );
        const term = new Application(
            new Lambda(
                new Application(
                    new Lambda(
                        new Application(
                            new Application( Builtin.appendByteString, new UPLCVar( 1 ) ),
                            new UPLCVar( 0 )
                        )
                    ),
                    zeros32Alt
                )
            ),
            zeros32
        );

        const origEval = Machine.eval( term.clone() );
        const out = foldClosedConstantsAndReturnRoot( term );
        const optEval = Machine.eval( out );

        expect( optEval.result ).toEqual( origEval.result );
        expect( optEval.budgetSpent.cpu ).toBeLessThan( origEval.budgetSpent.cpu );
        expect( optEval.budgetSpent.mem ).toBeLessThan( origEval.budgetSpent.mem );
    });

    test("derives complemented closed ByteString via complementByteString of binding in scope", () => {
        // let z = replicateByte 64 0 in
        // let ones = appendByteString (replicateByte 32 255) (replicateByte 32 255) in
        // appendByteString z ones
        const z = new Application(
            new Application( Builtin.replicateByte, UPLCConst.int( 64 ) ),
            UPLCConst.int( 0 )
        );
        const ff32 = new Application(
            new Application( Builtin.replicateByte, UPLCConst.int( 32 ) ),
            UPLCConst.int( 255 )
        );
        const ones64 = new Application(
            new Application( Builtin.appendByteString, ff32 ),
            ff32.clone()
        );
        const term = new Application(
            new Lambda(
                new Application(
                    new Lambda(
                        new Application(
                            new Application( Builtin.appendByteString, new UPLCVar( 1 ) ),
                            new UPLCVar( 0 )
                        )
                    ),
                    ones64
                )
            ),
            z
        );

        const origEval = Machine.eval( term.clone() );
        const out = foldClosedConstantsAndReturnRoot( term );
        const optEval = Machine.eval( out );

        expect( optEval.result ).toEqual( origEval.result );
        expect( optEval.budgetSpent.mem ).toBeLessThan( origEval.budgetSpent.mem );
    });

    test("extraByteBudget: Infinity folds larger generated ByteString constants and prunes dead intermediates", () => {
        // let a = replicateByte 64 170 in
        // let b = appendByteString a a in
        // \x -> xorByteString False x b
        const a = new Application(
            new Application( Builtin.replicateByte, UPLCConst.int( 64 ) ),
            UPLCConst.int( 170 )
        );
        const b = new Application(
            new Application( Builtin.appendByteString, new UPLCVar( 0 ) ),
            new UPLCVar( 0 )
        );
        const body = new Lambda(
            new Application(
                new Application(
                    new Application( Builtin.xorByteString, UPLCConst.bool( false ) ),
                    new UPLCVar( 0 )
                ),
                new UPLCVar( 1 )
            )
        );
        const term = new Application(
            new Lambda(
                new Application(
                    new Lambda( body ),
                    b
                )
            ),
            a
        );

        const input = UPLCConst.byteString( new Uint8Array( 128 ).fill( 0x55 ) );
        const origEval = Machine.eval( new Application( term.clone(), input.clone() ) );

        // Default (extraByteBudget: 0) must not expand into a 128-byte literal
        const compact = foldClosedConstantsAndReturnRoot( term.clone() );
        expect( encodedUplcBitLength( compact ) ).toBeLessThanOrEqual( encodedUplcBitLength( term ) );

        // Unlimited extraByteBudget folds all the way into a single literal inside the lambda
        const fast = foldClosedConstantsAndReturnRoot( term.clone(), { extraByteBudget: Number.POSITIVE_INFINITY } );
        expect( fast ).toBeInstanceOf( Lambda );
        const fastEval = Machine.eval( new Application( fast, input.clone() ) );
        expect( fastEval.result ).toEqual( origEval.result );
        expect( fastEval.budgetSpent.mem ).toBeLessThan( origEval.budgetSpent.mem );
        expect( fastEval.budgetSpent.cpu ).toBeLessThan( origEval.budgetSpent.cpu );
    });

});
