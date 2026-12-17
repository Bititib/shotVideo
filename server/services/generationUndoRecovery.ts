import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { sqlite } from '../db/index.js';
import { cancelHeld, pendingAtStartup, recoveryRow, recoveryTicket } from './generationUndo.js';

// Only rows that have never left the undo window are eligible. The original
// reservation and content ID are claimed under the same lock as cancellation.
export function resumeUndoWindows(){
  for(const {content_id:id} of pendingAtStartup()){
    const run=async()=>{
      const row=recoveryRow(id);
      if(!row)return;
      if(row.due>Date.now()){setTimeout(start,row.due-Date.now()).unref();return}
      const user=sqlite.prepare('SELECT id,role,org_id,is_active FROM users WHERE id=?').get(row.user_id) as any;
      if(!user?.is_active){cancelHeld(id,row.user_id,'恢复时账号已停用，未发送，已退款');return}
      const ticket=recoveryTicket(row);
      try{
        const token=jwt.sign({userId:user.id,role:user.role,orgId:user.org_id},env.JWT_SECRET,{expiresIn:'5m'});
        const origin=new URL(row.origin);
        const path=row.type==='video'?'video':'image-gen';
        const res=await fetch('http://127.0.0.1:'+env.PORT+'/api/'+path+'/generate',{
          method:'POST',redirect:'error',body:'{}',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,
            Host:origin.host,'X-Forwarded-Proto':origin.protocol.slice(0,-1),'X-Undo-Recovery':ticket.key},
        });
        // Drain the stream even after dispatch so the normal worker stays connected.
        if(res.body)await res.body.pipeTo(new WritableStream());
        if(recoveryRow(id))cancelHeld(id,row.user_id,'重启恢复未通过提交校验（HTTP '+res.status+'），未发送，已全额退款');
      }finally{ticket.release()}
    };
    const start=()=>void run().catch(e=>{
      console.error('[undo-recovery]',id,e.name);
      if(recoveryRow(id))setTimeout(start,5000).unref();
    });
    start();
  }
}
