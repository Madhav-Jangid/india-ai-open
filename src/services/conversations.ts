// Starting a conversation and handling each customer message.
import { randomUUID } from 'node:crypto';
import { initialState, nextQuestion, openingKey, step, type AgentContext } from '../agent/machine.ts';
import { isOptOut } from '../agent/nlu.ts';
import { languageHint, say } from '../agent/replies.ts';
import { clock } from '../lib/dates.ts';
import { hash } from '../lib/privacy.ts';
import { isServiceable } from '../tms/client.ts';
import type { AgentState } from '../types.ts';
import { performAction, resultMessage } from './actions.ts';
import { contactOf, isSandbox, shipmentKey, type Context, type Conversation, type Shipment } from './context.ts';

type Messages = { text: string }[];

// A new chat about a shipment does not undo what the TMS has already accepted.
const SETTLED = ['reattempt_booked', 'address_updated', 'prepaid', 'rto', 'write_pending'];

export function createConversations(ctx: Context) {
  const { db } = ctx;

  // Polling and webhooks pass onlyIfNew, so they never restart a chat that has begun.
  function start(tenant: string, awb: string, onlyIfNew = false) {
    return ctx.withLock(shipmentKey(tenant, awb), async () => {
      const shipment = await ctx.shipment(tenant, awb);
      if (onlyIfNew && shipment.recovery_status !== 'new') {
        const [latest] = await db.query(
          'SELECT id FROM conversations WHERE tenant=$1 AND awb=$2 ORDER BY created_at DESC LIMIT 1',
          [tenant, awb],
        );
        if (latest) return { conversation_id: latest.id as string, messages: [] as Messages };
      }
      const policy = await ctx.brandPolicy(tenant, shipment.brand);
      const preferred = shipment.preferred_language;
      const language = preferred && policy.languages.includes(preferred) ? preferred : policy.languages[0];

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
        await ctx.event(tenant, awb, 'not_contacted', 'agent', 'the customer opted out earlier');
        return { conversation_id: id, messages: [] as Messages };
      }

      const vars = {
        name: shipment.customer_name.split(' ')[0],
        brand: shipment.brand,
        amount: shipment.cod_amount,
      };
      const parts = [
        say(policy.tone === 'formal' ? 'greeting_formal' : 'greeting', language, vars),
        say(openingKey(shipment.reason_code, policy.allowedActions), language, vars),
      ];
      if (!preferred) parts.push(languageHint(language, policy.languages));
      const text = parts.join(' ');

      await ctx.addMessage(id, 'agent', text);
      await db.query('UPDATE conversations SET first_contact_at=$2 WHERE id=$1', [id, clock.now()]);
      if (!SETTLED.includes(shipment.recovery_status)) await ctx.setRecovery(tenant, awb, 'contacted');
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
       WHERE tenant=$1 AND id<>$2 AND status IN ('active','confirming','writing','handoff')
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

  async function agentContext(tenant: string, shipment: Shipment): Promise<AgentContext> {
    const [policy, tms] = await Promise.all([ctx.brandPolicy(tenant, shipment.brand), ctx.tmsFor(tenant)]);
    return {
      reasonCode: shipment.reason_code,
      brand: shipment.brand,
      amount: Number(shipment.cod_amount),
      city: shipment.address?.city ?? '',
      customerName: shipment.customer_name,
      allowedActions: [...policy.allowedActions, 'opt_out'],
      languages: policy.languages,
      serviceable: (pin) => isServiceable(tms, pin),
    };
  }

  function receive(id: string, text: string): Promise<Messages> {
    return ctx.lockConversation(id, async () => {
      const conversation = await ctx.conversation(id);
      const { tenant, awb } = conversation;
      await Promise.all([
        ctx.addMessage(id, 'customer', text),
        ctx.event(tenant, awb, 'customer_message', 'customer'),
      ]);
      return answer(conversation, text);
    });
  }

  // Runs the agent on one customer message and carries out what it decides.
  async function answer(conversation: Conversation, text: string): Promise<Messages> {
    const { id, tenant, awb } = conversation;
    const shipment = await ctx.shipment(tenant, awb);
    const [optedOut, context] = await Promise.all([
      ctx.isOptedOut(tenant, shipment),
      agentContext(tenant, shipment),
    ]);

    // The agent stays silent when a person owns the chat, a newer chat replaced it or
    // the customer opted out elsewhere. STOP always works.
    const silent = conversation.owner === 'human' || conversation.status === 'superseded' || optedOut;
    if (silent && !isOptOut(text)) return [];

    const { state, execute, usage, ...result } = await step(conversation.state, text, context);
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
      const status = await performAction(ctx, conversation, shipment, state, execute);
      // The opt-out is acknowledged even if the TMS has not confirmed it yet.
      if (execute.type !== 'opt_out') replies = [resultMessage(execute, status, state.language)];
    } else {
      await recordStatusChange(conversation, state);
    }

    await ctx.saveState(id, state);
    for (const reply of replies) await ctx.addMessage(id, 'agent', reply);
    if (replies.length) await ctx.event(tenant, awb, 'agent_reply', 'agent');
    return replies.map((reply) => ({ text: reply }));
  }

  // After the desk hands a chat back: answer what the customer last said, or ask again.
  function resume(id: string) {
    return ctx.lockConversation(id, async () => {
      const conversation = await ctx.conversation(id);
      const { tenant, awb, state } = conversation;
      const [last] = await db.query(
        'SELECT sender, text FROM messages WHERE conversation_id=$1 ORDER BY id DESC LIMIT 1',
        [id],
      );
      if (last?.sender === 'customer') return void (await answer(conversation, last.text));

      const shipment = await ctx.shipment(tenant, awb);
      if (state.status !== 'active' || (await ctx.isOptedOut(tenant, shipment))) return;
      await ctx.addMessage(id, 'agent', nextQuestion(state, await agentContext(tenant, shipment)));
    });
  }

  return { start, receive, resume };
}
