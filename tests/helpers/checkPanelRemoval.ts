import {expect} from 'vitest';
import {sqlite} from '../../server/db/index.js';
import {removeChannelModelConfiguration, withPanelActions} from '../../server/services/channelModelConfigurationService.js';
import {getModelSpecification} from '../../server/services/modelRoutingService.js';

export async function checkPanelRemoval(id:number, modelId:string, list:()=>{modelId:string}[], add:()=>Promise<unknown>) {
  const panel = () => (withPanelActions(id,list()) as {modelId:string;removal?:{version:string}}[]).find(m=>m.modelId===modelId);
  const current = () => sqlite.prepare('SELECT id,is_active FROM models WHERE model_id=?').get(modelId) as {id:number;is_active:number}|undefined;
  const first=panel()!.removal!.version;
  const original=current()!;
  sqlite.prepare("INSERT INTO contents(user_id,type,status,model_id) VALUES(1,'video','processing',?)").run(modelId);
  expect(()=>removeChannelModelConfiguration(id,modelId,'delete',first)).toThrow('进行中');
  sqlite.prepare("UPDATE contents SET status='completed' WHERE model_id=?").run(modelId);
  removeChannelModelConfiguration(id,modelId,'detach',first);
  expect(panel()).toBeUndefined();
  expect(current()).toEqual({...original,is_active:0});
  await add();
  expect(current()?.id).toBe(original.id);
  expect(()=>removeChannelModelConfiguration(id,modelId,'delete',first)).toThrow('配置已变化');
  removeChannelModelConfiguration(id,modelId,'delete',panel()!.removal!.version);
  expect(panel()).toBeUndefined();
  expect(getModelSpecification(modelId)).toBeUndefined();
  expect(current()).toBeUndefined();
  const {ChannelService}=await import('../../server/services/channelService.js');
  await ChannelService.syncModels(id);
  expect(panel()).toBeUndefined();
  expect(current()).toBeUndefined();
  expect(sqlite.prepare('SELECT status FROM contents WHERE model_id=?').get(modelId)).toMatchObject({status:'completed'});
  await add();
  expect(current()?.is_active).toBe(0);
  expect(panel()?.removal).toBeDefined();
  expect(JSON.parse((sqlite.prepare("SELECT value FROM settings WHERE key='deleted_model_ids'").get() as any).value)).not.toContain(modelId);
}
