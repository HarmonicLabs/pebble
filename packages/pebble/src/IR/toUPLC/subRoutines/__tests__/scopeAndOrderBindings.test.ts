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

    test("inlines single-use strict startup intermediate and groups >= 5 cold independent siblings into Case(Constr 0)", () => {
        const tmp = Symbol("tmp");
        const a = Symbol("a");
        const b = Symbol("b");
        const c = Symbol("c");
        const d = Symbol("d");
        const e = Symbol("e");
        const x = Symbol("x");

        const root = letBind(
            tmp,
            _ir_apps( IRNative.addInteger, IRConst.int( 10 ), IRConst.int( 20 ) ),
            letBind(
                a,
                _ir_apps( IRNative.multiplyInteger, new IRVar( tmp ), IRConst.int( 2 ) ),
                letBind(
                    b,
                    _ir_apps( IRNative.addInteger, IRConst.int( 1 ), IRConst.int( 2 ) ),
                    letBind(
                        c,
                        _ir_apps( IRNative.addInteger, IRConst.int( 1 ), IRConst.int( 3 ) ),
                        letBind(
                            d,
                            _ir_apps( IRNative.addInteger, IRConst.int( 1 ), IRConst.int( 4 ) ),
                            letBind(
                                e,
                                _ir_apps( IRNative.addInteger, IRConst.int( 1 ), IRConst.int( 5 ) ),
                                new IRFunc(
                                    [ x ],
                                    // Each of a..e is used twice so none are single-use inlined into the entry lambda;
                                    // all 5 are mutually independent and pack into Case(Constr 0).
                                    _ir_apps(
                                        IRNative.addInteger,
                                        new IRVar( x ),
                                        _ir_apps(
                                            IRNative.addInteger,
                                            _ir_apps( IRNative.addInteger, new IRVar( a ), new IRVar( a ) ),
                                            _ir_apps(
                                                IRNative.addInteger,
                                                _ir_apps( IRNative.addInteger, new IRVar( b ), new IRVar( b ) ),
                                                _ir_apps(
                                                    IRNative.addInteger,
                                                    _ir_apps( IRNative.addInteger, new IRVar( c ), new IRVar( c ) ),
                                                    _ir_apps(
                                                        IRNative.addInteger,
                                                        _ir_apps( IRNative.addInteger, new IRVar( d ), new IRVar( d ) ),
                                                        _ir_apps( IRNative.addInteger, new IRVar( e ), new IRVar( e ) )
                                                    )
                                                )
                                            )
                                        )
                                    )
                                )
                            )
                        )
                    )
                )
            )
        );

        const out = scopeAndOrderBindingsAndReturnRoot( root );
        // `tmp` is inlined into `a`; then `a, b, c, d, e` are 5 mutually-independent siblings -> Case(Constr 0)
        expect( out ).toBeInstanceOf( IRCase );
        expect( ( ( out as IRCase ).constrTerm as IRConstr ).fields.length ).toBe( 5 );

        const optUplc = ToUplcCtx.root().convert( out );
        const res = Machine.eval( new Application( optUplc, UPLCConst.int( 1 ) ) );
        // x=1 + 2*(60 + 3 + 4 + 5 + 6) = 1 + 156 = 157
        expect( ( res.result as any ).value ).toBe( 157n );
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

    test("coalesces interleaved independent producer/consumer bindings into Case(Constr 0) packs", () => {
        const a0 = Symbol("a0"), a1 = Symbol("a1");
        const b0 = Symbol("b0"), b1 = Symbol("b1");
        const c0 = Symbol("c0"), c1 = Symbol("c1");
        const d0 = Symbol("d0"), d1 = Symbol("d1");
        const e0 = Symbol("e0"), e1 = Symbol("e1");
        const x = Symbol("x");

        // Interleaved: a0, a1(a0), b0, b1(b0), c0, c1(c0), d0, d1(d0), e0, e1(e0)
        // Without coalescing, every pair breaks independence -> 0 Case(Constr 0) packs!
        // With coalescing, [a0,b0,c0,d0,e0] and [a1,b1,c1,d1,e1] each pack into Case(Constr 0)!
        const body = new IRFunc(
            [ x ],
            _ir_apps(
                IRNative.addInteger,
                new IRVar( x ),
                _ir_apps(
                    IRNative.addInteger,
                    _ir_apps( IRNative.addInteger, new IRVar( a0 ), new IRVar( a1 ) ),
                    _ir_apps(
                        IRNative.addInteger,
                        _ir_apps( IRNative.addInteger, new IRVar( b0 ), new IRVar( b1 ) ),
                        _ir_apps(
                            IRNative.addInteger,
                            _ir_apps( IRNative.addInteger, new IRVar( c0 ), new IRVar( c1 ) ),
                            _ir_apps(
                                IRNative.addInteger,
                                _ir_apps( IRNative.addInteger, new IRVar( d0 ), new IRVar( d1 ) ),
                                _ir_apps( IRNative.addInteger, new IRVar( e0 ), new IRVar( e1 ) )
                            )
                        )
                    )
                )
            )
        );

        let root: IRTerm = body;
        const pairs: Array<[symbol, symbol, bigint]> = [
            [ a0, a1, 10n ], [ b0, b1, 20n ], [ c0, c1, 30n ], [ d0, d1, 40n ], [ e0, e1, 50n ]
        ];
        for( let i = pairs.length - 1; i >= 0; i-- )
        {
            const [ p, q, v ] = pairs[i];
            root = letBind( p, _ir_apps( IRNative.addInteger, IRConst.int( v ), IRConst.int( 1 ) ),
                letBind( q, _ir_apps( IRNative.multiplyInteger, new IRVar( p ), IRConst.int( 2 ) ), root ) );
        }

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = scopeAndOrderBindingsAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 5 ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 5 ) ) );
        expect( r2.result ).toEqual( r1.result );
        expect( out ).toBeInstanceOf( IRCase );
        expect( ( ( out as IRCase ).constrTerm as IRConstr ).fields.length ).toBe( 5 );
    });

    test("Bug #8 & #10 regression: detached inner closure preamble NEVER inlines setup work into repeated closure body", () => {
        const helper = Symbol("helper");
        const pre1 = Symbol("pre1");
        const pre2 = Symbol("pre2");
        const s = Symbol("s");
        const arg = Symbol("arg");

        // let helper = (let pre1 = multiplyInteger(1000003, 999983); let pre2 = addInteger(pre1, 7); \s -> s + pre2)
        // in \arg -> helper(helper(helper(helper(arg))))
        // Previously, `isEntryLambdaTail` walked up detached sub-spines, saw `parent === undefined`,
        // mistook `\s -> ...` for a program entry lambda, and inlined `pre1`/`pre2` INSIDE `\s -> ...`
        // (re-executing setup on every call!).
        const innerSetup = letBind(
            pre1,
            _ir_apps( IRNative.multiplyInteger, IRConst.int( 1000003n ), IRConst.int( 999983n ) ),
            letBind(
                pre2,
                _ir_apps( IRNative.addInteger, new IRVar( pre1 ), IRConst.int( 7n ) ),
                new IRFunc( [ s ], _ir_apps( IRNative.addInteger, new IRVar( s ), new IRVar( pre2 ) ) )
            )
        );

        const root = letBind(
            helper,
            innerSetup,
            letBind(
                Symbol("pad"),
                IRConst.int( 1n ),
                new IRFunc(
                    [ arg ],
                    new IRApp(
                        new IRVar( helper ),
                        new IRApp(
                            new IRVar( helper ),
                            new IRApp(
                                new IRVar( helper ),
                                new IRApp( new IRVar( helper ), new IRVar( arg ) )
                            )
                        )
                    )
                )
            )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = scopeAndOrderBindingsAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 10n ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 10n ) ) );
        expect( r2.result ).toEqual( r1.result );
        // If `pre1`/`pre2` had been wrongly inlined into `\s -> ...`, CPU would jump by 3x multiplyInteger!
        expect( r2.budgetSpent.cpu ).toBeLessThanOrEqual( r1.budgetSpent.cpu );
    });

    test("sinks single-use closed call to known-total helper into branch without evaluating on taken false branch", () => {
        const dbl = Symbol("dbl");
        const derived = Symbol("derived");
        const x = Symbol("x");
        const flag = Symbol("flag");

        // let dbl = \x -> x + x
        // let derived = dbl(dbl(dbl(12345)))
        // in \flag -> case flag [0, derived]
        const root = letBind(
            dbl,
            new IRFunc( [ x ], _ir_apps( IRNative.addInteger, new IRVar( x ), new IRVar( x ) ) ),
            letBind(
                derived,
                new IRApp( new IRVar( dbl ), new IRApp( new IRVar( dbl ), new IRApp( new IRVar( dbl ), IRConst.int( 12345n ) ) ) ),
                new IRFunc( [ flag ], new IRCase( new IRVar( flag ), [ IRConst.int( 0n ), new IRVar( derived ) ] ) )
            )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = scopeAndOrderBindingsAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        const rFalse1 = Machine.eval( new Application( origUplc, UPLCConst.bool( false ) ) );
        const rFalse2 = Machine.eval( new Application( optUplc, UPLCConst.bool( false ) ) );
        expect( rFalse2.result ).toEqual( rFalse1.result );
        expect( ( rFalse2.result as any ).value ).toBe( 0n );
        // Sunk into branch 1 => NOT evaluated when flag is false!
        expect( rFalse2.budgetSpent.cpu ).toBeLessThan( rFalse1.budgetSpent.cpu );

        const rTrue1 = Machine.eval( new Application( origUplc, UPLCConst.bool( true ) ) );
        const rTrue2 = Machine.eval( new Application( optUplc, UPLCConst.bool( true ) ) );
        expect( rTrue2.result ).toEqual( rTrue1.result );
        expect( ( rTrue2.result as any ).value ).toBe( 98760n );
    });

    test("inlineSmallColdBindingsInSegment never duplicates partial builtin into a hot multi-call closure", () => {
        const add1 = Symbol("add1");
        const hot = Symbol("hot");
        const y = Symbol("y");
        const arg = Symbol("arg");

        // let add1 = addInteger(1)
        // let hot = \y -> add1(add1(y))
        // in \arg -> hot(hot(hot(hot(arg))))
        const root = letBind(
            add1,
            new IRApp( IRNative.addInteger, IRConst.int( 1n ) ),
            letBind(
                hot,
                new IRFunc( [ y ], new IRApp( new IRVar( add1 ), new IRApp( new IRVar( add1 ), new IRVar( y ) ) ) ),
                new IRFunc(
                    [ arg ],
                    new IRApp(
                        new IRVar( hot ),
                        new IRApp(
                            new IRVar( hot ),
                            new IRApp(
                                new IRVar( hot ),
                                new IRApp( new IRVar( hot ), new IRVar( arg ) )
                            )
                        )
                    )
                )
            )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = scopeAndOrderBindingsAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 5n ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 5n ) ) );
        expect( r2.result ).toEqual( r1.result );
        expect( ( r2.result as any ).value ).toBe( 13n );
        // Partial `addInteger(1)` must NOT be re-constructed on every call to `hot`
        expect( r2.budgetSpent.cpu ).toBeLessThanOrEqual( r1.budgetSpent.cpu );
    });

    test("cascades pure total bindings past consecutive impure lets and multi-branch guard IRCase", () => {
        const d = Symbol("d");
        const bs = Symbol("bs");
        const p1 = Symbol("p1");
        const p2 = Symbol("p2");
        const p3 = Symbol("p3");

        // \d ->
        //   let p1 = quotientInteger(1000000, 7)      -- pure total (non-zero literal divisor)
        //   let p2 = addInteger(p1, p1)               -- pure total
        //   let p3 = multiplyInteger(p2, p2)          -- pure total
        //   let bs = unBData(d)                       -- impure (can fail!)
        //   in case (equalsInteger (lengthOfByteString bs) 4) [ 0, p3 + p2 + p1 ]
        // On invalid length (!= 4), p1/p2/p3 must cascade past `unBData` AND past the guard!
        const root = new IRFunc(
            [ d ],
            letBind(
                p1,
                _ir_apps( IRNative.quotientInteger, IRConst.int( 1000000n ), IRConst.int( 7n ) ),
                letBind(
                    p2,
                    _ir_apps( IRNative.addInteger, new IRVar( p1 ), new IRVar( p1 ) ),
                    letBind(
                        p3,
                        _ir_apps( IRNative.multiplyInteger, new IRVar( p2 ), new IRVar( p2 ) ),
                        letBind(
                            bs,
                            new IRApp( IRNative.unBData, new IRVar( d ) ),
                            new IRCase(
                                _ir_apps( IRNative.equalsInteger, new IRApp( IRNative.lengthOfByteString, new IRVar( bs ) ), IRConst.int( 4n ) ),
                                [
                                    IRConst.int( 0n ),
                                    _ir_apps( IRNative.addInteger, new IRVar( p3 ), _ir_apps( IRNative.addInteger, new IRVar( p2 ), new IRVar( p1 ) ) )
                                ]
                            )
                        )
                    )
                )
            )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = scopeAndOrderBindingsAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        const { DataB } = require("@harmoniclabs/plutus-data");
        const badArg = UPLCConst.data( new DataB( new Uint8Array([ 1, 2 ]) ) );
        const goodArg = UPLCConst.data( new DataB( new Uint8Array([ 1, 2, 3, 4 ]) ) );

        const rBad1 = Machine.eval( new Application( origUplc, badArg ) );
        const rBad2 = Machine.eval( new Application( optUplc, badArg ) );
        expect( rBad2.result ).toEqual( rBad1.result );
        expect( ( rBad2.result as any ).value ).toBe( 0n );
        // Pure bindings sank past the guard -> not evaluated on the false branch!
        expect( rBad2.budgetSpent.cpu ).toBeLessThan( rBad1.budgetSpent.cpu );

        const rGood1 = Machine.eval( new Application( origUplc, goodArg ) );
        const rGood2 = Machine.eval( new Application( optUplc, goodArg ) );
        expect( rGood2.result ).toEqual( rGood1.result );
    });

    test("eliminates trivial IRVar aliases in safe spine segments and preserves semantics under deep outer-scope ordering", () => {
        const x = Symbol("x");
        const syms: symbol[] = [];
        for( let i = 0; i < 60; i++ ) syms.push( Symbol( `v${i}` ) );
        const alias1 = Symbol("alias1");
        const alias2 = Symbol("alias2");

        // Build a 60-binding spine with trivial aliases (`alias1 = v0`, `alias2 = alias1`)
        // plus an early small constant `v0 = 128` pinned by 1 early user and used late.
        let body: IRTerm = _ir_apps(
            IRNative.addInteger,
            new IRVar( x ),
            _ir_apps( IRNative.addInteger, new IRVar( alias2 ), new IRVar( syms[59] ) )
        );
        body = new IRFunc( [ x ], body );
        body = letBind( alias2, new IRVar( alias1 ), body );
        body = letBind( alias1, new IRVar( syms[0] ), body );
        for( let i = 59; i >= 2; i-- )
        {
            const rhs = i % 7 === 0
                ? _ir_apps( IRNative.addInteger, new IRVar( syms[ i - 1 ] ), new IRVar( syms[0] ) )
                : _ir_apps( IRNative.addInteger, new IRVar( syms[ i - 1 ] ), IRConst.int( BigInt( i ) ) );
            body = letBind( syms[i], rhs, body );
        }
        body = letBind( syms[1], _ir_apps( IRNative.addInteger, new IRVar( syms[0] ), IRConst.int( 1n ) ), body );
        body = letBind( syms[0], IRConst.int( 128n ), body );

        const origUplc = ToUplcCtx.root().convert( body.clone() );
        const out = scopeAndOrderBindingsAndReturnRoot( body );
        const optUplc = ToUplcCtx.root().convert( out );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 42n ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 42n ) ) );
        expect( r2.result ).toEqual( r1.result );
        // Trivial aliases eliminated + independent bindings packed
        expect( r2.budgetSpent.cpu ).toBeLessThan( r1.budgetSpent.cpu );
    });

});
