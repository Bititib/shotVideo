import {describe,it,expect,vi} from 'vitest';
import Database from 'better-sqlite3';
import {rewriteInBatches} from '../server/reconstruction-demo/script-batches.mjs';

function example(){
  const sql=new Database(':memory:');
  const shots=Array.from({length:146},(_,i)=>({id:String(i+1),title:'镜头'+(i+1),characters:['c'],start:i,end:i+1}));
  const plan={title:'片名',duration:146,characters:[{id:'c'}],shots};
  const input={sql,id:'test',plan,model:'gemini',brief:{productName:'样品'},verify:vi.fn()};
  return {sql,shots,input};
}
describe('剧本编辑器的长片改写',()=>{
  it('前批完成后遇到发送前中断，从未完成批次续写，保留原始绝对时钟和上下文',async()=>{
    const {sql,input,shots}=example();
    const sent:number[]=[];
    let pause=true;
    const execute=async(p:any,_brief:any,index:number,count:number,sending:()=>void)=>{
      expect(count).toBe(10);
      expect(p.shots.length).toBeLessThanOrEqual(16);
      if(index===3&&pause){pause=false;throw Error('提交前中断');}
      if(index>0)expect(p.rewriteContext).toContain('改写动作'+index*16);
      sending();
      sent.push(index);
      return {...p,shots:p.shots.map((s:any)=>({...s,action:'改写动作'+s.id}))};
    };
    await expect(rewriteInBatches({...input,execute})).rejects.toThrow('提交前中断');
    const done=await rewriteInBatches({...input,execute});
    expect(sent).toEqual([0,1,2,3,4,5,6,7,8,9]);
    expect(done.shots.at(-1)).toMatchObject({id:'146',start:145,end:146,action:'改写动作146'});
    expect(shots.at(-1)).not.toHaveProperty('action');
    await rewriteInBatches({...input,execute});
    expect(sent).toHaveLength(10);
    sql.close();
  });
  it('并发、发送后中断及未知回执都不重发',async()=>{
    const {input,sql}=example();
    const execute=vi.fn(async (_p:any,_b:any,_i:number,_n:number,sending:()=>void)=>{
      sending();
      await expect(rewriteInBatches({...input,execute})).rejects.toThrow('重复请求');
      throw Error('已发出但无回执');
    });
    await expect(rewriteInBatches({...input,execute})).rejects.toThrow('无回执');
    await expect(rewriteInBatches({...input,execute})).rejects.toThrow('重复请求');
    expect(execute).toHaveBeenCalledTimes(1);
    sql.close();
  });
  it('拒绝跨批漏镜，并在每批提交前复查项目状态', async()=>{
    const {input,sql}=example();
    const execute=vi.fn(async(p:any,_b:any,i:number,_n:number,sending:()=>void)=>{
      sending();
      return i===1?{...p,shots:p.shots.slice(1)}:p;
    });
    await expect(rewriteInBatches({...input,execute})).rejects.toThrow('镜号不一致');
    expect(input.verify).toHaveBeenCalledTimes(2);
    await expect(rewriteInBatches({...input,execute})).rejects.toThrow('格式或资产编号不符');
    expect(execute).toHaveBeenCalledTimes(2);
    sql.close();
  });
});
