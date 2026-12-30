// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SegmentStudio, type Segment } from '../client/src/reconstruction-demo/SegmentStudio';

afterEach(()=>{ cleanup(); vi.restoreAllMocks(); });
const button=(name:string)=>screen.getByRole('button',{name});
const first:Segment={index:0,parentIndex:0,id:'part-01',start:0,end:5,target:5,title:'天台',shotIds:['01'],cueCount:1,
  directionText:'5秒内两人走近。',prompt:'5秒内两人走近。',signature:'initial',references:[],directionReady:true};
function setup(part:Segment){
  const props={projectId:'p',source:'',parts:[part],active:0,settings:null,busy:false,simulated:true,modelNotice:'',
    onSelect:vi.fn(),onGenerate:vi.fn(),onBatch:vi.fn(),onConfirm:vi.fn(),onEdit:vi.fn(),onAssets:vi.fn(),onNext:vi.fn(),
    onDirection:vi.fn().mockResolvedValue(undefined)};
  return {props,view:render(<SegmentStudio {...props}/>)};
}

it('未锁图可自由编辑，保留编辑开始时的签名，冲突时不清除输入',async()=>{
  const part={...first,directionReady:false,missingAssets:['主角'],prompt:'',qualityProblem:'先锁定主角'};
  const {props,view}=setup(part);
  props.onDirection.mockRejectedValueOnce(Error('请刷新核对'));
  expect(button('前往资产制作')).toBeTruthy();
  fireEvent.click(button('修改导演稿'));
  const area=screen.getByLabelText('编辑整段导演稿') as HTMLTextAreaElement;
  const text='天台是薄荷绿色。\n二人后退，女孩说“等一下”。';
  fireEvent.change(area,{target:{value:text}});
  view.rerender(<SegmentStudio {...props} parts={[{...part,signature:'another'}]}/>);
  fireEvent.click(button('保存本段导演稿'));
  await screen.findByText('请刷新核对');
  expect(props.onDirection).toHaveBeenCalledWith('edit',part,text);
  expect(area.value).toBe(text);
  expect(props.onGenerate).not.toHaveBeenCalled();
  expect(props.onAssets).not.toHaveBeenCalled();
});

it('只有明确确认覆盖时才将 reset 发给指定段落',async()=>{
  const part={...first,edited:true,draftLabel:'手动修订'};
  const {props}=setup(part);
  const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.click(button('用剧本重新生成覆盖本段'));
  expect(props.onDirection).not.toHaveBeenCalled();
  fireEvent.click(button('用剧本重新生成覆盖本段'));
  await waitFor(()=>expect(props.onDirection).toHaveBeenCalledWith('reset',part));
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(props.onGenerate).not.toHaveBeenCalled();
});

it('编辑模型切片时显示原稿编号，取消修改后恢复该切片编号',()=>{
  const image={id:'a',kind:'person',name:'小李',appearance:'蓝外套',source:'asset' as const,taskId:'a',number:1,shotIds:['01']};
  setup({...first,piece:2,pieces:2,references:[image],directionReferences:[{...image,number:3}]});
  expect(button('@图片1 人物 小李')).toBeTruthy();
  fireEvent.click(button('修改整段原稿'));
  expect(button('@图片3 人物 小李')).toBeTruthy();
  fireEvent.click(button('取消修改'));
  expect(button('@图片1 人物 小李')).toBeTruthy();
});
