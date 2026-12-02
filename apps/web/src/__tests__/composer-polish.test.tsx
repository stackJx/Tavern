// @vitest-environment happy-dom
import type { ChatDetail } from '@tavern/shared';
import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useDom } from './dom-fixture';
import { Composer } from '../components/chat/Composer';
import { useChat } from '../stores/chat.store';

const dom = useDom();
const chat = {id:'room',model:'story',provider:{},messages:[]} as unknown as ChatDetail;
const original = '  @邵迟 把怀表推过去。 ';
const field = () => document.querySelector('textarea')!;
const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal('fetch',fetcher);
  fetcher.mockReset();
  useChat.setState({ drafts:{room:original}, generate:vi.fn() });
});
afterEach(() => vi.unstubAllGlobals());
test('requires a draft and a ready model', async () => {
  useChat.setState({drafts:{room:'  '}});
  await dom.render(<Composer chat={chat}/>);
  expect(dom.button('润色').disabled).toBe(true);
  await act(()=>useChat.getState().setDraft('room',original));
  await dom.render(<Composer chat={{...chat,model:''}}/>);
  expect(dom.button('润色').disabled).toBe(true);
});
test('fills the composer and bases rerolls and style changes on the original text',async()=>{
  fetcher.mockImplementation(async()=>Response.json({polished:'*推过怀表。* @邵迟'}));
  await dom.render(<Composer chat={chat}/>);
  await act(()=>dom.button('润色').click());
  expect(field().value).toBe('*推过怀表。* @邵迟');
  expect(document.body.textContent).toContain('已润色 · 自然沉浸');
  await act(()=>dom.button('换一版').click());
  const select=document.querySelector<HTMLSelectElement>('[aria-label="润色风格"]')!;
  await act(()=>{ select.value='detailed'; select.dispatchEvent(new Event('change',{bubbles:true})); });
  for (const [index,style] of ['natural','natural','detailed'].entries()) {
    const [url,init]=fetcher.mock.calls[index];
    expect(url).toBe('/api/chats/room/polish-draft');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({draft:original,style});
  }
  await act(()=>dom.button('还原原文').click());
  expect(field().value).toBe(original);
  expect(document.querySelector('.composer-polish')).toBeNull();
});
test.each(['send','clear','switch'] as const)('ignores a late result after %s',async action=>{
  const pending=Promise.withResolvers<Response>();
  fetcher.mockReturnValue(pending.promise);
  await dom.render(<Composer chat={chat}/>);
  await act(()=>dom.button('润色').click());
  const signal=fetcher.mock.calls[0][1]?.signal;
  if(action==='send'){
    await act(()=>dom.button('发送').click());
    expect(useChat.getState().generate).toHaveBeenCalledWith('room',expect.objectContaining({mode:'send',content:original}));
  } else if(action==='clear') await act(()=>useChat.getState().setDraft('room',''));
  else await dom.render(<Composer chat={{...chat,id:'other'}}/>);
  expect(signal?.aborted).toBe(true);
  await act(()=>pending.resolve(Response.json({polished:'迟到的结果'})));
  expect(field().value).not.toBe('迟到的结果');
  expect(document.querySelector('.composer-polish')).toBeNull();
});
