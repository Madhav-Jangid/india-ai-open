export type Language = 'en' | 'hi' | 'hinglish' | 'ta';
export type Slot = 'morning' | 'afternoon' | 'evening';

export type Intent =
  | 'opt_out'
  | 'abuse'
  | 'discount'
  | 'refusal'
  | 'prepaid'
  | 'reattempt'
  | 'address'
  | 'off_topic'
  | 'yes'
  | 'no'
  | 'unknown';

export type Action =
  | { type: 'reattempt'; date: string; slot: Slot; by?: 'desk' }
  | { type: 'address_update'; line1: string; landmark: string; city: string; pincode: string }
  | { type: 'prepaid' }
  | { type: 'rto'; reason: string }
  | { type: 'opt_out' };

export type ConversationStatus =
  'active' | 'confirming' | 'writing' | 'resolved' | 'closed' | 'handoff' | 'opted_out';

export type AddressParts = { line1?: string; landmark?: string; city?: string; pincode?: string };

export type AgentState = {
  status: ConversationStatus;
  language: Language;
  date?: string;
  slot?: Slot;
  address: AddressParts;
  askedLandmark?: boolean;
  wantsAddress?: boolean;
  proposal?: Action;
  outcome?: string;
  lastIntent?: Intent;
  unclear: number;
};

export type Understanding = { intent: Intent; date: string | null; slot: Slot | null };
export type LlmUsage = { input: number; output: number };

export const ALL_LANGUAGES: Language[] = ['en', 'hinglish', 'hi', 'ta'];
export const ALL_ACTIONS: Action['type'][] = ['reattempt', 'address_update', 'prepaid', 'rto', 'opt_out'];
export const SLOTS: Slot[] = ['morning', 'afternoon', 'evening'];
