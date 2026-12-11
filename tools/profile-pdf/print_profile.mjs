// 회사소개서 웹판을 벡터 PDF로 뽑는다 (글자가 글자로 남음)
// 사이트 파일은 바꾸지 않고, 인쇄 직전에 페이지에만 보정을 넣는다.
//  1) 휴대폰용 규칙(max-width 860px)을 화면 전용으로 → 인쇄에서 레이아웃이 무너지지 않게
//  2) 표지형 쪽의 등장 애니메이션 문구를 끝난 상태로 고정
//  3) 1280×720에 안 들어가는 쪽은 본문만 비율대로 줄임
//  4) 마지막 쪽 뒤 빈 쪽 제거
//
// 사용법 (회사소개서를 고쳐 배포한 뒤):
//   node tools/profile-pdf/print_profile.mjs https://tenai.kr/profile/ raw.pdf
//   py -3 tools/profile-pdf/finish_pdf.py raw.pdf public/docs/TenAI-Company-Profile-2026-11.pdf
//   → 55쪽인지, 표지형 쪽 문구가 보이는지 열어서 확인하고 about.html의 용량 표기를 맞춘다
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [url, out] = process.argv.slice(2);
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = 9336;
const prof = mkdtempSync(join(tmpdir(), 'cdp-'));
const ch = spawn(CHROME, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let tabs;
for (let i = 0; i < 60; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch { await sleep(250); } }
const ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };

await send('Emulation.setDeviceMetricsOverride', { width: 1320, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
await send('Page.enable');
await send('Page.navigate', { url });
await sleep(7000);

// 모든 쪽을 한 번씩 보여 줘서 로티·숫자 애니메이션을 끝까지 돌림
const n = await ev(`document.querySelectorAll('.s').length`);
for (let i = 0; i < n; i++) { await ev(`(()=>{document.querySelectorAll('.s')[${i}].scrollIntoView();window.__show&&window.__show(${i});return 1})()`); await sleep(300); }
await sleep(1500);

// 1) 휴대폰 규칙을 화면 전용으로
const changed = await ev(`(()=>{let n=0;for(const sh of document.styleSheets){let rs;try{rs=sh.cssRules}catch(e){continue}
  for(const r of rs){ if(r.media && /max-width:\\s*860px/.test(r.media.mediaText) && !/screen/.test(r.media.mediaText)){ r.media.mediaText='screen and (max-width: 860px)'; n++; } } } return n })()`);
// 2) 4) 인쇄 보정 스타일
await ev(`(()=>{const s=document.createElement('style');s.textContent=\`@media print{
  .hk *, .s .w, .s .grad, .s [data-count]{opacity:1!important;transform:none!important;animation:none!important;transition:none!important;clip-path:none!important;filter:none!important;visibility:visible!important}
  .s:last-of-type{break-after:auto!important;page-break-after:auto!important}
  *, *::before, *::after{box-shadow:none!important;text-shadow:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}
}\`;document.head.appendChild(s);return 1})()`);
// 숫자 세기 애니메이션은 최종 값으로
await ev(`(()=>{document.querySelectorAll('[data-count]').forEach(e=>{const v=e.dataset.count;if(v&&!e.children.length)e.textContent=v});return 1})()`);

// 3) 인쇄 레이아웃에서 넘치는 쪽 측정 → 본문만 줄임
await send('Emulation.setEmulatedMedia', { media: 'print', features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
await sleep(500);
const fit = await ev(`(()=>{const res=[];
  const over=(s)=>{const sr=s.getBoundingClientRect();const f=s.querySelector('.foot');
    if(f){const fr=f.getBoundingClientRect();return fr.bottom-sr.bottom+10;} return s.scrollHeight-s.clientHeight;};
  document.querySelectorAll('.s').forEach((s,i)=>{const b=s.querySelector('.body');if(!b)return;
    for(let k=0;k<5;k++){const o=over(s);if(o<=0)break;const cur=parseFloat(b.style.zoom||'1');const bh=b.getBoundingClientRect().height;
      b.style.zoom=Math.max(.6,cur*(bh-o)/bh).toFixed(3);}
    if(b.style.zoom)res.push({p:i+1,zoom:b.style.zoom,left:Math.round(over(s))});});return res})()`);
console.log('mobile rule changed', changed, 'fitted', JSON.stringify(fit));

const r = await send('Page.printToPDF', { preferCSSPageSize: true, printBackground: true });
writeFileSync(out, Buffer.from(r.result.data, 'base64'));
console.log('ok', n);
ws.close(); ch.kill(); process.exit(0);
