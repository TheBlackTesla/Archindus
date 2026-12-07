import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
await build({entryPoints:['app/archindus/execution.ts'],bundle:true,platform:'node',format:'esm',packages:'external',outfile:'outputs/team-review.mjs'});
const {executeObjective}=await import('../outputs/team-review.mjs');
test('team review passes a completed draft to a distinct reviewer on the permitted runtime',async()=>{
 const calls=[];
 const ports={modes:['cpu'],signal:new AbortController().signal,status:()=>{},infer:async(mode,action,plan,prompt)=>{
 calls.push({mode,plan,prompt});return {text:calls.length===1?'First draft.':'Check the assumption.',model:'Local model'};
 }};
 const result=await executeObjective('/team Explain the proposal','architect',[],[],ports);
 assert.equal(calls.length,2);assert.notEqual(calls[0].plan.primaryId,calls[1].plan.primaryId);
 assert.match(calls[1].prompt,/First draft/);assert.match(result.text,/Check the assumption/);
});
