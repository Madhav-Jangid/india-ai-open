// The conversation state machine: current state and one message go in, replies and
// at most one confirmed action come out. It never touches the database or the TMS.
import { dateProblem, slotOver, todayIst, validDates } from '../lib/dates.ts';
import type { Action, AddressParts, AgentState, Language, LlmUsage, Understanding } from '../types.ts';
import { looksLikeAddress, parseAddress, parsePincode } from './address.ts';
import { classify, type Classifier } from './llm.ts';
import { detectLanguage, isAgreement, isNegated, understand } from './nlu.ts';
import { dayLabel, say, slotWord, type ReplyKey } from './replies.ts';

export type AgentContext = {
  reasonCode: string;
  city: string;
  customerName: string;
  allowedActions: string[];
  languages: Language[];
  serviceable: (pincode: string) => Promise<boolean>;
  classify?: Classifier;
  today?: string;
};

export type AgentResult = { state: AgentState; replies: string[]; execute?: Action; usage?: LlmUsage };

type Turn = {
  state: AgentState;
  text: string;
  read: Understanding;
  ctx: AgentContext;
  today: string;
};

type Reply = { replies: string[]; execute?: Action };
type Vars = Record<string, string | number>;

export const initialState = (language: Language): AgentState => ({
  status: 'active',
  language,
  address: {},
  unclear: 0,
});

export async function step(previous: AgentState, text: string, ctx: AgentContext): Promise<AgentResult> {
  const today = ctx.today ?? todayIst();
  const state = structuredClone(previous);
  const language = detectLanguage(text);
  if (language && ctx.languages.includes(language)) state.language = language;

  let read = understand(text, today);
  let usage: LlmUsage | undefined;
  // The model is asked only when the rules fail, and never about a possible address.
  if (read.intent === 'unknown' && ctx.reasonCode !== 'ADDRESS_ISSUE' && !looksLikeAddress(text)) {
    const guess = await (ctx.classify ?? classify)(text, { name: ctx.customerName, today });
    if (guess) ({ understanding: read, usage } = guess);
  }
  state.lastIntent = read.intent;

  const result = await decide({ state, text, read, ctx, today });
  return { state, usage, ...result };
}

async function decide(turn: Turn): Promise<Reply> {
  const { state, read } = turn;

  if (read.intent === 'opt_out') return optOut(turn);
  if (state.status === 'opted_out') return { replies: [] };
  if (read.intent === 'abuse') return closeAfterAbuse(turn);
  if (read.intent === 'discount') return reply(turn, 'no_promise');
  if (read.intent === 'off_topic') return { replies: [text(turn, 'redirect'), openQuestion(turn)] };

  if (state.status === 'confirming' && state.proposal) {
    const answer = handleConfirmation(turn, state.proposal);
    if (answer) return answer;
  }

  // Once an outcome is recorded, only a new delivery slot reopens the case.
  if (state.status === 'resolved' || state.status === 'writing') {
    const newSlot = state.outcome === 'reattempt' && read.intent === 'reattempt';
    if (!newSlot) return reply(turn, 'already_done');
  }

  if (read.intent === 'refusal') {
    return propose(turn, { type: 'rto', reason: 'Customer refused or says they did not order' });
  }
  if (read.intent === 'prepaid') return propose(turn, { type: 'prepaid' });

  const address = await handleAddress(turn);
  if (address) return address;

  if (read.intent === 'reattempt') return handleReattempt(turn);
  return handleOther(turn);
}

function text(turn: Turn, key: ReplyKey, vars?: Vars): string {
  return say(key, turn.state.language, vars);
}

function reply(turn: Turn, key: ReplyKey, vars?: Vars): Reply {
  return { replies: [text(turn, key, vars)] };
}

function dateList(turn: Turn): string {
  return validDates(turn.today)
    .map((date) => dayLabel(date, turn.state.language))
    .join(', ');
}

function confirmationQuestion(turn: Turn, action: Action): string {
  const { language } = turn.state;
  if (action.type === 'reattempt') {
    const vars = { date: dayLabel(action.date, language), slot: slotWord(action.slot, language) };
    return text(turn, 'confirm_reattempt', vars);
  }
  if (action.type === 'address_update') {
    const address = `${action.line1}, ${action.landmark}, ${action.city} ${action.pincode}`;
    return text(turn, 'confirm_address', { address });
  }
  return text(turn, action.type === 'prepaid' ? 'confirm_prepaid' : 'confirm_rto');
}

// Repeats whatever the agent is currently waiting for.
function openQuestion(turn: Turn): string {
  const { state, ctx } = turn;
  if (state.status === 'confirming' && state.proposal) return confirmationQuestion(turn, state.proposal);
  if (state.date && !state.slot) return text(turn, 'ask_slot', { date: dayLabel(state.date, state.language) });
  if (ctx.reasonCode === 'ADDRESS_ISSUE') return text(turn, 'ask_address');
  return text(turn, 'ask_day', { dates: dateList(turn) });
}

function propose(turn: Turn, action: Action): Reply {
  if (!turn.ctx.allowedActions.includes(action.type)) {
    turn.state.status = 'handoff';
    return reply(turn, 'not_allowed');
  }
  turn.state.proposal = action;
  turn.state.status = 'confirming';
  return { replies: [confirmationQuestion(turn, action)] };
}

function optOut(turn: Turn): Reply {
  const { state } = turn;
  if (state.status === 'opted_out') return { replies: [] };
  state.status = 'opted_out';
  state.outcome = 'opt_out';
  state.proposal = undefined;
  return { ...reply(turn, 'opted_out'), execute: { type: 'opt_out' } };
}

function closeAfterAbuse(turn: Turn): Reply {
  const { state } = turn;
  state.proposal = undefined;
  if (state.status !== 'resolved') {
    state.status = 'closed';
    state.outcome = 'close_politely';
  }
  return reply(turn, 'close_abuse');
}

// Returns null when the message is not an answer, so normal handling continues.
function handleConfirmation(turn: Turn, proposal: Action): Reply | null {
  const { state, read, today } = turn;

  // New details in the same message win over a bare "yes".
  const changedSlot =
    proposal.type === 'reattempt' &&
    ((read.date && read.date !== proposal.date) || (read.slot && read.slot !== proposal.slot));
  const changedAddress = proposal.type === 'address_update' && read.intent === 'address';
  const changedMind = read.intent === 'refusal' || (read.intent === 'prepaid' && proposal.type !== 'prepaid');
  if (changedSlot || changedAddress || changedMind) return null;

  if (read.intent === 'no') {
    state.status = 'active';
    state.proposal = state.date = state.slot = undefined;
    return { replies: [openQuestion(turn)] };
  }

  // Only a "yes", or a repeat of this same proposal such as "haan, prepaid", confirms it.
  const repeated = read.intent === proposal.type && !isNegated(turn.text);
  // "yes, and come tomorrow" still confirms an address or payment change, never a return.
  const yesWithDay = read.intent === 'reattempt' && proposal.type !== 'rto' && isAgreement(turn.text);
  if (read.intent !== 'yes' && !repeated && !yesWithDay) return null;

  // The proposed day may have passed while we were waiting for the answer.
  if (
    proposal.type === 'reattempt' &&
    (dateProblem(proposal.date, today) || slotOver(proposal.date, proposal.slot))
  ) {
    state.status = 'active';
    state.proposal = undefined;
    return reply(turn, 'ask_day', { dates: dateList(turn) });
  }

  state.status = 'writing';
  state.outcome = proposal.type;
  return { replies: [], execute: proposal };
}

const collectingAddress = ({ state, ctx }: Turn) =>
  Boolean(state.address.line1 || state.address.pincode) || ctx.reasonCode === 'ADDRESS_ISSUE';

// Collects address line, landmark and pincode over one or more messages.
async function handleAddress(turn: Turn): Promise<Reply | null> {
  const { state, read, ctx } = turn;
  const pinOnly = collectingAddress(turn) ? parsePincode(turn.text, Boolean(state.address.line1)) : null;
  const answeringLandmark =
    state.askedLandmark && !state.address.landmark && ['unknown', 'address', 'yes'].includes(read.intent);
  if (read.intent !== 'address' && !pinOnly && !answeringLandmark) return null;

  const parts = parseAddress(turn.text, ctx.city);
  if (answeringLandmark && !parts.landmark && !parts.pincode) {
    parts.landmark = turn.text.trim().replace(/[.।]+$/, '');
    parts.line1 = undefined;
  }
  for (const [key, value] of Object.entries(parts)) {
    if (value) state.address[key as keyof AddressParts] = value;
  }
  state.status = 'active';

  const pin = parts.pincode ?? pinOnly;
  if (pin) {
    let serviceable: boolean;
    try {
      serviceable = await ctx.serviceable(pin);
    } catch {
      state.address.pincode = undefined;
      return reply(turn, 'pincode_unchecked');
    }
    state.address.pincode = serviceable ? pin : undefined;
    if (!serviceable) {
      state.proposal = undefined;
      return reply(turn, 'bad_pincode', { pin });
    }
  }

  const { line1, landmark, pincode } = state.address;
  if (!line1) return reply(turn, 'ask_address');
  if (!pincode) return reply(turn, 'ask_pincode');
  if (!landmark) {
    state.askedLandmark = true;
    return reply(turn, 'ask_landmark');
  }
  return propose(turn, { type: 'address_update', line1, landmark, city: state.address.city ?? ctx.city, pincode });
}

function handleReattempt(turn: Turn): Reply {
  const { state, read, today } = turn;
  state.date = read.date ?? state.date;
  state.slot = read.slot ?? state.slot;
  state.status = 'active';
  state.proposal = undefined;

  const problem = state.date ? dateProblem(state.date, today) : null;
  if (problem) {
    state.date = undefined;
    return reply(turn, problem === 'sunday' ? 'date_sunday' : 'date_range', { dates: dateList(turn) });
  }
  if (state.date && state.slot && slotOver(state.date, state.slot)) {
    state.date = state.slot = undefined;
    return reply(turn, 'slot_over', { dates: dateList(turn) });
  }
  if (!state.date) return reply(turn, 'ask_day', { dates: dateList(turn) });
  if (!state.slot) return reply(turn, 'ask_slot', { date: dayLabel(state.date, state.language) });
  return propose(turn, { type: 'reattempt', date: state.date, slot: state.slot });
}

// Short answers to the opening question, and anything we could not understand.
function handleOther(turn: Turn): Reply {
  const { state, read, ctx } = turn;

  if (state.status === 'active' && !collectingAddress(turn)) {
    if (read.intent === 'no' && ctx.reasonCode === 'CUSTOMER_REFUSED') {
      return propose(turn, { type: 'rto', reason: 'Customer no longer wants the parcel' });
    }
    if (read.intent === 'yes') return { replies: [openQuestion(turn)] };
  }

  state.unclear += 1;
  if (state.unclear >= 3) {
    state.status = 'handoff';
    return reply(turn, 'handoff');
  }
  return { replies: [text(turn, 'clarify'), openQuestion(turn)] };
}

export function openingKey(reasonCode: string): ReplyKey {
  const known = [
    'CUSTOMER_NOT_REACHABLE',
    'ADDRESS_ISSUE',
    'FUTURE_DELIVERY_REQUESTED',
    'CUSTOMER_REFUSED',
    'COD_NOT_READY',
  ];
  return `open_${known.includes(reasonCode) ? reasonCode : 'CUSTOMER_NOT_REACHABLE'}` as ReplyKey;
}
