// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AssetStudio, type AssetStudioProps } from '../client/src/reconstruction-demo/AssetStudio';
import { normalizeImageFile } from '../client/src/utils/imageNormalization';

vi.mock('../client/src/utils/imageNormalization', () => ({
  MOBILE_IMAGE_ACCEPT: 'image/jpeg',
  normalizeImageFile: vi.fn(),
  referenceImageOptions: () => ({ outputType: 'image/jpeg' }),
}));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button',{name}));
const disabled = (name: string | RegExp) => (screen.getByRole('button',{name}) as HTMLButtonElement).disabled;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label),{target:{value}});
const draw = (id: string, confirmed = true) => ({id, confirmed, file:'/demo/media/'+id,status:'completed'});
function fixture() {
  const project: AssetStudioProps['project'] = {
    id:'desk', hasSource:true, assets:{role:{},frame:{}}, versions:{role:{},frame:{}},
    plan:{
      characters:[
        {id:'a',name:'阿亮',appearance:'黑发',kind:'person'},
        {id:'s',name:'咖啡馆',appearance:'暖色灯光',kind:'scene'},
      ],
      shots:[
        {id:'01',characters:['a','s'],start:0,end:4,title:'入场'},
        {id:'02',characters:['s'],start:4,end:10,title:'空镜'},
      ],
    },
  };
  return { project, busy:false, embedded:false, settings:<span>设置</span>,
    onChange:vi.fn(), api:vi.fn().mockResolvedValue(project), onGenerate:vi.fn().mockResolvedValue(undefined),
    onGenerateAll:vi.fn().mockResolvedValue(undefined), onNext:vi.fn(), onDirtyChange:vi.fn() };
}

describe('AssetStudio', () => {
  it('待确认的替换可以按原人物一次关联全部镜头，避免新旧资产同时用于画面',async()=>{
    const p=fixture();
    p.project.plan.characters.push({id:'new',name:'阿凯',kind:'person',appearance:'浅色衬衫',replacement:true,replacementPending:true});
    p.project.plan.shots[1].characters.push('a');
    render(<AssetStudio {...p} onVideos={vi.fn()} segmentCount={1}/>);
    expect(disabled('前往分段视频')).toBe(true);
    click('确认替换对象');
    const picker=screen.getByLabelText('选择原片中的替换对象');
    expect(picker.textContent).toContain('阿亮 · 2 镜');
    expect(picker.textContent).not.toContain('咖啡馆');
    fireEvent.change(picker,{target:{value:'a'}});
    expect(screen.getByText(/关联镜头 · 已选 2/)).toBeTruthy();
    expect(screen.queryByLabelText('原片参考镜头')).toBeNull();
    click('保存修改');
    await waitFor(()=>expect(p.api).toHaveBeenCalledWith('/projects/desk/characters/new',
      expect.objectContaining({replaceRoleId:'a',shotIds:['01','02']})));
  });
  it('uses real shot thumbnails for pending images and keeps type filters separate from generation',async () => {
    const p = fixture();
    render(<AssetStudio {...p}/>);
    expect(screen.getByAltText('阿亮').getAttribute('src')).toBe('/demo/projects/desk/original/01?frame=asset');
    click('预览阿亮 · 原片 · S01');
    expect(screen.getByRole('dialog').textContent).toContain('原片');
    click('关闭');
    click(/^场景\s*1/);
    expect(screen.queryByText('阿亮')).toBeNull();
    expect(screen.getByText('咖啡馆')).toBeTruthy();
    expect(disabled('下一步 · 分镜首帧')).toBe(true);
    click('生成图片 · 咖啡馆');
    await waitFor(() => expect(p.onGenerate).toHaveBeenCalledWith('s','暖色灯光'));
    await waitFor(() => expect(disabled(/批量生成/)).toBe(false));
    click(/批量生成/);
    await waitFor(() => expect(p.onGenerateAll).toHaveBeenCalledOnce());
    expect(p.api).not.toHaveBeenCalled();
  });

  it('supports adding a prop with selected shots and preserves edits on validation errors',async () => {
    const p = fixture();
    p.api.mockRejectedValueOnce(new Error('镜头已变更'));
    render(<AssetStudio {...p}/>);
    click(/^道具/); click('添加道具');
    expect((screen.getByLabelText('资产类型') as HTMLSelectElement).value).toBe('prop');
    type('资产名称','蓝笔');type('资产设定','蓝色金属笔杆');
    fireEvent.click(screen.getByRole('checkbox',{name:/S02/}));
    expect(p.onDirtyChange).toHaveBeenLastCalledWith(true);
    click('确认添加');
    expect(await screen.findByRole('alert')).toHaveProperty('textContent','镜头已变更');
    expect(screen.getByDisplayValue('蓝笔')).toBeTruthy();
    expect(p.api).toHaveBeenCalledWith('/projects/desk/characters',{name:'蓝笔',appearance:'蓝色金属笔杆',kind:'prop',shotIds:['02']});
    expect(p.onChange).not.toHaveBeenCalled();
    click('确认添加');
    await waitFor(() => expect(p.onChange).toHaveBeenCalledWith(p.project));
    expect(p.onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it('asks before discarding edits, then saves renamed assets and supports deletion',async () => {
    const p = fixture();
    const confirm = vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    render(<AssetStudio {...p}/>);
    click('编辑阿亮');
    type('资产名称','品牌咖啡');type('资产设定','玻璃瓶');type('资产类型','product');
    click('取消');
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.getByDisplayValue('品牌咖啡')).toBeTruthy();
    click('保存修改');
    await waitFor(() => expect(p.api).toHaveBeenCalledWith('/projects/desk/characters/a',{
      name:'品牌咖啡',appearance:'玻璃瓶',kind:'product',shotIds:['01'],
    }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    click('编辑咖啡馆'); click('删除资产');
    await waitFor(() => expect(p.api).toHaveBeenLastCalledWith('/projects/desk/characters/s',undefined,'DELETE'));
  });

  it('normalizes a single image and sends it to the role reference route without generating',async () => {
    const p = fixture();
    const original = new File(['heic'],'原片.heic',{type:'image/heic'});
    const ready = new File(['jpeg'],'图.jpg',{type:'image/jpeg'});
    vi.mocked(normalizeImageFile).mockResolvedValueOnce({file:ready} as any);
    render(<AssetStudio {...p}/>);
    click('上传参考图 · 阿亮');
    fireEvent.change(screen.getByLabelText('选择资产参考图'),{target:{files:[original]}});
    await waitFor(() => expect(p.onChange).toHaveBeenCalledOnce());
    expect(normalizeImageFile).toHaveBeenCalledWith(original,expect.objectContaining({browserOnly:true}));
    const [url,body] = p.api.mock.calls[0];
    expect(url).toBe('/projects/desk/characters/a/reference');
    expect(body.get('file').name).toBe('图.jpg');
    expect(p.onGenerate).not.toHaveBeenCalled();
  });

  it('keeps previous versions selectable except outdated ones and never switches a locked asset',async () => {
    const p = fixture();
    const v1 = {...draw('v1',false), outdated:true};
    const v2 = draw('v2',false), v3 = draw('v3');
    p.project.assets.role.a = v3;
    p.project.versions!.role!.a = [v1,v2,v3];
    const view = render(<AssetStudio {...p}/>);
    expect(disabled('采用阿亮 V1')).toBe(true);
    expect(disabled('采用阿亮 V3')).toBe(true);
    click('采用阿亮 V2');
    await waitFor(() => expect(p.api).toHaveBeenCalledWith('/projects/desk/role/a/confirm',{taskId:'v2'}));
    await waitFor(() => expect(p.onChange).toHaveBeenCalledOnce());
    p.project.versions!.frame!['01'] = [draw('used'),{id:'failed',status:'failed'}];
    view.rerender(<AssetStudio {...p}/>);
    expect(disabled('采用阿亮 V2')).toBe(true);
    expect(screen.queryByRole('button',{name:'上传参考图 · 阿亮'})).toBeNull();
    click('编辑阿亮');
    const dlg = within(screen.getByRole('dialog'));
    expect((dlg.getByLabelText('资产名称') as HTMLInputElement).disabled).toBe(true);
    expect(disabled('删除资产')).toBe(true);
    expect((dlg.getByRole('checkbox',{name:/S01/}) as HTMLInputElement).disabled).toBe(true);
    click('全选'); click('保存修改');
    await waitFor(() => expect(p.api).toHaveBeenLastCalledWith('/projects/desk/characters/a',expect.objectContaining({shotIds:['01','02']})));
  });

  it('blocks ambiguous and active tasks, and allows an empty project to go to frames',() => {
    const p = fixture();
    p.project.hasSource = false;
    p.project.versions!.role!.a = [{id:'q',status:'needs_review',error:'待核实原任务'}];
    p.project.assets.role.s = {id:'r',status:'running'};
    const view = render(<AssetStudio {...p}/>);
    expect(disabled('编辑阿亮')).toBe(true);
    expect(disabled('上传参考图 · 咖啡馆')).toBe(true);
    expect(disabled(/批量生成/)).toBe(true);
    expect(screen.queryByRole('img')).toBeNull();
    p.project.plan.characters = [];
    view.rerender(<AssetStudio {...p}/>);
    click('下一步 · 分镜首帧');
    expect(p.onNext).toHaveBeenCalledOnce();
    expect(p.api).not.toHaveBeenCalled();
  });
});
