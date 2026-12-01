import { chatsApi } from '../api/chats';
import { useCatalog } from '../stores/catalog.store';
import { useChat } from '../stores/chat.store';
import { useUI } from '../stores/ui.store';

export async function startChat(characterId: string) {
  const chat = await chatsApi.create({ character_id: characterId });
  useChat.getState().setDetail(chat);
  useUI.getState().navigate('chats', chat.id);
  await useCatalog.getState().refresh('chats');
  return chat;
}
