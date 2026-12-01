import { realpathSync, renameSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { nanoid } from 'nanoid';
import type { CharacterDeleteImpact } from '@tavern/shared';
import { cloudScope, ownerId } from '../core/cloud/scope.js';
import { clearDanglingVisualPaths, removeLorebookDir, validArtId } from '../core/image-gen/art-files.js';
import { removeIllustrationFiles } from '../core/image-gen/files.js';
import type { ActiveSummaries } from '../core/memory/index.js';
import { transaction } from '../db/connection.js';
import type { Database } from '../db/connection.js';
import type { Repositories } from '../db/repositories/index.js';
import { memoryRepository } from '../db/repositories/memory.repo.js';
import { requireIdle } from './chats.js';
import type { ActiveGenerations } from './chats.js';
import { ApiError, requireFound } from './http.js';

export function characterManagement(db: Database, repos: Repositories, root: string, active: ActiveGenerations, summaries: ActiveSummaries) {
  const { characters, chats, lorebooks } = repos;
  function analyze(id: string) {
    const card = requireFound(characters.get(id), 'Character');
    const rooms = new Set(chats.participants.roomsFor(id));
    const allChats = cloudScope.exit(() => chats.list());
    const affected = allChats.filter((chat) => chat.character_id === id || rooms.has(chat.id));
    const user = ownerId();
    const own = user ? affected.filter(({ owner_user_id }) => owner_user_id === user) : affected;
    const solo = own.filter(({ chat_mode }) => chat_mode !== 'group');
    const groups = own.filter(({ chat_mode }) => chat_mode === 'group').map((chat) => {
      const members = chats.participants.list(chat.id);
      return { chat, members, id: chat.id, title: chat.title, participant_count: members.length, will_delete_group: members.length <= 2 };
    });
    const book = card.embedded_lorebook_id && lorebooks.get(card.embedded_lorebook_id);
    const exclusive = book && !book.is_global && !characters.list().some((other) =>
      other.id !== id && (other.embedded_lorebook_id === book.id || characters.bindings(other.id).includes(book.id)))
      && !allChats.some((chat) => (chat.character_id !== id || chat.chat_mode === 'group')
        && (chat.active_lorebook_ids.includes(book.id) || chat.visual_config.background_path?.startsWith(`lorebooks/${book.id}/`)))
      ? { id: book.id, name: book.name } : null;
    const impact: CharacterDeleteImpact = {
      solo_chat_count: solo.length, groups: groups.map(({ chat: _chat, members: _members, ...row }) => row),
      other_user_chat_count: affected.length - own.length, exclusive_embedded_lorebook: exclusive,
    };
    return { impact, solo, groups, own };
  }
  return {
    impact: (id: string) => analyze(id).impact,
    async remove(id: string, force: boolean, deleteEmbedded: boolean) {
      const { impact, solo, groups, own } = analyze(id);
      if (impact.other_user_chat_count) throw new ApiError(409, 'CHARACTER_IN_USE', 'Character is in another account’s conversation',
        { other_user_chat_count: impact.other_user_chat_count });
      if (groups.length && !force) throw new ApiError(409, 'CHARACTER_IN_GROUP', 'The character is in group conversations', { groups: impact.groups });
      if (!validArtId(id)) throw new ApiError(400, 'INVALID_ASSET_PATH', 'Invalid character asset directory');
      for (const chat of own) requireIdle(active, chat.id);
      for (const chat of own) summaries.get(chat.id)?.abort();
      const deletedChats = [...solo.map((chat) => chat.id), ...groups.filter(({ will_delete_group }) => will_delete_group).map((room) => room.id)];
      const cgFiles = deletedChats.flatMap((chatId) => chats.illustrations.list(chatId).map(({ asset_path }) => asset_path));
      const book = deleteEmbedded ? impact.exclusive_embedded_lorebook : null;
      let detached: string | undefined;
      let directory: string | undefined;
      try {
        const canonical = realpathSync(root);
        directory = join(canonical, id);
        const target = join(canonical, '.deleted-' + nanoid());
        renameSync(directory, target);
        detached = target;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      try {
        transaction(db, () => {
          for (const { chat, members, will_delete_group } of groups) {
            if (will_delete_group) continue;
            chats.participants.remove(chat.id, id);
            if (chat.character_id === id) chats.update(chat.id, { character_id: members.find((member) => member.character_id !== id)!.character_id });
            else chats.touch(chat.id);
          }
          for (const chatId of deletedChats) chats.remove(chatId);
          memoryRepository(db).clearCharacterIndex(id);
          characters.remove(id);
          if (book) lorebooks.remove(book.id);
          clearDanglingVisualPaths(repos, [id + '/', ...cgFiles, ...deletedChats.map((chatId) => `illustrations/${chatId}/`),
            ...(book ? [`lorebooks/${book.id}/`] : [])]);
        });
      } catch (error) {
        if (detached && directory) renameSync(detached, directory);
        throw error;
      }
      removeIllustrationFiles(root, cgFiles);
      if (book) removeLorebookDir(root, book.id);
      if (detached) await rm(detached, { recursive: true, force: true });
    },
  };
}
