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
  it('定稿后按人物阶段和载具制作，允许商品生成，只跳过文字设定，不自动读取原片', async () => {
    const p = fixture();
    p.project.plan.screenplay = {confirmed:true};
    p.project.plan.characters.push(
      {id:'after',name:'阿亮（后期）',appearance:'白发',kind:'person',faceFrom:'a'},
      {id:'car',name:'黑色轿车',appearance:'黑色',kind:'prop',assetType:'vehicle'},
      {id:'brand',name:'商品',appearance:'绿盒',kind:'product'},
      {id:'note',name:'收据',appearance:'白色',kind:'prop',textOnly:true},
    );
    p.project.plan.shots[1].characters.push('after','car','brand','note');
    const view = render(<AssetStudio {...p} onVideos={vi.fn()}/>);
    expect(screen.queryByText('按需补首帧')).toBeNull();
    expect(view.container.querySelector('img[src*="/original/"]')).toBeNull();
    expect(disabled('生成图片 · 商品')).toBe(false);
    expect(screen.queryByLabelText('生成图片 · 收据')).toBeNull();
    expect(disabled('生成图片 · 阿亮（后期）')).toBe(true);
    expect(disabled('分段导演稿与视频')).toBe(false);
    expect(screen.getByText(/可先编辑分段导演稿/)).toBeTruthy();
    click(/批量生成/);
    await waitFor(() => expect(p.onGenerateAll).toHaveBeenCalledWith(['a','s','after','car','brand']));
    await waitFor(() => expect(disabled('生成图片 · 阿亮')).toBe(false));
    fireEvent.click(screen.getByLabelText('仅用文字 · 收据'));
    await waitFor(() => expect(p.api).toHaveBeenCalledWith('/projects/desk/story/assets',{roleId:'note',textOnly:false}));
    await waitFor(() => expect(disabled('生成图片 · 阿亮')).toBe(false));
    p.project.assets.role.a = draw('portrait');
    view.rerender(<AssetStudio {...p} onVideos={vi.fn()}/>);
    expect(disabled('生成图片 · 阿亮（后期）')).toBe(false);
    click(/^载具/);
    expect(screen.getByText('黑色轿车')).toBeTruthy();
    expect(screen.queryByText('阿亮')).toBeNull();
  });
  it('已锁图或仅用文字的绑定资产命中禁词时可就地修正，不会将禁词传给模型或导演稿',async()=>{
    const p=fixture();
    p.project.plan.screenplay={confirmed:true,settings:{banned:'旧品牌、雪茄'}};
    Object.assign(p.project.plan.characters[0],{name:'旧品牌',appearance:'手握 CIGAR',textOnly:true});
    Object.assign(p.project.plan.characters[1],{appearance:'旧品牌招牌'});
    p.project.assets.role.s=draw('cafe');
    const view=render(<AssetStudio {...p}/>);
    expect(screen.getByText(/2 项含禁词/)).toBeTruthy();
    expect(disabled('分段导演稿与视频')).toBe(false);
    expect(disabled('重新生成 · 咖啡馆')).toBe(true);
    click('只看待确认');
    expect(screen.getByText('请修改名称或外观中的禁词「旧品牌、雪茄」')).toBeTruthy();
    click('编辑旧品牌');
    type('资产名称','旅客');
    expect(disabled('保存修改')).toBe(true);
    type('外观与材质','手握咖啡杯');
    expect(disabled('保存修改')).toBe(false);
    click('保存修改');
    await waitFor(()=>expect(p.api).toHaveBeenCalledWith('/projects/desk/characters/a',
      expect.objectContaining({name:'旅客',appearance:'手握咖啡杯'})));
    await waitFor(()=>expect(p.onChange).toHaveBeenCalledOnce());
    p.project.plan.characters[0].name='旅客';
    p.project.plan.characters[0].appearance='手握咖啡杯';
    p.project.plan.characters[1].appearance='店名招牌';
    view.rerender(<AssetStudio {...p}/>);
    expect(disabled('分段导演稿与视频')).toBe(false);
    expect(p.onGenerate).not.toHaveBeenCalled();
  });

  it('已定稿的道具卡可原地改为商品，沿用关联分镜并提示需要更新的段', async () => {
    const p=fixture();
    p.project.plan.screenplay={confirmed:true};
    p.project.plan.characters.push({id:'new',name:'旅行瓶',appearance:'磨砂玻璃',kind:'prop',storyKey:'prop/旅行瓶',textOnly:true});
    p.project.plan.shots[0].characters.push('new');
    p.project.segments=[
      {id:'part-01',index:0,shotIds:['01'],signature:'v1',directionReady:true},
      {id:'part-02',index:1,shotIds:['02'],signature:'v2',directionReady:true},
    ];
    const next=structuredClone(p.project);
    Object.assign(next.plan.characters[2],{name:'洗面乳',appearance:'银色铝管',kind:'product',textOnly:false});
    next.segments![0].signature='v3';
    p.api.mockResolvedValueOnce(next);
    const view=render(<AssetStudio {...p}/>);
    click('转为商品 · 旅行瓶');
    const row=within(screen.getByRole('article',{name:'旅行瓶'}));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect((row.getByLabelText('资产类型') as HTMLSelectElement).value).toBe('product');
    expect((row.getByRole('checkbox',{name:/S01/}) as HTMLInputElement).checked).toBe(true);
    type('资产名称','洗面乳');type('外观与材质','银色铝管');
    expect(row.getByText('第 01 段')).toBeTruthy();
    click('保存修改');
    await waitFor(()=>expect(p.onChange).toHaveBeenCalledWith(next));
    expect(p.api).toHaveBeenCalledWith('/projects/desk/characters/new',{
      name:'洗面乳',kind:'product',assetType:'product',appearance:'银色铝管',shotIds:['01'],
    });
    view.rerender(<AssetStudio {...p} project={next}/>);
    expect(screen.getByText(/第 01 段 需要更新/)).toBeTruthy();
    expect(screen.queryByText(/第 02 段 需要更新/)).toBeNull();
    expect(screen.queryByLabelText('仅用文字 · 洗面乳')).toBeNull();
    click('生成图片 · 洗面乳');
    await waitFor(()=>expect(p.onGenerate).toHaveBeenCalledWith('new','银色铝管'));
    expect(p.api).toHaveBeenCalledOnce();
  });

  it.each([
    ['商品 / 产品','商品','product','product','绿盒','纸盒包装'],
    ['载具','载具','vehicle','prop','公路车','红色车身'],
  ])('空分类可直接新增 %s 并关联镜头',async(label,button,assetType,kind,name,appearance)=>{
    const p=fixture();
    p.project.plan.screenplay={confirmed:true};
    render(<AssetStudio {...p}/>);
    click(new RegExp('^'+label));
    click('添加'+button);
    expect((screen.getByLabelText('资产类型') as HTMLSelectElement).value).toBe(assetType);
    type('资产名称',name);
    type('外观与材质',appearance);
    fireEvent.click(screen.getByRole('checkbox',{name:/S02/}));
    click('确认添加');
    await waitFor(()=>expect(p.api).toHaveBeenCalledWith('/projects/desk/characters',{
      name,kind,assetType,appearance,shotIds:['02'],
    }));
    expect(p.onGenerate).not.toHaveBeenCalled();
  });

  it('文字资产可直接上传原图，保留 PNG 内容，不额外调用生成或转换',async()=>{
    const p=fixture();
    p.project.plan.screenplay={confirmed:true};
    p.project.plan.characters[0].textOnly=true;
    const png = new File(['original alpha'],'全身.png',{type:'image/png'});
    render(<AssetStudio {...p}/>);
    click('上传参考图 · 阿亮');
    fireEvent.change(screen.getByLabelText('选择资产参考图'),{target:{files:[png]}});
    await waitFor(()=>expect(p.onChange).toHaveBeenCalledOnce());
    const [endpoint,body]=p.api.mock.calls[0];
    expect(endpoint).toBe('/projects/desk/characters/a/reference');
    expect(body.get('file')).toBe(png);
    expect(normalizeImageFile).not.toHaveBeenCalled();
    expect(p.onGenerate).not.toHaveBeenCalled();
    expect(p.api).toHaveBeenCalledOnce();
  });

  it('人物原地改名同步外观前缀，可修改出镜关联；已锁定生成商品图可继续',async()=>{
    const p=fixture();
    p.project.plan.screenplay={confirmed:true};
    Object.assign(p.project.plan.characters[0],{storyKey:'person/阿亮',appearance:'阿亮。短发'});
    p.project.plan.characters.push({id:'brand',name:'洗面乳',appearance:'绿盒',kind:'product'});
    p.project.plan.shots[0].characters.push('brand');
    p.project.assets.role={a:draw('hero'),s:draw('cafe'),brand:draw('generated')};
    render(<AssetStudio {...p}/>);
    expect(disabled('分段导演稿与视频')).toBe(false);
    type('搜索资产','阿亮');
    expect(screen.queryByText('咖啡馆')).toBeNull();
    click('编辑阿亮');
    expect(disabled('分段导演稿与视频')).toBe(true);
    type('资产名称','阿健');
    expect(screen.getByDisplayValue('阿健。短发')).toBeTruthy();
    type('外观与材质','卷发、白衣');
    fireEvent.click(screen.getByRole('checkbox',{name:/S02/}));
    click('保存修改');
    await waitFor(()=>expect(p.api).toHaveBeenCalledWith('/projects/desk/characters/a',{
      name:'阿健',assetType:'person',kind:'person',appearance:'卷发、白衣',shotIds:['01','02'],
    }));
    expect(p.onGenerate).not.toHaveBeenCalled();
    expect(p.api).toHaveBeenCalledOnce();
  });
  it('按段筛选时批量生成仅作用于本段可见的缺图资产',async()=>{
    const p=fixture();
    render(<AssetStudio {...p} focusPart={{index:8,assetIds:['s']}}/>);
    expect(screen.queryByText('阿亮')).toBeNull();
    click(/批量生成/);
    await waitFor(()=>expect(p.onGenerateAll).toHaveBeenCalledWith(['s']));
    click(/查看全片/);
    expect(screen.getByText('阿亮')).toBeTruthy();
  });
  it('locks just the referenced assets while segment or borrowed-frame tasks are unresolved',()=>{
    const p=fixture();
    p.project.versions!.video={'part-01':[{id:'part',status:'running',input:{
      segment:true,shotIds:['01'],references:[{id:'a'}],
    }}]};
    const view=render(<AssetStudio {...p}/>);
    expect(screen.queryByRole('button',{name:'上传参考图 · 阿亮'})).toBeNull();
    expect(disabled('上传参考图 · 咖啡馆')).toBe(false);
    p.project.versions!.video!['part-01'][0].status='completed';
    p.project.assets.frame['02']={...draw('donor'),input:{roles:[{slot:'s'}]}};
    p.project.versions!.video!['01']=[{id:'reuse',status:'needs_review',input:{frameSource:'generated',frameShotId:'02'}}];
    view.rerender(<AssetStudio {...p}/>);
    expect(disabled('上传参考图 · 阿亮')).toBe(false);
    expect(screen.queryByRole('button',{name:'上传参考图 · 咖啡馆'})).toBeNull();
    p.project.versions!.video!['01'][0].status='completed';
    view.rerender(<AssetStudio {...p}/>);
    expect(disabled('上传参考图 · 咖啡馆')).toBe(false);
  });
  it('does not offer a scene reference showing a replaced person, even when previously selected',()=>{
    const p=fixture();
    p.project.plan.characters[0].replacement=true;
    p.project.plan.characters[1].referenceShotId='01';
    render(<AssetStudio {...p}/>);
    expect(screen.getByAltText('咖啡馆').getAttribute('src')).toContain('/original/02?frame=asset');
    click('编辑咖啡馆');
    const select=screen.getByLabelText(/原片参考镜头/);
    expect(select.textContent).toContain('S02');
    expect(select.textContent).not.toContain('S01');
  });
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
    expect(disabled('采用阿亮 V2')).toBe(false);
    expect(disabled('上传参考图 · 阿亮')).toBe(false);
    p.project.versions!.frame!['01'] = [{id:'active',status:'needs_review'}];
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
