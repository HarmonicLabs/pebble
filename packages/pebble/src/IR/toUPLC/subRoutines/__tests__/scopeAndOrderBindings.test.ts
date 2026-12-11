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
import { Application, UPLCConst, UPLCVar } from "@harmoniclabs/uplc";
import { scopeAndOrderBindingsAndReturnRoot } from "../scopeAndOrderBindingsAndReturnRoot";

function letBind( sym: symbol, val: IRTerm, body: IRTerm ): IRApp
{
    return new IRApp( new IRFunc( [ sym ], body ), val );
}

describe("scopeAndOrderBindingsAndReturnRoot", () => {

    test("sinks single-owner definition privately outside its dominating helper lambda", () => {
        const priv = Symbol("priv");
        const helper = Symbol("helper");
        const other = Symbol("other");
        const x = Symbol("x");
        const arg = Symbol("arg");

        // let priv = 100 + 23;
        // let other = 7;
        // let helper = \x -> x + priv;
        // in \arg -> helper(arg) + other
        const root = letBind(
            priv,
            _ir_apps( IRNative.addInteger, IRConst.int( 100 ), IRConst.int( 23 ) ),
            letBind(
                other,
                IRConst.int( 7 ),
                letBind(
                    helper,
                    new IRFunc( [ x ], _ir_apps( IRNative.addInteger, new IRVar( x ), new IRVar( priv ) ) ),
                    new IRFunc(
                        [ arg ],
                        _ir_apps(
                            IRNative.addInteger,
                            new IRApp( new IRVar( helper ), new IRVar( arg ) ),
                            new IRVar( other )
                        )
                    )
                )
            )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = scopeAndOrderBindingsAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 5 ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 5 ) ) );
        expect( r2.result ).toEqual( r1.result );
        expect( ( r2.result as any ).value ).toBe( 135n );
    });

    test("inlines single-use strict startup intermediate and groups >= 3 independent siblings into Case(Constr 0)", () => {
        const tmp = Symbol("tmp");
        const a = Symbol("a");
        const b = Symbol("b");
        const c = Symbol("c");
        const x = Symbol("x");

        const root = letBind(
            tmp,
            _ir_apps( IRNative.addInteger, IRConst.int( 10 ), IRConst.int( 20 ) ),
            letBind(
                a,
                _ir_apps( IRNative.multiplyInteger, new IRVar( tmp ), IRConst.int( 2 ) ),
                letBind(
                    b,
                    IRConst.int( 3 ),
                    letBind(
                        c,
                        IRConst.int( 4 ),
                        new IRFunc(
                            [ x ],
                            _ir_apps(
                                IRNative.addInteger,
                                new IRVar( x ),
                                _ir_apps(
                                    IRNative.addInteger,
                                    new IRVar( a ),
                                    _ir_apps( IRNative.addInteger, new IRVar( b ), new IRVar( c ) )
                                )
                            )
                        )
                    )
                )
            )
        );

        const out = scopeAndOrderBindingsAndReturnRoot( root );
        // `tmp` is inlined into `a`; then `a, b, c` are 3 mutually-independent siblings -> Case(Constr 0)
        expect( out ).toBeInstanceOf( IRCase );
        expect( ( ( out as IRCase ).constrTerm as IRConstr ).fields.length ).toBe( 3 );

        const optUplc = ToUplcCtx.root().convert( out );
        const res = Machine.eval( new Application( optUplc, UPLCConst.int( 1 ) ) );
        expect( ( res.result as any ).value ).toBe( 68n );
    });

    test("orders heavily-referenced binding near users to eliminate >= 128 de Bruijn indices", () => {
        const hot = Symbol("hot");
        const fillers: symbol[] = [];
        for( let i = 0; i < 140; i++ ) fillers.push( Symbol( `f${i}` ) );
        const x = Symbol("x");

        // Body uses `hot` 10 times and each filler once
        let expr: IRTerm = new IRVar( x );
        for( let i = 0; i < 10; i++ ) expr = _ir_apps( IRNative.addInteger, expr, new IRVar( hot ) );
        for( const f of fillers ) expr = _ir_apps( IRNative.addInteger, expr, new IRVar( f ) );

        let root: IRTerm = new IRFunc( [ x ], expr );
        for( let i = fillers.length - 1; i >= 0; i-- )
        {
            root = letBind( fillers[i], IRConst.int( i + 1 ), root );
        }
        // Place `hot` at the very outermost position initially (dbn > 140!)
        root = letBind( hot, IRConst.int( 999 ), root );

        const countLongVars = ( uplc: any ): number => {
            let n = 0;
            const st = [ uplc ];
            while( st.length ) {
                const t = st.pop();
                if( t instanceof UPLCVar && Number( t.deBruijn ) >= 128 ) n++;
                else if( t.body ) st.push( t.body );
                else if( t.func ) { st.push( t.func, t.arg ); }
                else if( t.constrTerm ) { st.push( t.constrTerm, ...t.continuations ); }
                else if( t.terms ) st.push( ...t.terms );
            }
            return n;
        };

        const beforeLong = countLongVars( ToUplcCtx.root().convert( root.clone() ) );
        const out = scopeAndOrderBindingsAndReturnRoot( root );
        const afterLong = countLongVars( ToUplcCtx.root().convert( out ) );

        expect( afterLong ).toBeLessThan( beforeLong );
    });

});
