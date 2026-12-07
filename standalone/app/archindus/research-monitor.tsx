"use client";
import {useEffect,useRef,useState} from "react";

type Schedule={question:string;interval:number;remaining:number;due:number};
export function ResearchMonitor({disabled,run}:{disabled:boolean;run:(question:string)=>Promise<void>}){
  const [question,setQuestion]=useState("");
  const [minutes,setMinutes]=useState(60);
  const [count,setCount]=useState(2);
  const [schedule,setSchedule]=useState<Schedule>();
  const [running,setRunning]=useState(false);
  const invoke=useRef(run);
  useEffect(()=>{invoke.current=run},[run]);
  useEffect(()=>{
    if(!schedule||disabled||running)return;
    const timer=window.setTimeout(async()=>{
      setRunning(true);
      try {
        await invoke.current(schedule.question);
      } finally {
        setRunning(false);
        setSchedule(current=>current===schedule&&current.remaining>1
          ? {...current,remaining:current.remaining-1,due:Date.now()+current.interval}
          : undefined);
      }
    },Math.max(0,schedule.due-Date.now()));
    return ()=>window.clearTimeout(timer);
  },[schedule,disabled,running]);
  return <details className="oracle-system-details"><summary>Recurring research</summary>
    <p>Run a web check in this chat while this research brief and tab stay open. Each check reserves up to $0.05.</p>
    {schedule?<><p role="status">{running?"Checking sources":"Next check at "+new Date(schedule.due).toLocaleTimeString()} · {schedule.remaining} scheduled</p>
      <button type="button" onClick={()=>setSchedule(undefined)}>Cancel future checks</button></>:<>
      <label>Research question <input value={question} maxLength={1200} onChange={e=>setQuestion(e.target.value)}/></label>
      <label>Interval <select value={minutes} onChange={e=>setMinutes(Number(e.target.value))}><option value={15}>15 minutes</option><option value={60}>1 hour</option><option value={1440}>1 day</option></select></label>
      <label>Checks <select value={count} onChange={e=>setCount(Number(e.target.value))}>{[1,2,3,4].map(n=><option key={n}>{n}</option>)}</select></label>
      <button type="button" disabled={disabled||running||!question.trim()} onClick={()=>setSchedule({question:question.trim(),interval:minutes*60000,remaining:count,due:Date.now()+minutes*60000})}>Schedule checks</button></>}
  </details>;
}
