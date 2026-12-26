// What an NDR desk executive can do: take over, reply, record an outcome, hand back.
import { isServiceable } from '../tms/client.ts';
import type { OpStatus } from '../tms/writeback.ts';
import type { Action } from '../types.ts';
import { performAction } from './actions.ts';
import { Conflict, type Context } from './context.ts';

export function createDesk(ctx: Context) {
  const { db } = ctx;

  function setOwner(id: string, owner: 'ai' | 'human', actor: string) {
    return ctx.withLock(id, async () => {
      const conversation = await ctx.conversation(id);
      const { tenant, awb, status, state } = conversation;
      if (status === 'opted_out' && owner === 'human') throw new Conflict('customer has opted out');

      await db.query('UPDATE conversations SET owner=$2 WHERE id=$1', [id, owner]);
      if (owner === 'ai' && status === 'handoff') {
        await ctx.saveState(id, { ...state, status: 'active', unclear: 0 });
      }
      await ctx.event(tenant, awb, owner === 'human' ? 'taken_over' : 'returned_to_ai', actor);
    });
  }

  function reply(id: string, text: string, actor: string) {
    return ctx.withLock(id, async () => {
      const { tenant, awb, owner } = await ctx.conversation(id);
      if (owner !== 'human') throw new Conflict('take over the conversation first');
      const shipment = await ctx.shipment(tenant, awb);
      if (await ctx.isOptedOut(tenant, shipment.phone)) {
        throw new Conflict('customer has opted out; no messages allowed');
      }
      await ctx.addMessage(id, 'human', text);
      await ctx.event(tenant, awb, 'human_message', actor);
    });
  }

  // A null action closes the case without writing to the TMS.
  function resolve(id: string, action: Action | null, actor: string) {
    return ctx.withLock(id, async () => {
      const conversation = await ctx.conversation(id);
      const { tenant, awb } = conversation;
      const shipment = await ctx.shipment(tenant, awb);
      if (conversation.owner !== 'human') throw new Conflict('take over the conversation first');
      if (conversation.status === 'opted_out') throw new Conflict('customer has opted out');

      const state = { ...conversation.state };
      let status: OpStatus = 'confirmed';
      if (action) {
        if (action.type === 'address_update' && !(await isServiceable(await ctx.tmsFor(tenant), action.pincode))) {
          throw new Conflict('pincode is not serviceable');
        }
        status = await performAction(ctx, conversation, shipment, state, action);
      } else {
        state.status = 'closed';
        await ctx.setRecovery(tenant, awb, 'closed');
      }
      await ctx.saveState(id, state);
      await ctx.event(tenant, awb, 'resolved_by_desk', actor, action?.type ?? 'closed without write');
      return status;
    });
  }

  return { setOwner, reply, resolve };
}
