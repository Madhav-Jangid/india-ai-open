// Runs a confirmed action against the TMS and updates local records to match.
import { dayLabel, say, slotWord } from '../agent/replies.ts';
import { config } from '../config.ts';
import { prepare, send, type OpStatus } from '../tms/writeback.ts';
import type { Action, AgentState, Language } from '../types.ts';
import type { Context, Conversation, Shipment } from './context.ts';

const RECOVERY_STATUS: Record<Action['type'], string> = {
  reattempt: 'reattempt_booked',
  address_update: 'address_updated',
  prepaid: 'prepaid',
  rto: 'rto',
  opt_out: 'opted_out',
};

export function recoveryStatus(action: Action, status: OpStatus): string {
  if (action.type === 'opt_out' || status === 'confirmed') return RECOVERY_STATUS[action.type];
  return status === 'unknown' ? 'write_pending' : 'needs_ops';
}

export function applyResult(state: AgentState, action: Action, status: OpStatus) {
  state.outcome = action.type;
  if (action.type === 'opt_out') state.status = 'opted_out';
  else if (status === 'confirmed') state.status = 'resolved';
  else state.status = status === 'unknown' ? 'writing' : 'handoff';
}

// What the customer is told. "Done" is only said once the TMS has accepted it.
export function resultMessage(action: Action, status: OpStatus, language: Language): string {
  if (status === 'unknown') return say('write_pending', language);
  if (status !== 'confirmed') return say('write_failed', language);
  switch (action.type) {
    case 'reattempt':
      return say('done_reattempt', language, {
        date: dayLabel(action.date, language),
        slot: slotWord(action.slot, language),
      });
    case 'address_update':
      return say('done_address', language);
    case 'prepaid':
      return say('done_prepaid', language);
    case 'rto':
      return say('done_rto', language);
    case 'opt_out':
      return say('opted_out', language);
  }
}

// Call this while holding the shipment's lock.
export async function performAction(
  ctx: Context,
  conversation: Conversation,
  shipment: Shipment,
  state: AgentState,
  action: Action,
): Promise<OpStatus> {
  const { tenant, awb, id } = conversation;
  const operation = await prepare(ctx.db, tenant, awb, shipment.ndr_id, id, action);
  // Saved between the two steps, so a crash always leaves a write to recover.
  if (action.type !== 'opt_out') Object.assign(state, { status: 'writing', outcome: action.type });
  await ctx.saveState(id, state);
  const deadlineMs = config.tms.writeDeadlineMs;
  const status = await send(ctx.db, await ctx.tmsFor(tenant), operation, { deadlineMs });
  applyResult(state, action, status);
  await ctx.setRecovery(tenant, awb, recoveryStatus(action, status));
  if (state.status === 'handoff') await ctx.event(tenant, awb, 'handoff', 'system', 'the TMS rejected the write');
  return status;
}
