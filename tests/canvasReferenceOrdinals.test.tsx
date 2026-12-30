// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CanvasStudio from '../client/src/canvas/CanvasStudio';
import { streamGeneration } from '../client/src/canvas/generation';
import { newDocument, newNode, parseDocument, type CanvasDocument, type CanvasNode, type GenerationDraft } from '../client/src/canvas/model';
import { useAuthStore } from '../client/src/stores/authStore';
import { captureNodes, pasteNodes } from '../client/src/canvas/nodeClipboard';
import { storyboardContext } from '../client/src/canvas/storyboardPlan';
import * as normalization from '../client/src/utils/imageNormalization';

vi.mock('../client/src/canvas/useCanvasModels', () => {
  const image = [{ id: 'test-image', name: 'Image', available: true, maxReferenceImages: 5 }];
  const video = [{ id: 'ad-seedance-2.5-480p', name: 'Video', available: true, rates: { '480p': 1 }, allowedSeconds: [5] }];
  return { useCanvasModels: (kind: string) => ({ models: kind === 'image' ? image : video, loading: false, refreshing: false }) };
});
vi.mock('../client/src/api/video', () => ({
  getCachedVideoModels: () => [],
  fetchVideoQuote: async (model: string, resolution: string, seconds: number) => ({ model, resolution, seconds, cost: 1, billingType: 'per_call' }),
}));
vi.mock('../client/src/canvas/videoInputs', async original => ({ ...await original<object>(), readVideoDuration: async () => 8 }));
vi.mock('../client/src/canvas/generation', async original => ({
  ...await original<object>(), referenceDataUrl: async (src: string) => 'bytes:' + src, streamGeneration: vi.fn(),
}));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network access')));
  localStorage.setItem('token', 'canvas-test-session');
  useAuthStore.setState({ user: { id: 1 } as any, isAuthenticated: true, isLoading: false });
  vi.mocked(streamGeneration).mockImplementation(async (kind, _params, _signal, notify) => {
    notify(kind === 'image' ? { type: 'complete', imageUrl: '/result.png' } : { type: 'complete', videoUrl: '/result.mp4' });
  });
});
afterEach(() => {
  cleanup();
  localStorage.removeItem('lx.canvas.smart-reference.auto.user-1');
  localStorage.removeItem('token');
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const media = (kind: 'image' | 'video' | 'audio', title: string, src: string) => ({
  ...newNode(kind, { x: 30, y: 40 }), title, src,
});
function project(inputs: CanvasNode[], draft: GenerationDraft, extra: CanvasNode[] = []): CanvasDocument {
  const target = { ...newNode(draft.kind, { x: 500, y: 100 }), title: '创作节点', generator: true };
  return {
    ...newDocument(), nodes: [...inputs, ...extra, target],
    edges: inputs.map(n => ({ id: 'edge-' + n.id, from: n.id, to: target.id })),
    drafts: { [target.id]: draft },
  };
}

function openBoard(doc: CanvasDocument, projects = [doc]) {
  let current = doc;
  const { unmount } = render(<MemoryRouter><CanvasStudio initial={doc} projects={projects} status="已保存"
    onChange={next => { current = next; }} onCreate={vi.fn()} onSwitch={vi.fn()} /></MemoryRouter>);
  fireEvent.doubleClick(screen.getByRole('article', { name: '创作节点' }));
  const input = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
  return { input, current: () => current, unmount };
}

// Compare each visible number with the underlying node, including repeated mentions.
function expectNumbers(attachments: [CanvasNode, number | '文'][], mentions: [CanvasNode, string][]) {
  expect.soft(Array.from(document.querySelectorAll('.studio-attachment'), chip => [
    chip.getAttribute('data-source'), chip.querySelector('.studio-chip-number')?.textContent,
  ])).toEqual(attachments.map(([node, number]) => [node.id, String(number)]));
  expect.soft(Array.from(document.querySelectorAll('.studio-prompt-mention'), mark => [
    mark.getAttribute('data-node'), mark.querySelector('.studio-prompt-chip')?.getAttribute('data-token'),
  ])).toEqual(mentions.map(([node, token]) => [node.id, token]));
}

async function submit(kind: 'image' | 'video') {
  const button = screen.getByRole('button', { name: kind === 'image' ? '生成图像' : '生成视频' }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await waitFor(() => expect(streamGeneration).toHaveBeenCalledTimes(1));
  const [type, params] = vi.mocked(streamGeneration).mock.calls[0];
  expect(type).toBe(kind);
  return params;
}

function pickPortrait(input: HTMLTextAreaElement, prefix: string, suffix: string) {
  fireEvent.change(input, { target: { value: prefix + suffix, selectionStart: prefix.length, selectionEnd: prefix.length } });
  const picker = screen.getByRole('listbox', { name: '可引用素材' });
  fireEvent.mouseDown(within(picker).getByRole('option', { name: /^图片1/ }), { button: 0 });
}

function pickAt(input: HTMLTextAreaElement, title: string, start: number, end = start) {
  const value = input.value.slice(0, start) + '@' + input.value.slice(end);
  fireEvent.input(input, {inputType: 'insertText', target: {value, selectionStart: start + 1, selectionEnd: start + 1}});
  const menu = screen.getByRole('listbox', {name: '可引用素材'});
  fireEvent.mouseDown(within(menu).getByRole('option', {name: new RegExp(title)}), {button: 0});
}

const videoDraft: GenerationDraft = {kind: 'video', model: 'ad-seedance-2.5-480p', ratio: '16:9',
  seconds: 5, resolution: '480p', videoMode: 'reference', prompt: ''};

function checkSelection(input: HTMLTextAreaElement, original: string) {
  const layer = document.querySelector<HTMLElement>('.studio-prompt-mirror')!;
  expect(layer.hidden).toBe(false);
  for (const mark of layer.querySelectorAll<HTMLElement>('.studio-prompt-mention')) {
    const token = mark.querySelector<HTMLElement>('.studio-prompt-chip')!.dataset.token!;
    expect(mark.textContent).toBe(token);
    expect(original.startsWith(token,Number(mark.dataset.start))).toBe(true);
  }
  input.focus();
  input.setSelectionRange(0, input.value.length);
  fireEvent.select(input);
  fireEvent.scroll(input);
  expect(layer.hidden).toBe(true);
  const clipboardData = {setData: vi.fn()};
  expect(fireEvent.copy(input, {clipboardData})).toBe(true);
  expect(clipboardData.setData).not.toHaveBeenCalled();
  expect(input.value.slice(input.selectionStart,input.selectionEnd)).toBe(original);
  input.setSelectionRange(0,0);
  fireEvent.select(input);
  fireEvent.scroll(input);
  expect(layer.hidden).toBe(false);
}

it.each(['图片','Image'])('keeps @%s2, 3, 4 verbatim in the 2-3-4-1 board across selection, copy and submission', async prefix => {
  const [b,c,d,a] = [2,3,4,1].map(n=>media('image','图片'+n+'.png','/'+n+'.png'));
  const value = '街头（@'+prefix+'2）。老人 @'+prefix+'3 靠墙，SUV @'+prefix+'4 亮灯。';
  const board = openBoard(project([b,c,d,a],{...videoDraft,prompt:value,
    referenceBindings:{图片1:a.id,图片2:b.id,图片3:c.id,图片4:d.id}}));
  expectNumbers([[b,2],[c,3],[d,4],[a,1]],[[b,'@'+prefix+'2'],[c,'@'+prefix+'3'],[d,'@'+prefix+'4']]);
  checkSelection(board.input,value);
  expect(await submit('video')).toMatchObject({prompt:'街头（@Image1）。老人 @Image2 靠墙，SUV @Image3 亮灯。',
    reference_images:['bytes:/2.png','bytes:/3.png','bytes:/4.png','bytes:/1.png']});
  expect(board.input.value).toBe(value);
  const target = board.current().nodes.at(-1)!;
  expect(board.current().drafts![target.id].prompt).toBe(value);
  expect(target.text).toBe(value);
  expect(target.versions?.at(-1)?.prompt).toBe(value);
});

it('uses the same Chinese text for picker and thumbnail insertions of each kind, including after reopening',async()=>{
  const image=media('image','街道','/sky.png'), video=media('video','移动','/move.mp4'), audio=media('audio','环境','/bg.wav');
  const board=openBoard(project([image,video,audio],{...videoDraft,videoMode:'multimodal',prompt:'跟拍'}));
  const {input}=board;
  for (const [name,kind] of [['街道','图片'],['移动','视频'],['环境','音频']]) {
    pickAt(input,name,input.value.indexOf('跟拍'));
    fireEvent.click(screen.getByRole('button',{name:'插入 @'+kind+'1 '+name}));
  }
  const value='@图片1 @图片1 @视频1 @视频1 @音频1 @音频1 跟拍';
  checkSelection(input,value);
  const saved=parseDocument(JSON.parse(JSON.stringify(board.current())));
  board.unmount();
  const next=openBoard(saved);
  fireEvent.click(screen.getByRole('button',{name:'展开编辑'}));
  checkSelection(next.input,value);
  fireEvent.click(screen.getByRole('button',{name:'完成编辑'}));
  expect(await submit('video')).toMatchObject({prompt:'@Image1 @Image1 @Video1 @Video1 @Audio1 @Audio1 跟拍',
    reference_images:['bytes:/sky.png'],reference_videos:['/move.mp4'],audio_urls:['/bg.wav']});
});

it('keeps pasted spelling, names and file extensions on edit and save, resolving them only in the request',async()=>{
  enableSmart();
  const scene=media('image','图片2.png','/town.png'), walk=media('video','Video12.mp4','/walk.mp4'),
    audio=media('audio','音频9.wav','/wind.wav'), hero=media('image','Charles.png','/hero.png');
  const board=openBoard(project([],{...videoDraft,videoMode:'multimodal'},[hero,audio,walk,scene]));
  const original=' （＠图片2.png）@Charles，@vIdeo12、@音频9.wav。\n@图片2Charles ';
  fireEvent.input(board.input,{inputType:'insertFromPaste',target:{value:original}});
  await waitFor(()=>expect(board.current().edges).toHaveLength(4));
  checkSelection(board.input,original);
  const value='🧭' + original;
  fireEvent.input(board.input,{inputType:'insertText',target:{value,selectionStart:2,selectionEnd:2}});
  const saved=parseDocument(JSON.parse(JSON.stringify(board.current())));
  const target=saved.nodes.find(n=>n.title==='创作节点')!;
  expect(saved.drafts![target.id].prompt).toBe(value);
  expect(saved.drafts![target.id].namedReferences?.map(n=>value.slice(n.start,n.start+n.text.length)))
    .toEqual(['＠图片2.png','@Charles','@vIdeo12','@音频9.wav','@图片2']);
  board.unmount();
  const next=openBoard(saved);
  checkSelection(next.input,value);
  expectNumbers([[scene,2],[hero,1],[walk,12],[audio,9]],[[scene,'＠图片2.png'],[hero,'@Charles'],[walk,'@vIdeo12'],[audio,'@音频9.wav'],[scene,'@图片2']]);
  expect(await submit('video')).toMatchObject({prompt:'🧭 （@Image1）@Image2，@Video1、@Audio1。\n@Image1 Charles',
    reference_images:['bytes:/town.png','bytes:/hero.png'],reference_videos:['/walk.mp4'],audio_urls:['/wind.wav']});
  expect(next.input.value).toBe(value);
});

it('unlinks only the edited name, without assigning an old number to a longer filename or number',async()=>{
  enableSmart();
  const a=media('image','图片2','/two.png'), b=media('image','图片23','/23.png');
  const board=openBoard(project([],videoDraft,[a,b]));
  const {input,current}=board;
  const edit=(value:string,caret:number)=>fireEvent.input(input,{inputType:'insertText',target:{value,selectionStart:caret,selectionEnd:caret}});
  edit('@图片2，@图片2。',0);
  await waitFor(()=>expect(current().edges).toHaveLength(1));
  edit('@图片23，@图片2。',5);
  await waitFor(()=>expect(current().edges).toHaveLength(2));
  expectNumbers([[a,2],[b,23]],[[b,'@图片23'],[a,'@图片2']]);
  edit('@图片23，@图片2.png。',14);
  expectNumbers([[a,2],[b,23]],[[b,'@图片23']]);
  expect(screen.getByRole('alert').textContent).toContain('图片2.png');
  expect((screen.getByRole('button',{name:'生成视频'}) as HTMLButtonElement).disabled).toBe(true);
  expect(streamGeneration).not.toHaveBeenCalled();
});

it('keeps named references bound after manual insertion, removing one input and copying the remaining nodes', async () => {
  enableSmart();
  const street=media('image','街道','/street.png'), video=media('video','转身','/turn.mp4'),
    audio=media('audio','雨声','/rain.wav');
  const board=openBoard(project([],{...videoDraft,videoMode:'multimodal'},[street,video,audio]));
  const {input,current}=board;
  fireEvent.input(input,{inputType:'insertFromPaste',target:{value:'@街道 @转身 @雨声。'}});
  await waitFor(()=>expect(current().edges).toHaveLength(3));
  input.setSelectionRange(0,0);
  fireEvent.click(screen.getByRole('button',{name:'插入 @图片1 街道'}));
  expect(input.value).toBe('@图片1 @街道 @转身 @雨声。');
  fireEvent.click(screen.getByRole('button',{name:'移除参考 转身'}));
  expect(input.value).toBe('@图片1 @街道 @雨声。');
  expectNumbers([[street,1],[audio,1]],[[street,'@图片1'],[street,'@街道'],[audio,'@雨声']]);
  const target=current().edges[0].to;
  const copy=pasteNodes(current(),captureNodes(current(),[street.id,audio.id,target]));
  const [img,sound,output]=copy.ids;
  const copied=copy.document.drafts![output];
  expect(copied.referenceBindings).toEqual({图片1:img,音频1:sound});
  expect(copied.namedReferences).toEqual([{start:5,text:'@街道',labels:['图片1']},{start:9,text:'@雨声',labels:['音频1']}]);
  expect(await submit('video')).toMatchObject({prompt:'@Image1 @Image1 @Audio1。',reference_images:['bytes:/street.png'],audio_urls:['/rain.wav']});
});

it('inserts connected thumbnails at the visible caret in click order without reordering or duplicating request images', async () => {
  enableSmart();
  const hero = media('image', 'Charles', '/hero.png'), room = media('image', '图片12.png', '/room.png');
  const board = openBoard(project([hero, room], {...videoDraft, prompt: '背景 @图片2 中，向前走。',
    referenceBindings: {图片21: hero.id, 图片2: room.id}}));
  const {input} = board;
  expect(input.value).toBe('背景 @图片12 中，向前走。');
  const start = input.value.indexOf('向');
  input.setSelectionRange(start, start);
  const roomButton = screen.getByRole('button', {name: '插入 @图片12 图片12.png'});
  fireEvent.click(roomButton);
  fireEvent.click(screen.getByRole('button', {name: '插入 @图片1 Charles'}));
  expect(input.value).toBe('背景 @图片12 中，@图片12 @图片1 向前走。');
  expect(input.selectionStart).toBe(input.value.indexOf('向'));
  expectNumbers([[hero,1],[room,12]], [[room,'@图片12'],[room,'@图片12'],[hero,'@图片1']]);
  expect(board.current().edges.map(e => e.from)).toEqual([hero.id,room.id]);
  const saved = parseDocument(JSON.parse(JSON.stringify(board.current())));
  board.unmount();
  const reopened = openBoard(saved);
  expect(reopened.input.value).toBe('背景 @图片12 中，@图片12 @图片1 向前走。');
  expect(await submit('video')).toMatchObject({prompt: '背景 @Image2 中，@Image2 @Image1 向前走。',
    reference_images: ['bytes:/hero.png','bytes:/room.png']});
});

it('inserts video and audio in both editors, preserving mixed source order and sparse labels across save and submit', async () => {
  const walk = media('video','慢走','/walk.mp4'), turn = media('video','视频12.mp4','/turn.mp4');
  const wind = media('audio','风声','/wind.wav'), voice = media('audio','音频9.wav','/voice.wav');
  const sky = media('image','天空','/sky.png');
  const board = openBoard(project([walk,wind,sky,turn,voice], {...videoDraft, videoMode:'multimodal',
    prompt:'背景 @图片1 切换镜头。',
    referenceBindings:{视频11:walk.id, 音频10:wind.id, 图片1:sky.id, 视频3:turn.id, 音频4:voice.id}}));
  const {input} = board;
  const start = input.value.indexOf('切换');
  input.setSelectionRange(start,start);
  fireEvent.click(screen.getByRole('button', {name:'插入 @音频9 音频9.wav'}));
  fireEvent.click(screen.getByRole('button', {name:'插入 @视频12 视频12.mp4'}));
  expect(input.value).toBe('背景 @图片1 @音频9 @视频12 切换镜头。');
  fireEvent.click(screen.getByRole('button', {name:'展开编辑'}));
  input.setSelectionRange(input.value.indexOf('切换'),input.value.indexOf('镜头'));
  fireEvent.click(screen.getByRole('button', {name:'插入 @视频1 慢走'}));
  fireEvent.click(screen.getByRole('button', {name:'插入 @音频1 风声'}));
  expect(input.selectionStart).toBe(input.value.indexOf('镜头'));
  fireEvent.click(screen.getByRole('button', {name:'完成编辑'}));
  const saved = parseDocument(JSON.parse(JSON.stringify(board.current())));
  board.unmount();
  expect(openBoard(saved).input.value).toBe('背景 @图片1 @音频9 @视频12 @视频1 @音频1 镜头。');
  expectNumbers([[walk,1],[wind,1],[sky,1],[turn,12],[voice,9]], [
    [sky,'@图片1'],[voice,'@音频9'],[turn,'@视频12'],[walk,'@视频1'],[wind,'@音频1'],
  ]);
  expect(await submit('video')).toMatchObject({prompt:'背景 @Image1 @Audio2 @Video2 @Video1 @Audio1 镜头。',
    reference_images:['bytes:/sky.png'], reference_videos:['/walk.mp4','/turn.mp4'], audio_urls:['/wind.wav','/voice.wav']});
});

it('completes @视频 and ＠音频 at the caret without binding matching pasted numbers elsewhere', () => {
  const turn = media('video','转身','/turn.mp4'), voice = media('audio','旁白','/voice.wav');
  const board = openBoard(project([turn,voice], {...videoDraft, videoMode:'multimodal'}));
  const {input} = board;
  fireEvent.input(input, {inputType:'insertFromPaste', target:{value:'@视频 跟拍，＠音频 配音。待确认 @视频1、@音频1。'}});
  for (const [prefix,name] of [['@视频','插入 @视频1 转身'],['＠音频','插入 @音频1 旁白']]) {
    const caret = input.value.indexOf(prefix) + prefix.length;
    input.setSelectionRange(caret,caret);
    const button = screen.getByRole('button', {name});
    fireEvent.pointerDown(button);
    fireEvent.click(button);
  }
  expect(input.value).toBe('@视频1 跟拍，＠音频1 配音。待确认 @视频1、@音频1。');
  expectNumbers([[turn,1],[voice,1]], [[turn,'@视频1'],[voice,'＠音频1']]);
  expect(board.current().drafts![board.current().edges[0].to].unboundReferences)
    .toEqual([input.value.lastIndexOf('@视频1'),input.value.lastIndexOf('@音频1')]);
  expect(screen.getByRole('button', {name:'生成视频'}).hasAttribute('disabled')).toBe(true);
});

it('keeps pasted duplicates unresolved except the one being completed and shares the caret with the expanded editor', async () => {
  const image = media('image', '图片2.png', '/two.png');
  const board = openBoard(project([image], {kind:'image', model:'test-image', ratio:'16:9', resolution:'1K', seconds:5, prompt:''}));
  const {input} = board;
  fireEvent.input(input, {inputType:'insertFromPaste', target:{value:'@图片2甲，@图片2乙。'}});
  input.setSelectionRange(3,3);
  fireEvent.click(screen.getByRole('button', {name:'插入 @图片2 图片2.png'}));
  expect(input.value).toBe('@图片2 甲，@图片2乙。');
  expectNumbers([[image,2]], [[image,'@图片2']]);
  expect(board.current().drafts![board.current().edges[0].to].unboundReferences).toEqual([input.value.lastIndexOf('@')]);
  expect(screen.getByRole('button', {name:'生成图像'}).hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', {name:'展开编辑'}));
  const second = input.value.lastIndexOf('@');
  input.setSelectionRange(second, second + 4);
  fireEvent.click(screen.getByRole('button', {name:'插入 @图片2 图片2.png'}));
  expect(input.value).toBe('@图片2 甲，@图片2 乙。');
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe(input.value.indexOf('乙'));
  fireEvent.click(screen.getByRole('button', {name:'完成编辑'}));
  expectNumbers([[image,2]], [[image,'@图片2'],[image,'@图片2']]);
  expect(await submit('image')).toMatchObject({prompt:'@Image1 甲，@Image1 乙。', reference_images:['bytes:/two.png']});
});

it.each(['@','＠','@图片'])('uses the unfinished %s before the caret once, even if pointerdown dismissed the picker', prefix => {
  const image = media('image','人物','/hero.png');
  const {input} = openBoard(project([image], videoDraft));
  const value = '看向' + prefix + ' 远处';
  const caret = 2 + prefix.length;
  fireEvent.input(input, {inputType:'insertText',target:{value,selectionStart:caret,selectionEnd:caret}});
  expect(screen.getByRole('listbox', {name:'可引用素材'})).toBeTruthy();
  const button = screen.getByRole('button', {name:'插入 @图片1 人物'});
  fireEvent.pointerDown(button);
  fireEvent.click(button);
  expect(input.value).toBe('看向' + prefix[0] + '图片1 远处');
  expect(input.selectionStart).toBe('看向@图片1 '.length);
  expect(screen.queryByRole('listbox', {name:'可引用素材'})).toBeNull();
  expectNumbers([[image,1]], [[image,prefix[0]+'图片1']]);
});

it('does not split a bound chip or bind a matching pasted number later in the sentence', () => {
  const a = media('image', '主角', '/a.png'), b = media('image','场景','/b.png');
  const board = openBoard(project([a,b], {...videoDraft, prompt:'@图片1 出场，@图片2 待确认。', unboundReferences:[8]}));
  const {input} = board;
  input.setSelectionRange(2,2);
  fireEvent.click(screen.getByRole('button', {name:'插入 @图片2 场景'}));
  expect(input.value).toBe('@图片1 @图片2 出场，@图片2 待确认。');
  expectNumbers([[a,1],[b,2]], [[a,'@图片1'],[b,'@图片2']]);
  expect(input.selectionStart).toBe(input.value.indexOf('出场'));
  expect(board.current().drafts![board.current().edges[0].to].unboundReferences).toEqual([input.value.lastIndexOf('@')]);
});

it('keeps a pasted placeholder unbound when another character is picked first, including after saving', async () => {
  const charles = media('image', 'Charles', '/charles.png');
  const sato = media('image', 'Sato', '/sato.png');
  const board = openBoard(project([], videoDraft, [charles, sato]));
  const { input } = board;
  fireEvent.input(input, {inputType: 'insertFromPaste', target: {value: '@图片1 Charles，@图片3 Sato。'}});
  pickAt(input, 'Sato', input.value.indexOf('@图片3'), input.value.indexOf('Sato'));
  expect(input.value).toBe('@图片1 Charles，@图片1 Sato。');
  expectNumbers([[sato, 1]], [[sato, '@图片1']]);
  const submitButton = screen.getByRole('button', {name: '生成视频'}) as HTMLButtonElement;
  expect(submitButton.disabled).toBe(true);
  fireEvent.click(submitButton);
  expect(streamGeneration).not.toHaveBeenCalled();
  const saved = parseDocument(JSON.parse(JSON.stringify(board.current())));
  board.unmount();
  const reopened = openBoard(saved).input;
  fireEvent.input(reopened, {inputType: 'insertText', target: {value: '开始 ' + reopened.value}});
  expectNumbers([[sato, 1]], [[sato, '@图片1']]);
  expect(screen.getByRole('alert').textContent).toContain('@图片1');
  pickAt(reopened, 'Charles', reopened.value.indexOf('@图片1'), reopened.value.indexOf('Charles'));
  expect(reopened.value).toBe('开始 @图片2 Charles，@图片1 Sato。');
  expectNumbers([[sato, 1], [charles, 2]], [[charles, '@图片2'], [sato, '@图片1']]);
  expect(await submit('video')).toMatchObject({prompt: '开始 @Image2 Charles，@Image1 Sato。',
    reference_images: ['bytes:/sato.png', 'bytes:/charles.png']});
});

it('binds only the selected occurrence of repeated identical markers and cleans only the rest', async () => {
  const actor = media('image', 'Actor', '/actor.png');
  const {input} = openBoard(project([], videoDraft, [actor]));
  fireEvent.input(input, {inputType: 'insertFromPaste', target: {value: '@Image1 A，@Image1 B，@Image1 C。'}});
  pickAt(input, 'Actor', input.value.indexOf('@Image1 B'), input.value.indexOf('B'));
  expect(input.value).toBe('@Image1 A，@图片1 B，@Image1 C。');
  expectNumbers([[actor, 1]], [[actor, '@图片1']]);
  expect(document.querySelector('.studio-prompt-mention')?.getAttribute('data-start')).toBe(String(input.value.indexOf('@图片1 B')));
  fireEvent.click(screen.getByRole('button', {name: '清理失效引用'}));
  expect(input.value).toBe('A，@图片1 B， C。');
  expect(await submit('video')).toMatchObject({prompt: 'A，@Image1 B， C。', reference_images: ['bytes:/actor.png']});
});

it('preserves an existing binding when a pasted number is identical, even after a reorder and a manual edit', async () => {
  const first = media('image', 'First', '/first.png'), other = media('image', 'Other', '/other.png');
  const {input} = openBoard(project([first, other], {...videoDraft, prompt:'@Image1 Charles。'}));
  fireEvent.input(input, {inputType:'insertFromPaste', target:{value:input.value + '@Image1 Sato。'}});
  expectNumbers([[first,1],[other,2]], [[first,'@Image1']]);
  fireEvent.click(screen.getByRole('button', {name:/^参考素材 Other/}));
  fireEvent.click(screen.getByRole('button', {name:'前移参考 Other'}));
  expect(input.value).toBe('@Image2 Charles。@Image1 Sato。');
  expectNumbers([[other,1],[first,2]], [[first,'@Image2']]);
  pickAt(input, 'Other', input.value.indexOf('@Image1'), input.value.indexOf('Sato'));
  expectNumbers([[other,1],[first,2]], [[first,'@Image2'],[other,'@图片1']]);
  expect(await submit('video')).toMatchObject({prompt:'@Image2 Charles。@Image1 Sato。',
    reference_images:['bytes:/other.png','bytes:/first.png']});
});

it('protects a closed draft when a link is added, then detaches only a real mention and retains the placeholder on copy', () => {
  const image = media('image', 'Actor', '/actor.png');
  const doc = project([], videoDraft, [image]);
  const target = doc.nodes.at(-1)!;
  const board = openBoard(doc);
  fireEvent.input(board.input, {inputType:'insertFromPaste',target:{value:'@图片1 Charles。'}});
  const saved = board.current();
  board.unmount();
  const linked = {...saved, edges:[{id:'added', from:image.id, to:target.id}]};
  const current = openBoard(linked);
  expectNumbers([[image,1]], []);
  pickAt(current.input, 'Actor', 0);
  expect(current.input.value).toBe('@图片1 @图片1 Charles。');
  expectNumbers([[image,1]], [[image,'@图片1']]);
  expect(() => storyboardContext(current.current(),[target.id])).toThrow(/尚未绑定/);
  const copy = pasteNodes(current.current(), captureNodes(current.current(), [target.id]));
  expect(copy.document.drafts![copy.ids[0]]).toMatchObject({prompt:'@图片1 Charles。', unboundReferences:[0]});
  fireEvent.click(screen.getByRole('button',{name:'移除参考 Actor'}));
  expect(current.input.value).toBe('@图片1 Charles。');
  expect(current.current().drafts![target.id].unboundReferences).toEqual([0]);
  fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
  expect(current.current().drafts![target.id]).toMatchObject({prompt:'@图片1 @图片1 Charles。', unboundReferences:[5]});
});

it('keeps the cursor and placeholders aligned across saved two-digit slots and a long prompt', async () => {
  const old = media('image', 'Background', '/background.png');
  const actor = media('image', 'Actor', '/actor.png');
  const text = '🎬分镜'.repeat(900);
  const {input, current} = openBoard(project([old], {...videoDraft, prompt: text + '@Image12。',
    referenceBindings:{图片12:old.id}}, [actor]));
  fireEvent.input(input, {inputType:'insertFromPaste',target:{value:input.value + '＠图片1 Charles，@Image2 Sato。'}});
  pickAt(input, 'Actor', input.value.indexOf('@Image2'), input.value.indexOf('Sato'));
  expect(input.value).toBe(text + '@Image1。＠图片1 Charles，@图片2 Sato。');
  expectNumbers([[old,1],[actor,2]], [[old,'@Image1'],[actor,'@图片2']]);
  const draft = current().drafts![current().edges[0].to];
  expect(draft.unboundReferences).toEqual([draft.prompt.indexOf('＠图片1')]);
  pickAt(input, 'Background', input.value.indexOf('＠图片1'), input.value.indexOf('Charles'));
  expect(await submit('video')).toMatchObject({prompt:text + '@Image1。@Image1 Charles，@Image2 Sato。',
    reference_images:['bytes:/background.png','bytes:/actor.png']});
});

it.each(['图片2','图片2.png'])('matches %s after opt-in even when the visible slot is occupied, and submits by identity', async title => {
  const prior = media('image','Existing','/prior.png');
  const wrong = media('image','Other','/wrong.png');
  const actor = media('image',title,'/charles.png');
  const board = openBoard(project([prior,wrong], {...videoDraft,prompt:'原图 @Image2。'},[actor]));
  const { input } = board;
  const value = input.value + '@图片2（C2_Charles_After）和＠图片2。';
  fireEvent.input(input,{inputType:'insertFromPaste',target:{value}});
  expect(input.value).toBe(value);
  expectNumbers([[prior,1],[wrong,2]],[[wrong,'@Image2']]);
  expect(screen.getByRole('button',{name:'生成视频'}).hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('switch',{name:'智能引用'}));
  await waitFor(()=>expect(input.value).toBe('原图 @Image3。@图片2（C2_Charles_After）和＠图片2。'));
  expectNumbers([[prior,1],[wrong,3],[actor,2]],[[wrong,'@Image3'],[actor,'@图片2'],[actor,'＠图片2']]);
  const saved = parseDocument(board.current());
  board.unmount();
  openBoard(saved);
  expect(await submit('video')).toMatchObject({prompt:'原图 @Image2。@Image3（C2_Charles_After）和@Image3。',
    reference_images:['bytes:/prior.png','bytes:/wrong.png','bytes:/charles.png']});
});

it('binds only unique local titles and preserves unresolved offsets through mixed replacements', async () => {
  localStorage.setItem('lx.canvas.smart-reference.auto.user-1','true');
  const actor = media('image','图片2','/charles.png');
  const dupe = media('image','图片4','/a.png'), other = media('image','图片4','/b.png');
  const remote = media('image','图片5','/remote.png');
  const doc = project([dupe],videoDraft,[actor,other]);
  const {input,current} = openBoard(doc,[doc,project([],videoDraft,[remote])]);
  fireEvent.input(input,{inputType:'insertFromPaste',target:{value:'@图片2 Charles，@图片4 Sato，@图片5 Doctor。'}});
  await waitFor(()=>expect(current().edges).toHaveLength(2));
  expect(input.value).toBe('@图片2 Charles，@图片4 Sato，@图片5 Doctor。');
  expect(current().edges.map(e=>e.from)).toEqual([dupe.id,actor.id]);
  expect(current().drafts?.[doc.edges[0].to].unboundReferences).toEqual([input.value.indexOf('@图片4'),input.value.indexOf('@图片5')]);
  expect(screen.getByRole('alert').textContent).toContain('多个同名素材「图片4」');
  expect(screen.getByRole('alert').textContent).toContain('本项目缺少素材「图片5」');
  const caret = input.value.indexOf('4 Sato');
  input.setSelectionRange(caret,caret);
  fireEvent.click(input);
  const choices = within(screen.getByRole('listbox')).getAllByRole('option',{name:/图片4/});
  fireEvent.mouseDown(choices[1],{button:0});
  expect(input.value).toBe('@图片2 Charles，@图片3  Sato，@图片5 Doctor。');
  expectNumbers([[dupe,4],[actor,2],[other,3]],[[actor,'@图片2'],[other,'@图片3']]);
  expect(current().edges.map(e=>e.from)).toEqual([dupe.id,actor.id,other.id]);
  expect(screen.getByRole('button',{name:'生成视频'}).hasAttribute('disabled')).toBe(true);
  expect(streamGeneration).not.toHaveBeenCalled();
});

it('keeps a missing name pending even when an unrelated link fills its number and handles a same-label rebind', async () => {
  localStorage.setItem('lx.canvas.smart-reference.auto.user-1','true');
  const actor = media('image','Image1','/one.png');
  const second = media('image','图片9','/two.png');
  const {input,current} = openBoard(project([actor],{...videoDraft,prompt:'@Image1。'},[second]));
  fireEvent.input(input,{inputType:'insertFromPaste',target:{value:'@Image1。@Image1，@图片2，@图片9。'}});
  await waitFor(()=>expect(current().edges).toHaveLength(2));
  expect(input.value).toBe('@Image1。@Image1，@图片2，@图片9。');
  expectNumbers([[actor,1],[second,9]],[[actor,'@Image1'],[actor,'@Image1'],[second,'@图片9']]);
  expect(current().edges.map(e=>e.from)).toEqual([actor.id,second.id]);
  expect(screen.getByRole('alert').textContent).toContain('本项目缺少素材「图片2」');
});

const enableSmart = () => localStorage.setItem('lx.canvas.smart-reference.auto.user-1','true');
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve,480)); });

async function uploadToProject(names: string[], library = false) {
  const normalize = vi.spyOn(normalization,'normalizeImageFile').mockResolvedValue({
    dataUrl:'data:image/png;base64,YQ==',
  } as normalization.NormalizedImage);
  try {
    fireEvent.click(screen.getByRole('button',{name:library ? '素材列表' : '导入素材'}));
    const picker = library ? screen.getByLabelText('上传到素材文件夹')
      : document.querySelector('input[type=file][accept^="image/png"]')!;
    const files = names.map(name=>new File(['x'],name,{type:'image/png'}));
    fireEvent.change(picker,{target:{files}});
    await waitFor(()=>expect(normalize).toHaveBeenCalledTimes(files.length));
    await settle();
  } finally { normalize.mockRestore(); }
}

it.each([false,true])('fills both pending occurrences after a project upload without leaving the editor (library=%s)', async library => {
  enableSmart();
  const board = openBoard(project([],videoDraft));
  const original = '开场 @图片2，接着 @图片2。';
  fireEvent.input(board.input,{inputType:'insertFromPaste',target:{value:original}});
  await settle();
  expect(screen.getByRole('alert').textContent).toContain('本项目缺少素材「图片2」');
  await uploadToProject(['其他.png','图片2.png'],library);
  const actor = board.current().nodes.find(n=>n.title==='图片2.png')!;
  expect(board.current().edges.map(e=>e.from)).toEqual([actor.id]);
  expect(screen.getByLabelText('你想创作什么？')).toBe(board.input);
  expect(board.input.value).toBe(original);
  expectNumbers([[actor,2]],[[actor,'@图片2'],[actor,'@图片2']]);
  expect(streamGeneration).not.toHaveBeenCalled();
  expect(await submit('video')).toMatchObject({prompt:'开场 @Image1，接着 @Image1。',reference_images:['bytes:data:image/png;base64,YQ==']});
});

it.each(['unique','duplicate','off','unrelated'])('handles project uploads after collapsing a waiting generator: %s', async scenario => {
  enableSmart();
  const doc = project([],videoDraft);
  const target = doc.nodes.at(-1)!;
  const board = openBoard(doc);
  fireEvent.input(board.input,{inputType:'insertFromPaste',target:{value:'@图片2，@图片2。'}});
  await settle();
  expect(screen.getByRole('alert').textContent).toContain('本项目缺少素材「图片2」');
  if (scenario === 'off') fireEvent.click(screen.getByRole('switch',{name:'智能引用'}));
  fireEvent.click(screen.getByRole('button',{name:'收起创作面板'}));
  await uploadToProject(scenario === 'duplicate' ? ['图片2.png','图片2.jpg'] : scenario === 'unrelated' ? ['图片20.png','其他.png'] : ['图片2.png']);
  expect(screen.queryByLabelText('你想创作什么？')).toBeNull();
  const draft = () => board.current().drafts?.[target.id];
  expect(streamGeneration).not.toHaveBeenCalled();
  if (scenario === 'unique') {
    const actor = board.current().nodes.find(n=>n.title==='图片2.png')!;
    expect(board.current().edges).toMatchObject([{from:actor.id,to:target.id}]);
    expect(draft()?.referenceBindings).toEqual({图片1:actor.id});
    expect(draft()?.unboundReferences).toBeUndefined();
    fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
    expect(board.current().nodes).toHaveLength(1);
    expect(board.current().edges).toHaveLength(0);
    expect(draft()?.unboundReferences).toEqual([0,5]);
    fireEvent.click(screen.getByRole('button',{name:'重做',exact:true}));
    expect(board.current().edges).toMatchObject([{from:actor.id,to:target.id}]);
    expect(draft()?.unboundReferences).toBeUndefined();
  } else {
    expect(board.current().edges).toHaveLength(0);
    expect(draft()?.unboundReferences).toEqual([0,5]);
  }
});

it('keeps manual bindings across separate project uploads to a collapsed panel and leaves unopened drafts alone', async () => {
  enableSmart();
  const existing = media('image','原图','/manual.png');
  const doc = project([existing],{...videoDraft,prompt:'手选 @Image1。'});
  const target = doc.nodes.at(-1)!;
  const idle = {...target,id:'idle',title:'旧草稿'};
  doc.nodes.push(idle);
  doc.drafts![idle.id] = {...videoDraft,prompt:'@图片2',unboundReferences:[0]};
  const board = openBoard(doc);
  fireEvent.input(board.input,{inputType:'insertFromPaste',target:{value:board.input.value+'@图片2，@图片1。'}});
  await settle();
  fireEvent.click(screen.getByRole('button',{name:'收起创作面板'}));
  await uploadToProject(['图片2.png']);
  const draft = () => board.current().drafts![target.id];
  expect(draft().unboundReferences).toHaveLength(1);
  await uploadToProject(['图片1.jpg']);
  const [two,one] = board.current().nodes.slice(-2);
  expect(board.current().edges.map(e=>[e.from,e.to])).toEqual([[existing.id,target.id],[two.id,target.id],[one.id,target.id]]);
  expect(draft().referenceBindings).toEqual({图片1:existing.id,图片2:two.id,图片3:one.id});
  expect(draft().unboundReferences).toBeUndefined();
  expect(board.current().drafts![idle.id].unboundReferences).toEqual([0]);
  expect(screen.queryByLabelText('你想创作什么？')).toBeNull();
  expect(streamGeneration).not.toHaveBeenCalled();
});

it('keeps numbered headings separate from an explicit project reference in the same prompt', async () => {
  enableSmart();
  const actor = media('image','图片2','/actor.png'), clip = media('video','视频2','/clip.mp4');
  const board = openBoard(project([],videoDraft,[actor,clip]));
  const title = '【参考视频2】参考图片2，参考音频2，张三、视频2.mp4 [ref_video_2]\n';
  fireEvent.input(board.input,{inputType:'insertFromPaste',target:{value:title+'@图片2 转身。'}});
  await waitFor(()=>expect(board.current().edges.map(e=>e.from)).toEqual([actor.id]));
  expectNumbers([[actor,2]],[[actor,'@图片2']]);
  expect(await submit('video')).toMatchObject({prompt:title+'@Image1 转身。',reference_images:['bytes:/actor.png']});
});

it('keeps 图片2 in both editors and the saved board while the sole request image is Image1', async () => {
  enableSmart();
  const actor = media('image','图片2','/actor.png');
  const board = openBoard(project([],videoDraft,[actor]));
  const value = '@图片2（Charles）转身，镜头跟随@图片2。';
  fireEvent.input(board.input,{inputType:'insertFromPaste',target:{value}});
  await waitFor(()=>expect(board.current().edges.map(e=>e.from)).toEqual([actor.id]));
  expect(board.input.value).toBe(value);
  expectNumbers([[actor,2]],[[actor,'@图片2'],[actor,'@图片2']]);
  fireEvent.click(screen.getByRole('button',{name:'展开编辑'}));
  expect(screen.getByRole('button',{name:'预览 @图片2 图片2'}).getAttribute('data-node')).toBe(actor.id);
  expect(board.input.value).toBe(value);
  fireEvent.click(screen.getByRole('button',{name:'完成编辑'}));
  const saved = parseDocument(JSON.parse(JSON.stringify(board.current())));
  board.unmount();
  const reopened = openBoard(saved);
  expect(reopened.input.value).toBe(value);
  expect(await submit('video')).toMatchObject({prompt:'@Image1（Charles）转身，镜头跟随@Image1。',reference_images:['bytes:/actor.png']});
  expect(reopened.input.value).toBe(value);
});

it('keeps sparse title numbers after a manual pick, caret edit, reorder and reopening', async () => {
  const a = media('image','图片2','/two.png'), b = media('image','图片12','/twelve.png');
  const board = openBoard(project([],videoDraft,[a,b]));
  pickAt(board.input,'图片2',0);
  pickAt(board.input,'图片12',board.input.value.length);
  expect(board.input.value).toBe('@图片2 @图片12 ');
  await waitFor(()=>expect(board.input.selectionStart).toBe(board.input.value.length));
  const value = '开头 ' + board.input.value + '结尾';
  fireEvent.input(board.input,{inputType:'insertText',target:{value:board.input.value + '结尾'}});
  fireEvent.input(board.input,{inputType:'insertText',target:{value,selectionStart:3,selectionEnd:3}});
  fireEvent.click(screen.getByRole('button',{name:/^参考素材 图片12/}));
  fireEvent.click(screen.getByRole('button',{name:'前移参考 图片12'}));
  expectNumbers([[b,12],[a,2]],[[a,'@图片2'],[b,'@图片12']]);
  expect(board.input.value).toBe(value);
  const saved = parseDocument(JSON.parse(JSON.stringify(board.current())));
  board.unmount();
  const reopened = openBoard(saved);
  expect(reopened.input.value).toBe(value);
  expect(await submit('video')).toMatchObject({prompt:'开头 @Image2 @Image1 结尾',reference_images:['bytes:/twelve.png','bytes:/two.png']});
});

it('retries a restored pending number, honors undo, and handles an identical repaste with no change event', async () => {
  enableSmart();
  const actor = media('image','图片2','/actor.png');
  const doc = project([],{...videoDraft,prompt:'@图片2',unboundReferences:[0]},[actor]);
  const {input,current} = openBoard(doc);
  await waitFor(()=>expect(current().edges).toHaveLength(1));
  expect(input.value).toBe('@图片2');
  expect(current().edges.map(e=>e.from)).toEqual([actor.id]);
  fireEvent.click(screen.getByRole('button',{name:'撤销',exact:true}));
  fireEvent.doubleClick(screen.getByRole('article',{name:'创作节点'}));
  await settle();
  const restored = screen.getByLabelText('你想创作什么？') as HTMLTextAreaElement;
  expect(restored.value).toBe('@图片2');
  expect(current().edges).toHaveLength(0);
  restored.select();
  fireEvent.paste(restored,{clipboardData:{getData:()=>'@图片2',files:[]}});
  await waitFor(()=>expect(current().edges).toHaveLength(1));
  expect(restored.value).toBe('@图片2');
  expectNumbers([[actor,2]],[[actor,'@图片2']]);
  expect(current().edges.map(e=>e.from)).toEqual([actor.id]);
});

it('rechecks the actual title when a missing asset becomes available without a prompt edit', async () => {
  enableSmart();
  const actor = media('image','待改名','/actor.png');
  const {input,current} = openBoard(project([],videoDraft,[actor]));
  fireEvent.input(input,{inputType:'insertFromPaste',target:{value:'@图片2Charles，@图片2（Charles）'}});
  await settle();
  expect(screen.getByRole('alert').textContent).toContain('缺少素材「图片2」');
  fireEvent.change(within(screen.getByRole('article',{name:'待改名'})).getByLabelText('素材名称'),{target:{value:'图片2'}});
  await waitFor(()=>expect(current().edges).toHaveLength(1));
  expect(input.value).toBe('@图片2Charles，@图片2（Charles）');
  expect(current().edges.map(e=>e.from)).toEqual([actor.id]);
  expect(await submit('video')).toMatchObject({prompt:'@Image1 Charles，@Image1（Charles）',reference_images:['bytes:/actor.png']});
});

it.each([false,true])('keeps an invalid upstream slot empty while allowing local selections (manual=%s)', async manual => {
  const text = {...newNode('text',{x:0,y:500},'失效 @图片1。'),title:'上游脚本'};
  const actor = media('image','图片2','/actor.png');
  const doc = project([text],videoDraft,[actor]);
  if (!manual) enableSmart();
  const {input,current} = openBoard(doc);
  if (manual) pickAt(input,'图片2',0);
  else fireEvent.input(input,{inputType:'insertFromPaste',target:{value:'@图片2'}});
  await waitFor(()=>expect(current().edges.map(e=>e.from)).toEqual([text.id,actor.id]));
  expect(current().drafts?.[doc.edges[0].to].referenceBindings).toEqual({图片2:actor.id});
  expectNumbers([[text,'文'],[actor,2]],[[actor,'@图片2']]);
  expect(screen.getByRole('alert').textContent).toContain('上游脚本');
  expect(screen.getByRole('button',{name:'生成视频'}).hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'展开编辑'}));
  expect(within(screen.getByRole('dialog',{name:'长文提示词编辑器'})).getByRole('alert').textContent).toContain('上游脚本');
  expect(current().nodes[0].text).toBe(text.text);
  expect(streamGeneration).not.toHaveBeenCalled();
});

it('keeps an exact manual query open while matching only the other numbered mention', async () => {
  enableSmart();
  const actor = media('image','图片2','/actor.png');
  const first = media('image','人物','/first.png'), chosen = media('image','人物B','/chosen.png');
  const {input,current} = openBoard(project([],videoDraft,[actor,first,chosen]));
  const value = '@图片2，@人物';
  input.focus();
  fireEvent.input(input,{inputType:'insertText',target:{value,selectionStart:value.length,selectionEnd:value.length}});
  await waitFor(()=>expect(current().edges).toHaveLength(1));
  expect(input.value).toBe('@图片2，@人物');
  expect(current().edges.map(e=>e.from)).toEqual([actor.id]);
  fireEvent.click(screen.getByRole('option',{name:/人物B/}));
  await settle();
  expect(input.value).toBe('@图片2，@图片1 ');
  expect(current().edges.map(e=>e.from)).toEqual([actor.id,chosen.id]);
  expect(await submit('video')).toMatchObject({prompt:'@Image1，@Image2',reference_images:['bytes:/actor.png','bytes:/chosen.png']});
});

it('binds repeated named mentions without taking over an existing manual marker or duplicating its edge', async () => {
  enableSmart();
  const actor = media('image','场景4','/scene.png');
  const {input,current} = openBoard(project([actor],{...videoDraft,prompt:'原图 @Image1。'}));
  fireEvent.input(input,{inputType:'insertFromPaste',target:{value:input.value+'@场景4，@场景4。'}});
  await waitFor(()=>expect(document.querySelectorAll('.studio-prompt-mention')).toHaveLength(3));
  expect(input.value).toBe('原图 @Image1。@场景4，@场景4。');
  expect(current().edges.map(e=>e.from)).toEqual([actor.id]);
  expect(await submit('video')).toMatchObject({prompt:'原图 @Image1。@Image1，@Image1。',reference_images:['bytes:/scene.png']});
});

it('explains a blocked descendant without preventing another valid local match', async () => {
  enableSmart();
  const actor = media('image','图片2','/actor.png'), scene = media('image','场景4','/scene.png');
  const doc = project([],videoDraft,[actor,scene]);
  const target = doc.nodes.at(-1)!;
  doc.edges.push({id:'downstream',from:target.id,to:actor.id});
  const {input,current} = openBoard(doc);
  fireEvent.input(input,{inputType:'insertFromPaste',target:{value:'@图片2，@场景4。'}});
  await waitFor(()=>expect(current().edges).toHaveLength(2));
  expect(input.value).toBe('@图片2，@场景4。');
  expect(current().edges.map(e=>e.from)).toEqual([target.id,scene.id]);
  expect(screen.getByRole('alert').textContent).toContain('循环连线');
  expect(screen.getByRole('alert').textContent).not.toContain('缺少素材');
});

it('uses a unique file stem, tracks an edit before it and submits by node identity', async () => {
  const sato = media('image','Sato.png','/sato.png');
  const number = media('image','图片1.jpg','/number.jpg');
  const board = openBoard(project([],videoDraft,[sato,number]));
  fireEvent.click(screen.getByRole('switch',{name:'智能引用'}));
  try {
    fireEvent.input(board.input,{inputType:'insertFromPaste',target:{value:'@Sato，@图片1 Charles。'}});
    await waitFor(()=>expect(board.current().edges).toHaveLength(2));
    expect(board.input.value).toBe('@Sato，@图片1 Charles。');
    expectNumbers([[sato,2],[number,1]], [[sato,'@Sato'],[number,'@图片1']]);
    expect(board.current().edges.map(e=>e.from)).toEqual([sato.id,number.id]);
    expect(await submit('video')).toMatchObject({prompt:'@Image1，@Image2 Charles。',
      reference_images:['bytes:/sato.png','bytes:/number.jpg']});
  } finally {
    localStorage.removeItem('lx.canvas.smart-reference.auto.user-1');
  }
});

it('prefers the full title over a connected filename without stealing the original manual binding', async () => {
  enableSmart();
  const file = media('image','图片2.png','/attached.png'), exact = media('image','图片2','/exact.png');
  const board = openBoard(project([file],{...videoDraft,prompt:'原图 @Image1。'},[exact]));
  const value = board.input.value + '@图片2，@图片2.png。';
  fireEvent.input(board.input,{inputType:'insertFromPaste',target:{value}});
  await waitFor(()=>expect(board.current().edges.map(e=>e.from)).toEqual([file.id,exact.id]));
  expectNumbers([[file,1],[exact,2]],[[file,'@Image1'],[exact,'@图片2'],[file,'@图片2.png']]);
  expect(await submit('video')).toMatchObject({prompt:'原图 @Image1。@Image2，@Image1。',
    reference_images:['bytes:/attached.png','bytes:/exact.png']});
});

it('keeps two matching stems unresolved even when one is the second attachment', async () => {
  enableSmart();
  const prior = media('image','其他','/prior.png'), a = media('image','图片2.png','/a.png'), b = media('image','图片2.jpg','/b.jpg');
  const board = openBoard(project([prior,a],videoDraft,[b]));
  fireEvent.input(board.input,{inputType:'insertFromPaste',target:{value:'@图片2，@图片2.jpg。'}});
  await waitFor(()=>expect(board.current().edges.map(e=>e.from)).toEqual([prior.id,a.id,b.id]));
  expect(screen.getByRole('alert').textContent).toContain('多个同名素材「图片2」');
  expect(board.current().drafts?.[board.current().edges[0].to].unboundReferences).toEqual([0]);
  expect(screen.getByRole('button',{name:'生成视频'}).hasAttribute('disabled')).toBe(true);
});

it('shows numbered titles on manual picks and converts only the submitted copy to attachment order', async () => {
  const box = media('image', '图片3', '/box.png');
  const person = media('image', '图片1', '/person.png');
  const initial = project([box], {
    kind: 'image', model: 'test-image', ratio: '16:9', resolution: '1K', seconds: 5, prompt: '手持 @Image1 翠绿小盒',
  }, [person]);
  const { input, current } = openBoard(initial);
  pickPortrait(input, '同款衣物与腕表的 @', '马特，' + input.value);

  expectNumbers([[box, 3], [person, 1]], [[person, '@图片1'], [box, '@Image3']]);
  expect(current().nodes.slice(0, 2)).toEqual([box, person]);
  expect(current().edges[0]).toEqual(initial.edges[0]);
  expect(current().edges.map(e => e.from)).toEqual([box.id, person.id]);
  expect(await submit('image')).toMatchObject({
    prompt: '同款衣物与腕表的 @Image2 马特，手持 @Image1 翠绿小盒',
    reference_images: ['bytes:/box.png', 'bytes:/person.png'],
  });
});

it('inserts a picked image at the visible caret after a two-digit legacy slot without clipping the rest of the prompt', async () => {
  const box = media('image', '图片3', '/box.png');
  const person = media('image', '图片1', '/person.png');
  const { input } = openBoard(project([box], {
    kind: 'image', model: 'test-image', ratio: '16:9', resolution: '1K', seconds: 5,
    prompt: '产品 @Image12 特写，', referenceBindings: { 图片12: box.id },
  }, [person]));
  expect(input.value).toBe('产品 @Image3 特写，');
  pickPortrait(input, input.value + '人物 @', '位于窗边。');
  expectNumbers([[box, 3], [person, 1]], [[box, '@Image3'], [person, '@图片1']]);
  expect(await submit('image')).toMatchObject({
    prompt: '产品 @Image1 特写，人物 @Image2 位于窗边。',
    reference_images: ['bytes:/box.png', 'bytes:/person.png'],
  });
});

function legacyBoard() {
  const image = media('image', '肖像.png', '/portrait.png');
  const video = media('video', '转身', '/turn.mp4');
  const audio = media('audio', '露西', '/lucy.wav');
  const sky = media('image', '天空', '/sky.png');
  const walk = media('video', '慢走', '/walk.mp4');
  const wind = media('audio', '风声', '/wind.wav');
  const doc = project([sky, walk, wind, image, video, audio], {
    kind: 'video', model: 'ad-seedance-2.5-480p', ratio: '16:9', seconds: 5, resolution: '480p', videoMode: 'multimodal',
    prompt: '露西 @Image7 @Video1 @音频8。背景 @图片1 @Video4 @Audio1。',
    referenceBindings: { 图片7: image.id, 视频1: video.id, 音频8: audio.id, 图片1: sky.id, 视频4: walk.id, 音频1: wind.id },
  });
  return { doc, image, video, audio, sky, walk, wind };
}

it('preserves legacy bindings but never assigns newly typed names by per-kind order', async () => {
  const { doc, image, video, audio, sky, walk, wind } = legacyBoard();
  const { input, current } = openBoard(doc);
  const badges: [CanvasNode, number][] = [[sky, 1], [walk, 1], [wind, 1], [image, 2], [video, 2], [audio, 2]];
  const tokens: [CanvasNode, string][] = [
    [image, '@Image2'], [video, '@Video2'], [audio, '@音频2'], [sky, '@图片1'], [walk, '@Video1'], [wind, '@Audio1'],
  ];
  expectNumbers(badges, tokens);
  for (const part of ['补充 @', '图片', '1 @', '视频', '1 @', '音频', '2。']) {
    const value = input.value + part;
    fireEvent.change(input, { target: { value } });
    expect(input.value).toBe(value);
  }
  expectNumbers(badges, tokens);
  expect(screen.getByRole('alert').textContent).toContain('@图片1');
  expect(screen.getByRole('button',{name:'生成视频'}).hasAttribute('disabled')).toBe(true);
  fireEvent.change(input, { target: { value: input.value.split('补充')[0] } });
  expectNumbers(badges, tokens);
  expect(current().edges).toEqual(doc.edges);
  expect(await submit('video')).toMatchObject({
    prompt: '露西 @Image2 @Video2 @Audio2。背景 @Image1 @Video1 @Audio1。',
    reference_images: ['bytes:/sky.png', 'bytes:/portrait.png'], reference_videos: ['/walk.mp4', '/turn.mp4'],
    audio_urls: ['/wind.wav', '/lucy.wav'],
  });
});

it('renumbers on reordering and disconnecting, then reopens the saved board with the same source identities', async () => {
  const { doc, image, video, audio, sky, walk, wind } = legacyBoard();
  const board = openBoard(doc);
  fireEvent.click(screen.getByRole('button', { name: /^参考素材 露西/ }));
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: '前移参考 露西' }));
  expectNumbers([[sky, 1], [walk, 1], [audio, 1], [wind, 2], [image, 2], [video, 2]], [
    [image, '@Image2'], [video, '@Video2'], [audio, '@音频1'], [sky, '@图片1'], [walk, '@Video1'], [wind, '@Audio2'],
  ]);
  fireEvent.click(screen.getByRole('button', { name: '移除参考 天空' }));
  fireEvent.click(screen.getByRole('button', { name: '移除参考 慢走' }));
  const saved = board.current();
  expect(saved.edges).toEqual([audio, wind, image, video].map(n => doc.edges.find(e => e.from === n.id)));
  expect(saved.nodes).toEqual(doc.nodes);
  board.unmount();
  openBoard(parseDocument(JSON.parse(JSON.stringify(saved))));
  expectNumbers([[audio, 1], [wind, 2], [image, 1], [video, 1]], [
    [image, '@Image1'], [video, '@Video1'], [audio, '@音频1'], [wind, '@Audio2'],
  ]);
  expect(await submit('video')).toMatchObject({
    prompt: '露西 @Image1 @Video1 @Audio1。背景 @Audio2。',
    reference_images: ['bytes:/portrait.png'], reference_videos: ['/turn.mp4'], audio_urls: ['/lucy.wav', '/wind.wav'],
  });
});

it('does not reassign stale or out-of-range numbers to the remaining image', async () => {
  const kept = media('image', '图片2', '/box.png');
  const draft: GenerationDraft = {
    kind: 'image', model: 'test-image', ratio: '16:9', resolution: '1K', seconds: 5,
    prompt: '露西 @Image1 手持 ＠图片2。', referenceBindings: { 图片1: 'missing', 图片2: kept.id },
  };
  const doc = project([kept], draft);
  const { input, current } = openBoard(doc);
  expect(current().drafts?.[doc.edges[0].to]).toMatchObject(draft);
  expectNumbers([[kept, 2]], [[kept, '＠图片2']]);
  expect(screen.getByRole('alert').textContent).toContain('@Image1');
  fireEvent.click(screen.getByRole('button', { name: '清理失效引用' }));
  expect(input.value).toBe('露西 手持 ＠图片2。');
  fireEvent.change(input, { target: { value: input.value + '背景 @图片1' } });
  expect(screen.getByRole('alert').textContent).toContain('@图片1');
  expect((screen.getByRole('button', { name:'生成图像' }) as HTMLButtonElement).disabled).toBe(true);
  expectNumbers([[kept, 2]], [[kept, '＠图片2']]);
  expect(streamGeneration).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: '露西 手持 ＠图片2。' } });
  expect(await submit('image')).toMatchObject({ prompt: '露西 手持 @Image1。', reference_images: ['bytes:/box.png'] });
  expect(current().edges).toEqual(doc.edges);
});
