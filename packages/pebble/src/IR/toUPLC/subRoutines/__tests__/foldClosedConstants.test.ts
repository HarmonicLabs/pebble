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
        const innerLam = ( ( out as Case ).continuations[0] as Lambda ).body as Lambda;
        const innerApp = innerLam.body as Application;
        expect( innerApp.arg ).toBeInstanceOf( UPLCConst );
        expect( ( innerApp.arg as UPLCConst ).value ).toBe( 90n );
    });

});
