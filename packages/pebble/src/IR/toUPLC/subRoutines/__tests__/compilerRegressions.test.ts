import { IRApp, _ir_apps } from "../../../IRNodes/IRApp";
import { IRCase } from "../../../IRNodes/IRCase";
import { IRConst } from "../../../IRNodes/IRConst";
import { IRConstr } from "../../../IRNodes/IRConstr";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { IRLetted } from "../../../IRNodes/IRLetted";
import { IRNative } from "../../../IRNodes/IRNative";
import { IRRecursive } from "../../../IRNodes/IRRecursive";
import { IRVar } from "../../../IRNodes/IRVar";
import type { IRTerm } from "../../../IRTerm";
import { isClosedIRTerm } from "../../../utils/isClosedIRTerm";
import { debugUplcOptimizations, productionUplcOptimizations } from "../../CompilerOptions";
import { ToUplcCtx } from "../../ctx/ToUplcCtx";
import { Machine } from "@harmoniclabs/plutus-machine";
import { Application, UPLCConst } from "@harmoniclabs/uplc";
import { handleLettedAndReturnRoot } from "../handleLetted";
import { sanifyTree } from "../sanifyTree";
import { etaReduceLambdasAndReturnRoot } from "../etaReduceLambdasAndReturnRoot";
import { groupMultiArgCallsAndReturnRoot } from "../performUplcOptimizationsAndReturnRoot/performUplcOptimizationsAndReturnRoot";

function hasCaseConstrBuiltin( root: IRTerm ): boolean
{
    const st: IRTerm[] = [ root ];
    while( st.length > 0 )
    {
        const t = st.pop()!;
        if(
            t instanceof IRCase
            && t.constrTerm instanceof IRConstr
            && Number( t.constrTerm.index ) === 0
            && t.continuations.length === 1
            && t.continuations[0] instanceof IRNative
        ) return true;
        st.push( ...t.children() );
    }
    return false;
}

describe("Pebble compiler regressions (Bugs #6, #7, #11, and opt-in UPLC flags)", () => {

    test("UPLC optimization preset defaults (foldClosedConstants enabled with 4 KiB budget; aggressive layout/cold-factor opt-in)", () => {
        expect( productionUplcOptimizations.foldClosedConstants ).toBe( true );
        expect( productionUplcOptimizations.foldClosedConstantsExtraByteBudget ).toBe( 4096 );
        expect( productionUplcOptimizations.factorColdBuiltinArgs ).toBe( false );
        expect( productionUplcOptimizations.optimizeBindingLayout ).toBe( false );

        expect( debugUplcOptimizations.foldClosedConstants ).toBe( false );
        expect( debugUplcOptimizations.foldClosedConstantsExtraByteBudget ).toBe( 0 );
        expect( debugUplcOptimizations.factorColdBuiltinArgs ).toBe( false );
        expect( debugUplcOptimizations.optimizeBindingLayout ).toBe( false );
    });

    test("Bug #6 regression: handleLetted handles deep binary-shared IRLetted DAG quickly without redundant value re-sanification", () => {
        const x = Symbol("x");
        // 12-level binary-shared IRLetted DAG: 2^12 = 4,096 leaf occurrences of l0,
        // hoisted to 12 sequential lets in linear-in-unique-hashes time.
        let prev: IRTerm = new IRLetted(
            Symbol("l0"),
            _ir_apps( IRNative.addInteger, new IRVar( x ), IRConst.int( 1n ) )
        );
        for( let i = 1; i < 12; i++ )
        {
            prev = new IRLetted(
                Symbol( `l${i}` ),
                _ir_apps( IRNative.addInteger, prev.clone(), prev.clone() )
            );
        }
        const root = new IRFunc( [ x ], prev );

        const t0 = Date.now();
        const out = handleLettedAndReturnRoot( root );
        const elapsedMs = Date.now() - t0;

        expect( elapsedMs ).toBeLessThan( 1000 );

        const uplc = ToUplcCtx.root().convert( out );
        const r = Machine.eval( new Application( uplc, UPLCConst.int( 1n ) ) );
        // (1 + 1) * 2^11 = 2^12 = 4096
        expect( ( r.result as any ).value ).toBe( 1n << 12n );
    });

    test("Bug #7 regression: groupMultiArgCalls recognizes callable lambda wrapped in local let-preamble and enforces minCallCount=3", () => {
        const makeCase = ( callCount: number ): IRTerm => {
            const f = Symbol("f");
            const pre = Symbol("pre");
            const x = Symbol("x");
            const arg = Symbol("arg");

            // let f = (let pre = #aabbccdd; \x -> sliceByteString(1, 2, appendByteString(x, pre)))
            // Previously `isNonEntryCallableLambda(\x -> ...)` climbed into `(λpre. ...)` and
            // returned false, failing to pack the hot 3-arg `sliceByteString` call inside `f`!
            const fVal = new IRApp(
                new IRFunc(
                    [ pre ],
                    new IRFunc(
                        [ x ],
                        _ir_apps(
                            IRNative.sliceByteString,
                            IRConst.int( 1n ),
                            IRConst.int( 2n ),
                            _ir_apps( IRNative.appendByteString, new IRVar( x ), new IRVar( pre ) )
                        )
                    )
                ),
                IRConst.bytes( new Uint8Array([ 0xaa, 0xbb, 0xcc, 0xdd ]) )
            );

            let body: IRTerm = new IRApp( new IRVar( f ), new IRVar( arg ) );
            for( let i = 1; i < callCount; i++ )
            {
                body = _ir_apps(
                    IRNative.appendByteString,
                    body,
                    new IRApp( new IRVar( f ), new IRVar( arg ) )
                );
            }

            return new IRApp( new IRFunc( [ f ], new IRFunc( [ arg ], body ) ), fVal );
        };

        const sample = UPLCConst.byteString( new Uint8Array([ 1, 2, 3, 4 ]) );

        // At 3 calls: closure with local let-preamble MUST be recognized as hot -> 3-arg `sliceByteString` packs!
        const root3 = makeCase( 3 );
        sanifyTree( root3 );
        const orig3 = ToUplcCtx.root().convert( root3.clone() );
        const opt3 = groupMultiArgCallsAndReturnRoot( root3 );
        expect( hasCaseConstrBuiltin( opt3 ) ).toBe( true );
        const r3a = Machine.eval( new Application( orig3, sample ) );
        const r3b = Machine.eval( new Application( ToUplcCtx.root().convert( opt3 ), sample ) );
        expect( r3b.result ).toEqual( r3a.result );
        expect( r3b.budgetSpent.cpu ).toBeLessThan( r3a.budgetSpent.cpu );

        // At 2 calls: below break-even (`minCallCount = 3`) -> MUST NOT pack
        const root2 = makeCase( 2 );
        sanifyTree( root2 );
        const opt2 = groupMultiArgCallsAndReturnRoot( root2 );
        expect( hasCaseConstrBuiltin( opt2 ) ).toBe( false );
    });

    test("Bug #11 regression: handleLetted includes sameLettedRefs[0] in LCA when minScope is non-null", () => {
        const helper = Symbol("helper");
        const selfSym = Symbol("self");
        const n = Symbol("n");
        const x = Symbol("x");
        const sharedName = Symbol("mkConsShared");

        // Shared closed IRLetted appearing BOTH:
        //   1) in `fn` OUTSIDE any IRRecursive (visited first by left-to-right DFS)
        //   2) deeply nested inside `IRRecursive` in `arg` (popped first by depth-sorted queue,
        //      setting `minScope` to the IRRecursive node!)
        // Previously `for (let j = 1; j < sameLettedRefs.length; j++)` skipped
        // `sameLettedRefs[0]`, binding `sharedName` inside `helper` while leaving an
        // unbound `IRVar(sharedName)` in `fn`!
        const mkShared = () => new IRLetted(
            sharedName,
            _ir_apps( IRNative.addInteger, IRConst.int( 10n ), IRConst.int( 20n ) )
        );

        const helperDef = new IRFunc(
            [ x ],
            new IRRecursive(
                selfSym,
                new IRFunc(
                    [ n ],
                    _ir_apps( IRNative.addInteger, mkShared(), _ir_apps( IRNative.addInteger, new IRVar( x ), new IRVar( n ) ) )
                )
            )
        );

        const mainBody = new IRFunc(
            [ n ],
            _ir_apps(
                IRNative.addInteger,
                mkShared(),
                _ir_apps( new IRVar( helper ), new IRVar( n ), new IRVar( n ) )
            )
        );

        const root = new IRApp( new IRFunc( [ helper ], mainBody ), helperDef );
        const out = handleLettedAndReturnRoot( root );

        expect( isClosedIRTerm( out ) ).toBe( true );
    });

    test("handleLetted does not wrap single-branch IRCase continuation lambda in a let-binding", () => {
        const x = Symbol("x");
        const a = Symbol("a");
        const b = Symbol("b");
        const k = Symbol("k");

        // \x -> case (Constr 0 [x, x + 1]) of [ \a b -> let k = x + 10 in (a + k) + (b + k) ]
        // `k` depends only on `x`, NOT `a`/`b`. `outermostFloatTargetBetween` must NOT wrap
        // `\a b -> ...` directly into `(λk. \a b -> ...) (x + 10)` (destroying IRCase cont shape).
        const mkLet = () => new IRLetted( k, _ir_apps( IRNative.addInteger, new IRVar( x ), IRConst.int( 10n ) ) );
        const root = new IRFunc(
            [ x ],
            new IRCase(
                new IRConstr( 0, [ new IRVar( x ), _ir_apps( IRNative.addInteger, new IRVar( x ), IRConst.int( 1n ) ) ] ),
                [
                    new IRFunc(
                        [ a, b ],
                        _ir_apps(
                            IRNative.addInteger,
                            _ir_apps( IRNative.addInteger, new IRVar( a ), mkLet() ),
                            _ir_apps( IRNative.addInteger, new IRVar( b ), mkLet() )
                        )
                    )
                ]
            )
        );

        const out = handleLettedAndReturnRoot( root ) as IRFunc;
        // The IRCase continuation must remain an `IRFunc` (not wrapped in an `IRApp`).
        const findCase = ( t: IRTerm ): IRCase | undefined => {
            if( t instanceof IRCase ) return t;
            for( const c of t.children() ) { const r = findCase( c ); if( r ) return r; }
            return undefined;
        };
        const irCase = findCase( out );
        expect( irCase ).toBeDefined();
        expect( irCase!.continuations[0] ).toBeInstanceOf( IRFunc );

        const r2 = Machine.eval( new Application( ToUplcCtx.root().convert( out ), UPLCConst.int( 5n ) ) );
        // a = 5, b = 6, k = 15 -> (5 + 15) + (6 + 15) = 41
        expect( ( r2.result as any ).value ).toBe( 41n );
    });

    test("groupMultiArgCalls does not misclassify single-branch IRCase continuation with local let-preamble as hot", () => {
        const x = Symbol("x");
        const pre = Symbol("pre");
        const a = Symbol("a");

        // \x -> case (Constr 0 [x]) of [ (λpre. \a -> sliceByteString(1, 2, appendByteString(a, pre))) #aabbccdd ]
        // The inner `\a` is a one-shot case continuation (not a reusable closure!), so a cold
        // 3-arg `sliceByteString` inside it must NOT be packed into `Case(Constr 0)`.
        const root = new IRFunc(
            [ x ],
            new IRCase(
                new IRConstr( 0, [ new IRVar( x ) ] ),
                [
                    new IRApp(
                        new IRFunc(
                            [ pre ],
                            new IRFunc(
                                [ a ],
                                _ir_apps(
                                    IRNative.sliceByteString,
                                    IRConst.int( 1n ),
                                    IRConst.int( 2n ),
                                    _ir_apps( IRNative.appendByteString, new IRVar( a ), new IRVar( pre ) )
                                )
                            )
                        ),
                        IRConst.bytes( new Uint8Array([ 0xaa, 0xbb, 0xcc, 0xdd ]) )
                    )
                ]
            )
        );
        sanifyTree( root );
        const opt = groupMultiArgCallsAndReturnRoot( root );
        expect( hasCaseConstrBuiltin( opt ) ).toBe( false );
    });

    test("etaReduceLambdas performs under-saturated curried IRFunc and case-of-case commuting eta-reduction", () => {
        const f = Symbol("f");
        const p0 = Symbol("p0");
        const p1 = Symbol("p1");
        const x = Symbol("x");
        const y = Symbol("y");
        const r = Symbol("r");

        // let f = \p0 -> \p1 -> Constr 0 [p0 + p1]
        // in \x -> case (Constr 0 [x, 10]) of [ \a b -> case (f a b) of [ \r -> r + 1 ] ]
        // Commuting case-of-case reduces `\a b -> case (f a b) of [cont]` to `case (case scrut [f]) [cont]`!
        const a = Symbol("a");
        const b = Symbol("b");
        const fDef = new IRFunc(
            [ p0 ],
            new IRFunc(
                [ p1 ],
                new IRConstr( 0, [ _ir_apps( IRNative.addInteger, new IRVar( p0 ), new IRVar( p1 ) ) ] )
            )
        );
        const root = new IRApp(
            new IRFunc(
                [ f ],
                new IRFunc(
                    [ x ],
                    new IRCase(
                        new IRConstr( 0, [ new IRVar( x ), IRConst.int( 10n ) ] ),
                        [
                            new IRFunc(
                                [ a ],
                                new IRFunc(
                                    [ b ],
                                    new IRCase(
                                        _ir_apps( new IRVar( f ), new IRVar( a ), new IRVar( b ) ),
                                        [ new IRFunc( [ r ], _ir_apps( IRNative.addInteger, new IRVar( r ), IRConst.int( 1n ) ) ) ]
                                    )
                                )
                            )
                        ]
                    )
                )
            ),
            fDef
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const out = etaReduceLambdasAndReturnRoot( root );
        const optUplc = ToUplcCtx.root().convert( out );

        const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( 7n ) ) );
        const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( 7n ) ) );
        expect( r2.result ).toEqual( r1.result );
        expect( ( r2.result as any ).value ).toBe( 18n );
        expect( r2.budgetSpent.cpu ).toBeLessThan( r1.budgetSpent.cpu );

        // Also test under-saturated curried lambda eta-reduction: `\y -> f 3 y` -> `f 3`
        const f2 = Symbol("f2");
        const u0 = Symbol("u0");
        const u1 = Symbol("u1");
        const root2 = new IRApp(
            new IRFunc(
                [ f2 ],
                new IRFunc(
                    [ x ],
                    new IRApp(
                        new IRFunc( [ y ], _ir_apps( new IRVar( f2 ), IRConst.int( 3n ), new IRVar( y ) ) ),
                        new IRVar( x )
                    )
                )
            ),
            new IRFunc( [ u0 ], new IRFunc( [ u1 ], _ir_apps( IRNative.addInteger, new IRVar( u0 ), new IRVar( u1 ) ) ) )
        );
        const orig2 = ToUplcCtx.root().convert( root2.clone() );
        const out2 = etaReduceLambdasAndReturnRoot( root2 );
        const opt2 = ToUplcCtx.root().convert( out2 );
        const e1 = Machine.eval( new Application( orig2, UPLCConst.int( 9n ) ) );
        const e2 = Machine.eval( new Application( opt2, UPLCConst.int( 9n ) ) );
        expect( e2.result ).toEqual( e1.result );
        expect( ( e2.result as any ).value ).toBe( 12n );
        expect( e2.budgetSpent.cpu ).toBeLessThan( e1.budgetSpent.cpu );
    });

});
