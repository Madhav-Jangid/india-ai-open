// The conversation state machine: current state and one message go in, replies and
// at most one confirmed action come out. It never touches the database or the TMS.
import { dateProblem, slotOver, todayIst, validDates } from '../lib/dates.ts';
import type { Action, AddressParts, AgentState, Intent, Language, LlmUsage, Understanding } from '../types.ts';
import {
  correctHouseNumber,
  looksLikeAddress,
  parseAddress,
  parsePincode,
  wantsAddressChange,
} from './address.ts';
import { classify, type Classifier } from './llm.ts';
import {
  confirmsRefusal,
  detectLanguage,
  hasDoubt,
  insistsOnCash,
  isAgreement,
  isNegated,
  keepsParcel,
  questionIn,
  understand,
  wantsParcel,
} from './nlu.ts';
import { dayLabel, say, slotWord, type ReplyKey } from './replies.ts';

export type AgentContext = {
  reasonCode: string;
  brand: string;
  amount: number;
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

// After this many messages in a row that we cannot read, a person takes over.
const MAX_UNCLEAR = 3;
const NEEDED_ACTION: Partial<Record<Intent, Action['type']>> = {
  reattempt: 'reattempt',
  refusal: 'rto',
  prepaid: 'prepaid',
  address: 'address_update',
};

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
  const maybeAddress = collectingAddress(state, ctx) || looksLikeAddress(text);
  if (read.intent === 'unknown' && !maybeAddress && !questionIn(text)) {
    const guess = await (ctx.classify ?? classify)(text, { name: ctx.customerName, today });
    if (guess) {
      usage = guess.usage;
      if (!confirmsAlone(state, text, guess.understanding)) read = guess.understanding;
    }
  }
  state.lastIntent = read.intent;

  const result = await decide({ state, text, read, ctx, today });
  return { state, usage, ...result };
}

// A label from the model may not confirm a return, or anything the customer hedged on.
function confirmsAlone(state: AgentState, text: string, guess: Understanding): boolean {
  const { proposal } = state;
  if (!proposal) return false;
  if (guess.intent === 'yes') return proposal.type === 'rto' || isNegated(text) || hasDoubt(text);
  return NEEDED_ACTION[guess.intent] === proposal.type && !guess.date && !guess.slot;
}

async function decide(turn: Turn): Promise<Reply> {
  const { state, read } = turn;

  if (read.intent === 'opt_out') return optOut(turn);
  if (state.status === 'opted_out') return { replies: [] };
  if (read.intent === 'abuse') return closeAfterAbuse(turn);
  if (state.status === 'closed' && ['yes', 'no', 'unknown'].includes(read.intent))
    return reply(turn, 'close_abuse');
  if (read.intent === 'discount') return refuseDiscount(turn);
  if (read.intent === 'off_topic') return withOpenQuestion(turn, text(turn, 'redirect'));

  // A customer who was handed off can still answer the question we last asked.
  const waiting = state.status === 'confirming' || (state.status === 'handoff' && state.unclear >= MAX_UNCLEAR);
  if (waiting && state.proposal) {
    const answer = handleConfirmation(turn, state.proposal);
    if (answer) return answer;
  }

  if (isRecorded(state)) {
    if (!changesOutcome(turn)) return reply(turn, answerTo(turn) ?? recordedKey(state));
    if (read.intent !== 'reattempt') state.address = {};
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

const isRecorded = (state: AgentState) => state.status === 'resolved' || state.status === 'writing';
const recordedKey = (state: AgentState) => (state.status === 'writing' ? 'write_pending' : 'already_done');

// A recorded outcome is reopened only by a clear request for a different one.
function changesOutcome({ state, read, text }: Turn): boolean {
  const wanted = wantsAddressChange(text) ? 'address_update' : NEEDED_ACTION[read.intent];
  if (!wanted) return false;
  // The TMS accepts a new slot after another slot, and even after a return.
  if (wanted === 'reattempt') return state.status === 'resolved' || state.outcome === 'reattempt';
  if (state.status === 'writing' || state.outcome === 'rto') return false;
  if (wanted === 'address_update') return wantsAddressChange(text) || Boolean(parsePincode(text));
  return wanted !== state.outcome;
}

function text(turn: Turn, key: ReplyKey, vars?: Vars): string {
  const { brand, amount } = turn.ctx;
  return say(key, turn.state.language, { brand, amount, ...vars });
}

function reply(turn: Turn, key: ReplyKey, vars?: Vars): Reply {
  return { replies: [text(turn, key, vars)] };
}

const withOpenQuestion = (turn: Turn, first: string): Reply =>
  isRecorded(turn.state) ? { replies: [first] } : { replies: [first, openQuestion(turn)] };

function answerTo(turn: Turn): ReplyKey | null {
  const question = questionIn(turn.text);
  return question && `answer_${question}`;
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

// The question to ask when a chat comes back from the desk.
export function nextQuestion(state: AgentState, ctx: AgentContext): string {
  const today = ctx.today ?? todayIst();
  return openQuestion({ state, ctx, today, text: '', read: { intent: 'unknown', date: null, slot: null } });
}

// Repeats whatever the agent is currently waiting for.
function openQuestion(turn: Turn): string {
  const { state, ctx } = turn;
  if (state.proposal) return confirmationQuestion(turn, state.proposal);
  if (state.date && !state.slot) return text(turn, 'ask_slot', { date: dayLabel(state.date, state.language) });
  if (collectingAddress(state, ctx)) return text(turn, missingAddressPart(state.address) ?? 'ask_address');
  return text(turn, 'ask_day', { dates: dateList(turn) });
}

function missingAddressPart({ line1, landmark, pincode }: AddressParts): ReplyKey | null {
  if (!line1) return 'ask_address';
  if (!pincode) return 'ask_pincode';
  return landmark ? null : 'ask_landmark';
}

function propose(turn: Turn, action: Action): Reply {
  const { state, ctx } = turn;
  if (!ctx.allowedActions.includes(action.type)) {
    state.status = 'handoff';
    state.proposal = undefined;
    return reply(turn, 'not_allowed');
  }
  state.unclear = 0;
  state.proposal = action;
  state.status = 'confirming';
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
  if (!isRecorded(state)) {
    state.status = 'closed';
    state.outcome = 'close_politely';
  }
  return reply(turn, 'close_abuse');
}

// Always says no. "Give 10% off and come tomorrow evening" also gets its slot question.
function refuseDiscount(turn: Turn): Reply {
  const { state, read, ctx } = turn;
  const no = text(turn, 'no_discount');
  if (isRecorded(state)) return { replies: [no] };
  if (state.status !== 'confirming' && (read.date || read.slot)) {
    return { replies: [no, ...handleReattempt(turn).replies] };
  }
  if (state.status === 'active' && !state.date && ctx.allowedActions.includes('rto')) {
    return { replies: [no, text(turn, 'offer_choice')] };
  }
  return withOpenQuestion(turn, no);
}

// Returns null when the message is not an answer, so normal handling continues.
function handleConfirmation(turn: Turn, proposal: Action): Reply | null {
  const { state, read, today } = turn;

  // New details in the same message win over a bare "yes".
  const changedSlot =
    proposal.type === 'reattempt' &&
    ((read.date && read.date !== proposal.date) || (read.slot && read.slot !== proposal.slot));
  const changedAddress = proposal.type === 'address_update' && read.intent === 'address';
  const changedMind = ['refusal', 'prepaid'].includes(read.intent) && NEEDED_ACTION[read.intent] !== proposal.type;
  if (changedSlot || changedAddress || changedMind) return null;

  const paysCash = proposal.type === 'prepaid' && insistsOnCash(turn.text);
  if (paysCash && (read.date || read.slot)) return null;
  if (read.intent === 'no' || paysCash || (proposal.type === 'rto' && takesParcel(turn))) {
    state.status = 'active';
    state.proposal = state.date = state.slot = undefined;
    if (proposal.type === 'address_update') {
      state.address.line1 = undefined;
      return reply(turn, 'ask_address');
    }
    return { replies: [openQuestion(turn)] };
  }

  // Only a "yes", or a repeat of this same proposal such as "haan, prepaid", confirms it.
  const isClear = !isNegated(turn.text) && !hasDoubt(turn.text);
  const repeated = proposal.type === 'rto' ? confirmsRefusal(turn.text) : isClear;
  const sameRequest = NEEDED_ACTION[read.intent] === proposal.type;
  // Not sure about the return: ask again, and after a few tries bring in a person.
  if (proposal.type === 'rto' && ['refusal', 'yes'].includes(read.intent) && !repeated) return handleOther(turn);
  // "yes, and come tomorrow" still confirms an address or payment change, never a return.
  const yesWithDay = read.intent === 'reattempt' && proposal.type !== 'rto' && isAgreement(turn.text);
  if (read.intent !== 'yes' && !(sameRequest && repeated) && !yesWithDay) return null;

  // The proposed day may have passed while we were waiting for the answer.
  if (
    proposal.type === 'reattempt' &&
    (dateProblem(proposal.date, today) || slotOver(proposal.date, proposal.slot))
  ) {
    state.status = 'active';
    state.proposal = state.date = state.slot = undefined;
    return reply(turn, 'ask_day', { dates: dateList(turn) });
  }

  state.status = 'writing';
  state.outcome = proposal.type;
  return { replies: [], execute: proposal };
}

// "Chahiye, rakh lunga" or "cancel mat karo" while a return is being confirmed.
function takesParcel({ read, text }: Turn): boolean {
  if (!['yes', 'unknown', 'refusal'].includes(read.intent) || read.date || read.slot) return false;
  return wantsParcel(text) || (read.intent === 'unknown' && keepsParcel(text));
}

const collectingAddress = (state: AgentState, ctx: AgentContext) =>
  Boolean(state.address.line1 || state.address.pincode || state.wantsAddress) ||
  ctx.reasonCode === 'ADDRESS_ISSUE';

// Collects address line, landmark and pincode over one or more messages.
async function handleAddress(turn: Turn): Promise<Reply | null> {
  const { state, read, ctx } = turn;
  const collecting = collectingAddress(state, ctx);
  const parts = parseAddress(turn.text, ctx.city);

  const asksForChange = wantsAddressChange(turn.text) && !(read.date && read.slot) && !parts.landmark;
  // "No, it's flat 9 not 7" is corrected and read back. When it is not clear which
  // number is meant, the whole line is asked for again.
  const confirming = state.proposal?.type === 'address_update' ? state.proposal : null;
  const corrected = confirming && correctHouseNumber(turn.text, confirming.line1);
  if (corrected && !parts.landmark) {
    state.address.line1 = corrected;
    return propose(turn, { ...confirming, line1: corrected });
  }
  const correctsNumber = confirming && /\bnot\b.*\d/i.test(turn.text);
  if ((asksForChange && !state.address.line1) || (correctsNumber && read.intent === 'address')) {
    state.wantsAddress = true;
    state.status = 'active';
    state.proposal = state.address.line1 = undefined;
    return reply(turn, 'ask_address');
  }

  const pinOnly = collecting ? parsePincode(turn.text, Boolean(state.address.line1)) : null;
  const answersLandmark =
    Boolean(state.askedLandmark && !state.address.landmark) &&
    ['unknown', 'address'].includes(read.intent) &&
    !/\?\s*$|\b(no(?!\.?\s*\d)|not|don'?t|nahi|nahin)\b|नहीं|இல்லை/i.test(turn.text);
  const hasPart = read.intent === 'address' || pinOnly || answersLandmark || (collecting && parts.landmark);
  if (!hasPart) return null;

  if (answersLandmark && !parts.landmark && !parts.pincode) {
    parts.landmark = turn.text.trim().replace(/[.।]+$/, '');
    parts.line1 = undefined;
  }
  for (const [key, value] of Object.entries(parts)) {
    if (value) state.address[key as keyof AddressParts] = value;
  }
  state.status = 'active';
  state.proposal = undefined;

  const pin = parts.pincode ?? pinOnly;
  if (pin) {
    state.address.pincode = undefined;
    try {
      if (!(await ctx.serviceable(pin))) return reply(turn, 'bad_pincode', { pin });
    } catch {
      return reply(turn, 'pincode_unchecked');
    }
    state.address.pincode = pin;
  }

  const missing = missingAddressPart(state.address);
  if (missing) {
    state.askedLandmark = missing === 'ask_landmark';
    return reply(turn, missing);
  }
  const { line1, landmark, pincode, city = ctx.city } = state.address as Required<AddressParts>;
  return propose(turn, { type: 'address_update', line1, landmark, city, pincode });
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
    state.slot = undefined;
    // Keep the day while a later slot is still open on it.
    if (slotOver(state.date, 'evening')) state.date = undefined;
    return reply(turn, 'slot_over', { dates: dateList(turn) });
  }
  if (!state.date) return reply(turn, 'ask_day', { dates: dateList(turn) });
  if (!state.slot) return reply(turn, 'ask_slot', { date: dayLabel(state.date, state.language) });
  return propose(turn, { type: 'reattempt', date: state.date, slot: state.slot });
}

// Simple questions, short answers to the opening question, and anything we could not read.
function handleOther(turn: Turn): Reply {
  const { state, read, ctx } = turn;

  const answer = read.intent === 'unknown' ? answerTo(turn) : null;
  if (answer) return withOpenQuestion(turn, text(turn, answer));

  if (state.status === 'active' && !collectingAddress(state, ctx)) {
    if (read.intent === 'no' && ctx.reasonCode === 'CUSTOMER_REFUSED') {
      return propose(turn, { type: 'rto', reason: 'Customer no longer wants the parcel' });
    }
    if (read.intent === 'yes' || insistsOnCash(turn.text)) return { replies: [openQuestion(turn)] };
  }

  state.unclear += 1;
  if (state.unclear >= MAX_UNCLEAR) {
    state.status = 'handoff';
    return reply(turn, 'handoff');
  }
  return withOpenQuestion(turn, text(turn, 'clarify'));
}

const OPENINGS = [
  'CUSTOMER_NOT_REACHABLE',
  'ADDRESS_ISSUE',
  'FUTURE_DELIVERY_REQUESTED',
  'CUSTOMER_REFUSED',
  'COD_NOT_READY',
] as const;

// The first question. It never offers something the brand does not allow.
export function openingKey(reasonCode: string, allowedActions: string[]): ReplyKey {
  if (reasonCode === 'CUSTOMER_REFUSED' && !allowedActions.includes('rto')) return 'open_REFUSED_NO_RETURN';
  if (reasonCode === 'COD_NOT_READY' && !allowedActions.includes('prepaid')) return 'open_COD_ONLY';
  return `open_${OPENINGS.find((known) => known === reasonCode) ?? 'CUSTOMER_NOT_REACHABLE'}`;
}
