// Background work: reminders for silent customers and retries for unconfirmed writes.
import { say } from '../agent/replies.ts';
import { config } from '../config.ts';
import { clock } from '../lib/dates.ts';
import { send, type Operation } from '../tms/writeback.ts';
import { applyResult, recoveryStatus, resultMessage, writeLock } from './actions.ts';
import type { Context } from './context.ts';

export function createFollowups(ctx: Context) {
  const { db } = ctx;
  const minutesAgo = (minutes: number) => new Date(clock.now().getTime() - minutes * 60_000);

  // One reminder per conversation. If that is ignored too, the desk takes it.
  function remind(id: string, waitMinutes = config.reminderMinutes) {
    return ctx.withLock(id, async () => {
      const conversation = await ctx.conversation(id);
      const { tenant, awb, owner, status, last_message_at, state } = conversation;
      if (owner !== 'ai' || !['active', 'confirming'].includes(status) || !last_message_at) return 'skipped';
      if (new Date(last_message_at) > minutesAgo(waitMinutes)) return 'waiting';

      const shipment = await ctx.shipment(tenant, awb);
      if (await ctx.isOptedOut(tenant, shipment)) return 'skipped';

      const policy = await ctx.brandPolicy(shipment.brand);
      if (!conversation.reminder_sent_at && policy.reminderEnabled) {
        await db.query('UPDATE conversations SET reminder_sent_at=$2 WHERE id=$1', [id, clock.now()]);
        await ctx.addMessage(id, 'agent', say('reminder', state.language));
        await ctx.event(tenant, awb, 'reminder_sent', 'agent');
        return 'reminded';
      }

      await ctx.saveState(id, { ...state, status: 'handoff', outcome: 'no_reply' });
      await ctx.setRecovery(tenant, awb, 'needs_ops');
      await ctx.event(tenant, awb, 'handoff', 'system', 'no reply after reminder');
      return 'handoff';
    });
  }

  async function runReminders() {
    const due = await db.query(
      `SELECT id FROM conversations
       WHERE owner='ai' AND status IN ('active','confirming') AND last_message_at < $1 LIMIT 200`,
      [minutesAgo(config.reminderMinutes)],
    );
    for (const row of due) await remind(row.id);
  }

  // Re-sends writes whose outcome is unknown, using their original keys.
  async function reconcile(olderThanSeconds = 30) {
    const stuck = await db.query<Operation>(
      `SELECT * FROM operations
       WHERE status IN ('pending','unknown') AND updated_at <= now() - make_interval(secs => $1)
       ORDER BY updated_at LIMIT 20`,
      [olderThanSeconds],
    );
    for (const { tenant, awb, key, conversation_id } of stuck) {
      await ctx.withLock(conversation_id, async () => {
        const result = await ctx.withLock(writeLock(tenant, awb), async () => {
          // Read again: a newer decision may have replaced it while we waited.
          const [operation] = await db.query<Operation>('SELECT * FROM operations WHERE tenant=$1 AND key=$2', [
            tenant,
            key,
          ]);
          if (!['pending', 'unknown'].includes(operation.status)) return null;
          return { operation, status: await send(db, await ctx.tmsFor(tenant), operation) };
        });
        if (!result || result.status === 'unknown') return;
        const { operation, status } = result;

        const conversation = await ctx.conversation(conversation_id);
        const state = { ...conversation.state };
        applyResult(state, operation.action, status);
        if (conversation.status === 'opted_out') state.status = 'opted_out';
        await ctx.saveState(conversation.id, state);
        await ctx.setRecovery(tenant, conversation.awb, recoveryStatus(operation.action, status));

        if (state.status !== 'opted_out' && conversation.owner === 'ai') {
          await ctx.addMessage(conversation.id, 'agent', resultMessage(operation.action, status, state.language));
        }
      });
    }
  }

  return { remind, runReminders, reconcile };
}
