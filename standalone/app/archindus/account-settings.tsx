'use client';
import {FeedbackSettings} from './response-feedback';
import type {Personality} from './personalities';
import {useState,useEffect,type ReactNode} from 'react';
import {Switch} from '@/components/ui/switch';
import {UserRound,SlidersHorizontal,Brain,Shield,LogIn,Trash2,Download,Plus,Check} from 'lucide-react';

export type PersonalSettings={displayName:string;instructions:string;memoryEnabled:boolean;historyEnabled:boolean;modelPolicy:'auto'|'economy'|'quality'};
export type Account={personalities?:Personality[];authenticated:boolean;user?:{id:string;email:string;version:string;provider?:'email'|'chatgpt'};settings:PersonalSettings;memories:{id:string;content:string;createdAt:number}[]};
export type Thread={projectId?:string;id:string;title:string;updatedAt:number};
let accountVersion='';
export async function accountRequest(path='',method='GET',body?:unknown){
 const response=await fetch('/api/account'+path,{method,cache:'no-store',headers:body!==undefined?{'Content-Type':'application/json','X-Archindus-Account-Version':accountVersion}:undefined,body:body!==undefined?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000)});
 const data=await response.json();if(!response.ok)throw Error(data.error??'Account request failed.');
 if(path===''&&method==='GET')accountVersion=data.user?.version??'';
 if(path===''&&method==='DELETE')accountVersion='';
 return data;
}
export function useAccount(){
 const [account,setAccount]=useState<Account|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const refresh=async()=>{try{const value=await accountRequest();setAccount(value);setError('');return value as Account}catch(e){setError(e instanceof Error?e.message:'Account unavailable.');return null}finally{setLoading(false)}};
 useEffect(()=>{void refresh()},[]);
 return {account,setAccount,loading,error,setError,refresh};
}
const login='/auth';
export function AccountButton({account,onClick}:{account:Account|null;onClick:()=>void}){
 return account?.authenticated?<button type="button" className="oracle-account-button" onClick={onClick} aria-label="Account settings" title="Account settings"><UserRound size={17}/><span>{account.settings.displayName||'Account'}</span></button>:<a className="oracle-account-button" href={login} target="_top"><LogIn size={16}/><span>Sign in / Create account</span></a>;
}
export function AccountSettings({state,children,onClear,onDelete}:{state:ReturnType<typeof useAccount>;children:ReactNode;onClear:()=>Promise<void>;onDelete:()=>void}){
 const {account,loading,error,setError,refresh,setAccount}=state;
 const [tab,setTab]=useState('general'),[saving,setSaving]=useState(false),[notice,setNotice]=useState(''),[memory,setMemory]=useState(''),[confirmation,setConfirmation]=useState(''),[editing,setEditing]=useState<string|null>(null);
 const [edits,setEdits]=useState<Partial<PersonalSettings>>({});
 const identity=account?.user?.id;
 useEffect(()=>setEdits({}),[identity]);
 const draft={...account?.settings,...edits};
 const signed=!!account?.authenticated;
 const perform=async(action:()=>Promise<unknown>,message:string)=>{setSaving(true);setError('');setNotice('');try{await action();setNotice(message)}catch(e){setError(e instanceof Error?e.message:'Please retry.')}finally{setSaving(false)}};
 const save=async(value:Partial<PersonalSettings>)=>{
  const {settings}=await accountRequest('','PATCH',value);
  setAccount(current=>current?.user?.id===identity&&current?{...current,settings}:current);
  setEdits(current=>{
   const next={...current};
   for(const key of Object.keys(value) as (keyof PersonalSettings)[])if(next[key]===value[key])delete next[key];
   return next;
  });
 };
 const tabs=[['general','General',SlidersHorizontal],['personalization','Personalization',Brain],['data','Data controls',Shield],['account','Account',UserRound],['runtime','Runtime & voice',SlidersHorizontal]] as const;
 return <div className="account-settings-layout"><nav className="account-settings-nav" role="tablist" aria-label="Settings sections">{tabs.map(([id,label,Icon])=><button key={id} type="button" role="tab" id={'tab-'+id} aria-selected={tab===id} aria-controls={'panel-'+id} onClick={()=>{setTab(id);setNotice('')}}><Icon size={17}/>{label}</button>)}</nav>
 <div className="account-settings-content" role="tabpanel" id={'panel-'+tab} aria-labelledby={'tab-'+tab}>
 {loading?<p role="status">Loading your account…</p>:null}
 {!signed&&tab!=='runtime'?<div className="account-signin"><LogIn size={26}/><h3>Your own Archindus workspace</h3><p>Sign in or create an account with your email. No ChatGPT account is required. Your Archindus profile, conversations, and memories belong to your account.</p><a href={login} target="_top" className="account-primary">Sign in / Create account</a><p>You can also keep chatting as a guest.</p></div>:null}
 {signed&&tab==='general'?<form onSubmit={e=>{e.preventDefault();void perform(()=>save({displayName:draft.displayName,modelPolicy:draft.modelPolicy}),'Preferences saved.')}}><h3>General</h3><label htmlFor="account-name">What should Archindus call you?</label><input id="account-name" value={draft.displayName} maxLength={120} onChange={e=>setEdits({...edits,displayName:e.target.value})}/><label htmlFor="account-model-policy">Intelligence & cost</label><select id="account-model-policy" value={draft.modelPolicy} onChange={e=>setEdits({...edits,modelPolicy:e.target.value as PersonalSettings['modelPolicy']})}><option value="auto">Automatic · best fit for each task</option><option value="economy">Economy · lowest API cost</option><option value="quality">Highest capability · higher cost and latency</option></select><p>Automatic prioritizes eligible free models and combines task requirements, cost, external model evidence and your preferences.</p><button className="account-primary" disabled={saving} type="submit"><Check size={16}/>Save preferences</button></form>:null}
 {signed&&tab==='personalization'?<><h3>Personalization</h3><form onSubmit={e=>{e.preventDefault();void perform(()=>save({instructions:draft.instructions}),'Instructions saved.')}}><label htmlFor="account-instructions">Custom instructions</label><textarea id="account-instructions" value={draft.instructions} maxLength={3000} rows={4} placeholder="What would you like Archindus to know about how you work?" onChange={e=>setEdits({...edits,instructions:e.target.value})}/><button className="account-primary" type="submit" disabled={saving}>Save instructions</button></form><div className="account-toggle"><div><label htmlFor="account-memory">Use saved memories</label><p>Use the memories you explicitly save in future cloud conversations.</p></div><Switch id="account-memory" checked={account!.settings.memoryEnabled} disabled={saving} onCheckedChange={value=>void perform(()=>save({memoryEnabled:value}),value?'Memory enabled.':'Memory disabled. Saved memories are retained until deleted.')}/></div><p>Add a memory here, or say “Remember that…” in a signed-in cloud chat. Temporary chats do not use or save memories.</p><form className="account-memory-form" onSubmit={e=>{e.preventDefault();void perform(async()=>{await accountRequest('/memories',editing?'PATCH':'POST',{content:memory,...(editing?{id:editing}:{})});setMemory('');setEditing(null);await refresh()},'Memory saved.')}}><label htmlFor="account-new-memory">Add a memory</label><textarea id="account-new-memory" rows={2} value={memory} maxLength={800} onChange={e=>setMemory(e.target.value)} placeholder="For example: I prefer concise answers with runnable code."/><button type="submit" disabled={saving||!memory.trim()||!account!.settings.memoryEnabled}><Plus size={15}/>{editing?'Update memory':'Save memory'}</button>{editing?<button type="button" onClick={()=>{setEditing(null);setMemory('')}}>Cancel edit</button>:null}</form><ul className="account-memory-list">{account!.memories.map(m=><li key={m.id}><span>{m.content}</span><button type="button" disabled={saving} onClick={()=>{setEditing(m.id);setMemory(m.content)}}>Edit</button><button type="button" disabled={saving} aria-label={'Delete memory: '+m.content.slice(0,45)} onClick={()=>void perform(async()=>{await accountRequest('/memories','DELETE',{id:m.id});await refresh()},'Memory deleted.')}><Trash2 size={16}/></button></li>)}</ul>{!account!.memories.length?<p>No saved memories yet.</p>:null}</>:null}
 {signed&&tab==='data'?<><h3>Data controls</h3><div className="account-toggle"><div><label htmlFor="account-history">Save chat history</label><p>Sync up to 500 messages per conversation across devices (1.5 MB per conversation). Turning this off keeps new chats in this tab only.</p></div><Switch id="account-history" checked={account!.settings.historyEnabled} disabled={saving} onCheckedChange={value=>void perform(()=>save({historyEnabled:value}),value?'History enabled.':'New chats will not be saved.')}/></div><p>Temporary chats are excluded from saved history and memory. “This device only” also prevents cloud chat synchronization. Files and media are kept in the current tab; download them before leaving.</p><div className="account-action-row"><div><strong>Export your data</strong><p>Download your profile, personalities, saved memories, and text conversations.</p></div><a href="/api/account/export" download className="account-outline"><Download size={16}/>Export</a></div><div className="account-action-row"><div><strong>Delete all conversations</strong><p>Permanently remove your saved text history.</p></div><button type="button" disabled={saving} onClick={()=>{if(window.confirm('Delete all saved Archindus conversations?'))void perform(onClear,'Conversations deleted.')}}>Delete chats</button></div><div className="account-action-row"><div><strong>Delete all memories</strong><p>Remove saved memories while keeping your account.</p></div><button type="button" disabled={saving} onClick={()=>{if(window.confirm('Delete all saved memories?'))void perform(async()=>{await accountRequest('/memories','DELETE',{});await refresh()},'Memories deleted.')}}>Delete memories</button></div><p>Archindus does not train models on your chats. Connected providers process cloud requests under their own data retention policies. Turning off saved history does not change provider retention.</p></>:null}
 {signed&&tab==='account'?<><h3>Account</h3><label>Signed in as</label><p>{account!.user?.email}</p>{account!.user?.provider==='email'?<button type="button" className="account-outline" disabled={saving} onClick={()=>void perform(async()=>{const response=await fetch('/api/auth/signout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(!response.ok)throw Error('Sign out failed. Please retry.');window.location.assign('/')},'Signed out.')}>Sign out</button>:<a className="account-outline" href="/signout-with-chatgpt?return_to=%2F" target="_top">Sign out</a>}<section className="account-danger"><h4>Delete Archindus account data</h4><p>Permanently delete your Archindus profile, memories, and conversations. This removes saved Archindus data, not your sign-in identity. Signing in again creates a new Archindus profile.</p><label htmlFor="account-delete-confirm">Type DELETE to confirm</label><input id="account-delete-confirm" value={confirmation} onChange={e=>setConfirmation(e.target.value)} autoComplete="off"/><button type="button" disabled={saving||confirmation!=='DELETE'} onClick={()=>void perform(async()=>{await accountRequest('','DELETE',{confirm:'DELETE'});onDelete()},'Account data deleted.')}>Delete my Archindus data</button></section></>:null}
 {signed&&tab==='general'?<FeedbackSettings/>:null}
 {tab==='runtime'?children:null}
 {error?<p className="account-error" role="alert">{error}</p>:null}{notice?<p className="account-success" role="status">{notice}</p>:null}
 </div></div>;
}
