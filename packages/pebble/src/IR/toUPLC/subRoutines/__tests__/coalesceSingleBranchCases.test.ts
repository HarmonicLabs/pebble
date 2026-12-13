import { IRApp, _ir_apps } from "../../../IRNodes/IRApp";
import { IRCase } from "../../../IRNodes/IRCase";
import { IRConst } from "../../../IRNodes/IRConst";
import { IRConstr } from "../../../IRNodes/IRConstr";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { IRNative } from "../../../IRNodes/IRNative";
import { IRVar } from "../../../IRNodes/IRVar";
import type { IRTerm } from "../../../IRTerm";
import { ToUplcCtx } from "../../ctx/ToUplcCtx";
import { Machine } from "@harmoniclabs/plutus-machine";
import { Application, UPLCConst } from "@harmoniclabs/uplc";
import { coalesceSingleBranchCasesAndReturnRoot } from "../coalesceSingleBranchCasesAndReturnRoot";
import { _debug_assertClosedIR } from "../../../utils/isClosedIRTerm";

function letBind( sym: symbol, val: IRTerm, body: IRTerm ): IRApp
{
    return new IRApp( new IRFunc( [ sym ], body ), val );
}

function countCases( root: IRTerm ): number
{
    let n = 0;
    const st: IRTerm[] = [ root ];
    while( st.length > 0 )
    {
        const t = st.pop()!;
        if( t instanceof IRCase ) n++;
        st.push( ...t.children() );
    }
    return n;
}

describe("coalesceSingleBranchCasesAndReturnRoot", () => {

    test("coalesces repeated single-branch field extractions on the same IRVar into one IRCase", () => {
        const pair = Symbol("pair");
        const x = Symbol("x");
        const a1 = Symbol("a1"), b1 = Symbol("b1");
        const a2 = Symbol("a2"), b2 = Symbol("b2");

        // \x ->
        //   let pair = Constr 0 [x, x + 1]
        //   in (case pair of [\a1 b1 -> a1]) + (case pair of [\a2 b2 -> b2])
        const root = new IRFunc(
            [ x ],
            letBind(
                pair,
                new IRConstr( 0, [
                    new IRVar( x ),
                    _ir_apps( IRNative.addInteger, new IRVar( x ), IRConst.int( 1 ) )
                ]),
                _ir_apps(
                    IRNative.addInteger,
                    new IRCase( new IRVar( pair ), [ new IRFunc( [ a1, b1 ], new IRVar( a1 ) ) ] ),
                    new IRCase( new IRVar( pair ), [ new IRFunc( [ a2, b2 ], new IRVar( b2 ) ) ] )
                )
            )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = coalesceSingleBranchCasesAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        expect( countCases( out ) ).toBe( 1 );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 20 ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 20 ) ) );
        expect( r2.result ).toEqual( r1.result );
        expect( ( r2.result as any ).value ).toBe( 41n );
    });

    test("coalesces repeated extractions on a function parameter across sequential lets", () => {
        const pair = Symbol("pair");
        const f0 = Symbol("f0"), f1 = Symbol("f1");
        const a1 = Symbol("a1"), b1 = Symbol("b1");
        const a2 = Symbol("a2"), b2 = Symbol("b2");
        const a3 = Symbol("a3"), b3 = Symbol("b3");

        // \pair ->
        //   let f0 = case pair of [\a1 b1 -> a1]
        //   let f1 = case pair of [\a2 b2 -> b2]
        //   in f0 + f1 + (case pair of [\a3 b3 -> a3])
        const body = new IRFunc(
            [ pair ],
            letBind(
                f0,
                new IRCase( new IRVar( pair ), [ new IRFunc( [ a1, b1 ], new IRVar( a1 ) ) ] ),
                letBind(
                    f1,
                    new IRCase( new IRVar( pair ), [ new IRFunc( [ a2, b2 ], new IRVar( b2 ) ) ] ),
                    _ir_apps(
                        IRNative.addInteger,
                        _ir_apps( IRNative.addInteger, new IRVar( f0 ), new IRVar( f1 ) ),
                        new IRCase( new IRVar( pair ), [ new IRFunc( [ a3, b3 ], new IRVar( a3 ) ) ] )
                    )
                )
            )
        );
        const x = Symbol("x");
        const root = new IRFunc(
            [ x ],
            new IRApp( body, new IRConstr( 0, [ new IRVar( x ), IRConst.int( 7 ) ] ) )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = coalesceSingleBranchCasesAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        expect( countCases( out ) ).toBe( 1 );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 10 ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 10 ) ) );
        expect( r2.result ).toEqual( r1.result );
        expect( ( r2.result as any ).value ).toBe( 27n );
    });

    test("eliminates dead single-branch case on known Constr 0 scrutinee", () => {
        const pair = Symbol("pair");
        const a = Symbol("a"), b = Symbol("b");
        const x = Symbol("x");

        const root = new IRFunc(
            [ x ],
            letBind(
                pair,
                new IRConstr( 0, [ new IRVar( x ), IRConst.int( 2 ) ] ),
                new IRCase( new IRVar( pair ), [ new IRFunc( [ a, b ], IRConst.int( 99 ) ) ] )
            )
        );

        const out = coalesceSingleBranchCasesAndReturnRoot( root );
        expect( countCases( out ) ).toBe( 0 );

        const optUplc = ToUplcCtx.root().convert( out );
        const r = Machine.eval( new Application( optUplc, UPLCConst.int( 5 ) ) );
        expect( ( r.result as any ).value ).toBe( 99n );
    });

    test("preserves dead single-branch case when scrutinee is an unvalidated parameter", () => {
        const p = Symbol("p");
        const a = Symbol("a"), b = Symbol("b");

        // p is an arbitrary parameter — we must NOT drop `case p of [\a b -> 99]`
        // because it validates that p is Constr 0 with 2 fields.
        const root = new IRFunc(
            [ p ],
            new IRCase( new IRVar( p ), [ new IRFunc( [ a, b ], IRConst.int( 99 ) ) ] )
        );

        const out = coalesceSingleBranchCasesAndReturnRoot( root );
        expect( countCases( out ) ).toBe( 1 );
    });

    test("nested existingOuter coalescing re-collects before coalescing inner substituted field cases", () => {
        // Outer `case outer of [\oa ob -> case outer of [\ia ib -> (case ib of [\x1 y1 -> x1]) + (case ib of [\x2 y2 -> y2])]]`
        // Coalescing the inner `case outer` substitutes `ib -> ob` and eliminates `ib`'s binder;
        // subsequent coalescing of the two cases on `ib` MUST scrutinize `ob`, never the dead symbol `ib`.
        const outer = Symbol("outer");
        const oa = Symbol("oa"), ob = Symbol("ob");
        const ia = Symbol("ia"), ib = Symbol("ib");
        const x1 = Symbol("x1"), y1 = Symbol("y1");
        const x2 = Symbol("x2"), y2 = Symbol("y2");
        const k = Symbol("k");

        const root = new IRFunc(
            [ k ],
            letBind(
                outer,
                new IRConstr( 0, [
                    new IRVar( k ),
                    new IRConstr( 0, [
                        _ir_apps( IRNative.addInteger, new IRVar( k ), IRConst.int( 1 ) ),
                        _ir_apps( IRNative.addInteger, new IRVar( k ), IRConst.int( 2 ) )
                    ])
                ]),
                new IRCase( new IRVar( outer ), [
                    new IRFunc(
                        [ oa, ob ],
                        new IRCase( new IRVar( outer ), [
                            new IRFunc(
                                [ ia, ib ],
                                _ir_apps(
                                    IRNative.addInteger,
                                    new IRVar( ia ),
                                    _ir_apps(
                                        IRNative.addInteger,
                                        new IRCase( new IRVar( ib ), [ new IRFunc( [ x1, y1 ], new IRVar( x1 ) ) ] ),
                                        new IRCase( new IRVar( ib ), [ new IRFunc( [ x2, y2 ], new IRVar( y2 ) ) ] )
                                    )
                                )
                            )
                        ])
                    )
                ])
            )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = coalesceSingleBranchCasesAndReturnRoot( root );
        expect( () => _debug_assertClosedIR( out ) ).not.toThrow();
        expect( countCases( out ) ).toBe( 2 );

        const optUplc = ToUplcCtx.root().convert( out );
        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 10 ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 10 ) ) );
        expect( r2.result ).toEqual( r1.result );
        expect( ( r2.result as any ).value ).toBe( 33n );
    });
});
