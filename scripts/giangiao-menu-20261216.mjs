import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const dir='menu-evidence';
fs.mkdirSync(dir,{recursive:true});
const site='https://giangiao.com/';
const rows=[];
const browser=await chromium.launch({headless:true});
for(const width of [320,390,768]) {
  const height=width===768?1024:844;
  const context=await browser.newContext({viewport:{width,height},isMobile:true,deviceScaleFactor:2,locale:'vi-VN'});
  const page=await context.newPage();
  const row={width,height};
  rows.push(row);
  try{
    const r=await page.goto(site,{waitUntil:'domcontentloaded',timeout:55000});
    row.http=r?.status();
    // Wait for jPreloader overlay to actually be hidden rather than trusting DOMContentLoaded.
    await page.waitForFunction(()=>{
      const e=document.querySelector('#jpreOverlay');
      return !e || getComputedStyle(e).display==='none' || getComputedStyle(e).visibility==='hidden'
        || Number(getComputedStyle(e).opacity) < .05 || e.getBoundingClientRect().height<2;
    },null,{timeout:70000});
    await page.waitForTimeout(1200);
    const x=width-48,y=30; // screenshot is deviceScaleFactor=2; coordinate here uses CSS pixels
    row.hitBefore=await page.evaluate(({x,y})=>document.elementsFromPoint(x,y).slice(0,7).map(e=>({
      tag:e.tagName,id:e.id,className:String(e.className||'').slice(0,120),
      html:e.outerHTML.slice(0,400)
    })),{x,y});
    row.visibleLinksBefore=await page.locator('a').evaluateAll(arr=>arr.filter(el=>{
      const r=el.getBoundingClientRect(),c=getComputedStyle(el);
      return r.width>0&&r.height>0&&r.left>=0&&r.left<innerWidth&&r.top>=0&&r.top<innerHeight&&c.visibility!=='hidden'
    }).slice(0,45).map(el=>(el.innerText||el.getAttribute('aria-label')||'').trim().slice(0,100)));
    await page.screenshot({path:path.join(dir,'menu-'+width+'-closed.jpg'),type:'jpeg',quality:80,animations:'disabled'});
    await page.mouse.click(x,y);
    await page.waitForTimeout(1100);
    row.urlAfter=page.url();
    row.hitAfter=await page.evaluate(({x,y})=>document.elementsFromPoint(x,y).slice(0,6).map(e=>({
      tag:e.tagName,id:e.id,className:String(e.className||'').slice(0,120),
      html:e.outerHTML.slice(0,340)
    })),{x,y});
    row.visibleLinksAfter=await page.locator('a').evaluateAll(arr=>arr.filter(el=>{
      const r=el.getBoundingClientRect(),c=getComputedStyle(el);
      return r.width>0&&r.height>0&&r.left>=0&&r.left<innerWidth&&r.top>=0&&r.top<innerHeight&&c.visibility!=='hidden'
    }).slice(0,45).map(el=>(el.innerText||el.getAttribute('aria-label')||'').trim().slice(0,100)));
    row.menuNewItems=row.visibleLinksAfter.filter(v=>v&&!row.visibleLinksBefore.includes(v));
    await page.screenshot({path:path.join(dir,'menu-'+width+'-clicked.jpg'),type:'jpeg',quality:80,animations:'disabled'});
    console.log('MENU_CHECK width='+width+' url='+row.urlAfter+' newItems='+JSON.stringify(row.menuNewItems));
  }catch(e){row.error=String(e?.message||e).slice(0,250); console.log('MENU_ERROR width='+width+' '+row.error);}
  await context.close();
}
await browser.close();
fs.writeFileSync(path.join(dir,'menu-results.json'),JSON.stringify(rows,null,2));
