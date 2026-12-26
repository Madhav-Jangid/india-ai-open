// Background work: reminders for silent customers and retries for unconfirmed writes.
import { say } from '../agent/replies.ts';
import { config } from '../config.ts';
import { clock } from '../lib/dates.ts';
import { log } from '../lib/privacy.ts';
import { send, type Operation, type OpStatus } from '../tms/writeback.ts';
import { applyResult, recoveryStatus, resultMessage } from './actions.ts';
import type { Context } from './context.ts';

// After this many tries the desk is told. Retries go on, but only every 10 minutes.
const TRIES_BEFORE_HANDOFF = 10;

export function createFollowups(ctx: Context) {
  const { db } = ctx;
  const minutesAgo = (minutes: number) => new Date(clock.now().getTime() - minutes * 60_000);

  // One reminder per conversation. If that is ignored too, the desk takes it.
  function remind(id: string, waitMinutes = config.reminderMinutes) {
    return ctx.lockConversation(id, async () => {
      const conversation = await ctx.conversation(id);
      const { tenant, awb, owner, status, last_message_at, state } = conversation;
      if (owner !== 'ai' || !['active', 'confirming'].includes(status) || !last_message_at) return 'skipped';
      if (new Date(last_message_at) > minutesAgo(waitMinutes)) return 'waiting';

      const shipment = await ctx.shipment(tenant, awb);
      if (await ctx.isOptedOut(tenant, shipment)) return 'skipped';

      const policy = await ctx.brandPolicy(tenant, shipment.brand);
      if (!conversation.reminder_sent_at && policy.reminderEnabled) {
        await db.query('UPDATE conversations SET reminder_sent_at=$2 WHERE id=$1', [id, clock.now()]);
        await ctx.addMessage(id, 'agent', say('reminder', state.language));
        await ctx.event(tenant, awb, 'reminder_sent', 'agent');
        return 'reminded';
      }

      await ctx.saveState(id, { ...state, status: 'handoff', outcome: 'no_reply' });
      // A slot already booked in the TMS stands, even if a later chat went quiet.
      if (['new', 'contacted'].includes(shipment.recovery_status)) await ctx.setRecovery(tenant, awb, 'needs_ops');
      await ctx.event(tenant, awb, 'handoff', 'system', 'no reply');
      return 'handoff';
    });
  }

  async function runReminders() {
    const due = await db.query(
      `SELECT id FROM conversations
       WHERE owner='ai' AND status IN ('active','confirming') AND last_message_at < $1 LIMIT 200`,
      [minutesAgo(config.reminderMinutes)],
    );
    for (const { id } of due) await remind(id).catch((error) => log('reminder failed', error));
  }

  // Re-sends writes whose outcome is unknown, using their original keys.
  async function reconcile(olderThanSeconds = 30) {
    const stuck = await db.query<Operation>(
      `SELECT * FROM operations
       WHERE status IN ('pending','unknown') AND updated_at <= now() - make_interval(secs => $1)
         AND (attempts < $2 OR updated_at <= now() - interval '10 minutes')
       ORDER BY updated_at LIMIT 20`,
      [olderThanSeconds, TRIES_BEFORE_HANDOFF],
    );
    for (const { tenant, key, conversation_id } of stuck) {
      try {
        await ctx.lockConversation(conversation_id, () => retry(tenant, key));
      } catch (error) {
        log('reconcile failed', error);
        // Goes to the back of the queue, so one bad row cannot block the others.
        await db.query('UPDATE operations SET updated_at=now() WHERE tenant=$1 AND key=$2', [tenant, key]);
      }
    }
  }

  async function retry(tenant: string, key: string) {
    // Read again: a newer decision may have replaced it while we waited for the lock.
    const [operation] = await db.query<Operation>('SELECT * FROM operations WHERE tenant=$1 AND key=$2', [
      tenant,
      key,
    ]);
    if (!['pending', 'unknown'].includes(operation.status)) return;
    const status = await send(db, await ctx.tmsFor(tenant), operation, { attempts: 1 });
    const tries = operation.attempts + 1;
    if (status === 'unknown') {
      if (tries === TRIES_BEFORE_HANDOFF && operation.type !== 'opt_out') await giveToDesk(operation);
      return;
    }
    await settle(operation, status);
  }

  async function giveToDesk({ tenant, awb, conversation_id }: Operation) {
    const { status, state } = await ctx.conversation(conversation_id);
    if (status === 'writing') await ctx.saveState(conversation_id, { ...state, status: 'handoff' });
    await ctx.setRecovery(tenant, awb, 'needs_ops');
    await ctx.event(tenant, awb, 'handoff', 'system', 'the TMS has still not confirmed the write');
  }

  // Updates our records and tells the customer once the TMS has given a final answer.
  async function settle({ tenant, awb, conversation_id, action, attempts }: Operation, status: OpStatus) {
    const conversation = await ctx.conversation(conversation_id);
    const state = { ...conversation.state };
    // The customer may have moved on, so the chat changes only if it still waits for this.
    const givenToDesk = conversation.status === 'handoff' && attempts >= TRIES_BEFORE_HANDOFF;
    const waiting = conversation.status === 'writing' || givenToDesk;
    if (waiting) {
      applyResult(state, action, status);
      await ctx.saveState(conversation_id, state);
    }

    const optedOut = await ctx.isOptedOut(tenant, await ctx.shipment(tenant, awb));
    if (optedOut) return;
    await ctx.setRecovery(tenant, awb, recoveryStatus(action, status));
    if (status === 'confirmed' || (waiting && conversation.owner === 'ai')) {
      await ctx.addMessage(conversation_id, 'agent', resultMessage(action, status, state.language));
    }
  }

  return { remind, runReminders, reconcile };
}
