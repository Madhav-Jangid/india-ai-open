import type { Db } from '../db/index.ts';
import { createContext } from './context.ts';
import { createConversations } from './conversations.ts';
import { createDesk } from './desk.ts';
import { createFollowups } from './followups.ts';
import { createIngestion } from './ingestion.ts';

export type Service = ReturnType<typeof createService>;

export function createService(db: Db) {
  const ctx = createContext(db);
  const conversations = createConversations(ctx);
  return {
    ...ctx,
    conversations,
    ingestion: createIngestion(ctx, conversations.start),
    followups: createFollowups(ctx),
    desk: createDesk(ctx, conversations.resume),
  };
}
