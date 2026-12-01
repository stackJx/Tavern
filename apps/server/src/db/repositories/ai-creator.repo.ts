import { aiCreatorSessionSchema, aiCreatorTurnSchema } from '@tavern/shared';
import type { AiCreatorSession, AiCreatorTurn, CreatorKind } from '@tavern/shared';
import { one, run, transaction } from '../connection.js';
import type { Database } from '../connection.js';
import { records } from './record.js';

export function aiCreatorRepository(db: Database) {
  const sessions = records(db, 'ai_creator_sessions', aiCreatorSessionSchema, {
    ownerScoped: true, booleans: ['with_lorebook'], json: { locked_fields: [], current_draft: {} },
  });
  const turns = records(db, 'ai_creator_turns', aiCreatorTurnSchema, { json: { draft_snapshot: null, changed_fields: [] } });

  return {
    ...sessions,
    insert(fields: Omit<Parameters<typeof sessions.insert>[0], 'draft_art_path'>) {
      return sessions.insert({ draft_art_path: null, ...fields });
    },
    list(kind?: CreatorKind) {
      const order = 'ORDER BY updated_at DESC, id DESC';
      return kind ? sessions.list('WHERE kind = ? ' + order, kind) : sessions.list(order);
    },
    detail(id: string) {
      const session = sessions.get(id);
      return session && { ...session, turns: turns.list('WHERE session_id = ? ORDER BY seq', id) };
    },
    history(id: string, limit: number) {
      return sessions.get(id) ? turns.list('WHERE session_id = ? ORDER BY seq DESC LIMIT ?', id, limit).reverse() : [];
    },
    snapshot(id: string, turnId: string) {
      if (!sessions.get(id)) return;
      const turn = turns.get(turnId);
      if (turn?.session_id === id) return turn.draft_snapshot;
    },
    append(id: string, user: Pick<AiCreatorTurn, 'id' | 'content'>,
      assistant: Pick<AiCreatorTurn, 'id' | 'content' | 'draft_snapshot' | 'changed_fields'>, draft: AiCreatorSession['current_draft']) {
      return transaction(db, () => {
        if (!sessions.get(id)) return;
        const seq = Number(one(db, 'SELECT COALESCE(MAX(seq), 0) AS seq FROM ai_creator_turns WHERE session_id = ?', id)?.seq);
        const now = new Date().toISOString();
        run(db, 'INSERT INTO ai_creator_turns (id, session_id, seq, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          user.id, id, seq + 1, 'user', user.content, now);
        run(db, `INSERT INTO ai_creator_turns
          (id, session_id, seq, role, content, draft_snapshot_json, changed_fields_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          assistant.id, id, seq + 2, 'assistant', assistant.content,
          assistant.draft_snapshot && JSON.stringify(assistant.draft_snapshot), JSON.stringify(assistant.changed_fields), now);
        return { turn: turns.get(assistant.id)!, session: sessions.update(id, { current_draft: draft })! };
      });
    },
  };
}
