import { expect, it, vi } from 'vitest';
import { db } from '../server/db/index.js';
import { contents } from '../server/db/schema.js';
import { ContentService } from '../server/services/contentService.js';

vi.mock('../server/db/index.js', async () => (await import('./helpers/memoryDatabase.js')).createMemoryDatabase());

it('keeps personal works, API history and other accounts separate without altering records', () => {
  db.insert(contents).values([
    {id:1,userId:1,type:'image',status:'queued'},
    {id:2,userId:1,type:'image',metadata:'{"source":"api"}'},
    {id:3,userId:1,type:'image',metadata:'{"tokenId":12}'},
    {id:4,userId:2,type:'image'},
    {id:5,userId:1,type:'tts',status:'failed'},
    {id:6,userId:1,type:'image',metadata:'{"requiresReview":true}',status:'processing'},
    {id:7,userId:1,type:'video',status:'completed'},
  ]).run();
  const before = db.select().from(contents).all();
  const list = (source?: 'web'|'api', type?:string,status?:string) =>
    ContentService.getMyContents(1,{page:1,pageSize:20,source,type,status}).items.map(item=>item.id).sort();
  expect(list('web')).toEqual([1,5,6,7]);
  expect(list('web','audio')).toEqual([5]);
  expect(list('web','image','review')).toEqual([6]);
  expect(list('api')).toEqual([2,3]);
  expect(list()).toEqual([1,2,3,5,6,7]);
  expect(db.select().from(contents).all()).toEqual(before);
});
