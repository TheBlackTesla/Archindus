import {hostedEnvironment} from '../../../../lib/inference/environment';
import {liveSearchWithFallback} from '../../../../lib/inference/live-search';
import {runDue} from '../../../../lib/research-checks';
import type {AccountDb} from '../../../../lib/account';

const issuer='https://token.actions.githubusercontent.com';
const workflow='TheBlackTesla/Archindus/.github/workflows/archindus-research.yml@refs/heads/main';
const decode=(part:string)=>Uint8Array.from(atob(part.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
async function authorized(request:Request){
 let stage='assertion-format';
 try{
  const token=(request.headers.get('X-Archindus-Workflow')??request.headers.get('Authorization'))?.match(/^Bearer ([\w.-]{1,12000})$/)?.[1];
  if(!token)return 'missing-assertion';
  const [header,payload,signature,...extra]=token.split('.');
  const h=JSON.parse(new TextDecoder().decode(decode(header))),p=JSON.parse(new TextDecoder().decode(decode(payload)));
  const now=Math.floor(Date.now()/1000);
  if(extra.length||h.alg!=='RS256'||p.iss!==issuer||p.aud!=='archindus-research-dispatch'||p.workflow_ref!==workflow||!['schedule','workflow_dispatch','push'].includes(p.event_name)||!Number.isFinite(p.exp)||p.exp<=now||p.nbf>now+30)return 'invalid-claims';
  stage='key-fetch';
  const response=await fetch(issuer+'/.well-known/jwks',{redirect:'manual',signal:AbortSignal.timeout(5000)});
  if(!response.ok)return 'key-service';
  stage='key-response';
  const jwk=(await response.json()).keys.find((k:{kid:string})=>k.kid===h.kid);
  if(!jwk)return 'unknown-key';
  stage='key-import';
  const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
  stage='signature-format';
  return await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode(signature),new TextEncoder().encode(header+'.'+payload))?'verified':'invalid-signature';
 }catch{return stage}
}
export async function POST(request:Request){
 const verification=await authorized(request);
 if(verification!=='verified')return Response.json({error:verification},{status:403});
 const e=hostedEnvironment();
 if(!e.db||!e.enabled||!e.key)return new Response(null,{status:503});
 const count=await runDue(e.db as AccountDb,async(question,owner,id)=>{
  const scoped=new Request(request.url,{headers:{'oai-authenticated-user-id':owner}});
  const response=await liveSearchWithFallback(scoped,question,[],{id:'research-'+id,now:Date.now(),db:e.db!,limits:e.limits,openAIKey:e.key,accountingSecret:e.routerSecret,searchBudget:50000,send:fetch});
  const result=await response.json();
  if(!result.receipt?.attempts?.some((a:{outcome:string})=>a.outcome==='complete'))throw Error('Unverified');
  return result.text;
 });
 return Response.json({processed:count},{headers:{'Cache-Control':'no-store'}});
}
