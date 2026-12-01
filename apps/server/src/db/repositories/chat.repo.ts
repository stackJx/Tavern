import { ownerId } from '../../core/cloud/scope.js';
import { chatMemorySchema, chatSchema, messageSchema, tokenCounter } from '@tavern/shared';
import type { Chat, Message, Role } from '@tavern/shared';
import type { ImportedTurn } from '../../core/chat-transfer/index.js';
import { chatTree, mirrorSwipe, swipeState, updateSwipeMeta } from '../../core/chat-tree/index.js';
import { resolveActiveMemory } from '../../core/memory/index.js';
import { run, transaction } from '../connection.js';
import type { Database } from '../connection.js';
import { chatParticipantRepository } from './chat-participant.repo.js';
import { illustrationRepository } from './illustration.repo.js';
import { messageStateRepository } from './message-state.repo.js';
import { records } from './record.js';

export function chatRepository(db: Database) {
  const storage = records(db, 'chats', chatSchema, {
    json: {
      active_lorebook_ids: [], memory_config: {}, visual_config: {}, group_config: {}, vault_config: {},
      pacing_config: {},
    },
    nullableBooleans: ['state_enabled'],
    ownerScoped: true,
  });
  const participants = chatParticipantRepository(db);
  const states = messageStateRepository(db);
  const illustrations = illustrationRepository(db);
  const messages = records(db, 'messages', messageSchema, { json: { swipes: [], metadata: {} } });
  const memoryRows = records(db, 'chat_memories', chatMemorySchema, { booleans: ['is_stale'] });
  const memories = {
    ...memoryRows,
    list: (chatId: string) => memoryRows.list('WHERE chat_id = ? ORDER BY updated_at DESC, created_at DESC, rowid DESC', chatId),
  };
  const tree = (chatId: string) => chatTree(
    ownerId() && !storage.get(chatId) ? [] : messages.list('WHERE chat_id = ? ORDER BY created_at ASC, id ASC', chatId),
    storage.get(chatId)?.active_leaf_message_id ?? null,
  );
  const listActivePath = (chatId: string) => tree(chatId).activePath;
  const getMessage = (chatId: string, messageId: string) => {
    if (ownerId() && !storage.get(chatId)) return;
    const message = messages.get(messageId);
    return message?.chat_id === chatId ? message : undefined;
  };
  const setLeaf = (chatId: string, id: string | null) => storage.update(chatId, { active_leaf_message_id: id });
  const touch = (chatId: string) => run(db, 'UPDATE chats SET updated_at = ? WHERE id = ?', new Date().toISOString(), chatId);
  const insert = (fields: Omit<Chat, 'id' | 'created_at' | 'updated_at' | 'active_leaf_message_id'>, id?: string) =>
    storage.insert({ ...fields, active_leaf_message_id: null }, id);

  function markCoveredStale(chatId: string, messageId: string) {
    const checkpoints = memories.list(chatId).filter((memory) => !memory.is_stale && memory.covered_until_message_id);
    if (!checkpoints.length) return;
    const affected = new Set(tree(chatId).descendants(messageId).map(({ id }) => id));
    for (const memory of checkpoints) {
      if (affected.has(memory.covered_until_message_id!)) {
        // Keep checkpoint ordering based on when the summary changed, not when it was flagged.
        run(db, 'UPDATE chat_memories SET is_stale = 1 WHERE id = ?', memory.id);
      }
    }
  }

  function storeSwipe(current: Message, swipes: string[], index: number, metadata: Message['metadata']) {
    const content = swipes[index];
    if (content !== current.content) markCoveredStale(current.chat_id, current.id);
    return messages.update(current.id, {
      swipes, content, active_swipe_index: index, metadata,
      token_count: tokenCounter.countMessage({ role: current.role, content }),
    });
  }

  return {
    ...storage,
    insert, memories, states, illustrations, participants, tree, touch,
    list(characterId?: string) {
      if (characterId) return storage.list(
        'WHERE character_id = ? OR id IN (SELECT chat_id FROM chat_participants WHERE character_id = ?) ORDER BY updated_at DESC, id',
        characterId, characterId,
      );
      return storage.list('ORDER BY updated_at DESC, id');
    },
    listActivePath,
    listMessages: listActivePath,
    getMessage,
    importLinear(chatId: string, turns: ImportedTurn[]) {
      let parent_id: string | null = null;
      for (const [index, { created_at, ...turn }] of turns.entries()) {
        const inserted: Message = messages.insert({
          ...turn, speaker_character_id: null, chat_id: chatId, parent_id, seq: index + 1, token_count: tokenCounter.countMessage(turn),
        }, undefined, created_at);
        parent_id = inserted.id;
      }
      setLeaf(chatId, parent_id);
    },
    addMessage(chatId: string, role: Role, content: string, metadata: Message['metadata'] = {}, parentId?: string | null, speaker_character_id: string | null = null) {
      return transaction(db, () => {
        const savedLeaf = storage.get(chatId)?.active_leaf_message_id;
        const previous = parentId === undefined
          ? savedLeaf ? getMessage(chatId, savedLeaf) ?? tree(chatId).leaf : tree(chatId).leaf
          : parentId === null ? undefined : getMessage(chatId, parentId);
        if (parentId && !previous) throw new Error('Parent message is outside this conversation');
        const message = messages.insert({
          chat_id: chatId, parent_id: previous?.id ?? null, seq: (previous?.seq ?? 0) + 1, role,
          content, speaker_character_id, swipes: [content], active_swipe_index: 0,
          token_count: tokenCounter.countMessage({ role, content }), metadata,
        });
        setLeaf(chatId, message.id);
        return message;
      });
    },
    updateMessage(chatId: string, messageId: string, content: string, metadata?: Message['metadata']) {
      return transaction(db, () => {
        const current = getMessage(chatId, messageId);
        if (!current) return;
        const { swipes, active, meta } = swipeState(current);
        swipes[active] = content;
        if (metadata) meta[active] = updateSwipeMeta(meta[active], metadata);
        const message = storeSwipe(current, swipes, active, mirrorSwipe(metadata ?? current.metadata, active, meta));
        touch(chatId);
        return message;
      });
    },
    appendSwipe(chatId: string, current: Message, metadata: Message['metadata']) {
      return transaction(db, () => {
        const { swipes, meta } = swipeState(current);
        const index = swipes.length;
        swipes.push('');
        meta[index] = updateSwipeMeta({ createdAt: new Date().toISOString() }, metadata);
        const message = storeSwipe(current, swipes, index, mirrorSwipe(current.metadata, index, meta))!;
        touch(chatId);
        return message;
      });
    },
    switchMessageSwipe(chatId: string, current: Message, index: number) {
      return transaction(db, () => {
        const { swipes, meta } = swipeState(current);
        const message = storeSwipe(current, swipes, index, mirrorSwipe(current.metadata, index, meta))!;
        touch(chatId);
        return message;
      });
    },
    deleteMessageSwipe(chatId: string, current: Message, index: number) {
      return transaction(db, () => {
        const { swipes, active, meta } = swipeState(current);
        swipes.splice(index, 1);
        states.deleteSwipe(current.id, index);
        illustrations.deleteSwipe(current.id, index);
        const shifted = Object.fromEntries(Object.entries(meta)
          .filter(([old]) => Number(old) !== index)
          .map(([old, value]) => [Number(old) > index ? Number(old) - 1 : Number(old), value]));
        const next = Math.min(active > index ? active - 1 : active, swipes.length - 1);
        const message = storeSwipe(current, swipes, next, mirrorSwipe(current.metadata, next, shifted))!;
        touch(chatId);
        return message;
      });
    },
    switchBranch(chatId: string, target: string) {
      const leaf = tree(chatId).resolveDescendantLeaf(target);
      return leaf && setLeaf(chatId, leaf.id);
    },
    cloneBranch(chat: Chat, target: string, title?: string) {
      const path = tree(chat.id).pathTo(target);
      if (!path.length) return;
      return transaction(db, () => {
        const { id: _id, created_at: _created, updated_at: _updated, active_leaf_message_id: _leaf, ...config } = chat;
        const clone = insert({ ...config, title: title ?? chat.title + ' · 分支' });
        for (const member of participants.list(chat.id)) {
          participants.add(clone.id, member.character_id, member.sort_order);
          participants.update(clone.id, member.character_id, member);
        }
        const ids = new Map<string, string>();
        let parentId: string | null = null;
        for (const node of path) {
          const { id, branch: _branch, created_at: _created, updated_at: _updated, ...fields } = node;
          const copied: Message = messages.insert({ ...fields, chat_id: clone.id, parent_id: parentId });
          ids.set(id, copied.id);
          states.cloneMessage(id, copied.id, clone.id);
          parentId = copied.id;
        }
        const { activeMemory } = resolveActiveMemory(path, memories.list(chat.id));
        if (activeMemory) {
          const { id: _id, created_at: _created, updated_at: _updated, ...memory } = activeMemory;
          memories.insert({ ...memory, chat_id: clone.id, covered_until_message_id: memory.covered_until_message_id && ids.get(memory.covered_until_message_id)! });
        }
        return setLeaf(clone.id, parentId)!;
      });
    },
    deleteMessages(chatId: string, messageId: string, cascade: boolean) {
      return transaction(db, () => {
        const snapshot = tree(chatId);
        const current = snapshot.byId.get(messageId);
        if (!current) return false;
        const subtree = snapshot.descendants(messageId);
        if (cascade) {
          const deleting = new Set(subtree.map(({ id }) => id));
          if (snapshot.leaf && deleting.has(snapshot.leaf.id)) {
            const siblings = snapshot.children.get(current.parent_id)!;
            const index = siblings.findIndex(({ id }) => id === messageId);
            const adjacent = siblings[index + 1] ?? siblings[index - 1];
            const leaf = adjacent && snapshot.resolveDescendantLeaf(adjacent.id);
            setLeaf(chatId, leaf?.id ?? current.parent_id);
          } else touch(chatId);
          for (const { id } of subtree) messages.remove(id);
        } else {
          markCoveredStale(chatId, messageId);
          if (snapshot.leaf?.id === messageId) {
            const children = snapshot.children.get(messageId);
            setLeaf(chatId, children?.length ? snapshot.resolveDescendantLeaf(messageId)?.id ?? null : current.parent_id);
          } else touch(chatId);
          run(db, 'UPDATE messages SET parent_id = ? WHERE chat_id = ? AND parent_id = ?', current.parent_id, chatId, messageId);
          for (const node of subtree.slice(1)) run(db, 'UPDATE messages SET seq = ? WHERE id = ? AND chat_id = ?', node.seq - 1, node.id, chatId);
          messages.remove(messageId);
        }
        return true;
      });
    },
  };
}
