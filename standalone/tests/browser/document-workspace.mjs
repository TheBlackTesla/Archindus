// Run against the local production worker on CI. Only synthetic sample documents enter this browser context.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {PDFDocument} from 'pdf-lib';

const origin='http://127.0.0.1:4173';
const browser=await chromium.launch({channel:'chrome',headless:true});
try {
  const context=await browser.newContext();
  const external=[], uploads=[];
  context.on('request', request=>{
    const url=new URL(request.url());
    if (url.protocol==='http:'||url.protocol==='https:') {
      if (url.origin!==origin) external.push(url.href);
      if (request.method()!=='GET' && request.method()!=='HEAD') uploads.push(url.pathname);
    }
  });
  const page=await context.newPage();
  page.setDefaultTimeout(25_000);
  page.on('pageerror', error=>console.error(error.message));
  await page.goto(origin+'/workspace');
  const input=page.getByLabel('Add source files');
  const file=async name=>({name,mimeType:'application/pdf',buffer:await readFile('public/examples/'+name)});
  const [regular,scan]=await Promise.all([file('proposal-a.pdf'),file('proposal-b-scan.pdf')]);
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),input.click()]);
  await chooser.setFiles([regular,{name:'empty.txt',mimeType:'text/plain',buffer:Buffer.alloc(0)},scan]);
  await page.getByText(/Added 2 sources.*empty\.txt/).waitFor();
  await page.getByLabel('Question for your documents').fill('Which proposal delivers sooner?');
  await page.getByRole('button',{name:'Build cited brief'}).click();
  const result=page.locator('.work-result');
  assert.match(await result.innerText(),/incomplete/);
  await page.getByRole('button',{name:'Review scans in proposal-b-scan.pdf'}).click();
  const draft=page.getByLabel('Page transcription');
  const read=page.getByRole('button',{name:'Read English text on this device'});
  const apply=page.getByRole('button',{name:'Use reviewed text'});
  const next=page.getByLabel('Scanned page',{exact:true});
  for (const number of [1,2]) {
    await next.selectOption(String(number));
    await read.click();
    await page.waitForFunction(()=>document.querySelector('.work-scan textarea')?.value.trim().length>0,null,{timeout:125_000});
    assert.match(await result.innerText(),/incomplete/);
    const text=await draft.inputValue();
    assert.match(text,number===1?/pilot/i:/23\s+calendar\s+days/i);
    await apply.click();
  }
  await page.getByText(/6 days sooner/).first().waitFor();
  const cite=page.getByRole('button',{name:/proposal-b-scan\.pdf, Page 2 · reviewed transcription/}).first();
  await cite.click();
  assert.match(await page.getByRole('link',{name:'Open original PDF at page 2'}).last().getAttribute('href'),/#page=2$/);
  await draft.fill((await draft.inputValue()).replace('23 calendar','25 calendar'));
  await apply.click();
  await page.getByText(/8 days sooner/).first().waitFor();
  await page.getByRole('button',{name:'Remove reviewed text'}).click();
  assert.match(await result.innerText(),/incomplete/);
  assert.deepEqual(external,[]);
  assert.deepEqual(uploads,[]);
  // The upload path must also detect actual out-of-order and conflicting selectable pages.
  const makePdf=async lines=>{
    const pdf=await PDFDocument.create();
    for (const linesOnPage of lines) {
      const p=pdf.addPage();linesOnPage.forEach((text,i)=>p.drawText(text,{x:40,y:700-i*40,size:13}));
    }
    return {name:'alternate.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())};
  };
  for (const [pages,expect] of [
    [[['We will deliver the pilot within 23 calendar days of written authorization.','Page 2 of 3']],/missing or out-of-order/],
    [[['We will deliver the pilot within 23 calendar days of written authorization.'],['We will deliver the pilot within 31 calendar days of written authorization.']],/terms conflict/],
  ]) {
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'New project'}).click();
    await input.setInputFiles([regular,await makePdf(pages)]);
    await page.getByText('Added 2 sources.').waitFor();
    await page.getByLabel('Question for your documents').fill('Which proposal delivers sooner?');
    await page.getByRole('button',{name:'Build cited brief'}).click();
    await page.getByText(expect).first().waitFor();
  }
  console.log('Passed real file chooser, partial batch, two-page on-device OCR, edits, citation, retraction, missing page and conflict checks.');
  // A wrapping sign-in toolbar must never extend into the neural visualization.
  for (const width of [320, 390, 768, 1024, 1366]) {
    await page.setViewportSize({width, height: 900});
    await page.goto(origin+'/');
    await page.locator('#archindus-prompt:not([disabled])').waitFor();
    const assertSeparation = async () => {
      const layout = await page.evaluate(() => {
        const header = document.querySelector('.oracle-header').getBoundingClientRect();
        const toolbar = document.querySelector('.oracle-toolbar').getBoundingClientRect();
        const stage = document.querySelector('.oracle-stage').getBoundingClientRect();
        const controls = [...document.querySelectorAll('.oracle-toolbar > *')]
          .filter(element => element.getClientRects().length)
          .map(element => element.getBoundingClientRect().bottom);
        return {headerBottom:header.bottom, toolbarBottom:toolbar.bottom,
          stageTop:stage.top, controlsBottom:Math.max(...controls)};
      });
      assert.ok(layout.stageTop >= layout.headerBottom + 8, JSON.stringify({width,...layout}));
      assert.ok(layout.toolbarBottom <= layout.headerBottom, JSON.stringify({width,...layout}));
      assert.ok(layout.controlsBottom <= layout.headerBottom, JSON.stringify({width,...layout}));
    };
    await assertSeparation();
    await page.getByRole('button',{name:'Expand Archindus brain'}).click();
    await page.locator('.oracle-app.brain-expanded').waitFor();
    await assertSeparation();
  }
  console.log('Passed neural system and sign-in header separation at five viewport widths, collapsed and expanded.');

  // Exercise both navigation paths with a synthetic account and two turns.
  const parent=crypto.randomUUID(),rows=new Map();
  const messages=[
    {id:'u1',role:'user',content:'First question',status:'complete'},
    {id:'a1',role:'assistant',sourceText:'First question',content:'The battery lasts six hours.',status:'complete'},
    {id:'u2',role:'user',content:'Second question',status:'complete'},
    {id:'a2',role:'assistant',sourceText:'Second question',content:'Later answer',status:'complete'}];
  rows.set(parent,{id:parent,title:'Design',messages});
  await page.route('**/api/account**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    let body;
    if(path==='/api/account')body={authenticated:true,user:{id:'test',email:'sample@example.test',version:'test'},settings:{historyEnabled:true,memoryEnabled:false,instructions:'',modelPolicy:'auto'},personalities:[],memories:[]};
    else if(path==='/api/account/conversations')body={conversations:[...rows.values()].map(({id,title})=>({id,title}))};
    else if(path==='/api/account/conversation-search')body={results:[]};
    else if(path.startsWith('/api/account/conversations/')){
      const id=path.split('/').at(-1);
      if(req.method()==='PUT'){const {messages}=req.postDataJSON();rows.set(id,{id,title:id===parent?'Design':'Satoshi branch',messages})}
      body=rows.get(id);
    }else return route.continue();
    return route.fulfill({json:body});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await page.getByText('Later answer',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Conversation history',exact:true}).click();
  await page.getByLabel('Search conversations',{exact:true}).fill('battery');
  await page.getByRole('button',{name:/Current conversation.*battery/}).click();
  await page.getByLabel('Branch with another agent').selectOption('satoshi');
  await page.getByRole('button',{name:/Open parent conversation/}).waitFor();
  const branch=[...rows.values()].find(row=>row.id!==parent);
  assert.equal(branch.messages.at(-1).id,'a1');assert.equal(branch.messages[0].branch.agentId,'satoshi');
  assert.equal(rows.get(parent).messages.length,4);
  await page.getByRole('button',{name:/Open parent conversation/}).click();
  await page.getByRole('button',{name:'Next response'}).click();
  await page.getByText('Later answer',{exact:true}).waitFor();
  console.log('Passed mobile search, agent branch creation and navigation back to the original exchange.');

  await page.getByText('Edit document or code',{exact:true}).click();
  await page.getByRole('textbox',{name:'Working copy'}).fill('Edited in the workspace');
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'Download edited file'}).click();
  assert.equal((await download).suggestedFilename(),'response.md');
  const searchToggle=page.getByRole('button',{name:'Search the web'});
  await searchToggle.click();
  assert.equal(await searchToggle.getAttribute('aria-pressed'),'true');
  await searchToggle.click();
  assert.equal(await searchToggle.getAttribute('aria-pressed'),'false');
  console.log('Passed mobile editor export and explicit web search selection.');

} finally {
  await browser.close();
}
