import { IRApp, _ir_apps } from "../../../IRNodes/IRApp";
import { IRCase } from "../../../IRNodes/IRCase";
import { IRConst } from "../../../IRNodes/IRConst";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { IRNative } from "../../../IRNodes/IRNative";
import { IRRecursive } from "../../../IRNodes/IRRecursive";
import { IRSelfCall } from "../../../IRNodes/IRSelfCall";
import { IRVar } from "../../../IRNodes/IRVar";
import { ToUplcCtx } from "../../ctx/ToUplcCtx";
import { Machine } from "@harmoniclabs/plutus-machine";
import { Application, UPLCConst } from "@harmoniclabs/uplc";
import { handleRootRecursiveTerm } from "../handleRecursiveTerms";

describe("handleRootRecursiveTerm direct-entry Case-Z lowering & SAT", () => {

    test("lowers immediately-applied multi-arg recursive loop without hoisted recBody combinator", () => {
        const self = Symbol("self");
        const i = Symbol("i");
        const acc = Symbol("acc");

        const rec = new IRRecursive(
            self,
            new IRFunc(
                [ i, acc ],
                _ir_apps(
                    IRNative.strictIfThenElse,
                    _ir_apps( IRNative.equalsInteger, new IRVar( i ), IRConst.int( 0 ) ),
                    new IRVar( acc ),
                    _ir_apps(
                        new IRSelfCall( self ),
                        _ir_apps( IRNative.subtractInteger, new IRVar( i ), IRConst.int( 1 ) ),
                        _ir_apps( IRNative.addInteger, new IRVar( acc ), new IRVar( i ) )
                    )
                )
            )
        );
        const root = _ir_apps( rec, IRConst.int( 5 ), IRConst.int( 0 ) );

        const out = handleRootRecursiveTerm( root );
        // Should be `(λrec. rec rec 5 0) (λself. λi acc. ...)` with no outer IRHoisted(recBody)
        expect( out ).toBeInstanceOf( IRApp );
        const app = out as IRApp;
        expect( app.fn ).toBeInstanceOf( IRFunc );
        expect( ( app.fn as IRFunc ).params.length ).toBe( 1 );
        expect( app.arg ).toBeInstanceOf( IRFunc );
    });

    test("applies static-argument transformation to recursive functions with loop-invariant parameters", () => {
        const self = Symbol("self");
        const step = Symbol("step");
        const n = Symbol("n");
        const acc = Symbol("acc");

        // f(step, n, acc) = if n == 0 then acc else f(step, n - 1, acc + step)
        const rec = new IRRecursive(
            self,
            new IRFunc(
                [ step, n, acc ],
                new IRCase(
                    _ir_apps( IRNative.equalsInteger, new IRVar( n ), IRConst.int( 0 ) ),
                    [
                        _ir_apps(
                            new IRSelfCall( self ),
                            new IRVar( step ),
                            _ir_apps( IRNative.subtractInteger, new IRVar( n ), IRConst.int( 1 ) ),
                            _ir_apps( IRNative.addInteger, new IRVar( acc ), new IRVar( step ) )
                        ),
                        new IRVar( acc ),
                    ]
                )
            )
        );

        const out = handleRootRecursiveTerm( rec );
        // Outer wrapper preserves 3-arg signature (step, n, acc); inner worker takes ONLY (self, n_d, acc_d)
        expect( out ).toBeInstanceOf( IRFunc );
        const outer = out as IRFunc;
        expect( outer.params.length ).toBe( 3 );
        expect( outer.body ).toBeInstanceOf( IRApp );
        const innerWorker = ( outer.body as IRApp ).arg as IRFunc;
        expect( innerWorker ).toBeInstanceOf( IRFunc );
        expect( innerWorker.params.length ).toBe( 3 ); // [self, n_d, acc_d] instead of [self, step, n, acc]

        const uplc = ToUplcCtx.root().convert( out );
        const applied = new Application(
            new Application(
                new Application( uplc, UPLCConst.int( 7 ) ),
                UPLCConst.int( 6 )
            ),
            UPLCConst.int( 0 )
        );
        const res = Machine.eval( applied );
        expect( ( res.result as any ).value ).toBe( 42n );
    });

});
