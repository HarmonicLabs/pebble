import { IRApp, _ir_apps } from "../../../IRNodes/IRApp";
import { IRCase } from "../../../IRNodes/IRCase";
import { IRConst } from "../../../IRNodes/IRConst";
import { IRError } from "../../../IRNodes/IRError";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { IRNative } from "../../../IRNodes/IRNative";
import { IRVar } from "../../../IRNodes/IRVar";
import { ToUplcCtx } from "../../ctx/ToUplcCtx";
import { Machine } from "@harmoniclabs/plutus-machine";
import { Application, UPLCConst } from "@harmoniclabs/uplc";
import { rewriteNativesAppliedToConstantsAndReturnRoot } from "../rewriteNativesAppliedToConstantsAndReturnRoot";
import { rewriteToCaseOverConstAndReturnRoot } from "../rewriteToCaseOverConstAndReturnRoot";

describe("rewriteToCaseOverConstAndReturnRoot", () => {

    test("strictIfThenElse(cond, then, else)  →  Case(cond, [else, then])", () => {
        const cond  = IRConst.bool( true );
        const then_ = IRConst.int( 1 );
        const else_ = IRConst.int( 2 );

        const root = _ir_apps(
            IRNative.strictIfThenElse,
            cond.clone(),
            then_.clone(),
            else_.clone(),
        );

        const out = rewriteToCaseOverConstAndReturnRoot( root );

        expect( out ).toBeInstanceOf( IRCase );
        const c = out as IRCase;
        expect( c.constrTerm ).toBeInstanceOf( IRConst );
        // continuations[0] is the FALSE branch (constr index 0), then TRUE
        expect( c.continuations.length ).toBe( 2 );
        expect( c.continuations[0]!.toJSON() ).toEqual( else_.toJSON() );
        expect( c.continuations[1]!.toJSON() ).toEqual( then_.toJSON() );
    });

    test("trailing IRError continuations are pruned", () => {
        const scrutinee = IRConst.int( 0 );
        const root = new IRCase(
            scrutinee.clone(),
            [ IRConst.int( 10 ), IRConst.int( 20 ), new IRError(), new IRError() ]
        );

        const out = rewriteToCaseOverConstAndReturnRoot( root );

        expect( out ).toBeInstanceOf( IRCase );
        const c = out as IRCase;
        expect( c.continuations.length ).toBe( 2 );
    });

    test("strictChooseList(list, nil, cons)  →  Case(list, [(λh λt → cons), nil])", () => {
        // The strictChooseList → IRCase rewrite now lives in
        // rewriteNativesAppliedToConstantsAndReturnRoot (unconditional).
        const list = IRConst.listOf( {
            toUplcConstType: () => [ 0 ] as any,
        } as any )( [] as any );
        const caseNil  = IRConst.int( 100 );
        const caseCons = IRConst.int( 200 );

        const root = _ir_apps(
            IRNative.strictChooseList,
            list.clone(),
            caseNil.clone(),
            caseCons.clone(),
        );

        const out = rewriteNativesAppliedToConstantsAndReturnRoot( root );

        expect( out ).toBeInstanceOf( IRCase );
        const c = out as IRCase;
        expect( c.continuations.length ).toBe( 2 );
        expect( c.continuations[0] ).toBeInstanceOf( IRFunc );
        expect( ( c.continuations[0] as IRFunc ).arity ).toBe( 2 );
        expect( c.continuations[1]!.toJSON() ).toEqual( caseNil.toJSON() );
    });

    test("strictChooseList with IRError nil prunes the nil branch", () => {
        const list = IRConst.listOf( {
            toUplcConstType: () => [ 0 ] as any,
        } as any )( [] as any );
        const caseCons = IRConst.int( 200 );

        const root = _ir_apps(
            IRNative.strictChooseList,
            list.clone(),
            new IRError(),
            caseCons.clone(),
        );

        // First pass converts to IRCase, second pass prunes the trailing IRError.
        const afterConversion = rewriteNativesAppliedToConstantsAndReturnRoot( root );
        const out = rewriteToCaseOverConstAndReturnRoot( afterConversion );

        expect( out ).toBeInstanceOf( IRCase );
        const c = out as IRCase;
        // trailing IRError nil branch dropped → only the cons λ remains
        expect( c.continuations.length ).toBe( 1 );
        expect( c.continuations[0] ).toBeInstanceOf( IRFunc );
    });

    test("non-trailing IRError is preserved", () => {
        const scrutinee = IRConst.int( 0 );
        const root = new IRCase(
            scrutinee.clone(),
            [ new IRError(), IRConst.int( 20 ) ]
        );

        const out = rewriteToCaseOverConstAndReturnRoot( root );

        expect( out ).toBeInstanceOf( IRCase );
        const c = out as IRCase;
        // not pruned: first branch error, second non-error => keep both
        expect( c.continuations.length ).toBe( 2 );
    });

    test("flattens short-circuit && and || case-of-case chains with tiny constant branches", () => {
        const a = Symbol("a");
        const b = Symbol("b");

        // \a b -> case (case a [False, b]) [False, 42]  ->  \a b -> case a [False, case b [False, 42]]
        const andRoot = new IRFunc(
            [ a, b ],
            new IRCase(
                new IRCase( new IRVar( a ), [ IRConst.bool( false ), new IRVar( b ) ] ),
                [ IRConst.bool( false ), IRConst.int( 42 ) ]
            )
        );
        const origUplc = ToUplcCtx.root().convert( andRoot.clone() );
        const out = rewriteToCaseOverConstAndReturnRoot( andRoot );
        const optUplc = ToUplcCtx.root().convert( out );

        // Scrutinee of outer case must now be `a` (IRVar), NOT a nested IRCase!
        expect( ( ( out as IRFunc ).body as IRCase ).constrTerm ).toBeInstanceOf( IRVar );

        for( const va of [ false, true ] )
        {
            for( const vb of [ false, true ] )
            {
                const r1 = Machine.eval( new Application( new Application( origUplc, UPLCConst.bool( va ) ), UPLCConst.bool( vb ) ) );
                const r2 = Machine.eval( new Application( new Application( optUplc, UPLCConst.bool( va ) ), UPLCConst.bool( vb ) ) );
                expect( r2.result ).toEqual( r1.result );
            }
        }
    });

    test("lowers dense equalsInteger chain ending in IRError to Plutus V3 IRCase(int)", () => {
        const x = Symbol("x");

        // \x -> case (x == 0) [case (x == 1) [case (x == 2) [error, 30], 20], 10]
        const root = new IRFunc(
            [ x ],
            new IRCase(
                _ir_apps( IRNative.equalsInteger, new IRVar( x ), IRConst.int( 0 ) ),
                [
                    new IRCase(
                        _ir_apps( IRNative.equalsInteger, new IRVar( x ), IRConst.int( 1 ) ),
                        [
                            new IRCase(
                                _ir_apps( IRNative.equalsInteger, new IRVar( x ), IRConst.int( 2 ) ),
                                [ new IRError(), IRConst.int( 30 ) ]
                            ),
                            IRConst.int( 20 )
                        ]
                    ),
                    IRConst.int( 10 )
                ]
            )
        );

        const origUplc = ToUplcCtx.root().convert( root.clone() );
        const defaultOut = rewriteToCaseOverConstAndReturnRoot( root.clone() );
        // Default keeps explicit equalsInteger chain untouched
        expect( ( ( defaultOut as IRFunc ).body as IRCase ).continuations.length ).toBe( 2 );

        const out = rewriteToCaseOverConstAndReturnRoot( root, true );
        const optUplc = ToUplcCtx.root().convert( out );

        const body = ( out as IRFunc ).body as IRCase;
        expect( body ).toBeInstanceOf( IRCase );
        expect( body.constrTerm ).toBeInstanceOf( IRVar );
        expect( body.continuations.length ).toBe( 3 );

        for( const n of [ 0n, 1n, 2n ] )
        {
            const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( n ) ) );
            const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( n ) ) );
            expect( r2.result ).toEqual( r1.result );
            expect( r2.budgetSpent.cpu ).toBeLessThan( r1.budgetSpent.cpu );
        }
        for( const bad of [ -1n, 3n ] )
        {
            const r1 = Machine.eval( new Application( origUplc, UPLCConst.int( bad ) ) );
            const r2 = Machine.eval( new Application( optUplc, UPLCConst.int( bad ) ) );
            expect( r1.result.constructor.name ).toBe( "CEKError" );
            expect( r2.result.constructor.name ).toBe( "CEKError" );
        }
    });

});
