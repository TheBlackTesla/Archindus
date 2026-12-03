"use client";
import {useEffect,useMemo,useRef,useState} from "react";
import {codeArtifacts,downloadText} from "./artifacts";
import {requestId} from "./request-id";
import type {AgentId} from "./agents";

export type EditorDrafts=Record<string,string>;
type Props={text:string;drafts?:EditorDrafts;save:(drafts:EditorDrafts)=>void;online:boolean;agent:AgentId;personalityId?:string};

export function ResponseEditor({text,drafts,save,online,agent,personalityId}:Props){
  const files=useMemo(()=>[{name:"response.md",content:text},...codeArtifacts(text)], [text]);
  const [index,setIndex]=useState(0),[instruction,setInstruction]=useState(""),[notice,setNotice]=useState("");
  const [proposal,setProposal]=useState<{before:string;start:number;end:number;replacement:string;model:string}>();
  const [busy,setBusy]=useState(false);
  const editor=useRef<HTMLTextAreaElement>(null),pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  useEffect(()=>{if(!online){pending.current?.abort();pending.current=null;setBusy(false);setProposal(undefined)}},[online]);
  const file=files[index],value=drafts?.[index]??file.content;
  const change=(next:string)=>{save({...drafts,[index]:next});setProposal(undefined);setNotice("")};
  async function revise(){
    if(!online||pending.current||!editor.current)return;
    const {selectionStart:start,selectionEnd:end}=editor.current;
    if(start===end){setNotice("Select the passage you want to revise.");return}
    const passage=value.slice(start,end);
    if(passage.length>10000){setNotice("Choose a passage under 10,000 characters.");return}
    const controller=new AbortController();pending.current=controller;setBusy(true);setNotice("");
    try{
      const response=await fetch("/api/archindus/hosted",{method:"POST",headers:{"Content-Type":"application/json"},signal:AbortSignal.any([controller.signal,AbortSignal.timeout(120000)]),
        body:JSON.stringify({action:"generate",requestId:requestId(),temporary:true,referenceOnly:true,selectedAgentId:agent,personalityId,objective:"Revise the selected passage according to the editing request. Return only replacement text, preserving formatting.\n"+JSON.stringify({editingRequest:instruction,filename:file.name,passage}),history:[]})});
      const data=await response.json();
      if(!response.ok||typeof data.text!=="string"||!data.text.trim())throw Error(data.error||"No revision was returned.");
      if(value.length-passage.length+data.text.length>16000)throw Error("This revision exceeds the 16,000-character editor limit.");
      setProposal({before:value,start,end,replacement:data.text,model:data.model||"Archindus"});
    }catch(e){if(!controller.signal.aborted)setNotice(e instanceof Error?e.message:"Revision unavailable.")}
    finally{pending.current=null;if(!controller.signal.aborted)setBusy(false)}
  }
  return <details className="response-editor"><summary>Edit document or code</summary>
    <label>File<select disabled={busy} value={index} onChange={e=>{setIndex(Number(e.target.value));setProposal(undefined);setNotice("")}}>
      {files.map((f,i)=><option key={i} value={i}>{f.name}</option>)}</select></label>
    <label>Working copy<textarea ref={editor} value={value} maxLength={16000} readOnly={busy} onChange={e=>change(e.target.value)} rows={10}/></label>
    <button type="button" onClick={()=>downloadText(value,file.name)}>Download edited file</button>
    {online&&<><label>Revision request<input maxLength={600} value={instruction} onChange={e=>setInstruction(e.target.value)} placeholder="Make the selected passage more concise"/></label>
      <button type="button" disabled={busy||!instruction.trim()} onClick={()=>void revise()}>{busy?"Revising…":"Suggest revision to selection"}</button></>}
    {proposal&&<section><strong>Suggested by {proposal.model}</strong><pre>{proposal.replacement}</pre>
      <button type="button" onClick={()=>{if(proposal.before===value)change(value.slice(0,proposal.start)+proposal.replacement+value.slice(proposal.end))}}>Apply revision</button>
      <button type="button" onClick={()=>setProposal(undefined)}>Discard suggestion</button></section>}
    {notice&&<p role="status">{notice}</p>}
  </details>
}
