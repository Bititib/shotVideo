import { afterAll, afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { verifyReplica } from '../server/services/verifiedReplica';
import { diskCapacity } from '../server/services/diskCapacity';

const dir = await fs.mkdtemp(path.join(os.tmpdir(),'replica-test-'));
const file = path.join(dir,'test.mp4');
const origin = {url:'https://private.invalid/v',headers:{Authorization:'signed'}};
afterEach(async () => { vi.unstubAllGlobals(); await fs.rm(file,{force:true}); });
const full = () => new Response('test',{headers:{'content-type':'video/mp4','content-length':'4'}});
afterAll(async () => fs.rmdir(dir));

it.each([['same length','evil',200],['short','abc',200],['partial','test',206],['missing','no',404],['login page','<html>',200]] as const)(
  'retains the local copy for a %s public response',async (_,body,status) => {
    await fs.writeFile(file,'test');
    const send = vi.fn().mockResolvedValueOnce(full()).mockResolvedValueOnce(new Response(body,{status,headers:{'content-type':'video/mp4','content-length':String(body.length)}}));
    vi.stubGlobal('fetch',send);
    await expect(verifyReplica(file,'https://public.invalid/v',origin)).rejects.toThrow();
    expect(send.mock.calls[1][1].headers.Authorization).toBeUndefined();
    expect(await fs.readFile(file,'utf8')).toBe('test');
  });
it('retains a changed file and refuses disabled cleanup',async () => {
  await fs.writeFile(file,'test');
  vi.stubGlobal('fetch',async () => full());
  await expect(verifyReplica(file,'https://public.invalid/v',origin)).rejects.toThrow('分段');
  vi.stubGlobal('fetch',async (_url:string,opts:any) => opts.headers.Range
    ? new Response('t',{status:206,headers:{'content-type':'video/mp4','content-range':'bytes 0-0/4','content-length':'1'}})
    : full());
  const remove = await verifyReplica(file,'https://public.invalid/v',origin);
  await expect(remove(()=>false)).rejects.toThrow();
  await fs.writeFile(file,'next');
  await expect(remove(()=>true)).rejects.toThrow();
  expect(await fs.readFile(file,'utf8')).toBe('next');
});
it('rejects corrupted origin even with a healthy cached copy',async () => {
  await fs.writeFile(file,'test');
  vi.stubGlobal('fetch',async (url:string) => new Response(url === origin.url ? 'evil' : 'test'));
  await expect(verifyReplica(file,'https://public.invalid/v',origin)).rejects.toThrow();
  expect(await fs.readFile(file,'utf8')).toBe('test');
});
it('distinguishes a recovered disk, low relative capacity and low absolute free space',()=>{
  const check = (bavail:number,blocks=63)=>diskCapacity({bavail,blocks,bsize:1024**3}).level;
  expect(check(16)).toBe('ok');
  expect(check(8)).toBe('warning');
  expect(check(3,12)).toBe('warning');
  expect(check(1,12)).toBe('critical');
  expect(check(0)).toBe('critical');
});
