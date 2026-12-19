export type Seat={id:number,p:number,q:number,until?:number,tail?:{end:number,stay:number}[]}
export function audience(people:Seat[]){
  let seed=372119
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)
  for(const v of people){random();random();random();v.tail=[];delete v.until}
  let pool=[...people]
  const curve:{end:number,count:number,expected:number}[]=[]
  function decide(end:number,expected:number,prob:(v:Seat)=>number){
    const ranked=pool.map(v=>{
      const risk=1-prob(v)
      return {v,key:risk>0?-Math.log(1-random())/risk:Infinity}
    }).sort((a,b)=>a.key-b.key)
    for(const {v} of ranked.slice(0,Math.max(0,pool.length-Math.round(expected+1e-9))))v.until=end
    pool=pool.filter(v=>!v.until)
    curve.push({end,count:pool.length,expected})
  }
  decide(2,people.reduce((n,v)=>n+v.p,0),v=>v.p)
  decide(5,people.reduce((n,v)=>n+v.p*v.q,0),v=>v.q)
  return {curve,current:()=>pool,advance(end:number,rows:any[]){
    if(rows.length!==pool.length*2)throw Error('后段回执数不完整')
    const odds=(r:any)=>r.stayKey==='A'?r.a-r.b:r.b-r.a
    let sum=0
    pool.forEach((v,i)=>{
      const a=rows[2*i],b=rows[2*i+1]
      if(a.id!==v.id||b.id!==v.id||a.end!==end||b.end!==end||a.stayKey===b.stayKey)throw Error('后段回执与在场画像不匹配')
      const stay=1/(1+Math.exp(-(odds(a)+odds(b))/2))
      if(!Number.isFinite(stay))throw Error('后段概率异常')
      v.tail!.push({end,stay})
      sum+=stay
    })
    decide(end,sum,v=>v.tail!.at(-1)!.stay)
  }}
}
