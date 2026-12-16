// Evidence-led read-only responsive layout inspection of https://giangiao.com/
// Captures the loader, waits for it to leave the viewport, then captures real page layout.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const TARGET = 'https://giangiao.com/';
const OUT = 'layout-evidence';
fs.mkdirSync(OUT, { recursive:true });
const data = { target: TARGET, captured_utc:new Date().toISOString(), tool:'Playwright 1.64 / Chromium', modes:{} };
const save=()=>fs.writeFileSync(path.join(OUT,'layout-results.json'),JSON.stringify(data,null,2));

const configurations=[
  {name:'mobile-390',width:390,height:844,mobile:true,maxWaitSeconds:90},
  {name:'desktop-1440',width:1440,height:900,mobile:false,maxWaitSeconds:90},
  {name:'tablet-768',width:768,height:1024,mobile:true,maxWaitSeconds:55},
  {name:'small-mobile-320',width:320,height:720,mobile:true,maxWaitSeconds:55}
];
const browser=await chromium.launch({headless:true});
const pretty=e=>String(e?.message || e).slice(0,250);

async function probe(page) {
  return await page.evaluate(() => {
    const width=innerWidth,height=innerHeight;
    const positions=[[0.5,0.5],[0.5,0.2],[0.2,0.3],[0.8,0.75]];
    const hits=positions.map(([rx,ry])=>{
      const el=document.elementFromPoint(Math.round(width*rx),Math.round(height*ry));
      if(!el)return null;
      const st=getComputedStyle(el);
      return {tag:el.tagName,id:el.id || null,className:String(el.className || '').slice(0,140),
        text:(el.innerText || el.textContent || '').trim().slice(0,100),
        background:st.backgroundColor,position:st.position,zIndex:st.zIndex};
    });
    const candidates=[...document.querySelectorAll('body *')].filter(el=>{
      const c=getComputedStyle(el),r=el.getBoundingClientRect();
      return ['fixed','sticky'].includes(c.position) && r.width>=width*.75 && r.height>=height*.75
        && r.top<=height*.2 && r.bottom>=height*.8 && c.display!=='none'
        && c.visibility!=='hidden' && Number(c.opacity || 1)>.05;
    }).sort((a,b)=>Number(getComputedStyle(b).zIndex)||0-(Number(getComputedStyle(a).zIndex)||0)).slice(0,8)
      .map(el=>({tag:el.tagName,id:el.id || null,className:String(el.className || '').slice(0,130),
       text:(el.innerText || '').trim().slice(0,120),zIndex:getComputedStyle(el).zIndex,
       bg:getComputedStyle(el).backgroundColor}));
    const suspicious=candidates.some(x=>(/preload|loader|loading|splash|intro|progress/i.test(x.id+' '+x.className)
      || /^(\\d{1,3}%|loading)/i.test(x.text)) && (x.zIndex==='auto'||Number(x.zIndex)>=1));
    const labels=[...document.querySelectorAll('button,[role=button],a')].filter(el=>{
      const r=el.getBoundingClientRect();
      return r.width>0 && r.height>0 && r.top>=0 && r.top<height;
    }).slice(0,35).map(el=>({tag:el.tagName,
      text:(el.innerText || el.getAttribute('aria-label') || '').trim().slice(0,70),
      id:el.id || '',className:String(el.className || '').slice(0,95)}));
    return {now:new Date().toISOString(),title:document.title, url:location.href,
      viewport:{width,height}, documentHeight:document.documentElement.scrollHeight,
      scrollWidth:document.documentElement.scrollWidth,bodyScrollWidth:document.body.scrollWidth,
      hits,candidates,suspicious,firstViewportControls:labels};
  });
}
async function shot(page,name,fullPage=false) {
  const filename=name+'.jpg';
  await page.screenshot({path:path.join(OUT,filename),type:'jpeg',quality:76,fullPage,animations:'disabled',timeout:40000});
  return filename;
}
async function gatherDetails(page) {
  return await page.evaluate(() => {
    const w=innerWidth, h=innerHeight;
    const desc=el=>{const r=el.getBoundingClientRect();const s=getComputedStyle(el);
      return {tag:el.tagName,text:(el.innerText||el.alt||el.getAttribute('aria-label')||'').trim().slice(0,110),
      className:String(el.className||'').slice(0,110), x:Math.round(r.left),y:Math.round(r.top+scrollY),
      width:Math.round(r.width),height:Math.round(r.height),fontSize:s.fontSize}};
    const heading=[...document.querySelectorAll('h1,h2,h3')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0;}).slice(0,45).map(desc);
    const bodyLinks=[...document.querySelectorAll('nav a,header a,[role=navigation] a')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0;}).slice(0,55).map(desc);
    const images=[...document.images].map(img=>({src:img.currentSrc.slice(0,160),alt:img.alt,
      ok:img.complete && img.naturalWidth>0, naturalW:img.naturalWidth,naturalH:img.naturalHeight})); 
    const overflows=[...document.querySelectorAll('body *')].filter(e=>{
      const s=getComputedStyle(e),r=e.getBoundingClientRect();
      return r.width>10 && r.height>3 && (r.right>w+8 || r.left < -8) &&
        s.position!=='fixed' && s.display!=='none';
    }).slice(0,30).map(desc);
    const mainRegions=[...document.querySelectorAll('main,header,footer,nav,section')].filter(e=>{
      const r=e.getBoundingClientRect();return r.width>80&&r.height>20;
    }).slice(0,36).map(desc);
    const touchTargets=[...document.querySelectorAll('a,button,[role=button],input')].filter(e=>{
      const r=e.getBoundingClientRect();return r.width>0 && r.height>0 && r.top>=0 && r.top<h;
    }).slice(0,35).map(desc);
    return {viewportWidth:w,viewportHeight:h,documentScrollWidth:document.documentElement.scrollWidth,
      bodyScrollWidth:document.body.scrollWidth,documentHeight:document.documentElement.scrollHeight,
      heading,navLinks:bodyLinks,imagesCount:images.length,brokenImages:images.filter(x=>!x.ok).slice(0,15),
      overflows,regions:mainRegions,touchTargets};
  });
}

for (const c of configurations) {
  const name=c.name;
  const record={configuration:c,steps:[],screenshots:[],loadingResolution:'unknown'};
  data.modes[name]=record; save();
  const context=await browser.newContext({
    viewport:{width:c.width,height:c.height},
    isMobile:c.mobile,
    deviceScaleFactor:c.mobile?2:1,
    reducedMotion:'reduce',locale:'vi-VN'
  });
  const page=await context.newPage();
  const start=Date.now();
  try {
    const response=await page.goto(TARGET,{waitUntil:'domcontentloaded',timeout:55000});
    record.httpStatus=response?.status() ?? null; record.finalUrl=page.url();
    if(new URL(page.url()).origin!==new URL(TARGET).origin) throw Error('Redirect off approved origin');
    record.steps.push({event:'domcontentloaded',elapsedMs:Date.now()-start,probe:await probe(page)});
    record.screenshots.push(await shot(page,name+'-01-immediate'));
    let state=await probe(page);
    const checkpoints=[5,15,30,45,65,90];
    for(const t of checkpoints) {
      if(t>c.maxWaitSeconds) break;
      const remain=t*1000-(Date.now()-start);
      if(remain>0) await page.waitForTimeout(remain);
      state=await probe(page);
      record.steps.push({event:'sample_'+t+'s',elapsedMs:Date.now()-start,probe:state});
      record.screenshots.push(await shot(page,name+'-'+String(t).padStart(2,'0')+'s'));
      console.log('PROBE '+name+' t='+t+'s overlay='+state.suspicious+' scrollW='+state.scrollWidth+' hits='+JSON.stringify(state.hits?.[0]));
      // A likely full-screen overlay must leave the viewport before layout can be rated.
      if (!state.suspicious && t>=15) break;
    }
    record.loadingResolution=state.suspicious?'unresolved_after_'+Math.round((Date.now()-start)/1000)+'s':'cleared_or_not_detected';
    record.finalProbe=await probe(page);
    if(state.suspicious) {
      record.note='No validated layout evaluation: a full-screen overlay remains visible';
      console.log('LAYOUT_BLOCKED '+name+' '+record.loadingResolution);
      save(); await context.close(); continue;
    }
    record.layout=await gatherDetails(page);
    // Visual evidence at a series of actual scroll positions; no CSS hiding or DOM manipulation.
    await page.evaluate(()=>scrollTo(0,0));
    await page.waitForTimeout(500);
    record.screenshots.push(await shot(page,name+'-layout-top'));
    const total=await page.evaluate(()=>document.documentElement.scrollHeight);
    for (const [label,p] of [['one-screen',0.9],['middle',Math.max(0,(total-c.height)/2/c.height)],['bottom',Math.max(0,(total-c.height)/c.height)]]) {
      await page.evaluate(y=>scrollTo(0,y),Math.max(0,Math.floor(p*c.height)));
      await page.waitForTimeout(1000);
      record.screenshots.push(await shot(page,name+'-layout-'+label));
    }
    // Menu interaction without invoking links, forms, purchases or account functions.
    await page.evaluate(()=>scrollTo(0,0));
    const candidates=[
      'button[aria-label*="menu" i]',
      'button[aria-label*="navigation" i]',
      '[class*="hamburger"]',
      '[class*="menu-toggle"]',
      '.navbar-toggler',
      'button[class*="menu"]',
      '[id*="menu-toggle"]'
    ];
    record.menuCandidates=[];
    for(const selector of candidates) {
      const list=page.locator(selector);
      const count=Math.min(await list.count(),8);
      for(let i=0;i<count;i++){
        const el=list.nth(i);
        if(await el.isVisible().catch(()=>false))record.menuCandidates.push({selector,index:i,text:(await el.innerText().catch(()=>'' )).slice(0,80)});
      }
    }
    if(c.mobile && record.menuCandidates.length) {
      const m=record.menuCandidates[0];
      try {
        await page.locator(m.selector).nth(m.index).click({timeout:4000});
        await page.waitForTimeout(800);
        record.menuClick={ok:true,selector:m.selector,expanded:await page.locator(m.selector).nth(m.index).getAttribute('aria-expanded')};
        record.screenshots.push(await shot(page,name+'-menu-open'));
      } catch(error){record.menuClick={ok:false,error:pretty(error)};}
    } else record.menuClick={ok:false,reason:c.mobile?'No visible menu button among candidate selectors':'Desktop menu inspected without clicking'};
    console.log('LAYOUT_PASS '+name+' '+JSON.stringify({width:record.layout.viewportWidth,scrollWidth:record.layout.documentScrollWidth,
      height:record.layout.documentHeight,headings:record.layout.heading.length,images:record.layout.imagesCount,
      brokenImages:record.layout.brokenImages.length,menu:record.menuClick.ok}));
    save();
  } catch(error){
    record.error=pretty(error);console.log('LAYOUT_ERROR '+name+' '+record.error);save();
  } finally {
    await context.close().catch(()=>{});
  }
}
await browser.close();
save();
let md='# Playwright responsive layout inspection – giangiao.com\n\n';
md+='Measured UTC: '+data.captured_utc+'. Screenshots are browser evidence, not design mockups.\n\n';
md+='| Viewport | HTTP | Loading state | Document width / viewport | Screenshots |\n|---|---:|---|---:|---:|\n';
for(const [name,r] of Object.entries(data.modes)) {
  const w=r.layout?.documentScrollWidth ?? r.finalProbe?.scrollWidth ?? null;
  md+='| '+name+' | '+String(r.httpStatus ?? '—')+' | '+r.loadingResolution+' | '+String(w??'—')+' / '+r.configuration.width+' | '+r.screenshots.length+' |\n';
}
md+='\nInspect raw JSON before concluding any visual issue.\n';
fs.writeFileSync(path.join(OUT,'layout-summary.md'),md);
if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,md);
console.log(md);
