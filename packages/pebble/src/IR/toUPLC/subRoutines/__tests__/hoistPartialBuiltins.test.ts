import { IRApp, _ir_apps } from "../../../IRNodes/IRApp";
import { IRConst } from "../../../IRNodes/IRConst";
import { IRFunc } from "../../../IRNodes/IRFunc";
import { IRHoisted } from "../../../IRNodes/IRHoisted";
import { IRLetted } from "../../../IRNodes/IRLetted";
import { IRNative } from "../../../IRNodes/IRNative";
import { IRNativeTag } from "../../../IRNodes/IRNative/IRNativeTag";
import { IRVar } from "../../../IRNodes/IRVar";
import type { IRTerm } from "../../../IRTerm";
import { hoistPartialBuiltins } from "../hoistPartialBuiltins";

function collectHoistedOrLettedTags( root: IRTerm ): IRNativeTag[]
{
    const tags: IRNativeTag[] = [];
    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const n = stack.pop()!;
        if( n instanceof IRHoisted || n instanceof IRLetted )
        {
            const inner = n instanceof IRHoisted ? n.hoisted : n.value;
            if( inner instanceof IRApp && inner.fn instanceof IRNative )
            {
                tags.push( inner.fn.tag );
            }
            stack.push( inner );
        }
        else stack.push( ...n.children() );
    }
    return tags;
}

describe("hoistPartialBuiltins", () => {

    test("canonicalizes commutative addInteger with constant second and hoists repeated partial app", () => {
        const x = Symbol("x");
        const y = Symbol("y");
        const z = Symbol("z");
        const root = new IRFunc(
            [ x, y, z ],
            _ir_apps(
                IRNative.addInteger,
                _ir_apps(
                    IRNative.addInteger,
                    _ir_apps( IRNative.addInteger, new IRVar( x ), IRConst.int( 5 ) ),
                    _ir_apps( IRNative.addInteger, new IRVar( y ), IRConst.int( 5 ) )
                ),
                _ir_apps( IRNative.addInteger, new IRVar( z ), IRConst.int( 5 ) )
            )
        );

        const changed = hoistPartialBuiltins( root );
        expect( changed ).toBe( true );
        expect( collectHoistedOrLettedTags( root ) ).toContain( IRNativeTag.addInteger );
    });

    test("does NOT reorder operands of non-commutative subtractInteger", () => {
        const x = Symbol("x");
        const y = Symbol("y");
        // (x - 5) + (5 - y): different partial apps, must stay separate
        const root = new IRFunc(
            [ x, y ],
            _ir_apps(
                IRNative.addInteger,
                _ir_apps( IRNative.subtractInteger, new IRVar( x ), IRConst.int( 5 ) ),
                _ir_apps( IRNative.subtractInteger, IRConst.int( 5 ), new IRVar( y ) )
            )
        );

        hoistPartialBuiltins( root );
        expect( collectHoistedOrLettedTags( root ) ).not.toContain( IRNativeTag.subtractInteger );
    });

    test("hoists repeated commutative multiplyInteger partial app with outer variable", () => {
        const m = Symbol("m");
        const a = Symbol("a");
        const b = Symbol("b");
        const root = new IRFunc(
            [ m ],
            new IRFunc(
                [ a, b ],
                _ir_apps(
                    IRNative.addInteger,
                    _ir_apps( IRNative.multiplyInteger, new IRVar( a ), new IRVar( m ) ),
                    _ir_apps( IRNative.multiplyInteger, new IRVar( m ), new IRVar( b ) )
                )
            )
        );

        const changed = hoistPartialBuiltins( root );
        expect( changed ).toBe( true );
        expect( collectHoistedOrLettedTags( root ) ).toContain( IRNativeTag.multiplyInteger );
    });

});
