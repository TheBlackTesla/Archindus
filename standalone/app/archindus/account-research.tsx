'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {accountRequest} from './account-settings';

type Check={scheduleId:string;question:string;due:number;status:string;result?:string};
export function AccountResearch(){
 const [checks,setChecks]=useState<Check[]>([]),[question,setQuestion]=useState(''),[minutes,setMinutes]=useState(60),[count,setCount]=useState(2),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const submission=useRef<{form:string;id:string}|null>(null);
 const refresh=useCallback(async()=>{try{setChecks((await accountRequest('/research-checks')).checks);setError('')}catch{setError('Unable to load scheduled checks. Please refresh.')}},[]);
 useEffect(()=>{void refresh();window.addEventListener('focus',refresh);return ()=>window.removeEventListener('focus',refresh)},[refresh]);
 async function act(cancel?:string){
  setBusy(true);
  try{
   if(cancel)await accountRequest('/research-checks/'+cancel,'DELETE',{});
   else{
    const form=JSON.stringify([question,minutes,count]);
    if(submission.current?.form!==form)submission.current={form,id:crypto.randomUUID()};
    await accountRequest('/research-checks','POST',{id:submission.current.id,question,minutes,count});
    submission.current=null;setQuestion('');
   }
   await refresh();
  }catch(e){setError(e instanceof Error?e.message:'Please retry.')}finally{setBusy(false)}
 }
 return <details className="oracle-system-details"><summary>Recurring research</summary>
 <p>Schedule web checks for your account. You can close this tab and review the results here on another device. Each check reserves up to $0.05 and runs when the scheduler next picks it up.</p>
 <label>Research question <input value={question} maxLength={1200} onChange={e=>setQuestion(e.target.value)} /></label>
 <button type="button" onClick={()=>setQuestion('Check official Ollama releases for changes to model discovery and tool calling. Cite the release and publication date.')}>Use Ollama release example</button>
 <label>Interval <select value={minutes} onChange={e=>setMinutes(Number(e.target.value))}><option value={15}>15 minutes</option><option value={60}>1 hour</option><option value={1440}>1 day</option></select></label>
 <label>Checks <select value={count} onChange={e=>setCount(Number(e.target.value))}>{[1,2,3,4].map(n=><option key={n}>{n}</option>)}</select></label>
 <button type="button" disabled={busy||!question.trim()} onClick={()=>void act()}>Schedule checks</button>
 <button type="button" onClick={()=>void refresh()}>Refresh run history</button>
 {error&&<p role="status">{error}</p>}
 {checks.map(c=><details key={c.scheduleId+c.due}><summary>{c.status} · {new Date(c.due).toLocaleString()} · {c.question}</summary>
 {c.result&&<p style={{whiteSpace:'pre-wrap'}}>{c.result}</p>}{c.status==='pending'&&<button type="button" disabled={busy} onClick={()=>void act(c.scheduleId)}>Cancel future checks in this schedule</button>}</details>)}</details>;
}
