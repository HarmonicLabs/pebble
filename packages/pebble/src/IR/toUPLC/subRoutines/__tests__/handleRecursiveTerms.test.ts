import { IRApp, _ir_apps } from "../../../IRNodes/IRApp";
import { IRConst } from "../../../IRNodes/IRConst";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { IRNative } from "../../../IRNodes/IRNative";
import { IRRecursive } from "../../../IRNodes/IRRecursive";
import { IRSelfCall } from "../../../IRNodes/IRSelfCall";
import { IRVar } from "../../../IRNodes/IRVar";
import { handleRootRecursiveTerm } from "../handleRecursiveTerms";

describe("handleRootRecursiveTerm direct-entry Case-Z lowering", () => {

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

});
