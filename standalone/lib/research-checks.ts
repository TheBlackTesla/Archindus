import type {AccountDb} from './account';
import {boundedAccountJson} from './account';
import {z} from 'zod';

const schedule=z.object({id:z.string().uuid(),question:z.string().trim().min(1).max(1200),minutes:z.union([z.literal(15),z.literal(60),z.literal(1440)]),count:z.number().int().min(1).max(4)}).strict();
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
export async function researchAccount(request:Request,db:AccountDb,owner:string,version:string,path:string[]){
 if(path.length===1&&request.method==='GET'){
  const rows=await db.prepare('SELECT schedule_id AS scheduleId, question,due,status,result FROM research_checks WHERE user_id=? ORDER BY due DESC LIMIT 100').bind(owner).all();
  return reply({checks:rows.results});
 }
 if(path.length===2&&request.method==='DELETE'){
  await db.prepare("UPDATE research_checks SET status='cancelled' WHERE user_id=? AND schedule_id=? AND status='pending' AND EXISTS(SELECT 1 FROM account_profiles WHERE user_id=? AND data_version=?)").bind(owner,path[1],owner,version).run();
  return reply({cancelled:true});
 }
 if(path.length!==1||request.method!=='POST')return reply({error:'Unknown operation.'},404);
 const s=schedule.parse(await boundedAccountJson(request,8000)),now=Date.now();
 // One statement inserts the entire schedule or nothing. A retried submission has the same IDs.
 const values=Array.from({length:s.count},(_,i)=>[s.id+'-'+i,now+(i+1)*s.minutes*60000]);
 await db.prepare(`WITH slots(id,due) AS (VALUES ${values.map(()=>'(?,?)').join(',')})
 INSERT OR IGNORE INTO research_checks(id,due,schedule_id,user_id,question,status)
 SELECT id,due,?,?,?,'pending' FROM slots WHERE
 EXISTS(SELECT 1 FROM account_profiles WHERE user_id=? AND data_version=?)
 AND (SELECT COUNT(*) FROM research_checks WHERE user_id=? AND status IN ('pending','running'))+?<=12`)
 .bind(...values.flat(),s.id,owner,s.question,owner,version,owner,s.count).run();
 const saved=await db.prepare('SELECT id FROM research_checks WHERE user_id=? AND schedule_id=? LIMIT 1').bind(owner,s.id).first();
 return saved?reply({scheduled:true}):reply({error:'You can queue up to 12 checks at once.'},409);
}

export async function runDue(db:AccountDb,search:(question:string,owner:string,id:string)=>Promise<string>,now=Date.now()){
 await db.prepare("UPDATE research_checks SET status='interrupted' WHERE status='running' AND started<?").bind(now-10*60000).run();
 const rows=await db.prepare("UPDATE research_checks SET status='running',started=? WHERE id IN (SELECT id FROM research_checks WHERE status='pending' AND due<=? ORDER BY due LIMIT 3) AND status='pending' RETURNING id,user_id,question").bind(now,now).all<{id:string;user_id:string;question:string}>();
 await Promise.all(rows.results.map(async row=>{
  let status='complete',result='';
  try{result=(await search(row.question,row.user_id,row.id)).slice(0,20000)}catch{status='failed';result='The check could not verify an answer within the available capacity.'}
  await db.prepare("UPDATE research_checks SET status=?,result=? WHERE id=? AND status='running'").bind(status,result,row.id).run();
 }));
 return rows.results.length;
}
