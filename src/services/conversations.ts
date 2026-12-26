// Starting a conversation and handling each customer message.
import { randomUUID } from 'node:crypto';
import { initialState, openingKey, step, type AgentContext } from '../agent/machine.ts';
import { isOptOut } from '../agent/nlu.ts';
import { say } from '../agent/replies.ts';
import { clock } from '../lib/dates.ts';
import { hash } from '../lib/privacy.ts';
import { isServiceable } from '../tms/client.ts';
import type { AgentState } from '../types.ts';
import { performAction, resultMessage } from './actions.ts';
import { contactOf, isSandbox, type Context, type Conversation, type Shipment } from './context.ts';

type Messages = { text: string }[];

export function createConversations(ctx: Context) {
  const { db } = ctx;

  function start(tenant: string, awb: string) {
    return ctx.withLock(`${tenant}:${awb}`, async () => {
      const shipment = await ctx.shipment(tenant, awb);
      const policy = await ctx.brandPolicy(shipment.brand);
      const preferred = shipment.preferred_language;
      const language = preferred && policy.languages.includes(preferred) ? preferred : 'en';

      // Only one conversation per shipment is ever open.
      await db.query(
        `UPDATE conversations SET status='superseded'
         WHERE tenant=$1 AND awb=$2 AND status IN ('active','confirming')`,
        [tenant, awb],
      );

      const id = randomUUID();
      const state = initialState(language);
      const optedOut = await ctx.isOptedOut(tenant, shipment);
      if (optedOut) state.status = 'opted_out';
      await db.query(
        'INSERT INTO conversations (id, tenant, awb, state, status, language) VALUES ($1,$2,$3,$4,$5,$6)',
        [id, tenant, awb, JSON.stringify(state), state.status, language],
      );
      if (optedOut) {
        await ctx.setRecovery(tenant, awb, 'opted_out');
        return { conversation_id: id, messages: [] as Messages };
      }

      const vars = {
        name: shipment.customer_name.split(' ')[0],
        brand: shipment.brand,
        amount: shipment.cod_amount,
      };
      const parts = [say('greeting', language, vars), say(openingKey(shipment.reason_code), language, vars)];
      if (!preferred) parts.push(say('language_hint', language));
      let text = parts.join(' ');
      if (policy.tone === 'formal') text = text.replace(/^(Hi|Namaste) /, 'Dear ');

      await ctx.addMessage(id, 'agent', text);
      await db.query('UPDATE conversations SET first_contact_at=$2 WHERE id=$1', [id, clock.now()]);
      await ctx.setRecovery(tenant, awb, 'contacted');
      await ctx.event(tenant, awb, 'conversation_started', 'agent', shipment.reason_code);
      return { conversation_id: id, messages: [{ text }] };
    });
  }

  // STOP applies to the customer, so their other open conversations close too.
  async function optOut(conversation: Conversation, shipment: Shipment) {
    const { tenant, awb, id } = conversation;
    await db.query('INSERT INTO opt_outs (tenant, phone_hash) VALUES ($1,$2) ON CONFLICT DO NOTHING', [
      tenant,
      hash(contactOf(shipment)),
    ]);
    await db.query(
      `UPDATE conversations SET status='opted_out', state = jsonb_set(state, '{status}', '"opted_out"')
       WHERE tenant=$1 AND id<>$2 AND status IN ('active','confirming')
         AND awb IN (SELECT awb FROM shipments WHERE tenant=$1 AND ${isSandbox(shipment) ? 'awb' : 'phone'}=$3)`,
      [tenant, id, contactOf(shipment)],
    );
    await ctx.event(tenant, awb, 'opted_out', 'customer');
  }

  async function recordStatusChange(conversation: Conversation, state: AgentState) {
    if (state.status === conversation.status) return;
    const { tenant, awb } = conversation;
    if (state.status === 'handoff') {
      await ctx.setRecovery(tenant, awb, 'needs_ops');
      await ctx.event(tenant, awb, 'handoff', 'agent', 'needs a person');
    } else if (state.status === 'closed') {
      await ctx.setRecovery(tenant, awb, 'closed');
      await ctx.event(tenant, awb, 'closed', 'agent', 'closed politely');
    }
  }

  function receive(id: string, text: string): Promise<Messages> {
    return ctx.withLock(id, async () => {
      const conversation = await ctx.conversation(id);
      const { tenant, awb } = conversation;
      const shipment = await ctx.shipment(tenant, awb);
      await ctx.addMessage(id, 'customer', text);
      await ctx.event(tenant, awb, 'customer_message', 'customer');

      // The agent stays silent when a person owns the chat or a newer chat replaced
      // it, but STOP always works.
      const silent = conversation.owner === 'human' || conversation.status === 'superseded';
      if (silent && !isOptOut(text)) return [];

      const policy = await ctx.brandPolicy(shipment.brand);
      const tms = await ctx.tmsFor(tenant);
      const agentContext: AgentContext = {
        reasonCode: shipment.reason_code,
        city: shipment.address?.city ?? '',
        customerName: shipment.customer_name,
        allowedActions: [...policy.allowedActions, 'opt_out'],
        languages: policy.languages,
        serviceable: (pin) => isServiceable(tms, pin),
      };
      const { state, execute, usage, ...result } = await step(conversation.state, text, agentContext);
      let { replies } = result;

      if (usage) {
        await db.query('UPDATE conversations SET llm_input=llm_input+$2, llm_output=llm_output+$3 WHERE id=$1', [
          id,
          usage.input,
          usage.output,
        ]);
      }

      if (execute) {
        if (execute.type === 'opt_out') await optOut(conversation, shipment);
        // Saved before the write so a crash leaves a record to recover from.
        await ctx.saveState(id, state);
        const status = await performAction(ctx, conversation, shipment, state, execute);
        // The opt-out is acknowledged even if the TMS has not confirmed it yet.
        if (execute.type !== 'opt_out') replies = [resultMessage(execute, status, state.language)];
      } else {
        await recordStatusChange(conversation, state);
      }

      await ctx.saveState(id, state);
      for (const reply of replies) await ctx.addMessage(id, 'agent', reply);
      return replies.map((reply) => ({ text: reply }));
    });
  }

  return { start, receive };
}
