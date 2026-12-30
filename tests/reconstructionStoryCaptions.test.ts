import {expect, it} from 'vitest';
import {storyCaptions} from '../server/reconstruction-demo/segment-media.mjs';
import {filmDependency} from '../server/reconstruction-demo/render-dependencies.mjs';

it('逐句保留开口时间，跨分段台词在不同倍速下只出一次字幕',()=>{
  const story={confirmed:true,settings:{language:'en'},lines:[
    {id:'1',start:1,end:3,zh:'好',en:'OK'},
    {id:'2',start:3,end:4,zh:'走吧',en:'Go'},
    {id:'3',start:4.5,end:6,zh:'一起',en:'Together'},
  ]};
  const timeline=[{start:0,end:5,target:10},{start:5,end:10,target:3}];
  expect(storyCaptions(story,timeline)).toEqual([
    {start:2,end:6,caption:'OK'}, {start:6,end:8,caption:'Go'}, {start:9,end:10.6,caption:'Together'},
  ]);
  const zh={...story,settings:{language:'zh'}};
  expect(storyCaptions(zh,timeline).map(c=>c.caption)).toEqual(['好','走吧','一起']);
  expect(filmDependency([],story)).not.toEqual(filmDependency([],zh));
});

it('导演稿改词按原时码同步合成字幕，保留跨段台词未改的半句，删除不回填',()=>{
  const story={confirmed:true,settings:{language:'en'},lines:[
    {id:'U1',start:1,end:2,en:'Hello.'},
    {id:'U2',start:4,end:6,en:'One two three four.'},
    {id:'U3',start:7,end:8,en:'Old line.'},
  ]};
  const timeline=[{id:'a',start:0,end:5,target:10},{id:'b',start:5,end:10,target:5}];
  const revised=[timeline[0],{...timeline[1],directionCaptions:[{start:5,end:6,caption:'Again.'}]}];
  expect(storyCaptions(story,revised)).toEqual([
    {start:2,end:4,caption:'Hello.'},{start:8,end:10,caption:'One two'},{start:10,end:11,caption:'Again.'},
  ]);
  expect(filmDependency([],story,revised)).not.toBe(filmDependency([],story,timeline));
  const deleted=[timeline[0],{...timeline[1],directionCaptions:[]}];
  expect(storyCaptions(story,deleted).map(line=>line.caption)).toEqual(['Hello.','One two']);
  expect(filmDependency([],story,timeline)).toBe(filmDependency([],story));
});
