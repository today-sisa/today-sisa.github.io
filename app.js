/* 오늘의 시사 — 화면 동작 */
(() => {
const CFG = window.TODAY_NEWS_CONFIG || {};
const $app = document.getElementById('app');
const qs = new URLSearchParams(location.search);
const LS = {
  get(k, d){ try{ const v = localStorage.getItem('tn:'+k); return v ? JSON.parse(v) : d; }catch(e){ return d; } },
  set(k, v){ try{ localStorage.setItem('tn:'+k, JSON.stringify(v)); }catch(e){} },
  del(k){ try{ localStorage.removeItem('tn:'+k); }catch(e){} }
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const TYPE_NAME = {useful:'알아두면 유익', debate:'생각이 갈림', media:'미디어 읽기'};
const W6 = {who:'누가', when:'언제', where:'어디서', what:'무엇을', how:'어떻게', why:'왜'};
const SHEET_RE = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
const todayKST = () => new Date(Date.now() + 9*3600e3).toISOString().slice(0,10);
const BASE = location.origin + location.pathname;

let DAY = null, INDEX = [];
let ITEM = null;       // 지금 다루는 뉴스(순위 하나)
let CLASS = null;      // 학생: {url, name, code}
let STUDENT = null;    // {number, name}
let state = {};        // 학생 답
let tvMode = false;
let soloMode = false;
let SRC = 'video';     // 오늘 아이들이 볼 것: 'video'(영상 뉴스) | 'article'(기사 뉴스) — 선생님이 정함   // 반 없이 QR로 들어와 혼자 풀기 (답 제출 없음)

/* ───────── 데이터 ───────── */
async function getJSON(path){
  const r = await fetch(path + (path.includes('?') ? '&' : '?') + 't=' + Date.now(), {cache:'no-store'});
  if(!r.ok) throw new Error(r.status);
  return r.json();
}
// 예전(1순위만 학습지) 형식도 읽을 수 있게 맞춤
function normalize(d){
  if(d.items) return d;
  const items = [{...d.main, rank:1, needs_review:d.needs_review, review_notes:d.review_notes}];
  (d.others||[]).forEach(o => items.push({...o, summary:o.brief_summary, brief:true}));
  return {...d, items};
}
const itemByRank = r => DAY.items.find(it => it.rank === Number(r)) || DAY.items[0];
const full = it => it && !it.brief && it.words;
/* 지난 날짜 뉴스를 '오늘 우리 반 주제'로 고를 때: 선생님 시트는 날짜 한 칸만 저장하므로
   '뉴스 날짜(월일 4자리)-고른 날(월-일)' 모양으로 보냄. 예) 12월 12일 뉴스를 12월 15일에 고름 → "1212-12-15"
   (시트 코드를 바꾸지 않아도 되고, 다음 날이 되면 저절로 끝남) */
let PAST = null, LATEST = null;       // 학생: 선생님이 고른 지난 뉴스로 공부하는 중이면 그 날짜
const encPast = news => `${news.slice(5,7)}${news.slice(8,10)}-${todayKST().slice(5)}`;
function decTopicDate(s){
  s = String(s || '');
  const m = /^(\d{2})(\d{2})-(\d{2})-(\d{2})$/.exec(s);
  if(!m || Number(s.slice(0,4)) >= 1900) return {news:s, set:null};
  const y = Number(todayKST().slice(0,4));
  const setDay = `${y}-${m[3]}-${m[4]}`;
  const newsY = (m[1] + m[2]) > (m[3] + m[4]) ? y - 1 : y;
  return {news:`${newsY}-${m[1]}-${m[2]}`, set:setDay};
}

/* ───────── 화면 이동 (뒤로 가기 지원) ───────── */
const VIEWS = {};
let depth = 0;
function go(view, params = {}, replace = false){
  const st = {view, params, d: replace ? depth : depth + 1};
  if(replace) history.replaceState(st, ''); else history.pushState(st, '');
  depth = st.d;
  render(st);
}
function render(st){
  depth = st.d || 0;
  document.getElementById('backBtn').hidden = depth <= 0;
  document.getElementById('devBtn').hidden = !(TEACHER_VIEWS.has(st.view) && teacherOK());
  (VIEWS[st.view] || VIEWS.home)(st.params || {});
  window.scrollTo({top:0});
}
window.addEventListener('popstate', e => { if(e.state) render(e.state); });
const TEACHER_VIEWS = new Set(['classImport','teacherHome','teacherNews','teacherMode','guide','share','results','classSetup','classReady','devNote','classLog','studentLog','pastNews','pastDay']);
document.getElementById('backBtn').onclick = () => history.back();
document.getElementById('devBtn').onclick = () => go('devNote', {from: (history.state && history.state.view) || ''});
document.getElementById('homeBtn').onclick = () => go(soloMode && ITEM ? 'soloHome' : CLASS && STUDENT ? 'studentHome' : 'home', soloMode && ITEM ? {r:ITEM.rank} : {});
function show(html, wide){ $app.innerHTML = html; $app.classList.toggle('wide', !!wide); }

function setStamp(dateStr){
  const [y,m,d] = dateStr.split('-').map(Number);
  const wd = '일월화수목금토'[new Date(y, m-1, d).getDay()];
  document.getElementById('stamp').innerHTML = `<div><b>${d}</b><small>${wd}요일</small></div>`;
  document.getElementById('brandSub').textContent = `${m}월 ${d}일 아침 시사`;
}
/* 오늘 학습지가 아직 없을 때 (실패·만드는 중·쉬는 날) */
let GEN = {};          // config.json의 쉬는 날 설정 (weekdays_only, skip_dates, pause_ranges)
const isStale = () => !qs.get('date') && !PAST && !!DAY && DAY.date !== todayKST();
function staleMsg(){
  const now = new Date(Date.now() + 9*3600e3), t = todayKST();
  const hour = now.getUTCHours(), wd = now.getUTCDay();
  const last = fmtDate(DAY.date);
  const off = (GEN.weekdays_only !== false && (wd === 0 || wd === 6)) ? '주말'
    : (GEN.skip_dates || []).includes(t) || (GEN.pause_ranges || []).some(r => r.from <= t && t <= r.to) ? '쉬는 날' : '';
  if(off) return {kind:'info', off:true, short:`오늘은 ${off}이라 뉴스를 새로 만들지 않아요. 가장 최근(${last}) 학습지를 보여 줘요.`,
    long:`오늘은 <b>${off}</b>이라 뉴스를 새로 만들지 않아요. 아래 최근 뉴스 중에서 골라 쓰실 수 있어요.`};
  if(hour < 8) return {kind:'info', short:`오늘 뉴스를 만들고 있어요. 잠시 뒤 새로고침해 주세요. (지금은 ${last} 학습지)`,
    long:`⏳ <b>오늘 뉴스를 만들고 있어요.</b> 보통 아침 6시 전후에 올라오니 잠시 뒤 새로고침해 주세요.<br>급하시면 아래 최근 3일 뉴스 중에서 골라 쓰셔도 돼요.`};
  return {kind:'warn', short:`오늘 뉴스가 아직 준비되지 않았어요. 가장 최근(${last}) 학습지를 보여 줘요.`,
    long:`⚠️ <b>오늘 뉴스가 아직 준비되지 않았어요.</b> 기다리시는 동안 아래 최근 3일 뉴스 중에서 골라 수업하실 수 있어요.<br><span class="muted">아래 '오늘의 뉴스' 목록은 ${last} 뉴스예요.</span>`};
}
function staleBox(){
  const m = staleMsg();
  const recent = INDEX.filter(e => !e.hidden).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
  return `<div class="banner ${m.kind} stale-box"><p style="margin:0 0 8px">${m.long}</p>
    ${recent.length ? `<ul class="stale-list">${recent.map(e => `<li><button class="link-btn" data-recent="${e.date}" type="button"><b>${fmtDate(e.date)}</b> ${(e.titles||[e.title]).map(esc).join(' · ')}</button></li>`).join('')}</ul>` : ''}
    ${m.off ? '' : '<div class="row"><button class="btn ghost small-btn" id="staleReload" type="button">🔄 새로고침</button></div>'}</div>`;
}
function bindStale(){
  document.querySelectorAll('[data-recent]').forEach(b => b.onclick = () => go('pastDay', {date:b.dataset.recent}));
  const r = document.getElementById('staleReload'); if(r) r.onclick = () => location.reload();
}

function banners(forTeacher, it, withPast){
  let h = '';
  if(DAY.sample) h += `<div class="banner info">지금은 <b>예시 화면</b>이에요. 첫 자동 실행이 끝나면 실제 뉴스로 바뀝니다.</div>`;
  if(PAST) h += `<div class="banner info">선생님이 고른 <b>지난 뉴스(${fmtDate(PAST)})</b>로 공부해요.</div>`;
  if(isStale()) h += withPast ? staleBox() : `<div class="banner info">${staleMsg().short}</div>`;
  if(forTeacher && it && (it.alerts||[]).length) h += `<div class="banner warn">${it.alerts.map(a => `⚠️ <b>${esc(a.label)}</b>${a.detail ? ` <span>(${esc(a.detail)})</span>` : ''}`).join('<br>')}<br><span class="muted">수업 전에 영상과 교사용을 한 번 봐 주세요.</span></div>`;
  return h;
}
const footer = () => `<p class="foot">뉴스 선정과 학습지는 AI가 자동으로 만들었어요. 수업 전 선생님 검토를 권장합니다. 기사 원문은 각 언론사에 있으며, 이 사이트는 새로 쓴 요약과 링크만 제공합니다.</p>`;
const hasArt = it => !!(it && it.article && (it.article.happened || []).length);
// 영상이 없으면 기사, 기사가 없으면 영상(없으면 요약)으로 자동
const srcOf = (it, want) => !it ? 'video' : !it.video ? (hasArt(it) ? 'article' : 'video') : (want === 'article' && hasArt(it) ? 'article' : 'video');
const teacherSrc = (it, D = DAY) => srcOf(it, LS.get(`src:${D.date}:${it.rank}`, 'video'));
const reviewLink = (it, D = DAY, src) => `${BASE}?date=${D.date}&r=${it.rank}&v=1${srcOf(it, src || teacherSrc(it, D)) === 'article' ? '&a=1' : ''}`;
// 웹앱 반: 선생님 시트에는 '순위'만 저장되므로, 기사 뉴스는 순위+0.5로 보냄 (예: 2순위 기사 = 2.5)
// 시트는 1~5만 받으므로 5순위 기사는 4.75로 보냄 (x.5 = x순위 기사, 4.75 = 5순위 기사)
const encRank = (rank, src) => src === 'article' ? (rank >= 5 ? 4.75 : rank + 0.5) : rank;
const decRank = v => { v = Number(v); const f = Math.round((v % 1) * 100);
  return f === 75 ? {rank: Math.ceil(v), src: 'article'} : {rank: Math.floor(v), src: f ? 'article' : 'video'}; };
function boldWords(html, it){
  for(const w of (it.words || [])) if(w.word) html = html.split(esc(w.word)).join(`<b>${esc(w.word)}</b>`);
  return html;
}
function articleHTML(it, forPrint){
  const A = it.article || {}, bg = A.background || {};
  const P = t => `<p>${boldWords(esc(t), it)}</p>`;
  return `<div class="article">
    ${!forPrint && it.video ? `<img class="art-img" src="https://i.ytimg.com/vi/${esc(it.video.id)}/hqdefault.jpg" alt="" loading="lazy">` : ''}
    <div class="art-body">${(A.happened || []).map(P).join('')}${A.why ? P(A.why) : ''}</div>
    ${bg.text ? `<div class="art-box"><b>📘 ${esc(bg.title || '알아 두면 좋은 배경지식')}</b>${P(bg.text)}</div>` : ''}
    <p class="art-note">여러 기사를 바탕으로 AI가 아이들 눈높이로 새로 쓴 글이에요. 원문: ${esc(it.source)}</p>
    ${!forPrint && it.link ? `<p class="art-link"><a href="${esc(it.link)}" target="_blank" rel="noopener">📰 원문 기사 보기 (${esc(it.source)})</a> <span>언론사 사이트라 광고가 나올 수 있어요</span></p>` : ''}
  </div>`;
}
const dayCache = {};
async function dayFor(date){   // 지난 날짜 학습지 불러오기 (없으면 오늘 것)
  if(!date || date === DAY.date) return DAY;
  if(!dayCache[date]) dayCache[date] = normalize(await getJSON(`data/archive/${date}.json`));
  return dayCache[date];
}
const fmtDate = d => { const [y,m,dd] = d.split('-').map(Number); return `${m}월 ${dd}일(${'일월화수목금토'[new Date(y,m-1,dd).getDay()]})`; };
const videoLink = v => v ? `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}` : '';

/* ───────── 첫 화면 ───────── */
VIEWS.home = () => {
  show(`${banners(false)}
    <h2>누구세요?</h2>
    <div class="choice">
      <button class="big" id="goT" type="button"><strong>선생님</strong><span>오늘의 뉴스 1~5순위 보기, 우리 반 주제 정하기, 학습지 인쇄</span></button>
      <button class="big" id="goS" type="button"><strong>학생</strong><span>QR을 찍거나 반코드를 넣고 들어가요</span></button>
    </div>
    <p class="stats" id="stats" hidden></p>
    <p class="muted"><a href="#" id="goArc">지난 학습지 보기</a></p>${footer()}`);
  showStats();
  goT.onclick = () => go(LS.get('teacherOK', '') === CFG.TEACHER_PASS_SHA256 ? 'teacherHome' : 'teacherGate');
  goS.onclick = () => {
    const saved = LS.get('class', null);
    if(saved && saved.url){ CLASS = saved; STUDENT = LS.get('student', null); return go(STUDENT ? 'studentHome' : 'nameEntry'); }
    go('codeEntry');
  };
  goArc.onclick = e => { e.preventDefault(); go('archive'); };
};

// "○○명의 선생님, ○○개 반이 함께" — 하루 몇 번만 새로 가져옴, 적을 때는 숨김
async function showStats(){
  if(!CFG.REGISTRY_URL) return;
  const BIG = CFG.STATS_MIN || 10;   // 이 숫자부터는 "함께 공부 중" 문구, 그 전에는 "함께 시작했어요"
  let st = LS.get('stats', null);
  // 1개 반 이상이면 3시간, 0이면 2분만 기억 (처음 들어온 직후 숫자가 늦게 뜨지 않게)
  const total = x => Math.max(Number(x && x.teachers) || 0, Number(x && x.classes) || 0);
  if(!st || Date.now() - st.at > (total(st) >= 1 ? 3 * 3600e3 : 120e3)){
    try{ const j = await (await fetch(`${CFG.REGISTRY_URL}?action=stats`)).json(); if(j.ok && typeof j.teachers === 'number'){ st = {...j, at:Date.now()}; LS.set('stats', st); } }catch(e){}
  }
  const el = document.getElementById('stats');
  // 종이 학습지 선생님(기기 수)과 웹앱 반(등록된 반 수)을 '반'으로 합쳐 셈.
  // 웹앱 선생님도 기기 수에 이미 들어 있으므로 더하지 않고 큰 쪽을 씀 (겹쳐 세기 방지)
  const n = total(st);
  if(!el || !(n >= 1)) return;
  el.innerHTML = n >= BIG
    ? `🌱 지금 <b>${n.toLocaleString()}개 반</b>이 함께 시사 공부 중`
    : `🌱 <b>${n}개 반</b>이 오늘의 시사를 함께 시작했어요`;
  el.hidden = false;
}

/* ───────── 교사 비밀번호 ───────── */
async function sha256(t){
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2,'0')).join('');
}
VIEWS.teacherGate = () => {
  show(`<h2>선생님 확인</h2><p>선생님 화면에는 정답과 예시 답안이 있어요. 비밀번호를 넣어 주세요.</p>
    <input type="password" id="pw" autocomplete="current-password" style="width:100%;border:2px solid var(--line);border-radius:10px;padding:12px 14px;font-size:18px">
    <div class="row"><button class="btn" id="pwGo" type="button">들어가기</button></div>
    <p class="muted" id="pwMsg">이 기기에서 한 번 넣으면 다음부터는 묻지 않아요.</p>`);
  const tryIt = async () => {
    if(!(window.crypto && crypto.subtle)){ pwMsg.textContent = '이 브라우저에서는 확인할 수 없어요. 크롬이나 웨일로 열어 주세요.'; return; }
    const h = await sha256(pw.value.trim());
    if(h !== CFG.TEACHER_PASS_SHA256){ pwMsg.textContent = '비밀번호가 맞지 않아요.'; pw.select(); return; }
    LS.set('teacherOK', h);
    go('teacherHome', {}, true);
  };
  pwGo.onclick = tryIt;
  pw.onkeydown = e => { if(e.key === 'Enter') tryIt(); };
  pw.focus();
};
const teacherOK = () => LS.get('teacherOK', '') === CFG.TEACHER_PASS_SHA256;

/* ───────── 교사: 오늘의 뉴스 1~5순위 ───────── */
/* ───────── 교사: 학습지 방식 (종이 / 웹앱) ───────── */
function getMode(){
  const m = LS.get('mode', '');
  if(m === 'paper' || m === 'web') return m;
  return LS.get('myClass', null) ? 'web' : '';
}
VIEWS.teacherMode = () => {
  if(!teacherOK()) return go('teacherGate', {}, true);
  const cur = getMode();
  show(`<h2>학습지를 어떻게 쓰실 건가요?</h2>
    <p class="muted">언제든 선생님 화면 위쪽에서 바꿀 수 있어요.</p>
    <div class="choice two-col mode-pick">
      <button class="big ${cur==='paper'?'picked-mode':''}" id="mPaper" type="button">
        <strong>🖨️ 종이 학습지</strong>
        <span><b>설정 0분</b> · 바로 인쇄<br>아이들은 QR로 <b>영상만</b> 보고, 종이에 써요<br>기기가 없거나 손으로 쓰는 게 좋은 반</span></button>
      <button class="big ${cur==='web'?'picked-mode':''}" id="mWeb" type="button">
        <strong>📱 웹앱 학습지</strong>
        <span><b>처음 한 번 3분</b> (반 만들기)<br>아이들이 QR·반코드로 들어와 <b>기기에서 풀고 보내요</b><br>답이 내 구글 시트로 모이고 그래프로 한눈에</span></button>
    </div>
    <p class="muted">어느 쪽이든 매일 아침에는 뉴스 하나 고르는 클릭 한 번이면 돼요.</p>`);
  mPaper.onclick = () => { LS.set('mode', 'paper'); go('teacherHome', {}, true); };
  mWeb.onclick = () => { LS.set('mode', 'web'); go(LS.get('myClass', null) ? 'teacherHome' : 'classSetup', {}, true); };
};

function daysAgo(it){
  if(!it.pub) return '';
  const n = Math.round((new Date(DAY.date) - new Date(it.pub)) / 864e5);
  if(n <= 0) return '';
  return `<span class="tag cat">${n === 1 ? '어제' : n === 2 ? '그제' : `${n}일 전`} 보도</span>`;
}

function sayHello(mode){
  if(!CFG.REGISTRY_URL || LS.get('helloSent', false)) return;
  let id = LS.get('deviceId', '');
  if(!id){ id = randKey().replace(/[^A-Za-z0-9]/g, '').slice(0, 16); LS.set('deviceId', id); }
  fetch(`${CFG.REGISTRY_URL}?action=hello&id=${id}&mode=${mode}`).then(r => r.json()).then(j => { if(j.ok){ LS.set('helloSent', true); LS.del('stats'); } }).catch(() => {});
}

VIEWS.teacherHome = () => {
  if(!teacherOK()) return go('teacherGate', {}, true);
  const mode = getMode();
  if(!mode) return go('teacherMode', {}, true);
  sayHello(mode);
  const paper = mode === 'paper';
  const mine = paper ? null : LS.get('myClass', null);
  const pp0 = mine ? LS.get(`pastPick:${mine.url}`, null) : null;
  const pastPick = pp0 && pp0.set === todayKST() && pp0.date !== DAY.date ? pp0 : null;
  const topicRank = mine && !pastPick ? LS.get(`topic:${mine.url}:${DAY.date}`, null) : null;
  show(`${banners(false, null, true)}
    <div class="mode-bar">지금: <b>${paper ? '🖨️ 종이 학습지' : '📱 웹앱 학습지'}</b> <button class="link-btn" id="chMode" type="button">바꾸기</button></div>
    ${paper ? '' : `<div class="panel">${mine
      ? `<b>우리 반: ${esc(mine.name)}</b>${mine.code ? ` · 반코드 <b>${esc(mine.code)}</b>` : ''}
         <p class="muted" id="topicNow">오늘 주제: ${pastPick ? `<b>지난 뉴스</b> · ${fmtDate(pastPick.date)} ${pastPick.rank}순위` : topicRank ? `${topicRank}순위 · ${teacherSrc(itemByRank(topicRank)) === 'article' ? '📖 기사' : '🎬 영상'}` : '아직 고르지 않음 (고를 때까지 아이들은 기다리는 화면을 봐요)'}</p>
         <div class="row"><button class="btn sun small-btn" id="toRes" type="button">답 모아 보기</button>
           <button class="btn ghost small-btn" id="toLog" type="button">우리 반 기록</button>
           <button class="btn ghost small-btn" id="toQR" type="button">QR·반 링크 보기</button>
           ${mine.sheetUrl ? `<a class="btn ghost small-btn" href="${esc(mine.sheetUrl)}" target="_blank" rel="noopener">내 답안 시트 열기</a>` : ''}</div>`
      : `<b>먼저 반을 만들어 주세요 (처음 한 번 3분)</b><p class="muted">내 구글 시트를 연결하면 반코드와 QR이 생기고, 아이들 답이 시트로 모여요.</p>
         <div class="row"><button class="btn sun" id="toSetup" type="button">반 만들기</button></div>`}
    </div>`}
    <h2>오늘의 뉴스</h2>
    <p class="muted">${paper
      ? '하나를 골라 <b>이 뉴스로 하기</b>를 누르면 학습지 인쇄, QR, TV 화면을 한곳에서 쓸 수 있어요.'
      : mine ? '하나를 골라 <b>이 뉴스로 하기</b>를 누른 뒤 <b>우리 반 주제로 정하기</b>를 누르면 QR·반코드 화면이 떠요.'
      : '반을 만들면 뉴스를 골라 <b>우리 반 주제로 정하기</b>를 할 수 있어요.'}</p>
    <ol class="rank-list">${DAY.items.map(it => `
      <li><span class="num">${it.rank}</span><div>
        <span class="tag ${it.type}">${TYPE_NAME[it.type]}</span><span class="tag cat">${esc(it.category)}</span>${it.career ? '<span class="tag career">🧑‍🔧 진로</span>' : ''}${daysAgo(it)}
        ${topicRank === it.rank ? '<span class="picked-topic">오늘 우리 반 주제</span>' : ''}
        <h3 style="margin-top:6px">${esc(it.title)}</h3>
        <p>${esc((it.summary||[])[0] || '')}</p>
        <p class="muted">선정 이유: ${esc(it.reason)}</p>
        <div class="row card-act">
          <button class="btn ${topicRank === it.rank ? '' : 'sun'} small-btn" data-open="${it.rank}" type="button">${topicRank === it.rank ? '✓ 우리 반 주제 · 열기' : '이 뉴스로 하기'}</button>
          <span class="mini-links">${it.video ? `<a href="${videoLink(it.video)}" target="_blank" rel="noopener">영상 보기</a> · ` : ''}<a href="${esc(it.link)}" target="_blank" rel="noopener">기사 원문</a></span>
        </div>
        ${(it.alerts||[]).length ? `<p class="muted" style="color:var(--warn)">⚠️ ${it.alerts.map(a => esc(a.label)).join(' · ')}</p>` : ''}
      </div></li>`).join('')}</ol>
    <div class="row" style="justify-content:center"><button class="btn ghost" id="toPast" type="button">📚 지난 뉴스 · 학습지 다시 보기</button></div>
    <p class="stats" id="stats" hidden></p>
    <details class="panel"><summary>오늘 뉴스가 수업에 맞지 않나요?</summary>
      <p class="muted">이유를 보내 주시면 선정 지침을 고치는 데 씁니다.</p>
      <div class="row">${['너무 어려움','부적절함','지루함','기타'].map(r => `<button class="btn ghost small-btn" data-reason="${r}" type="button">${r}</button>`).join('')}</div>
      <input type="text" id="fbMemo" placeholder="한 줄 메모 (선택)"><p class="muted" id="fbMsg"></p>
    </details>${footer()}`);
  chMode.onclick = () => go('teacherMode');
  showStats();
  toPast.onclick = () => go('pastNews');
  bindStale();
  if(mine) toLog.onclick = () => go('classLog', {tab:'date'});
  if(mine){ toQR.onclick = () => go('classReady'); toRes.onclick = () => pastPick ? go('results', {r: pastPick.rank, date: pastPick.date}) : go('results', {r: topicRank || 1}); refreshTopic(mine); }
  else if(!paper) toSetup.onclick = () => go('classSetup');
  document.querySelectorAll('[data-open]').forEach(b => b.onclick = () => go('teacherNews', {r:Number(b.dataset.open)}));
  document.querySelectorAll('[data-reason]').forEach(b => b.onclick = () => sendFeedback(b.dataset.reason));
};

/* 뉴스 하나를 고른 뒤: 그 뉴스로 할 수 있는 일을 한곳에 */
VIEWS.teacherNews = ({r}) => {
  if(!teacherOK()) return go('teacherGate', {}, true);
  const it = itemByRank(r);
  if(!it) return go('teacherHome', {}, true);
  const paper = getMode() === 'paper';
  const mine = paper ? null : LS.get('myClass', null);
  const topicRank = mine ? LS.get(`topic:${mine.url}:${DAY.date}`, null) : null;
  const picked = mine && topicRank === it.rank;
  const ok = full(it);
  const src = teacherSrc(it);
  const srcPick = ok && it.video && hasArt(it) ? `<p class="src-q">아이들이 무엇으로 볼까요?</p>
      <div class="src-tabs"><button type="button" data-src="video" class="${src === 'video' ? 'on' : ''}">🎬 영상 뉴스</button><button type="button" data-src="article" class="${src === 'article' ? 'on' : ''}">📖 기사 뉴스</button></div>`
    : ok && hasArt(it) && !it.video ? `<p class="src-q">이 뉴스는 영상이 없어서 <b>📖 기사 뉴스</b>로 해요.</p>` : '';
  let main = '';
  if(!ok) main = `<p class="muted">이 뉴스는 학습지 없이 기사만 있어요. 다른 뉴스를 골라 주세요.</p>`;
  else if(paper) main = `<button class="btn sun big-link" id="nPrint" type="button">🖨️ 학습지 인쇄</button>`;
  else if(!mine) main = `<p class="muted">웹앱 학습지는 반을 먼저 만들어야 해요. (처음 한 번 3분)</p><button class="btn sun big-link" id="nSetup" type="button">반 만들기</button>`;
  else if(picked) main = `<p><span class="picked-topic">✓ 오늘 우리 반 주제</span></p>
      <button class="btn sun big-link" id="nShare" type="button">QR·반코드 크게 띄우기</button>
      <div class="row"><button class="btn small-btn" id="nRes" type="button">답 모아 보기</button></div>`;
  else main = `<button class="btn sun big-link" id="nTopic" type="button">우리 반 주제로 정하기</button>
      <p class="muted">누르면 아이들 화면에 이 뉴스(${src === 'article' ? '기사' : '영상'})가 뜨고, QR·반코드 화면으로 넘어가요.${topicRank ? ` (지금 주제: ${topicRank}순위)` : ''}</p>`;
  show(`${banners(true, it)}
    <p class="muted">${it.rank}순위 · <span class="tag ${it.type}">${TYPE_NAME[it.type]}</span><span class="tag cat">${esc(it.category)}</span>${it.career ? '<span class="tag career">🧑‍🔧 진로</span>' : ''}${daysAgo(it)}</p>
    <h2>${esc(it.title)}</h2>
    <p>${(it.summary||[]).map(esc).join(' ')}</p>
    <p class="muted">선정 이유: ${esc(it.reason)}</p>
    <div class="panel">${srcPick}${main}
      ${ok ? `<div class="row">
        ${paper ? `<button class="btn ghost small-btn" id="nShare" type="button">QR 크게 띄우기 (${src === 'article' ? '기사' : '영상'})</button>` : ''}
        <button class="btn ghost small-btn" id="nTV" type="button">TV 화면</button>
        <button class="btn ghost small-btn" id="nGuide" type="button">교사용 (정답·예시)</button>
        ${paper ? '' : `<button class="btn ghost small-btn" id="nPrint" type="button">종이로 인쇄</button>`}
      </div>` : ''}
    </div>
    <p class="mini-links">${it.video ? `<a href="${videoLink(it.video)}" target="_blank" rel="noopener">영상 보기 (${esc(it.video.channel)})</a> · ` : ''}<a href="${esc(it.link)}" target="_blank" rel="noopener">기사 원문 (${esc(it.source)})</a></p>
    <div class="row"><button class="btn ghost small-btn" id="nBack" type="button">← 다른 뉴스 고르기</button></div>${footer()}`);
  const $ = id => document.getElementById(id);
  document.querySelectorAll('[data-src]').forEach(b => b.onclick = () => {
    LS.set(`src:${DAY.date}:${it.rank}`, b.dataset.src);
    if(picked) setTopic(mine, it.rank, null);   // 이미 우리 반 주제면 아이들 화면도 바꿈
    VIEWS.teacherNews({r:it.rank});
  });
  if($('nPrint')) $('nPrint').onclick = () => printSheet(it, false);
  if($('nShare')) $('nShare').onclick = () => go('share', {r:it.rank});
  if($('nSetup')) $('nSetup').onclick = () => go('classSetup');
  if($('nRes')) $('nRes').onclick = () => go('results', {r:it.rank});
  if($('nTopic')) $('nTopic').onclick = e => setTopic(mine, it.rank, e.currentTarget);
  if($('nTV')) $('nTV').onclick = () => { ITEM = it; SRC = teacherSrc(it); tvMode = true; state = {}; STUDENT = {number:'', name:'우리 반'}; go('step', {i:0, r:it.rank, tv:1}); };
  if($('nGuide')) $('nGuide').onclick = () => go('guide', {r:it.rank});
  $('nBack').onclick = () => history.back();
};

async function refreshTopic(mine){
  if(!mine.sheetUrl){
    try{ const p = await (await fetch(mine.url + '?action=ping')).json();
      if(p.sheetUrl){ LS.set('myClass', {...mine, sheetUrl:p.sheetUrl}); } }catch(e){}
  }
  try{
    const r = await (await fetch(mine.url + '?action=topic')).json();
    const dr = r.ok && r.rank ? decRank(r.rank) : null;
    const t = dr ? decTopicDate(r.date) : null;
    if(t && t.set){
      const pp = LS.get(`pastPick:${mine.url}`, null);
      if(t.set === todayKST() && !(pp && pp.date === t.news && pp.rank === dr.rank && pp.set === t.set)){
        LS.set(`pastPick:${mine.url}`, {date:t.news, set:t.set, rank:dr.rank});
        if(history.state && history.state.view === 'teacherHome') VIEWS.teacherHome();
      }
      return;
    }
    if(dr && r.date === DAY.date) LS.del(`pastPick:${mine.url}`);
    if(dr && r.date === DAY.date && (LS.get(`topic:${mine.url}:${DAY.date}`, null) !== dr.rank || LS.get(`src:${DAY.date}:${dr.rank}`, 'video') !== dr.src)){
      LS.set(`topic:${mine.url}:${DAY.date}`, dr.rank); LS.set(`src:${DAY.date}:${dr.rank}`, dr.src);
      if(history.state && history.state.view === 'teacherHome') VIEWS.teacherHome();
    }
  }catch(e){}
}

async function setTopic(mine, rank, btn, D = DAY){
  if(btn){ btn.disabled = true; btn.textContent = '저장하는 중…'; }
  const past = D.date !== DAY.date;
  const item = D.items.find(x => x.rank === Number(rank)) || D.items[0];
  const sent = encRank(rank, teacherSrc(item, D));
  const sentDate = past ? encPast(D.date) : D.date;
  const payload = JSON.stringify({app:'today-news', action:'setTopic', date:sentDate, rank: sent, key: mine.key || ''});
  let ok = false, err = '';
  try{ const j = await (await fetch(mine.url, {method:'POST', body:payload})).json(); ok = !!j.ok; err = j.error || ''; }
  catch(e){
    try{ await fetch(mine.url, {method:'POST', body:payload, mode:'no-cors'});
      const t = await (await fetch(mine.url + '?action=topic')).json();  // 정말 저장됐는지 확인
      ok = t.ok && t.date === sentDate && Number(t.rank) === sent; if(!ok) err = 'key';
    }catch(e2){}
  }
  if(!ok){
    if(!btn) return;
    btn.disabled = false;
    if(err === 'key'){ btn.textContent = '선생님 열쇠가 필요해요'; setTimeout(() => go('results', {r:rank, date: past ? D.date : undefined}), 900); }
    else btn.textContent = '다시 눌러 주세요 (저장 실패)';
    return;
  }
  if(past) LS.set(`pastPick:${mine.url}`, {date:D.date, set:todayKST(), rank});
  else { LS.set(`topic:${mine.url}:${DAY.date}`, rank); LS.del(`pastPick:${mine.url}`); }
  if(btn) go('share', {r:rank, date: past ? D.date : undefined});
}

async function sendFeedback(reason){
  if(!CFG.REGISTRY_URL){ fbMsg.textContent = '의견 보내기는 운영자가 등록소를 연결한 뒤에 쓸 수 있어요.'; return; }
  try{
    await fetch(`${CFG.REGISTRY_URL}?action=feedback&date=${encodeURIComponent(DAY.date)}&reason=${encodeURIComponent(reason)}&memo=${encodeURIComponent(fbMemo.value)}`);
    fbMsg.textContent = '보냈어요. 고맙습니다.';
  }catch(e){ fbMsg.textContent = '보내지 못했어요. 인터넷 연결을 확인해 주세요.'; }
}

/* ───────── 개발자에게 (선생님 화면에서만) ───────── */
VIEWS.devNote = ({from}) => {
  if(!teacherOK()) return go('teacherGate', {}, true);
  const KINDS = ['오류 신고', '기능 건의', '뉴스·학습지 의견', '기타'];
  let kind = KINDS[0];
  show(`<h2>개발자에게</h2>
    <p class="muted">오류, 건의, 뉴스나 학습지에 대한 의견을 보내 주세요. 만든 선생님께 바로 전달돼요.</p>
    <div class="row" id="kinds">${KINDS.map((k,i) => `<button class="btn ${i?'ghost':''} small-btn" data-kind="${k}" type="button">${k}</button>`).join('')}</div>
    <label class="field" for="dnText">내용</label>
    <textarea id="dnText" maxlength="800" placeholder="어떤 화면에서 무엇을 했을 때 어떤 일이 있었는지 적어 주시면 고치기 쉬워요."></textarea>
    <label class="field" for="dnContact">답장 받을 곳 (선택)</label>
    <input type="text" id="dnContact" maxlength="80" placeholder="인디스쿨 닉네임이나 메일">
    <div class="row"><button class="btn sun" id="dnSend" type="button">보내기</button><span class="muted" id="dnMsg"></span></div>
    <p class="muted">학생 이름 같은 개인 정보는 적지 말아 주세요.</p>`);
  document.querySelectorAll('[data-kind]').forEach(b => b.onclick = () => {
    kind = b.dataset.kind;
    document.querySelectorAll('[data-kind]').forEach(x => x.classList.toggle('ghost', x !== b));
  });
  dnSend.onclick = async () => {
    const text = dnText.value.trim();
    if(text.length < 2){ dnMsg.textContent = '내용을 적어 주세요.'; return; }
    if(!CFG.REGISTRY_URL){ dnMsg.textContent = '지금은 보낼 수 없어요. 인디스쿨 글에 댓글로 남겨 주세요.'; return; }
    const last = LS.get('devNoteAt', 0);
    if(Date.now() - last < 60000){ dnMsg.textContent = '잠시 뒤에 다시 보내 주세요. (1분에 한 번)'; return; }
    dnSend.disabled = true; dnMsg.textContent = '보내는 중…';
    const contact = dnContact.value.trim();
    const page = `${from || '-'} · ${DAY.date} · ${navigator.userAgent.includes('Mobile') ? '모바일' : 'PC'}`;
    const memo = `${text}${contact ? ` / 연락처: ${contact}` : ''} / 화면: ${page}`;
    const q = new URLSearchParams({action:'feedback', date:DAY.date, reason:kind, memo, kind, text, contact, page});
    try{
      await fetch(`${CFG.REGISTRY_URL}?${q}`);
      LS.set('devNoteAt', Date.now());
      show(`<div class="panel done-card"><div class="medal" aria-hidden="true">💌</div><h2>보냈어요. 고맙습니다!</h2>
        <div class="row" style="justify-content:center"><button class="btn ghost" id="dnBack" type="button">돌아가기</button></div></div>`);
      dnBack.onclick = () => history.back();
    }catch(e){ dnSend.disabled = false; dnMsg.textContent = '보내지 못했어요. 인터넷 연결을 확인해 주세요.'; }
  };
};

/* ───────── 주제 공유: 큰 QR + 반코드 ───────── */

VIEWS.share = async ({r, date}) => {
  if(!teacherOK()) return go('teacherGate', {}, true);
  let D; try{ D = await dayFor(date); }catch(e){ return show('<p class="muted">그날 학습지를 불러오지 못했어요.</p>'); }
  const past = D.date !== DAY.date;
  const it = D.items.find(x => x.rank === Number(r)) || D.items[0], mine = getMode() === 'paper' ? null : LS.get('myClass', null);
  const src = teacherSrc(it, D);
  const link = mine ? classLink(mine) : reviewLink(it, D);   // 반이 없으면 영상 보기 화면으로
  show(`<div class="share">
      <p class="muted">${past ? `<b>지난 뉴스 · ${fmtDate(D.date)}</b> · ` : ''}${r}순위 · ${TYPE_NAME[it.type]}</p>
      <h2 class="share-title">${esc(it.title)}</h2>
      <div class="share-grid">
        <div class="share-qr" id="bigQR" aria-label="들어오는 QR 코드"></div>
        <div class="share-info">
          ${mine && mine.code ? `<p class="muted">반코드</p><div class="share-code">${esc(mine.code)}</div>` : ''}
          <p class="share-how">${mine
            ? (mine.code ? '학생 → 반코드 입력, 또는 QR 찍기' : 'QR을 찍어 들어와요')
            : `QR을 찍으면 오늘 뉴스 ${src === 'article' ? '기사' : '영상'}가 열려요<br><span class="muted">학습지는 종이로 해요</span>`}</p>
        </div>
      </div>
      <h3>어떻게 할까요?</h3>
      <div class="choice two-col">
        <button class="big" id="shTV" type="button"><strong>교실 화면으로 함께 보기</strong><span>${src === 'article' ? '기사' : '영상'}부터 TV에 띄우고 다 같이 이야기해요</span></button>
        ${mine
          ? `<button class="big" id="shSolo" type="button"><strong>아이들이 각자 보기</strong><span>이 화면을 띄워 두면 아이들이 QR${mine.code ? '·반코드' : ''}로 들어와 각자 풀어요</span></button>`
          : `<button class="big" id="shSolo" type="button"><strong>아이들이 각자 ${src === 'article' ? '기사 읽기' : '영상 보기'}</strong><span>아이들이 QR로 ${src === 'article' ? '기사를 읽고' : '영상을 보고'}, 학습지는 종이로 해요</span></button>`}
      </div>
      ${mine ? '' : `<div class="row" style="justify-content:center"><button class="btn sun" id="shPrint" type="button">학습지 인쇄</button></div>`}
      <div class="row"><button class="btn ghost small-btn" id="shFull" type="button">전체 화면</button>
        ${mine ? '<button class="btn ghost small-btn" id="shRes" type="button">답 모아 보기</button>' : ''}
        <button class="btn ghost small-btn" id="shBack" type="button">뉴스 목록으로</button></div>
    </div>`, true);
  drawQR(document.getElementById('bigQR'), link, 360);
  shTV.onclick = () => { ITEM = it; SRC = src; tvMode = true; state = {}; STUDENT = {number:'', name:'우리 반'}; go('step', {i:0, r:it.rank, tv:1}); };
  if(!mine){ shPrint.onclick = () => printSheet(it, false, D); }
  shSolo.onclick = () => { shSolo.querySelector('span').textContent = '아이들이 들어오는 동안 이 화면을 그대로 띄워 두세요.'; document.getElementById('bigQR').scrollIntoView({behavior:'smooth', block:'center'}); };
  shFull.onclick = () => { const el = document.documentElement; (el.requestFullscreen ? el.requestFullscreen() : Promise.reject()).catch(() => {}); };
  shBack.onclick = () => go('teacherHome');
  if(mine) shRes.onclick = () => go('results', {r, date: past ? D.date : undefined});
};

/* ───────── 답 모아 보기 ───────── */
function randKey(){
  const a = new Uint8Array(18); crypto.getRandomValues(a);
  return [...a].map(b => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'[b % 56]).join('');
}
async function initKey(url){
  const key = randKey();
  const body = JSON.stringify({app:'today-news', action:'initKey', key});
  try{ const j = await (await fetch(url, {method:'POST', body})).json(); return j.ok ? key : ''; }
  catch(e){ try{ await fetch(url, {method:'POST', body, mode:'no-cors'}); return key; }catch(e2){ return ''; } }
}
let resTimer = null;
const pct = (n, d) => d ? Math.round(n / d * 100) : 0;
const bar = (label, n, total, cls = '') => `<div class="bar-row"><div class="bar-label">${label}</div>
  <div class="bar-track"><div class="bar-fill ${cls}" style="width:${pct(n,total)}%"></div></div><div class="bar-num">${n}명${total ? ` · ${pct(n,total)}%` : ''}</div></div>`;

VIEWS.results = async ({r, date}) => {
  if(!teacherOK()) return go('teacherGate', {}, true);
  clearInterval(resTimer);
  const mine = LS.get('myClass', null);
  if(!mine) return go('classSetup', {}, true);
  let D; try{ D = await dayFor(date); }catch(e){ return show('<p class="muted">그날 학습지를 불러오지 못했어요.</p>'); }
  const past = D !== DAY;
  const it = D.items.find(x => x.rank === Number(r)) || D.items[0];
  const hideNames = LS.get('hideNames', false);
  show(`${past ? `<p class="muted">${fmtDate(D.date)} 기록</p>` : ''}<div class="tabs" role="tablist">${D.items.filter(full).map(x => `<button role="tab" aria-selected="${x.rank===it.rank}" data-rr="${x.rank}" type="button">${x.rank}순위</button>`).join('')}</div>
    <h2>${esc(it.title)}</h2>
    <div class="row"><label class="muted"><input type="checkbox" id="hideN" ${hideNames?'checked':''}> 이름 가리기 (TV에 띄울 때)</label>
      <label class="muted"><input type="checkbox" id="autoR" ${past ? '' : 'checked'}> 15초마다 새로고침</label>
      <button class="btn ghost small-btn" id="reload" type="button">지금 새로고침</button></div>
    <div id="resBody"><p class="muted">답을 불러오는 중이에요.</p></div>`, true);
  document.querySelectorAll('[data-rr]').forEach(b => b.onclick = () => go('results', {r:Number(b.dataset.rr), date: past ? D.date : undefined}, true));
  hideN.onchange = () => { LS.set('hideNames', hideN.checked); load(); };
  reload.onclick = () => load();
  const myView = history.state;
  const tick = () => { if(history.state !== myView || !document.getElementById('resBody')){ clearInterval(resTimer); return; } if(autoR.checked) load(); };
  resTimer = setInterval(tick, 15000);

  async function load(){
    const m = LS.get('myClass', mine);
    const body = document.getElementById('resBody'); if(!body) return;
    let res = null;
    try{ res = await (await fetch(`${m.url}?action=answers&date=${D.date}&key=${encodeURIComponent(m.key || '')}`)).json(); }
    catch(e){ body.innerHTML = '<p class="muted">시트에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.</p>'; return; }
    if(!res.ok){ return keyHelp(body, m); }
    renderResults(body, it, (res.rows||[]).filter(x => rankOf(x) === it.rank), document.getElementById('hideN').checked);
  }
  load();
};

async function keyHelp(body, m, onDone = () => VIEWS.results(history.state.params)){
  let ping = {};
  try{ ping = await (await fetch(m.url + '?action=ping')).json(); }catch(e){}
  if(!(ping.version >= 2)){
    body.innerHTML = `<div class="panel"><b>시트 코드를 새로 바꿔 주세요</b>
      <p>답 모아 보기는 새 시트 코드에서 쓸 수 있어요. 답안 시트의 Apps Script에 아래 주소의 코드를 붙여 넣고,
      <b>배포 → 배포 관리 → 연필 → 버전: 새 버전 → 배포</b>를 눌러 주세요. (웹 앱 주소는 그대로예요)</p>
      <p><a href="https://raw.githubusercontent.com/today-sisa/today-sisa.github.io/main/apps-script/teacher-sheet.gs" target="_blank" rel="noopener">새 시트 코드 열기</a></p></div>`;
    return;
  }
  if(!ping.hasKey){
    body.innerHTML = `<div class="panel"><b>선생님 열쇠 만들기</b><p>이 기기에서 답을 볼 수 있게 열쇠를 만들어요. 열쇠는 답안 시트의 '설정' 탭에도 적혀요.</p>
      <button class="btn sun" id="mkKey" type="button">열쇠 만들고 답 보기</button><p class="muted" id="mkMsg"></p></div>`;
    mkKey.onclick = async () => {
      mkKey.disabled = true;
      const key = await initKey(m.url);
      if(!key){ mkMsg.textContent = '만들지 못했어요. 다시 눌러 주세요.'; mkKey.disabled = false; return; }
      LS.set('myClass', {...m, key}); onDone();
    };
    return;
  }
  body.innerHTML = `<div class="panel"><b>선생님 열쇠를 넣어 주세요</b>
    <p>다른 기기에서 만든 반이에요. 답안 시트의 <b>'설정' 탭 B1 칸</b>에 있는 열쇠를 복사해 붙여 넣으면 이 기기에서도 답을 볼 수 있어요.</p>
    <input type="text" id="keyIn" autocomplete="off" placeholder="열쇠 붙여 넣기">
    <div class="row"><button class="btn" id="keyGo" type="button">확인</button><span class="muted" id="keyMsg"></span></div></div>`;
  keyGo.onclick = () => { const k = keyIn.value.trim(); if(!k){ keyMsg.textContent = '열쇠를 붙여 넣어 주세요.'; return; }
    LS.set('myClass', {...m, key:k}); onDone(); };
}

function renderResults(body, it, rows, hide){
  // 같은 학생이 여러 번 내면 마지막 것만
  const byStu = new Map();
  rows.forEach(x => byStu.set(`${x.number}|${x.name}`, x));
  const list = [...byStu.values()].sort((a,b) => Number(a.number) - Number(b.number));
  const n = list.length;
  const who = (x, i) => hide ? `학생 ${i+1}` : `${esc(x.number)}번 ${esc(x.name)}`;
  if(!n){ body.innerHTML = `<div class="panel"><p>아직 낸 학생이 없어요. 아이들이 보내면 여기에 나타나요.</p></div>`; return; }
  const a = it.activity || {}, D = list.map(x => x.detail || {});
  let h = `<div class="panel"><h3>낸 학생 ${n}명</h3><div class="chips">${list.map((x,i) => `<span class="chip">${who(x,i)}</span>`).join('')}</div></div>`;

  if(it.type === 'debate'){
    const sideOf = (x, d) => d.side || (/^\[(.+?)\]/.exec((x.answers.find(q => q.q === a.choose_question) || {}).a || '') || [])[1];
    const tA = a.side_a.title, tB = a.side_b.title;
    let ca = 0, cb = 0;
    list.forEach((x,i) => { const s = sideOf(x, D[i]); if(s === 'a' || s === tA) ca++; else if(s === 'b' || s === tB) cb++; });
    h += `<div class="panel"><h3>${esc(a.issue)}</h3>${bar(esc(tA), ca, n, 'a')}${bar(esc(tB), cb, n, 'b')}${n-ca-cb ? `<p class="muted">고르지 않은 학생 ${n-ca-cb}명</p>` : ''}</div>`;
  }
  if(it.type === 'media'){
    const cnt = {}; D.forEach(d => { if(d.feeling) cnt[d.feeling] = (cnt[d.feeling]||0) + 1; });
    h += `<div class="panel"><h3>제목들이 주는 느낌</h3>${(a.feeling_choices||[]).map(c => bar(esc(c), cnt[c]||0, n)).join('')}</div>`;
  }
  const withD = D.filter(d => Array.isArray(d.fo));
  if(withD.length){
    const fo = it.facts_opinions || [];
    const rates = fo.map((f,k) => withD.filter(d => d.fo[k]).length);
    const worst = rates.indexOf(Math.min(...rates));
    h += `<div class="panel"><h3>사실일까 의견일까 · 맞힌 학생</h3>${fo.map((f,k) =>
      bar(`${k===worst && rates[k] < withD.length ? '⚠️ ' : ''}${esc(f.sentence)} <span class="muted">(${esc(f.answer)})</span>`, rates[k], withD.length, k===worst && rates[k] < withD.length ? 'warn' : 'ok')).join('')}
      ${rates[worst] < withD.length ? `<p class="muted">⚠️ 가장 많이 헷갈린 문장이에요. 함께 이야기해 보세요.</p>` : ''}</div>`;
    const words = it.words || [];
    h += `<div class="panel"><h3>오늘의 낱말 · 맞힌 학생</h3>${words.map((w,k) => bar(`${esc(w.word)} <span class="muted">(${esc(w.meaning)})</span>`, withD.filter(d => d.words && d.words[k]).length, withD.length, 'ok')).join('')}</div>`;
  }
  const W6k = Object.keys(W6);
  if(D.some(d => d.w5 && Object.keys(d.w5).length)){
    h += `<div class="panel"><h3>육하원칙</h3><div class="w6-grid">${W6k.map(k => `<div class="w6-col"><b>${W6[k]}</b>
      <div class="ans">기사: ${esc((it.five_w||{})[k])}</div>
      ${list.map((x,i) => D[i].w5 && D[i].w5[k] ? `<div class="mini">${esc(D[i].w5[k])}${hide ? '' : ` <span class="muted">- ${esc(x.name)}</span>`}</div>` : '').join('')}</div>`).join('')}</div></div>`;
  }
  const QS = [['impact_question'],['wonder_question'],['choose_question'],['other_side_question'],['why_question'],['rewrite_question'],['career'],['challenge']]
    .map(([k]) => [k, k === 'challenge' ? it.challenge : k === 'career' ? (it.career && it.career.question) : a[k]]).filter(([k,q]) => q);
  QS.forEach(([k,q]) => {
    const items = list.map((x,i) => {
      let v = (D[i].writes || {})[k];
      if(!v){ const f = x.answers.find(y => y.q === q || y.q === '[도전] ' + q); v = f ? f.a.replace(/^\[.*?\]\s*/, '') : ''; }
      const side = k === 'choose_question' && it.type === 'debate' ? (D[i].side === 'a' ? a.side_a.title : D[i].side === 'b' ? a.side_b.title : '') : '';
      return v ? `<div class="card-ans ${side ? (D[i].side === 'a' ? 'sa' : 'sb') : ''}">${side ? `<small>${esc(side)}</small>` : ''}${esc(v)}<div class="muted">${who(x,i)}</div></div>` : '';
    }).filter(Boolean);
    if(items.length) h += `<div class="panel"><h3>✏️ ${esc(q)}</h3><div class="cards">${items.join('')}</div></div>`;
  });
  body.innerHTML = h;
}

/* ───────── 지난 뉴스 (모든 선생님) ───────── */
VIEWS.pastNews = () => {
  if(!teacherOK()) return go('teacherGate', {}, true);
  const list = INDEX.filter(e => !e.hidden && e.date !== DAY.date);
  show(`<h2>📚 지난 뉴스</h2><p class="muted">날짜를 누르면 그날의 뉴스 5개를 다시 보고, 학습지를 인쇄할 수 있어요.</p>
    ${list.length ? `<ul class="rank-list">${list.map(e => `<li><span class="num" style="width:auto;border-radius:10px;padding:0 8px">${fmtDate(e.date)}</span><div>
      <button class="link-btn" data-day="${e.date}" type="button" style="font-size:17px;text-align:left">${(e.titles||[e.title]).map(esc).join(' · ')}</button></div></li>`).join('')}</ul>`
      : '<div class="panel"><p>아직 지난 뉴스가 없어요. 내일부터 하루씩 쌓여요.</p></div>'}`);
  document.querySelectorAll('[data-day]').forEach(b => b.onclick = () => go('pastDay', {date:b.dataset.day}));
};
VIEWS.pastDay = async ({date}) => {
  if(!teacherOK()) return go('teacherGate', {}, true);
  let D; try{ D = await dayFor(date); }catch(e){ return show('<p class="muted">그날 학습지를 불러오지 못했어요.</p>'); }
  const mine = getMode() === 'web' ? LS.get('myClass', null) : null;
  show(`<h2>${fmtDate(D.date)}의 뉴스</h2>
    <ol class="rank-list">${D.items.map(it => `<li><span class="num">${it.rank}</span><div>
      <span class="tag ${it.type}">${TYPE_NAME[it.type]||''}</span><span class="tag cat">${esc(it.category)}</span>${it.career ? '<span class="tag career">🧑‍🔧 진로</span>' : ''}
      <h3 style="margin-top:6px">${esc(it.title)}</h3><p>${(it.summary||[]).map(esc).join(' ')}</p>
      <div class="row">${full(it) ? `<button class="btn sun small-btn" data-pp="${it.rank}" type="button">학습지 인쇄</button>
        <button class="btn ghost small-btn" data-pg="${it.rank}" type="button">교사용</button>
        ${mine ? `<button class="btn small-btn" data-pt="${it.rank}" type="button">오늘 우리 반 주제로 정하기</button>
          <button class="btn ghost small-btn" data-pr="${it.rank}" type="button">그날 답 보기</button>` : ''}` : ''}
        ${it.video ? `<a class="btn ghost small-btn" href="${videoLink(it.video)}" target="_blank" rel="noopener">영상</a>` : ''}
        <a class="btn ghost small-btn" href="${esc(it.link)}" target="_blank" rel="noopener">기사 원문</a></div>
    </div></li>`).join('')}</ol>`);
  document.querySelectorAll('[data-pp]').forEach(b => b.onclick = () => printSheet(D.items.find(x => x.rank === Number(b.dataset.pp)), false, D));
  document.querySelectorAll('[data-pg]').forEach(b => b.onclick = () => go('guide', {r:Number(b.dataset.pg), date:D.date}));
  document.querySelectorAll('[data-pr]').forEach(b => b.onclick = () => go('results', {r:Number(b.dataset.pr), date:D.date}));
  document.querySelectorAll('[data-pt]').forEach(b => b.onclick = () => setTopic(mine, Number(b.dataset.pt), b, D));
};

/* ───────── 우리 반 기록 (웹앱 학습지) ───────── */
const rankOf = x => Number((x.detail && x.detail.rank) || (/^\[(\d)순위\]/.exec(x.title || '') || [])[1] || 0);
const titleOf = x => String(x.title || '').replace(/^\[\d순위\]\s*/, '');
function foOf(x){   // [맞힌 수, 문장 수]
  if(x.detail && Array.isArray(x.detail.fo) && x.detail.fo.length) return [x.detail.fo.filter(Boolean).length, x.detail.fo.length];
  const m = /(\d+)\s*\/\s*(\d+)/.exec(x.fo || ''); return m ? [Number(m[1]), Number(m[2])] : [0, 0];
}
const stuKey = x => `${x.number}|${x.name}`;
const LOG_PAGE = 20;
async function loadLog(m, count, onProgress){
  const dates = INDEX.filter(e => e.date <= todayKST()).map(e => e.date).slice(0, count);
  const tag = m.url.slice(-14);
  const out = {};
  let done = 0, bad = false;
  const one = async date => {
    const ck = `log:${tag}:${date}`, c = LS.get(ck, null);
    if(c && c.at > date){ out[date] = c.rows; }      // 그날이 지난 뒤 받아 둔 기록은 바뀌지 않음
    else{
      try{
        const r = await (await fetch(`${m.url}?action=answers&date=${date}&key=${encodeURIComponent(m.key || '')}`)).json();
        if(!r.ok){ bad = true; return; }
        out[date] = r.rows || [];
        LS.set(ck, {at: todayKST(), rows: out[date]});
      }catch(e){ out[date] = null; }
    }
    done++; onProgress && onProgress(done, dates.length);
  };
  for(let i = 0; i < dates.length; i += 4) await Promise.all(dates.slice(i, i + 4).map(one));
  if(bad) throw new Error('key');
  // 같은 날 같은 학생이 여러 번 내면 마지막 것만
  const byDate = {};
  dates.forEach(d => { if(!out[d]) return; const mp = new Map(); out[d].forEach(x => mp.set(stuKey(x), x)); byDate[d] = [...mp.values()]; });
  return {dates, byDate, more: INDEX.filter(e => e.date <= todayKST()).length > dates.length};
}

VIEWS.classLog = async ({tab = 'date', count = LOG_PAGE}) => {
  if(!teacherOK()) return go('teacherGate', {}, true);
  const m = LS.get('myClass', null);
  if(!m) return go('classSetup', {}, true);
  const tabs = [['date','날짜별'],['student','학생별'],['week','주별 흐름']];
  show(`<h2>우리 반 기록</h2>
    <div class="tabs" role="tablist">${tabs.map(([k,v]) => `<button role="tab" aria-selected="${k===tab}" data-lt="${k}" type="button">${v}</button>`).join('')}</div>
    <div id="logBody"><p class="muted" id="logMsg">기록을 불러오는 중이에요.</p></div>`, true);
  document.querySelectorAll('[data-lt]').forEach(b => b.onclick = () => go('classLog', {tab:b.dataset.lt, count}, true));
  let L;
  try{ L = await loadLog(m, count, (d, n) => { const e = document.getElementById('logMsg'); if(e) e.textContent = `기록을 불러오는 중이에요. (${d}/${n})`; }); }
  catch(e){ return keyHelp(document.getElementById('logBody'), m, () => VIEWS.classLog({tab, count})); }
  const body = document.getElementById('logBody'); if(!body) return;
  const moreBtn = L.more ? `<div class="row" style="justify-content:center"><button class="btn ghost" id="more" type="button">더 지난 기록 불러오기</button></div>` : '';
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;

  if(tab === 'date'){
    body.innerHTML = `<ul class="rank-list">${L.dates.map(d => {
      const rows = L.byDate[d];
      if(rows === undefined) return `<li><span class="num log-date">${fmtDate(d)}</span><div class="muted">불러오지 못했어요</div></li>`;
      const ranks = {}; rows.forEach(x => { const r = rankOf(x); if(r) ranks[r] = (ranks[r]||0) + 1; });
      const main = Object.entries(ranks).sort((a,b) => b[1]-a[1])[0];
      const title = main ? titleOf(rows.find(x => rankOf(x) === Number(main[0]))) : '';
      const f = rows.reduce((s, x) => { const [a,b] = foOf(x); return [s[0]+a, s[1]+b]; }, [0,0]);
      return `<li><span class="num log-date">${fmtDate(d)}</span><div>
        ${rows.length ? `<button class="link-btn" data-ld="${d}" data-lr="${main ? main[0] : 1}" type="button" style="font-size:17px;text-align:left">${main ? `${main[0]}순위 · ` : ''}${esc(title)}</button>
          <p class="muted">낸 학생 ${rows.length}명${f[1] ? ` · 사실·의견 ${pct(f[0], f[1])}%` : ''}</p>`
          : '<p class="muted">낸 학생이 없어요</p>'}</div></li>`;
    }).join('')}</ul>${moreBtn}`;
    body.querySelectorAll('[data-ld]').forEach(b => b.onclick = () => go('results', {r:Number(b.dataset.lr), date:b.dataset.ld}));
  }

  if(tab === 'student'){
    const S = new Map();
    L.dates.forEach(d => (L.byDate[d] || []).forEach(x => {
      const k = stuKey(x); if(!S.has(k)) S.set(k, {number:x.number, name:x.name, days:0, f:[0,0]});
      const s = S.get(k); s.days++; const [a,b] = foOf(x); s.f[0]+=a; s.f[1]+=b;
    }));
    const list = [...S.entries()].sort((a,b) => Number(a[1].number) - Number(b[1].number));
    const n = L.dates.filter(d => L.byDate[d]).length;
    body.innerHTML = list.length ? `<p class="muted">최근 ${n}일 기록 · 이름을 누르면 그 학생의 답을 모아 볼 수 있어요.</p>
      <div class="panel">${list.map(([k, s]) => `<div class="stu-row"><button class="link-btn" data-sk="${esc(k)}" type="button">${esc(s.number)}번 ${esc(s.name)}</button>
        <span class="muted">참여 ${s.days}일${s.f[1] ? ` · 사실·의견 ${pct(s.f[0], s.f[1])}%` : ''}</span></div>`).join('')}</div>${moreBtn}`
      : `<div class="panel"><p>아직 낸 학생이 없어요.</p></div>`;
    body.querySelectorAll('[data-sk]').forEach(b => b.onclick = () => go('studentLog', {k:b.dataset.sk, count}));
  }

  if(tab === 'week'){
    const W = new Map();
    L.dates.forEach(d => {
      const rows = L.byDate[d]; if(!rows) return;
      const dt = new Date(d); const mon = new Date(dt); mon.setDate(dt.getDate() - ((dt.getDay() + 6) % 7));
      const wk = mon.toISOString().slice(0,10);
      if(!W.has(wk)) W.set(wk, {stu:new Set(), subs:0, f:[0,0]});
      const w = W.get(wk); rows.forEach(x => { w.stu.add(stuKey(x)); w.subs++; const [a,b] = foOf(x); w.f[0]+=a; w.f[1]+=b; });
    });
    const weeks = [...W.entries()].sort((a,b) => a[0] < b[0] ? -1 : 1);
    const maxS = Math.max(1, ...weeks.map(([,w]) => w.subs));
    body.innerHTML = weeks.length ? `<div class="panel"><h3>주별 낸 횟수</h3>${weeks.map(([k,w]) =>
        bar(`${fmtDate(k).replace(/\(.\)/,'')} 주 <span class="muted">(${w.stu.size}명)</span>`, w.subs, maxS)).join('').replace(/ · \d+%/g,'').replace(/(\d+)명<\/div>/g, '$1번</div>')}</div>
      <div class="panel"><h3>주별 사실·의견 정답률</h3>${weeks.map(([k,w]) => w.f[1]
        ? `<div class="bar-row"><div class="bar-label">${fmtDate(k).replace(/\(.\)/,'')} 주</div><div class="bar-track"><div class="bar-fill ok" style="width:${pct(w.f[0],w.f[1])}%"></div></div><div class="bar-num">${pct(w.f[0],w.f[1])}%</div></div>` : '').join('')}</div>${moreBtn}`
      : `<div class="panel"><p>아직 기록이 없어요.</p></div>`;
  }
  const mb = document.getElementById('more'); if(mb) mb.onclick = () => go('classLog', {tab, count: count + LOG_PAGE}, true);
};

VIEWS.studentLog = async ({k, count = LOG_PAGE}) => {
  if(!teacherOK()) return go('teacherGate', {}, true);
  const m = LS.get('myClass', null);
  if(!m) return go('classSetup', {}, true);
  show(`<p class="muted" style="margin-top:20px">불러오는 중이에요.</p>`);
  let L; try{ L = await loadLog(m, count); }catch(e){ return go('classLog', {tab:'student'}, true); }
  const items = [];
  L.dates.forEach(d => (L.byDate[d] || []).forEach(x => { if(stuKey(x) === k) items.push({d, x}); }));
  const [num, name] = k.split('|');
  const f = items.reduce((s, {x}) => { const [a,b] = foOf(x); return [s[0]+a, s[1]+b]; }, [0,0]);
  show(`<h2>${esc(num)}번 ${esc(name)}</h2>
    <p class="muted">최근 ${L.dates.length}일 중 <b>${items.length}일</b> 참여${f[1] ? ` · 사실·의견 정답률 <b>${Math.round(f[0]/f[1]*100)}%</b>` : ''}</p>
    ${items.map(({d, x}) => `<div class="panel"><p class="muted">${fmtDate(d)} · ${rankOf(x) || '-'}순위 · 낱말 ${esc((x.words||'').split(' ')[0])} · 사실·의견 ${esc((x.fo||'').split(' ')[0])}</p>
      <h3 style="margin-top:2px">${esc(titleOf(x))}</h3>
      ${(x.answers||[]).filter(q => q.a).map(q => `<p class="muted">${esc(q.q)}</p><div class="answer">${esc(q.a)}</div>`).join('')}</div>`).join('') || '<div class="panel"><p>낸 기록이 없어요.</p></div>'}`, true);
};

/* ───────── 교사용 자료 ───────── */
function questionLabel(it, k){
  const a = it.activity || {};
  return {choose_question:a.choose_question, other_side_question:a.other_side_question, impact_question:a.impact_question,
    wonder_question:a.wonder_question, why_question:a.why_question, rewrite_question:a.rewrite_question,
    challenge:it.challenge, career:it.career && it.career.question}[k] || k;
}
VIEWS.guide = async ({r, date}) => {
  if(!teacherOK()) return go('teacherGate', {}, true);
  let D; try{ D = await dayFor(date); }catch(e){ return show('<p class="muted">그날 학습지를 불러오지 못했어요.</p>'); }
  const it = D.items.find(x => x.rank === Number(r)) || D.items[0], t = it.teacher || {};
  show(`${D === DAY ? banners(true, it) : ''}<h2>${esc(it.title)}</h2><p class="muted">${D === DAY ? '' : fmtDate(D.date) + ' · '}${r}순위 · ${TYPE_NAME[it.type]} · 교사용</p>
    <div class="row"><button class="btn" id="pr1" type="button">학습지 인쇄</button>
      <button class="btn ghost" id="pr2" type="button">정답·예시 답안 포함 인쇄</button></div>
    <div class="panel">
      <h3>교과 연계</h3><p>${(it.curriculum||[]).map(esc).join('<br>')}</p>
      <h3>육하원칙</h3>${Object.keys(W6).map(k => `<p>${W6[k]}: <b>${esc((it.five_w||{})[k])}</b></p>`).join('')}
      ${it.career ? `<h3>🧑‍🔧 뉴스 속 직업 (진로)</h3>${it.career.jobs.map(j => `<p><b>${esc(j.job)}</b> · ${esc(j.does)}</p>`).join('')}` : ''}
      <h3>예시 답안</h3>${Object.entries(t.sample_answers||{}).map(([k,v]) => `<p class="muted">${esc(questionLabel(it,k))}</p><div class="answer">${esc(v)}</div>`).join('')}
      <h3>사실·의견 정답</h3>${(it.facts_opinions||[]).map(f => `<p>${esc(f.sentence)} → <b>${esc(f.answer)}</b> <span class="muted">${esc(f.reason)}</span></p>`).join('')}
      <h3>더 물어볼 질문</h3><ul>${(t.extra_questions||[]).map(q => `<li>${esc(q)}</li>`).join('')}</ul>
      <h3>지도할 때 주의할 점</h3><ul>${(t.cautions||[]).map(q => `<li>${esc(q)}</li>`).join('')}</ul>
    </div>`);
  pr1.onclick = () => printSheet(it, false, D);
  pr2.onclick = () => printSheet(it, true, D);
};

/* ───────── 반 만들기 ───────── */
const GUIDE = [
  {img:'1-apps-script', t:'복사한 시트에서 <b>확장 프로그램 → Apps Script</b>를 눌러요.', alt:'확장 프로그램 메뉴의 Apps Script'},
  {img:'2-editor', t:'코드가 이미 들어 있어요. 고치지 말고 오른쪽 위 <b>배포</b>를 눌러요.', alt:'코드가 들어 있는 Apps Script 화면'},
  {img:'3-deploy-menu', t:'<b>새 배포</b>를 골라요.', alt:'배포 메뉴의 새 배포'},
  {img:'4-gear', t:'왼쪽 <b>유형 선택</b> 옆 톱니바퀴를 눌러요.', alt:'새 배포 창의 톱니바퀴'},
  {img:'5-webapp', t:'<b>웹 앱</b>을 골라요.', alt:'유형 목록의 웹 앱'},
  {img:'6-settings', t:'실행: <b>나</b>, 액세스 권한: <b>모든 사용자</b>로 맞추고 아래 <b>배포</b>를 눌러요.', alt:'웹 앱 설정 화면'},
  {img:'7-approve', t:'<b>액세스 승인</b>을 누르고 내 구글 계정을 골라요.', alt:'액세스 승인 버튼'},
  {img:'8-continue', t:'"확인되지 않은 앱" 경고가 나오면 <b>고급 → (안전하지 않음)으로 이동</b>을 누르고, 이 화면에서 <b>Continue(허용)</b>를 눌러요. 선생님 시트 안의 코드라 괜찮아요.', alt:'권한 허용 화면'},
  {img:'9-url', t:'<b>웹 앱 URL</b> 아래 <b>복사</b>를 눌러요. 배포 ID가 아니라 URL을 복사해야 해요.', alt:'배포 완료 화면의 웹 앱 URL 복사 버튼'},
];
let gsCode = '';
VIEWS.classSetup = async () => {
  show(`<h2>반 만들기</h2>
    ${CFG.REGISTRY_URL ? `<div class="import-box"><b>다른 브라우저나 컴퓨터에서 이미 반을 만들었나요?</b>
      <button class="btn sun small-btn" id="toImport" type="button">반코드로 불러오기</button></div>` : ''}
    <p>학생 답과 오늘의 주제는 <b>선생님의 구글 시트에만</b> 저장돼요. 처음 한 번만 하면 됩니다. (3분)</p>
    <div class="panel"><ol class="steps">
      <li><b>답안 시트 사본 만들기</b>
        ${CFG.TEMPLATE_SHEET_COPY_URL ? `<div class="row"><a class="btn sun" href="${esc(CFG.TEMPLATE_SHEET_COPY_URL)}" target="_blank" rel="noopener">구글 시트 사본 만들기</a></div>
        <span class="muted">새 창에서 <b>사본 만들기</b>를 누르면 내 드라이브에 시트가 생겨요. 이름은 '오늘의 시사 답안 - ○반'처럼 바꿔도 돼요.</span>` : '<span class="muted">아래 "코드 직접 붙여 넣기" 방법으로 해 주세요.</span>'}</li>
      <li><b>웹 앱으로 배포하기</b> <span class="muted">(그림을 따라 하세요)</span>
        <div class="guide">${GUIDE.map((g, k) => `
          <figure class="g-step"><figcaption><b class="g-num">${k+1}]</b><span>${g.t}</span></figcaption>
            <img src="img/setup/${g.img}.png?v=2" alt="${esc(g.alt)}" loading="lazy"></figure>`).join('')}
        </div></li>
      <li><b>웹 앱 URL 붙여 넣기</b><br>배포가 끝나면 나오는 <b>웹 앱 URL</b>을 복사해서 아래 칸에 붙여 넣어요.</li>
    </ol>
    <details><summary class="muted">사본 만들기가 안 되면: 코드 직접 붙여 넣기</summary>
      <p class="muted">새 구글 시트 → 확장 프로그램 → Apps Script → 있던 내용을 지우고 아래 코드를 붙여 넣고 저장한 뒤, 위 2번부터 하세요.</p>
      <div class="row"><button class="btn ghost small-btn" id="copyGs" type="button">코드 복사</button><span class="muted" id="copyMsg"></span></div>
      <pre class="gs" id="gs">코드를 불러오는 중…</pre></details></div>
    <label class="field" for="sheetUrl">웹 앱 URL</label>
    <input type="url" id="sheetUrl" placeholder="https://script.google.com/macros/s/.../exec">
    <label class="field" for="className">반 이름</label>
    <input type="text" id="className" placeholder="예: ○○초 5·6학년" maxlength="30">
    <div class="row"><button class="btn" id="makeClass" type="button">연결 확인하고 반 만들기</button></div>
    <p id="setupMsg" class="muted"></p>`);
  const ti = document.getElementById('toImport'); if(ti) ti.onclick = () => go('classImport');
  try{ gsCode = gsCode || await (await fetch('apps-script/teacher-sheet.gs')).text(); }
  catch(e){ gsCode = '코드를 불러오지 못했어요. 저장소의 apps-script/teacher-sheet.gs 파일을 열어 복사해 주세요.'; }
  if(!document.getElementById('gs')) return;
  gs.textContent = gsCode;
  copyGs.onclick = async () => { try{ await navigator.clipboard.writeText(gsCode); copyMsg.textContent = '복사했어요.'; }catch(e){ copyMsg.textContent = '직접 선택해서 복사해 주세요.'; } };
  makeClass.onclick = async () => {
    const url = sheetUrl.value.trim(), name = className.value.trim() || '우리 반';
    if(!SHEET_RE.test(url)){ setupMsg.textContent = '주소는 https://script.google.com/macros/s/ 로 시작하고 /exec 로 끝나야 해요.'; return; }
    setupMsg.textContent = '시트에 연결하는 중…';
    let sheetLink = '', ping = null;
    try{ ping = await (await fetch(url + '?action=ping')).json(); if(!ping.ok) throw 0; if(!ping.topic) throw 'old'; sheetLink = ping.sheetUrl || ''; }
    catch(e){ setupMsg.textContent = e === 'old'
      ? '시트 코드가 예전 버전이에요. 위 코드를 다시 붙여 넣고 [배포 → 배포 관리 → 새 버전]으로 다시 배포해 주세요.'
      : '시트에 연결되지 않았어요. 배포할 때 액세스를 "모든 사용자"로 했는지 확인해 주세요.'; return; }
    let code = '';
    if(CFG.REGISTRY_URL){
      try{ const r = await (await fetch(`${CFG.REGISTRY_URL}?action=register&url=${encodeURIComponent(url)}&name=${encodeURIComponent(name)}`)).json(); if(r.ok) code = r.code; }catch(e){}
    }
    const key = (ping.version >= 2 && !ping.hasKey) ? await initKey(url) : '';
    LS.set('myClass', {url, name, code, sheetUrl: sheetLink, key});
    LS.set('mode', 'web');
    go('classReady', {}, true);
  };
};
// QR·링크에는 반 시트 주소를 직접 넣어 등록소를 거치지 않게 함 (등록소는 반코드를 손으로 칠 때만)
/* 이미 만든 반 불러오기: 반코드 + 선생님 열쇠 */
VIEWS.classImport = () => {
  if(!teacherOK()) return go('teacherGate', {}, true);
  show(`<h2>반코드로 불러오기</h2>
    <p>엣지에서 만든 반을 웨일에서 쓰거나, 학교 컴퓨터에서 만든 반을 집 컴퓨터에서 쓸 때 해요.</p>
    <label class="field" for="imCode">반코드 (6글자)</label>
    <input type="text" id="imCode" maxlength="6" autocomplete="off" placeholder="예: K7P2QM" style="font-size:24px;letter-spacing:.12em;text-transform:uppercase">
    <label class="field" for="imKey">선생님 열쇠</label>
    <input type="text" id="imKey" autocomplete="off" placeholder="답안 시트의 '설정' 탭 B1 칸">
    <p class="muted">선생님 열쇠는 내 답안 시트(구글 드라이브)를 열고 아래쪽 <b>'설정' 탭</b>의 <b>B1 칸</b>에 있어요. 아이들에게는 알려 주지 마세요.</p>
    <div class="row"><button class="btn" id="imGo" type="button">불러오기</button><span class="muted" id="imMsg"></span></div>`);
  imGo.onclick = async () => {
    const code = imCode.value.trim().toUpperCase(), key = imKey.value.trim();
    if(code.length !== 6){ imMsg.textContent = '반코드는 6글자예요.'; return; }
    if(!key){ imMsg.textContent = '선생님 열쇠를 붙여 넣어 주세요.'; return; }
    imGo.disabled = true; imMsg.textContent = '반을 찾는 중…';
    let cls = null;
    try{ const r = await (await fetch(`${CFG.REGISTRY_URL}?action=lookup&code=${encodeURIComponent(code)}`)).json(); if(r.ok) cls = r; }catch(e){}
    if(!cls){ imGo.disabled = false; imMsg.textContent = '없는 반코드예요. 한 글자씩 다시 확인해 주세요.'; return; }
    imMsg.textContent = '열쇠를 확인하는 중…';
    let ping = {}, okKey = false;
    try{ ping = await (await fetch(cls.url + '?action=ping')).json(); }catch(e){}
    try{ const a = await (await fetch(`${cls.url}?action=answers&date=${DAY.date}&key=${encodeURIComponent(key)}`)).json(); okKey = !!a.ok; }catch(e){}
    if(!okKey && ping.version >= 2){ imGo.disabled = false; imMsg.textContent = '열쇠가 맞지 않아요. 답안 시트 \'설정\' 탭 B1 칸을 다시 복사해 주세요.'; return; }
    LS.set('myClass', {url: cls.url, name: cls.name || '우리 반', code: cls.code, sheetUrl: ping.sheetUrl || '', key: okKey ? key : ''});
    LS.set('mode', 'web');
    go('classReady', {}, true);
  };
};

const classLink = mine => `${BASE}?u=${encodeURIComponent(mine.url)}&n=${encodeURIComponent(mine.name)}${mine.code ? `&c=${mine.code}` : ''}`;
VIEWS.classReady = () => {
  const mine = LS.get('myClass', null);
  if(!mine) return go('classSetup', {}, true);
  const link = classLink(mine);
  show(`<h2>${esc(mine.name)}</h2>
    <p>학생은 QR을 찍거나 링크로 들어와요.${mine.code ? ' 반코드를 직접 넣어도 돼요.' : ''} 웨일 클래스에 링크를 걸어 두면 매일 같은 링크로 선생님이 고른 오늘의 주제가 열려요.</p>
    ${mine.code ? `<div class="code-box" aria-label="반코드">${esc(mine.code)}</div>` : ''}
    <div id="qr" aria-label="반 QR 코드"></div>
    <label class="field" for="clsLink">반 링크</label>
    <input type="text" id="clsLink" readonly value="${esc(link)}">
    <div class="row">
      <button class="btn" id="copyLink" type="button">링크 복사</button>
      <a class="btn ghost" href="${esc(link)}" target="_blank" rel="noopener">학생 화면 미리 보기</a>
      ${mine.sheetUrl ? `<a class="btn ghost" href="${esc(mine.sheetUrl)}" target="_blank" rel="noopener">내 답안 시트 열기</a>` : ''}
    </div>
    <details class="panel"><summary>다른 시트로 바꾸기</summary>
      <p class="muted">이 기기에 저장된 반 정보를 지우고 새로 만들어요. 기존 시트의 답안은 그대로 남아 있어요.</p>
      <button class="btn ghost" id="resetCls" type="button">새로 만들기</button></details>`);
  drawQR(document.getElementById('qr'), link, 220);
  copyLink.onclick = async () => { try{ await navigator.clipboard.writeText(link); copyLink.textContent = '복사했어요'; }catch(e){ clsLink.select(); } };
  resetCls.onclick = () => { LS.del('myClass'); go('classSetup', {}, true); };
};
function drawQR(el, text, size){
  const draw = () => { if(window.QRCode){ el.innerHTML = ''; new QRCode(el, {text, width:size, height:size, correctLevel:QRCode.CorrectLevel.M}); } else setTimeout(draw, 300); };
  draw();
}

/* ───────── 학생 입장 ───────── */
VIEWS.codeEntry = () => {
  show(`<h2>반코드를 넣어 주세요</h2>
    <input type="text" id="codeIn" maxlength="6" placeholder="예: K7P2QM" style="font-size:28px;letter-spacing:.15em;text-transform:uppercase" autocomplete="off">
    <div class="row"><button class="btn" id="codeGo" type="button">들어가기</button></div>
    <p class="muted" id="codeMsg">${CFG.REGISTRY_URL ? '' : '선생님이 주신 QR을 찍거나 링크로 들어와요.'}</p>`);
  codeGo.onclick = async () => {
    const code = codeIn.value.trim().toUpperCase();
    if(code.length !== 6){ codeMsg.textContent = '반코드는 6글자예요.'; return; }
    if(!CFG.REGISTRY_URL){ codeMsg.textContent = '선생님께 QR이나 링크를 받아 주세요.'; return; }
    codeMsg.textContent = '찾는 중…';
    if(!(await lookupCode(code))){ codeMsg.textContent = '없는 반코드예요. 한 글자씩 다시 확인해 주세요.'; return; }
    go('nameEntry', {}, true);
  };
};
async function lookupCode(code){
  try{
    const r = await (await fetch(`${CFG.REGISTRY_URL}?action=lookup&code=${encodeURIComponent(code)}`)).json();
    if(!r.ok) return false;
    CLASS = {url:r.url, name:r.name, code:r.code}; LS.set('class', CLASS);
    return true;
  }catch(e){ return false; }
}
VIEWS.nameEntry = () => {
  const prev = LS.get('student', {number:'', name:''});
  show(`<h2>${esc(CLASS.name)}</h2>
    <p>번호와 이름을 적어 주세요. 선생님이 정해 주시면 <b>별명</b>을 써도 돼요. 답은 우리 선생님께만 가요.</p>
    <label class="field" for="stNum">번호</label><input type="number" id="stNum" min="1" max="60" value="${esc(prev.number)}" inputmode="numeric">
    <label class="field" for="stName">이름 또는 별명</label><input type="text" id="stName" maxlength="12" value="${esc(prev.name)}">
    <div class="row"><button class="btn" id="stGo" type="button">시작하기</button></div><p class="muted" id="stMsg"></p>`);
  stGo.onclick = () => {
    const number = stNum.value.trim(), name = stName.value.trim();
    if(!number || !name){ stMsg.textContent = '번호와 이름을 모두 적어 주세요.'; return; }
    STUDENT = {number, name}; LS.set('student', STUDENT);
    go('studentHome', {}, true);
  };
};

async function classTopicRank(){
  if(qs.get('r')){ SRC = qs.get('a') ? 'article' : 'video'; return Number(qs.get('r')); }
  if(PAST && LATEST){ DAY = LATEST; PAST = null; }   // 선생님이 주제를 바꿨을 수 있으니 다시 확인
  try{
    const r = await (await fetch(CLASS.url + '?action=topic')).json();
    if(r.ok && r.date === DAY.date && r.rank){ const d = decRank(r.rank); SRC = d.src; return d.rank; }
    const t = r.ok && r.rank ? decTopicDate(r.date) : null;
    if(t && t.set === todayKST()){             // 오늘 선생님이 지난 뉴스를 골랐음
      try{ DAY = await dayFor(t.news); PAST = DAY.date; }catch(e){ return -1; }
      const d = decRank(r.rank); SRC = d.src; return d.rank;
    }
    if(r.ok) return 0;          // 선생님이 아직 오늘 주제를 고르지 않음
  }catch(e){}
  return -1;                    // 시트에 연결하지 못함
}

VIEWS.studentHome = async () => {
  if(DAY.hidden) return hiddenDay();
  show(`<p class="muted" style="margin-top:30px">오늘의 주제를 불러오는 중이에요.</p>`);
  const rank = await classTopicRank();
  if(rank <= 0) return waitTopic(rank);
  ITEM = itemByRank(rank);
  if(!full(ITEM)) ITEM = DAY.items.find(full) || ITEM;
  tvMode = false;
  state = LS.get(`ans:${DAY.date}:${ITEM.rank}`, {});
  const done = LS.get(`done:${DAY.date}:${ITEM.rank}:${CLASS.url}`, false);
  show(`${banners(false)}
    <p>${esc(STUDENT.name)} 학생, 좋은 아침이에요.</p>
    <div class="today"><span class="tag ${ITEM.type}">${TYPE_NAME[ITEM.type]}</span>
      <h2 style="margin-top:10px">${esc(ITEM.title)}</h2>
      <p class="muted">${srcOf(ITEM, SRC) === 'article' ? '기사 읽기' : '영상 보기'} 3~5분, 학습지 10~15분</p>
      ${done ? '<p><b>오늘 학습지를 이미 냈어요.</b> 다시 풀어도 돼요.</p>' : ''}
      <div class="row"><button class="btn sun" id="startBtn" type="button">시작하기</button></div>
    </div>
    <p class="muted">연속 학습: <b>${streak()}일</b> · <a href="#" id="notMe">내가 아니에요</a></p>`);
  startBtn.onclick = () => go('step', {i:0, r:ITEM.rank});
  notMe.onclick = e => { e.preventDefault(); LS.del('student'); STUDENT = null; go('nameEntry'); };
};
let waitTimer = null;
function waitTopic(rank){
  clearInterval(waitTimer);
  show(`<div class="panel done-card"><div class="medal" aria-hidden="true">⏳</div>
    <h2>${rank === 0 ? '선생님이 오늘 주제를 고르면 시작해요' : '선생님 시트에 연결하지 못했어요'}</h2>
    <p class="muted">${rank === 0 ? '잠시 기다리면 저절로 시작 화면이 나와요.' : '인터넷 연결을 확인하고 다시 눌러 주세요.'}</p>
    <div class="row" style="justify-content:center"><button class="btn" id="again" type="button">다시 확인</button></div></div>`);
  again.onclick = () => VIEWS.studentHome();
  const mine = history.state;
  waitTimer = setInterval(() => {
    if(history.state !== mine || !document.getElementById('again')){ clearInterval(waitTimer); return; }
    VIEWS.studentHome();
  }, 20000);
}

function hiddenDay(){
  const prev = INDEX.find(e => !e.hidden && e.date < DAY.date);
  show(`<h2>오늘 뉴스는 쉬어 가요</h2><p>선생님 검토로 오늘 학습지는 내렸어요.</p>
    ${prev ? `<div class="row"><a class="btn" href="?date=${prev.date}${CLASS ? '&u='+encodeURIComponent(CLASS.url)+'&n='+encodeURIComponent(CLASS.name) : ''}">지난 학습지 풀기 (${prev.date})</a></div>` : ''}`);
}
function streak(){
  const set = new Set(LS.get('doneDays', []));
  let n = 0; const d = new Date(todayKST());
  for(let i=0;i<60;i++){
    const s = d.toISOString().slice(0,10), wd = d.getUTCDay();
    if(set.has(s)) n++; else if(wd !== 0 && wd !== 6 && i > 0) break;
    d.setUTCDate(d.getUTCDate()-1);
  }
  return n;
}

/* ───────── 다시 보기 (학습지 QR) ───────── */
VIEWS.review = ({r, a}) => {
  const it = itemByRank(r);
  const art = srcOf(it, a ? 'article' : 'video') === 'article';
  show(`<p class="muted">${esc(DAY.date)} 오늘의 시사 ${art ? '기사 읽기' : '다시 보기'}</p><h2>${esc(it.title)}</h2>
    ${art ? articleHTML(it) : it.video ? `<div class="video"><div id="yt"></div><div class="cover" id="vCover" hidden><div><p style="font-size:22px">영상 끝</p></div></div></div>
      <p class="muted">${esc(it.video.channel)} 공식 채널 영상 · 영상이 안 나오면 아래 기사 원문을 보세요.</p>`
      : `<div class="panel"><p>오늘은 이 뉴스에 맞는 영상이 없어요. 아래 기사 원문을 보세요.</p></div>`}
    <a class="btn ghost big-link" href="${esc(it.link)}" target="_blank" rel="noopener">기사 원문 열기 (${esc(it.source)})</a>${footer()}`);
  if(!art && it.video) mountYT(it.video.id, null);
};

/* ───────── 학습 단계 ───────── */
const STEPS = ['영상·기사 보기','오늘의 낱말','육하원칙','핵심 활동','사실일까 의견일까','마무리'];
const saveAns = () => { if(!tvMode) LS.set(`ans:${DAY.date}:${ITEM.rank}`, state); };
VIEWS.soloHome = ({r}) => {
  ITEM = itemByRank(r); soloMode = true; tvMode = false; SRC = qs.get('a') ? 'article' : 'video';
  state = LS.get(`ans:${DAY.date}:${ITEM.rank}`, {});
  show(`${banners(false)}<div class="today"><span class="tag ${ITEM.type}">${TYPE_NAME[ITEM.type]}</span>
    <h2 style="margin-top:10px">${esc(ITEM.title)}</h2><p class="muted">${srcOf(ITEM, SRC) === 'article' ? '기사 읽기' : '영상 보기'} 3~5분, 학습지 10~15분</p>
    <div class="row"><button class="btn sun" id="startBtn" type="button">시작하기</button></div></div>`);
  startBtn.onclick = () => go('step', {i:0, r:ITEM.rank});
};

VIEWS.step = ({i, r, tv}) => {
  if(!ITEM || ITEM.rank !== Number(r)) ITEM = itemByRank(r);
  tvMode = !!tv;
  if(!tvMode && !soloMode && !(CLASS && STUDENT)) return go('home', {}, true);
  const it = ITEM;
  const bar = `<div class="progress" aria-hidden="true">${STEPS.map((_,k) => `<i class="${k<i?'done':k===i?'on':''}"></i>`).join('')}</div>
    <p class="step-name">${i+1} / ${STEPS.length} · ${STEPS[i]}${tvMode ? ' · TV 화면' : ''}</p>`;
  const nav = (canNext = true, label = '다음') => `<div class="nav">
    ${i>0 ? `<button class="btn ghost" id="prev" type="button">이전</button>` : '<span></span>'}
    <button class="btn" id="next" type="button" ${canNext?'':'disabled'}>${label}</button></div>`;
  const toStep = k => go('step', {i:k, r:it.rank, tv: tvMode ? 1 : 0});
  const bindNav = () => {
    const p = document.getElementById('prev'), n = document.getElementById('next');
    if(p) p.onclick = () => toStep(i-1);
    if(n) n.onclick = () => toStep(i+1);
  };
  const origin = `<a class="btn ${tvMode ? 'sun big-link' : 'ghost small-btn'}" href="${esc(it.link)}" target="_blank" rel="noopener">기사 원문 열기 (${esc(it.source)})</a>`;

  if(i === 0 && srcOf(it, SRC) === 'article'){
    show(bar + `<h2>${esc(it.title)}</h2>` + articleHTML(it) + `<p class="muted">다 읽었으면 <b>다음</b>을 눌러 학습지를 시작해요.</p>` + nav());
    return bindNav();
  }
  if(i === 0){
    show(bar + `<h2>${esc(it.title)}</h2>` + (it.video
      ? `<div class="video"><div id="yt"></div>
          <div class="cover" id="vCover" hidden><div><p style="font-size:22px">영상을 다 봤어요</p><button class="btn sun" id="toSheet" type="button">학습지 시작하기</button></div></div></div>
          <p class="muted">${esc(it.video.channel)} 공식 채널 영상 · 영상이 안 나오면 아래 원문을 보세요.</p><div class="row">${origin}</div>`
      : `<div class="panel"><h3>${tvMode ? '오늘은 맞는 영상이 없어요. 기사 원문을 함께 보거나 요약을 읽어요.' : '오늘은 영상 대신 요약을 먼저 읽어요'}</h3>
          <p>${(it.summary||[]).map(esc).join(' ')}</p></div><div class="row">${origin}</div>`) + nav());
    if(it.video) mountYT(it.video.id, () => toStep(1));
    return bindNav();
  }

  if(i === 1){
    state.words = state.words || {};
    const words = it.words || [];
    show(bar + `<h2>뜻을 골라 보세요</h2>` + words.map((w, wi) => {
      const opts = shuffleSeeded([w.meaning, ...(w.wrong||[])], DAY.date + w.word);
      const picked = state.words[wi];
      return `<div class="panel"><h3>${esc(w.word)}</h3><div class="opts">${opts.map(o => {
        let cls = 'opt';
        if(picked !== undefined){ if(o === w.meaning) cls += ' right'; else if(o === picked) cls += ' wrong'; }
        return `<button class="${cls}" data-w="${wi}" data-o="${esc(o)}" type="button" ${picked!==undefined?'disabled':''}>${esc(o)}</button>`;
      }).join('')}</div></div>`;
    }).join('') + nav(Object.keys(state.words).length === words.length));
    document.querySelectorAll('[data-w]').forEach(b => b.onclick = () => { state.words[b.dataset.w] = b.dataset.o; saveAns(); keepScroll(() => VIEWS.step({i, r, tv})); });
    return bindNav();
  }

  if(i === 2){
    state.w5 = state.w5 || {};
    const fw = it.five_w || {}, checked = !!state.w5done;
    show(bar + `<h2>육하원칙을 직접 써 보세요</h2>
      <p class="muted">영상과 요약에서 찾아 써요. 기사에 없으면 '기사에 없음'이라고 써도 돼요. 다 쓰고 <b>확인하기</b>를 누르면 기사와 비교할 수 있어요.</p>
      <details class="panel"><summary>요약 다시 보기</summary><p>${(it.summary||[]).map(esc).join(' ')}</p></details>
      <div class="panel"><div class="w5in">${Object.keys(W6).map(k => `<div>
        <label for="w5_${k}">${W6[k]}</label>
        <input id="w5_${k}" data-w5="${k}" type="text" maxlength="40" value="${esc(state.w5[k]||'')}" ${checked?'readonly':''} placeholder="${tvMode ? '함께 말해 봐요' : ''}">
        ${checked ? `<div class="ans">기사: ${esc(fw[k])}</div>` : ''}</div>`).join('')}</div>
        <div class="row">${checked
          ? `<span class="muted">내 답과 기사를 비교해 보세요. 달라도 괜찮아요.</span><button class="btn ghost small-btn" id="w5Again" type="button">다시 쓰기</button>`
          : `<button class="btn sun" id="w5Check" type="button">확인하기</button><span class="muted" id="w5Msg"></span>`}</div>
      </div>` + nav(checked || tvMode));
    const allFilled = () => Object.keys(W6).every(k => (state.w5[k]||'').trim());
    document.querySelectorAll('[data-w5]').forEach(inp => inp.oninput = () => { state.w5[inp.dataset.w5] = inp.value; saveAns(); });
    const chk = document.getElementById('w5Check');
    if(chk) chk.onclick = () => {
      if(!tvMode && !allFilled()){ w5Msg.textContent = '빈 칸을 모두 채워 주세요.'; return; }
      state.w5done = true; saveAns(); keepScroll(() => VIEWS.step({i, r, tv}));
    };
    const again = document.getElementById('w5Again');
    if(again) again.onclick = () => { state.w5done = false; saveAns(); VIEWS.step({i, r, tv}); };
    return bindNav();
  }

  if(i === 3){ activityStep(bar, nav, bindNav); return; }

  if(i === 4){
    state.fo = state.fo || {};
    const fo = it.facts_opinions || [];
    show(bar + `<h2>사실일까, 의견일까?</h2><p class="muted">사실은 확인할 수 있는 일, 의견은 사람마다 다를 수 있는 생각이에요.</p>` + fo.map((f, k) => {
      const p = state.fo[k];
      return `<div class="fo"><div>${esc(f.sentence)}</div>
        <div class="row"><button type="button" class="f ${p==='사실'?'sel':''}" data-f="${k}" data-v="사실" ${p?'disabled':''}>사실</button>
        <button type="button" class="o ${p==='의견'?'sel':''}" data-f="${k}" data-v="의견" ${p?'disabled':''}>의견</button></div>
        ${p ? `<div class="why">${p===f.answer ? '맞아요.' : `정답은 <b>${esc(f.answer)}</b>이에요.`} ${esc(f.reason)}</div>` : ''}</div>`;
    }).join('') + nav(Object.keys(state.fo).length === fo.length));
    document.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { state.fo[b.dataset.f] = b.dataset.v; saveAns(); keepScroll(() => VIEWS.step({i, r, tv})); });
    return bindNav();
  }

  if(i === 5){ finishStep(bar, toStep); }
};
function keepScroll(fn){ const y = window.scrollY; fn(); window.scrollTo({top:y}); }

function writeBox(k, q, bare){
  const inner = `<p><b>✏️ ${esc(q)}</b></p><textarea data-wr="${k}" placeholder="${tvMode ? '함께 이야기 나눠요' : '여기에 써요'}">${esc(state[k]||'')}</textarea>`;
  return bare ? inner : `<div class="panel">${inner}</div>`;
}
const bindWrites = () => document.querySelectorAll('[data-wr]').forEach(t => t.oninput = () => { state[t.dataset.wr] = t.value; saveAns(); });

function activityStep(bar, nav, bindNav){
  const it = ITEM, a = it.activity || {};
  let body = '';
  if(it.type === 'useful') body = `<h2>이 뉴스, 나와 어떤 관계가 있을까?</h2>` + writeBox('impact_question', a.impact_question) + writeBox('wonder_question', a.wonder_question);
  if(it.type === 'debate'){
    const side = s => `<button type="button" class="side ${s} ${state.side===s?'picked':''} ${state.side && state.side!==s?'dim':''}" data-side="${s}" aria-pressed="${state.side===s}">
      <span class="pick-mark" aria-hidden="true">${state.side===s ? '✔' : ''}</span>
      <b>${esc(a['side_'+s].title)}</b><ul>${(a['side_'+s].reasons||[]).map(x => `<li>${esc(x)}</li>`).join('')}</ul></button>`;
    body = `<h2>${esc(a.issue)}</h2>
      <p class="pick-hint">${state.side ? '✔ 골랐어요. 바꾸고 싶으면 다른 쪽을 눌러요.' : '👆 두 입장 모두 이유가 있어요. <b>내 생각과 가까운 쪽을 눌러요.</b>'}</p>
      <div class="sides">${side('a')}${side('b')}</div><p class="muted" id="pickMsg"></p>` + writeBox('choose_question', a.choose_question) + writeBox('other_side_question', a.other_side_question);
  }
  if(it.type === 'media'){
    body = `<h2>같은 사건, 다른 제목</h2>
      <div class="heads">${(it.headlines||[]).map(h => `<div class="head"><small>${esc(h.source)}</small>${esc(h.title)}</div>`).join('')}</div>
      <div class="panel"><p><b>제목들이 주는 느낌은 어떤가요?</b></p><div class="opts">${(a.feeling_choices||[]).map(c =>
        `<button type="button" class="opt pick-opt ${state.feeling===c?'picked':''}" data-feel="${esc(c)}" aria-pressed="${state.feeling===c}"><span class="pick-mark" aria-hidden="true">${state.feeling===c ? '✔' : ''}</span>${esc(c)}</button>`).join('')}</div></div>` +
      writeBox('why_question', a.why_question) + writeBox('rewrite_question', a.rewrite_question);
  }
  show(bar + body + nav());
  bindWrites();
  if(bindNav) bindNav();
  const re = () => keepScroll(() => VIEWS.step(history.state.params));
  document.querySelectorAll('[data-side]').forEach(b => b.onclick = () => { state.side = b.dataset.side; saveAns(); re(); });
  document.querySelectorAll('[data-feel]').forEach(b => b.onclick = () => { state.feeling = b.dataset.feel; saveAns(); re(); });
  // 찬반·느낌을 고르지 않고 넘어가려 하면 알려 주기 (TV 화면은 함께 이야기하므로 그대로 넘어감)
  const need = it.type === 'debate' ? 'side' : it.type === 'media' ? 'feeling' : '';
  const nx = document.getElementById('next');
  if(need && nx && !tvMode){
    const go4 = nx.onclick;
    nx.onclick = () => {
      if(state[need]) return go4 && go4();
      const box = document.querySelector(need === 'side' ? '.sides' : '.pick-opt');
      if(box){ box.scrollIntoView({behavior:'smooth', block:'center'}); (box.closest('.panel') || box).classList.add('shake'); setTimeout(() => (box.closest('.panel') || box).classList.remove('shake'), 600); }
      const msg = document.getElementById('pickMsg'); if(msg) msg.textContent = '먼저 한쪽을 골라 주세요.';
      else alertPick();
    };
  }
}
function alertPick(){
  const h = document.querySelector('.panel .opts'); if(!h) return;
  let m = document.getElementById('pickMsg2');
  if(!m){ m = document.createElement('p'); m.id = 'pickMsg2'; m.className = 'muted'; h.after(m); }
  m.textContent = '먼저 느낌 하나를 골라 주세요.';
}

function collectAnswers(){
  const it = ITEM, a = it.activity || {};
  const out = [];
  const push = (q, v) => { if(q) out.push({q, a: v || ''}); };
  push('육하원칙', Object.keys(W6).map(k => `${W6[k]}: ${(state.w5||{})[k] || ''}`).join(' / '));
  if(it.type === 'useful'){ push(a.impact_question, state.impact_question); push(a.wonder_question, state.wonder_question); }
  if(it.type === 'debate'){
    const pick = state.side ? a['side_'+state.side].title : '(고르지 않음)';
    push(a.choose_question, `[${pick}] ${state.choose_question||''}`);
    push(a.other_side_question, state.other_side_question);
  }
  if(it.type === 'media'){ push('제목이 주는 느낌', state.feeling); push(a.why_question, state.why_question); push(a.rewrite_question, state.rewrite_question); }
  if(it.career) push(it.career.question, state.career);
  if(it.challenge && state.challenge) push('[도전] ' + it.challenge, state.challenge);
  return out.slice(0, 6);
}
function scores(){
  const it = ITEM;
  const w = (it.words||[]).filter((x,k) => state.words && state.words[k] === x.meaning).length;
  const f = (it.facts_opinions||[]).filter((x,k) => state.fo && state.fo[k] === x.answer).length;
  return {w, wn:(it.words||[]).length, f, fn:(it.facts_opinions||[]).length};
}
function careerBox(){
  const it = ITEM, c = it.career;
  if(!c || !(c.jobs||[]).length) return '';
  const jobs = `<p class="muted">🧑‍🔧 뉴스 속 직업</p><div class="jobs">${c.jobs.map(j => `<div class="job"><b>${esc(j.job)}</b><span>${esc(j.does)}</span></div>`).join('')}</div>`;
  if(tvMode) return `<div class="panel">${jobs}<p><b>${esc(c.question)}</b></p></div>`;
  return `<div class="panel">${jobs}${writeBox('career', c.question, true)}</div>`;
}
function challengeBox(){
  const it = ITEM;
  if(!it.challenge) return '';
  if(tvMode) return `<div class="panel"><p class="muted">더 생각해 보기 (6학년 도전)</p><p><b>${esc(it.challenge)}</b></p></div>`;
  return `<details class="panel" ${state.challenge?'open':''}><summary><b>도전 문항</b> (6학년이나 빨리 끝낸 친구, 선택)</summary>${writeBox('challenge', it.challenge, true)}</details>`;
}
function finishStep(bar, toStep){
  const s = scores();
  if(soloMode){
    show(bar + careerBox() + challengeBox() + `<div class="panel done-card"><div class="medal" aria-hidden="true">☀️</div><h2>오늘의 시사 끝!</h2>
      <p>낱말 ${s.w}/${s.wn} · 사실·의견 ${s.f}/${s.fn}</p><p class="muted">쓴 내용은 선생님께 말로 나눠 보세요.</p>
      <div class="row" style="justify-content:center"><button class="btn ghost" id="prev" type="button">이전</button></div></div>`);
    bindWrites();
    prev.onclick = () => toStep(4);
    return;
  }
  if(tvMode){
    show(bar + careerBox() + challengeBox() + `<div class="panel done-card"><div class="medal" aria-hidden="true">☀️</div><h2>오늘의 시사 끝!</h2>
      <div class="row" style="justify-content:center"><button class="btn ghost" id="prev" type="button">이전</button>
      <button class="btn" id="back" type="button">선생님 화면으로</button></div></div>`);
    prev.onclick = () => toStep(4);
    back.onclick = () => go('teacherHome');
    return;
  }
  const ans = collectAnswers();
  const empty = ans.filter(x => !x.a.trim() || x.a.endsWith('] ')).length;
  show(bar + `<h2>선생님께 보내기</h2>${careerBox()}${challengeBox()}
    <div class="panel"><p>낱말 <b>${s.w}/${s.wn}</b> · 사실·의견 <b>${s.f}/${s.fn}</b></p>
    ${ans.map(x => `<p class="muted">${esc(x.q)}</p><div class="answer">${esc(x.a) || '<i>비어 있어요</i>'}</div>`).join('')}</div>
    ${empty ? `<p class="muted">빈 칸이 ${empty}개 있어요. 그래도 보낼 수 있어요.</p>` : ''}
    <div class="nav"><button class="btn ghost" id="prev" type="button">고치러 가기</button>
    <button class="btn sun" id="send" type="button">${esc(CLASS.name)} 선생님께 보내기</button></div>
    <p class="muted" id="sendMsg"></p>`);
  bindWrites();
  prev.onclick = () => toStep(4);
  send.onclick = () => submit(collectAnswers(), s);
}
async function submit(ans, s){
  send.disabled = true; sendMsg.textContent = '보내는 중…';
  const it = ITEM, OX = b => b ? '○' : '×';
  const wOK = (it.words||[]).map((x,k) => !!(state.words && state.words[k] === x.meaning));
  const fOK = (it.facts_opinions||[]).map((x,k) => !!(state.fo && state.fo[k] === x.answer));
  const detail = {v:1, rank:it.rank, words:wOK, fo:fOK, side:state.side || '', feeling:state.feeling || '', w5:state.w5 || {},
    writes:Object.fromEntries(['impact_question','wonder_question','choose_question','other_side_question','why_question','rewrite_question','career','challenge']
      .filter(k => state[k]).map(k => [k, String(state[k]).slice(0, 500)]))};
  const payload = JSON.stringify({app:'today-news', date:DAY.date, title:`[${it.rank}순위] ${it.title}`, number:STUDENT.number, name:STUDENT.name,
    words_score:`${s.w}/${s.wn} ${wOK.map(OX).join('')}`, fo_score:`${s.f}/${s.fn} ${fOK.map(OX).join('')}`, answers:ans, detail});
  let ok = false;
  try{ const j = await (await fetch(CLASS.url, {method:'POST', body:payload})).json(); ok = !!j.ok; }
  catch(e){ try{ await fetch(CLASS.url, {method:'POST', body:payload, mode:'no-cors'}); ok = true; }catch(e2){} }
  if(!ok){ send.disabled = false; sendMsg.textContent = '보내지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요. (쓴 답은 이 기기에 남아 있어요)'; return; }
  LS.set(`done:${DAY.date}:${ITEM.rank}:${CLASS.url}`, true);
  const days = new Set(LS.get('doneDays', [])); days.add(todayKST()); LS.set('doneDays', [...days].slice(-120));
  go('sent', {}, true);
}
VIEWS.sent = () => {
  const n = streak();
  show(`<div class="panel done-card"><div class="medal" aria-hidden="true">${n>=10?'🏅':n>=5?'⭐':'☀️'}</div>
    <h2>잘 보냈어요!</h2><p>연속 학습 <b>${n}일</b>째예요.${n===5?' 5일 연속 별을 받았어요!':''}${n===10?' 10일 연속 메달을 받았어요!':''}</p>
    <div class="row" style="justify-content:center"><button class="btn ghost" id="back" type="button">처음으로</button></div></div>`);
  back.onclick = () => go('studentHome');
};

/* ───────── 유튜브 (끝나면 추천 영상 대신 덮개) ───────── */
function mountYT(id, onDone){
  const start = () => {
    if(!document.getElementById('yt')) return;
    new YT.Player('yt', {
      host:'https://www.youtube-nocookie.com', videoId:id,
      playerVars:{rel:0, modestbranding:1, playsinline:1, iv_load_policy:3, fs:1},
      events:{onStateChange: e => {
        const cover = document.getElementById('vCover'); if(!cover) return;
        if(e.data === YT.PlayerState.ENDED) cover.hidden = false;
        if(e.data === YT.PlayerState.PLAYING) cover.hidden = true;
      }}
    });
    const ts = document.getElementById('toSheet'); if(ts && onDone) ts.onclick = onDone;
  };
  if(window.YT && window.YT.Player) return start();
  window.onYouTubeIframeAPIReady = start;
  if(!document.getElementById('ytapi')){
    const s = document.createElement('script'); s.id = 'ytapi'; s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { const v = document.querySelector('.video'); if(v) v.outerHTML = `<div class="panel"><p>이 기기에서는 영상이 열리지 않아요. 아래 기사 원문을 봐 주세요.</p></div>`; };
    document.head.appendChild(s);
  }
}
function shuffleSeeded(arr, seed){
  let h = 0; for(const c of seed) h = (h*31 + c.charCodeAt(0)) >>> 0;
  const a = arr.slice();
  for(let i=a.length-1;i>0;i--){ h = (h*1103515245 + 12345) >>> 0; const j = h % (i+1); [a[i],a[j]] = [a[j],a[i]]; }
  return a;
}

/* ───────── 인쇄 (A4 한 장 + 다시 보기 QR) ───────── */
async function qrDataURL(text){
  const tmp = document.getElementById('qrTmp');
  for(let k=0; k<20 && !window.QRCode; k++) await new Promise(r => setTimeout(r, 150));
  if(!window.QRCode) return '';
  tmp.innerHTML = '';
  new QRCode(tmp, {text, width:256, height:256, correctLevel:QRCode.CorrectLevel.M});
  const c = tmp.querySelector('canvas');
  return c ? c.toDataURL('image/png') : '';
}
async function printSheet(it, withAnswers, D = DAY){
  const art = srcOf(it, teacherSrc(it, D)) === 'article';
  const a = it.activity || {}, t = it.teacher || {};
  const lines = n => Array.from({length:n}, () => '<div class="lines"></div>').join('');
  const L3 = {who:'누가', what:'무엇을', why:'왜'};
  const qr = await qrDataURL(reviewLink(it, D));
  let act = '';
  if(it.type === 'useful') act = `<b class="t">③ 나와 어떤 관계가 있을까?</b>
      <p class="q">✏️ ${esc(a.impact_question)}</p>${lines(2)}<p class="q">✏️ ${esc(a.wonder_question)}</p>${lines(2)}`;
  if(it.type === 'debate') act = `<b class="t">③ ${esc(a.issue)}</b>
      <p class="small">내 생각과 가까운 쪽 네모에 ✔ 하세요.</p>
      <div class="two">${['a','b'].map(s => `<div class="side-p"><span class="pbox"></span><b>${esc(a['side_'+s].title)}</b><br>${(a['side_'+s].reasons||[]).map(esc).join(' ')}</div>`).join('')}</div>
      <p class="q">✏️ ${esc(a.choose_question)}</p>${lines(2)}<p class="q">✏️ ${esc(a.other_side_question)}</p>${lines(2)}`;
  if(it.type === 'media') act = `<b class="t">③ 같은 사건, 다른 제목</b>
      <table>${(it.headlines||[]).map(h => `<tr><td style="width:20%">${esc(h.source)}</td><td>${esc(h.title)}</td></tr>`).join('')}</table>
      <p>제목들의 느낌 하나에 ✔ 하세요: ${(a.feeling_choices||[]).map(c => `<span class="pbox sm"></span>${esc(c)}`).join('　')}</p>
      <p class="q">✏️ ${esc(a.why_question)}</p>${lines(2)}<p class="q">✏️ ${esc(a.rewrite_question)}</p>${lines(2)}`;
  let html = `${art ? `<div class="art-page"><h1>${esc(it.title)}</h1>
      <div class="meta"><span>오늘의 시사 · ${esc(D.date)} · 읽기 자료</span><span>읽고 뒷면 학습지를 풀어요</span></div>${articleHTML(it, true)}</div><div class="pb"></div>` : ''}<div class="ws">${qr ? `<div class="qr"><img src="${qr}" alt="">${art ? '기사 다시 읽기' : '뉴스 다시 보기'}</div>` : ''}<h1>${esc(it.title)}</h1>
    <div class="meta"><span>오늘의 시사 · ${esc(D.date)} · 출처 ${esc(it.source)} (새로 쓴 요약, AI 생성)</span><span>____학년 ____번 이름: ________</span></div>
    <div class="box" style="clear:both"><b class="t">① 오늘의 낱말 — 알맞은 뜻에 ○ 하세요</b>
      <table>${(it.words||[]).map(w => `<tr><td style="width:16%"><b>${esc(w.word)}</b></td><td>${shuffleSeeded([w.meaning,...(w.wrong||[])], D.date+w.word).map(o=>`(　) ${esc(o)}`).join('　　')}</td></tr>`).join('')}</table></div>
    <div class="box"><b class="t">② 읽고 채우기</b><p>${(it.summary||[]).map(esc).join(' ')}</p>
      <table class="w3"><tr>${Object.values(L3).map(v=>`<th>${v}</th>`).join('')}</tr><tr>${Object.keys(L3).map(()=>'<td></td>').join('')}</tr></table>
      <p class="small">기사에 없으면 '기사에 없음'이라고 써요.</p></div>
    <div class="box">${act}</div>
    <div class="box"><b class="t">④ 사실이면 '사', 의견이면 '의'</b>
      <table>${(it.facts_opinions||[]).map(f=>`<tr><td>${esc(f.sentence)}</td><td style="width:14mm"></td></tr>`).join('')}</table></div>
    ${it.career ? `<div class="box"><b class="t">⑤ 뉴스 속 직업</b>
      <p>${it.career.jobs.map(j => `<b>${esc(j.job)}</b>: ${esc(j.does)}`).join('　/　')}</p>
      <p class="q">✏️ ${esc(it.career.question)}</p>${lines(2)}</div>` : ''}</div>`;
  if(withAnswers){
    html += `<div class="pb"></div><h1>정답과 예시 답안</h1>
      <div class="box"><b class="t">낱말</b>${(it.words||[]).map(w=>`<p>${esc(w.word)}: ${esc(w.meaning)}</p>`).join('')}</div>
      <div class="box"><b class="t">육하원칙</b><table><tr>${Object.values(W6).map(v=>`<th>${v}</th>`).join('')}</tr><tr>${Object.keys(W6).map(k=>`<td>${esc((it.five_w||{})[k])}</td>`).join('')}</tr></table></div>
      <div class="box"><b class="t">사실·의견</b>${(it.facts_opinions||[]).map(f=>`<p>${esc(f.sentence)} → <b>${esc(f.answer)}</b> (${esc(f.reason)})</p>`).join('')}</div>
      <div class="box"><b class="t">예시 답안</b>${Object.entries(t.sample_answers||{}).map(([k,v])=>`<p><b>${esc(questionLabel(it,k))}</b><br>${esc(v)}</p>`).join('')}</div>
      <div class="box"><b class="t">더 물어볼 질문 · 주의할 점</b>${(t.extra_questions||[]).map(q=>`<p>· ${esc(q)}</p>`).join('')}${(t.cautions||[]).map(q=>`<p>※ ${esc(q)}</p>`).join('')}</div>
      <div class="box"><b class="t">교과 연계</b>${(it.curriculum||[]).map(c=>`<p>${esc(c)}</p>`).join('')}</div>`;
  }
  const pr = document.getElementById('print');
  pr.style.zoom = '';
  pr.innerHTML = html;
  // 내용이 길어 첫 장을 넘으면 글자·칸을 조금씩 줄여 A4 한 장에 맞춤 (정답 포함 인쇄는 두 장이라 첫 장만 맞춤)
  pr.classList.add('measure');
  const pxPerMm = 96 / 25.4, pageMm = 271;
  const h = pr.querySelector('.ws').offsetHeight / pxPerMm;   // 학습지 한 장만 재서 맞춤
  pr.classList.remove('measure');
  if(h > pageMm) pr.style.zoom = Math.max(0.78, pageMm / h).toFixed(3);
  setTimeout(() => window.print(), 150);
}

/* ───────── 지난 학습지 ───────── */
VIEWS.archive = () => {
  const list = INDEX.filter(e => !e.hidden);
  show(`<h2>지난 학습지</h2>${list.length ? `<ul class="archive">${list.map(e => `<li><a href="?date=${e.date}${CLASS ? '&u='+encodeURIComponent(CLASS.url)+'&n='+encodeURIComponent(CLASS.name) : ''}">${e.date}</a> · ${esc((e.titles||[e.title]).join(' / '))}</li>`).join('')}</ul>` : '<p class="muted">아직 쌓인 학습지가 없어요.</p>'}`);
};

/* ───────── 시작 ───────── */
async function boot(){
  try{
    try{ INDEX = await getJSON('data/index.json'); }catch(e){ INDEX = []; }
    try{ GEN = await getJSON('config.json'); }catch(e){ GEN = {}; }
    DAY = normalize(await getJSON(qs.get('date') ? `data/archive/${qs.get('date')}.json` : 'data/today.json'));
  }catch(e){ show(`<h2>학습지를 불러오지 못했어요</h2><p>잠시 뒤 새로고침해 주세요. 계속 안 되면 선생님께 알려 주세요.</p>`); return; }
  LATEST = DAY;
  setStamp(DAY.date);
  document.getElementById('brandTitle').textContent = CFG.SITE_TITLE || '오늘의 시사';

  // 학습지 QR로 들어온 '다시 보기'
  if(qs.get('v') && qs.get('r')) return go('review', {r:Number(qs.get('r')), a: qs.get('a') ? 1 : 0}, true);
  // 반 없이 선생님 QR로 들어온 '혼자 풀기'
  if(qs.get('solo') && qs.get('r')) return go('soloHome', {r:Number(qs.get('r'))}, true);

  // 학생 링크(QR)로 들어온 경우
  const c = qs.get('c'), u = qs.get('u');
  if(u && SHEET_RE.test(u)){
    CLASS = {url:u, name:qs.get('n') || '우리 반', code:(c || '').toUpperCase()}; LS.set('class', CLASS);
  } else if(c && CFG.REGISTRY_URL){
    const saved = LS.get('class', null);
    if(saved && saved.code === c.toUpperCase()) CLASS = saved;
    else if(!(await lookupCode(c.toUpperCase()))){ show(`<h2>반을 찾지 못했어요</h2><p>선생님께 새 링크를 받아 주세요.</p>`); return; }
  }
  if(CLASS){
    const st = LS.get('student', null);
    if(st && st.number && st.name){ STUDENT = st; return go('studentHome', {}, true); }
    return go('nameEntry', {}, true);
  }
  if(DAY.hidden && !qs.get('date')) return hiddenDay();
  go('home', {}, true);
}
boot();
})();
