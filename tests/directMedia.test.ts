import {afterEach,it,vi,expect} from 'vitest';
import {api} from '../client/src/api/client';
import {directMedia,directReferences,directMusic} from '../client/src/api/directMedia';

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
const grant={enabled:true,endpoint:'https://edge.example.org/upload',grant:'test-ticket'};
const data='data:image/png;base64,iVBORw0KGgo=';
it('sends only metadata and a signed receipt to the app and a credential-free body to the Worker',async()=>{
  const post=vi.spyOn(api,'post').mockResolvedValueOnce(grant).mockResolvedValueOnce({url:'/api/media/one',bytes:8});
  const get=fetch;
  const put=vi.fn(async()=>Response.json({receipt:'signed'}));
  vi.stubGlobal('fetch',(url:string,options:any)=>url.startsWith('data:')?get(url,options):put(url,options));
  const original={reference_images:[data,data],prompt:'keep'};
  const params=await directReferences(original,new AbortController().signal);
  expect(original.reference_images).toEqual([data,data]);
  expect(params).toEqual({reference_images:['/api/media/one','/api/media/one'],prompt:'keep'});
  expect(put).toHaveBeenCalledTimes(1);
  expect(put).toHaveBeenCalledWith(grant.endpoint,expect.objectContaining({
    method:'PUT',credentials:'omit',redirect:'error',headers:{'X-Upload-Ticket':grant.grant},body:expect.any(Blob)}));
  expect(post.mock.calls[0][0]).toBe('/media/direct');
  expect(post.mock.calls[0][1]).toMatchObject({mime:'image/png',size:8,digest:expect.stringMatching(/^[a-f0-9]{64}$/)});
  expect(JSON.stringify(post.mock.calls)).not.toContain('iVBOR');
  expect(post.mock.calls[1].slice(0,2)).toEqual(['/media/direct/complete',{receipt:'signed'}]);
});
it('does not fall back when grants are absent or the Worker is offline',async()=>{
  const file=new Blob(['input'],{type:'image/jpeg'});
  const post=vi.spyOn(api,'post').mockResolvedValueOnce({}).mockResolvedValueOnce(grant).mockResolvedValueOnce({enabled:false});
  const send=vi.fn().mockRejectedValue(Error('offline'));
  vi.stubGlobal('fetch',send);
  await expect(directMedia(file,'a.jpg')).rejects.toThrow(/直传授权/);
  await expect(directMedia(file,'a.jpg')).rejects.toThrow(/offline/);
  await expect(directMedia(file,'a.jpg')).resolves.toBeNull();
  expect(post.mock.calls.map(c=>c[0])).toEqual(Array(3).fill('/media/direct'));
  expect(send).toHaveBeenCalledTimes(1);
});
it('returns a voice receipt without adding the recording to the canvas library',async()=>{
  const post=vi.spyOn(api,'post').mockResolvedValueOnce(grant);
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({receipt:'signed'})));
  const result=await directMusic(new File(['input'],'source.wav'),'source.wav','request-id');
  expect(result).toBe('signed');
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][1]).toMatchObject({mime:'audio/wav',musicKey:'request-id'});
});
