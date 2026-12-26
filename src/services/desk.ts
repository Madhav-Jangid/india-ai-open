// What an NDR desk executive can do: take over, reply, record an outcome, hand back.
import { clock } from '../lib/dates.ts';
import { isServiceable } from '../tms/client.ts';
import type { OpStatus } from '../tms/writeback.ts';
import type { Action, AgentState } from '../types.ts';
import { performAction, resultMessage } from './actions.ts';
import { Conflict, type Context } from './context.ts';

export function createDesk(ctx: Context, resume: (id: string) => Promise<unknown>) {
  const { db } = ctx;

  async function setOwner(id: string, owner: 'ai' | 'human', actor: string) {
    const changed = await ctx.lockConversation(id, async () => {
      const conversation = await ctx.conversation(id);
      const { tenant, awb, status, state } = conversation;
      if (conversation.owner === owner) return false;
      if (status === 'opted_out' && owner === 'human') throw new Conflict('customer has opted out');

      await db.query('UPDATE conversations SET owner=$2, last_message_at=$3 WHERE id=$1', [
        id,
        owner,
        clock.now(),
      ]);
      await ctx.event(tenant, awb, owner === 'human' ? 'taken_over' : 'returned_to_ai', actor);
      if (owner === 'ai' && ['active', 'confirming', 'handoff'].includes(status)) {
        // A person may have agreed something else, so an old proposal cannot be confirmed.
        const fresh: AgentState = { ...state, status: 'active', unclear: 0 };
        fresh.proposal = fresh.date = fresh.slot = undefined;
        await ctx.saveState(id, fresh);
        await ctx.setRecovery(tenant, awb, 'contacted');
      }
      return true;
    });
    if (changed && owner === 'ai') await resume(id);
  }

  function reply(id: string, text: string, actor: string) {
    return ctx.lockConversation(id, async () => {
      const { tenant, awb, owner } = await ctx.conversation(id);
      if (owner !== 'human') throw new Conflict('take over the conversation first');
      const shipment = await ctx.shipment(tenant, awb);
      if (await ctx.isOptedOut(tenant, shipment)) {
        throw new Conflict('customer has opted out; no messages allowed');
      }
      await ctx.addMessage(id, 'human', text);
      await ctx.event(tenant, awb, 'human_message', actor);
    });
  }

  // A null action closes the case without writing to the TMS.
  function resolve(id: string, action: Action | null, actor: string): Promise<OpStatus> {
    return ctx.lockConversation(id, async () => {
      const conversation = await ctx.conversation(id);
      const { tenant, awb } = conversation;
      const shipment = await ctx.shipment(tenant, awb);
      if (conversation.owner !== 'human') throw new Conflict('take over the conversation first');
      if (await ctx.isOptedOut(tenant, shipment)) throw new Conflict('customer has opted out');

      const state = { ...conversation.state, proposal: undefined };
      if (!action) {
        await ctx.saveState(id, { ...state, status: 'closed' });
        await ctx.setRecovery(tenant, awb, 'closed');
        await ctx.event(tenant, awb, 'resolved_by_desk', actor, 'closed without write');
        return 'confirmed';
      }

      if (action.type === 'address_update' && !(await isServiceable(await ctx.tmsFor(tenant), action.pincode))) {
        throw new Conflict('pincode is not serviceable');
      }
      const booking: Action = action.type === 'reattempt' ? { ...action, by: 'desk' } : action;
      const status = await performAction(ctx, conversation, shipment, state, booking);
      await ctx.saveState(id, state);
      const type = status === 'confirmed' ? 'resolved_by_desk' : `desk_action_${status}`;
      await ctx.event(tenant, awb, type, actor, action.type);
      // A rejected write is the desk's to sort out, so the customer is not told about it.
      if (status !== 'failed') await ctx.addMessage(id, 'agent', resultMessage(action, status, state.language));
      return status;
    });
  }

  return { setOwner, reply, resolve };
}
