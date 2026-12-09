import { IRApp, IRFunc, IRLetted, IRHoisted, IRDelayed, IRForced, IRConstr, IRCase, IRConst, IRError, IRNative, IRVar } from "../../IRNodes";
import { IRRecursive } from "../../IRNodes/IRRecursive";
import { IRSelfCall } from "../../IRNodes/IRSelfCall";
import { IRTerm } from "../../IRTerm";

/**
 * makes sure all the childrens in a tree are pointing to the correct parent:
 * a child that points elsewhere (held by another term too) is replaced by a copy of it
 *
 * The walk keeps its own stack (a term can be thousands of terms deep: PEBBLE_BUGS 95);
 * each child is handled as the recursion it replaces did, the copy of one never entered.
 */
export function sanifyTree( root: IRTerm ): void
{
    const stack: IRTerm[] = [ root ];
    while( stack.length > 0 )
    {
        const ir = stack.pop()!;
        // the children to enter go on the stack in the order of the recursion, from here up;
        // then that part of the stack is turned over, the first of them on top
        const enterFrom = stack.length;

        if (ir instanceof IRApp)
        {
            if (ir.fn.parent !== ir) ir.fn = ir.fn.clone();
            else stack.push(ir.fn);

            if (ir.arg.parent !== ir) ir.arg = ir.arg.clone();
            else stack.push(ir.arg);
        }
        else if (ir instanceof IRFunc)
        {
            if( ir.body.parent !== ir ) ir.body = ir.body.clone();
            else stack.push(ir.body);
        }
        else if (ir instanceof IRRecursive)
        {
            if( ir.body.parent !== ir ) ir.body = ir.body.clone();
            else stack.push(ir.body);
        }
        else if (ir instanceof IRLetted)
        {
            if( ir.value.parent !== ir ) ir.value = ir.value.clone();
            else stack.push(ir.value);
        }
        else if (ir instanceof IRHoisted)
        {
            if( ir.hoisted.parent !== ir ) ir.hoisted = ir.hoisted.clone();
            else stack.push(ir.hoisted);
        }
        else if (ir instanceof IRDelayed)
        {
            if( ir.delayed.parent !== ir ) ir.delayed = ir.delayed.clone();
            else stack.push(ir.delayed);
        }
        else if (ir instanceof IRForced)
        {
            if( ir.forced.parent !== ir ) ir.forced = ir.forced.clone();
            else stack.push(ir.forced);
        }
        else if (ir instanceof IRConstr)
        {
            for( let i = 0; i < ir.fields.length; i++ )
            {
                const field: IRTerm = ir.fields[i];
                if( field.parent !== ir ) ir.fields[i] = field.clone();
                else stack.push( ir.fields[i] );
            }
        }
        else if (ir instanceof IRCase)
        {
            if( ir.constrTerm.parent !== ir ) ir.constrTerm = ir.constrTerm.clone();
            else stack.push(ir.constrTerm);

            for( let i = 0; i < ir.continuations.length; i++ )
            {
                const continuation: IRTerm = ir.continuations[i];
                if( continuation.parent !== ir ) ir.continuations[i] = continuation.clone();
                else stack.push( ir.continuations[i] );
            }
        }
        else
        {
            const tsEnsureExhaustiveCheck: IRVar | IRConst | IRNative | IRError | IRSelfCall = ir;
        }

        for( let i = enterFrom, j = stack.length - 1; i < j; i++, j-- )
        {
            const t = stack[i];
            stack[i] = stack[j];
            stack[j] = t;
        }
    }
}
