export function plan(records){
  let seed=372119
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)
  const mean=k=>records.reduce((s,v)=>s+k(v),0)/records.length
  const p=mean(v=>v.p),q=mean(v=>v.p*v.q),n=records.length
  const people=records.map(v=>({...v,when:Infinity,place:random(),phase:random()*6.28,scale:.94+.12*random()}))
  for(const [time,target] of [[2,Math.round(p*n)],[5,Math.round(q*n)]]){
    const pool=people.filter(v=>!isFinite(v.when))
    for(const v of pool){
      const risk=1-(time===2?v.p:v.q)
      v.key=risk>0?-Math.log(1-random())/risk:Infinity
    }
    pool.sort((a,b)=>a.key-b.key).slice(0,pool.length-target).forEach(v=>v.when=time)
  }
  // Keep the opening cohort identical. Spread subsequent exits inside the
  // measured interval for animation, without inventing additional votes.
  if(records.some(v=>v.tail?.length)){
    for(const v of people){
      v.when=v.until??Infinity
      if(v.until>5){
        const from=v.tail.at(-2)?.end??5
        v.when=from+(v.until-from)*(.02+.96*random())
      }
    }
  }
  const step=1.58,rise=.31,block=7.0
  const seats=people.sort((a,b)=>a.place-b.place)
  seats.forEach((v,i)=>{
    const r=Math.floor(i/25),c=i%25,k=c%5,b=Math.floor(c/5)
    const x=(b-2)*block+(k-2)*1.04,z=2+r*step
    const dir=k===2?(random()<.5?-1:1):k<2?-1:1
    const lane=(b-2)*block+dir*(block/2-.44)
    const dz=r<10?-1:1
    Object.assign(v,{x,z,y:r*rise,r,c,lane,dir,dz,depart:v.when+random()*.28})
  })
  const movers=seats.filter(v=>isFinite(v.when)).sort((a,b)=>a.when-b.when||Math.abs(a.lane-a.x)-Math.abs(b.lane-b.x))
  const speed=2.05
  const lanes=new Map()
  for(const v of movers){
    const id=v.lane+':'+v.dz,queue=lanes.get(id)||[]
    const span=Math.abs(v.lane-v.x)
    const length=Math.abs((v.dz>0?35.8:-5.7)-(v.z-.73))
    const offset=.82+span/speed+length/speed
    const initial=v.depart
    // Spread merges into each lane in exit-time coordinates.
    for(;;){
      const conflict=queue.find(t=>Math.abs(t-(v.depart+offset))<.34)
      if(conflict===undefined)break
      v.depart=conflict+.345-offset
    }
    v.exit=v.depart+offset
    queue.push(v.exit)
    lanes.set(id,queue)
    v.stand=Math.min(initial,v.depart)
    v.merge=v.depart+.82+span/speed
  }
  return {seats,p,q,step,rise,speed}
}
