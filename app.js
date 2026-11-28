import {id, dateKey, localDate, shiftDay, hm, clock, eventMoments, eventsOn,
  availableSlots, newData, normalize, writeIcs, fromIcs, overlap} from "./model.js";

const [layout, guide] = await Promise.all([
  fetch("./ui-layout.json").then(response => response.json()),
  fetch("./tailscale-setup.md").then(response => response.text()),
]);
const icons = {
  "book-open-text":"阅读","briefcase-business":"工作","calculator":"计算","dumbbell":"运动",
  "shopping-basket":"采买","stethoscope":"健康","utensils":"用餐","train-front":"通勤",
  "laptop":"电脑","coffee":"休息","music":"音乐","house":"居家","plane":"旅行",
  "shopping-cart":"购物","gamepad-2":"游戏","languages":"外语","target":"目标",
  "file-text":"文件","calendar-clock":"预约","circle-check":"完成",
};
const $ = selector => document.querySelector(selector);
const app = $("#app"), editor = $("#editor");
const mobile = matchMedia("(max-width:"+ (layout.responsive.breakpointPx-1) +"px)");
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const saveLocal = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const prefs = {...{theme:"iris",address:"",defaultSession:"home",monthMode:"compact"},...read("pp.settings",{})};
const savePrefs = () => saveLocal("pp.settings",prefs);
let data = newData(), mode = null, revision = 0, secret = "", homeAddress = "", page = "today", module = "planner";
let day = dateKey(), monthDate = day, calendarMode = "week", tagFilter = "", planFilter = "", planSort = "due";
let planKind = "task", moduleMenu = false, saving = false, noteDraft = null, templateDraft = null, options = new Map();
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const button = (label, action, args="", style="") => '<button type="button" class="'+style+'" data-action="'+action+'" data-id="'+esc(args)+'">'+esc(label)+'</button>';
const check = bool => bool ? " checked" : "";
const selected = bool => bool ? " selected" : "";
const title = name => "<h1>"+esc(name)+"</h1>";
const field = (name,label,value="",type="text",extra="") =>
  '<label>'+esc(label)+'<input name="'+name+'" type="'+type+'" value="'+esc(value)+'" '+extra+'></label>';
const select = (name,label,choices,value) => '<label>'+esc(label)+'<select name="'+name+'">'+choices.map(([key,text])=>
  '<option value="'+esc(key)+'"'+selected(key===value)+'>'+esc(text)+'</option>').join("")+"</select></label>";
const icon = name => icons[name] ? '<img class="icon" src="./assets/icons/'+name+'.svg" alt="">' : "";
const shortDay = value => new Intl.DateTimeFormat("zh-CN",{month:"numeric",day:"numeric",weekday:"short"}).format(localDate(value));
const get = (kind, key) => data[kind].find(item=>item.id===key);
const untagged = {name:"",tone:"external"};
const tag = key => get("tags",key) || untagged;
const hex = value => /^#[\da-f]{6}$/i.test(value) ? value : "";

function tagStyle(key) {
  const value = tag(key), tone = layout.tokens.tags[value.tone] || layout.tokens.tags.external;
  return '--tag-ink:'+tone.ink+';--tag-bg:'+tone.background+';--tag-accent:'+(hex(value.color) || tone.accent);
}
function tagChip(key) {
  return key && get("tags",key) ? '<span class="chip" style="'+tagStyle(key)+'">'+esc(tag(key).name)+'</span>' : "";
}
function timestamp() {
  return new Date().toISOString();
}
function notice(message) {
  $("#notice").textContent = message;
  clearTimeout(notice.timer);
  notice.timer = setTimeout(()=>$("#notice").textContent="",4600);
}
function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}
function setTheme() {
  const theme = layout.tokens.themes[prefs.theme] || layout.tokens.themes.iris;
  for (const [key,value] of Object.entries(theme)) if (hex(value)) document.documentElement.style.setProperty("--"+key,value);
  document.querySelector('meta[name="theme-color"]').content = theme.accent;
}
function syncViewport() {
  document.documentElement.toggleAttribute("data-mobile",mobile.matches);
}
mobile.addEventListener("change",syncViewport);
syncViewport();
setTheme();

function endpoint(path, address=homeAddress || prefs.address) {
  const url = new URL(address || location.origin);
  if (url.protocol !== "https:" && !(url.protocol==="http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname))) {
    throw new Error("请使用 Tailscale HTTPS 地址，或本机 http://127.0.0.1 地址");
  }
  if (url.username || url.password) throw new Error("网址不能包含凭据");
  return new URL(path,url.origin);
}
async function api(path, options={}) {
  const response = await fetch(endpoint(path,options.address),{
    method:options.body?"POST":"GET",cache:"no-store",
    headers:{...(options.anonymous?{}:{Authorization:"Bearer "+secret}),...(options.body?{"Content-Type":"application/json"}:{})},
    body:options.body ? JSON.stringify(options.body):undefined,
  });
  if (!response.ok) {
    if (response.status===401) throw new Error("访问密钥无效");
    if (response.status===409) throw new Error("另一设备已修改数据，请重新进入家中会话后重试");
    const error = await response.json().catch(()=>({}));
    throw new Error(error.error || `连接失败（${response.status}）`);
  }
  return response.json();
}
async function commit(update) {
  if (saving) throw new Error("上一条修改正在保存");
  const next = structuredClone(data);
  update(next);
  saving = true;
  try {
    if (mode === "home") {
      revision = (await api("/api/state",{body:{revision,data:next}})).revision;
    } else {
      saveLocal("pp.data",next);
    }
    data=next;
  } finally { saving=false; }
}
function saveRecord(next, kind, entry) {
  const index = next[kind].findIndex(item=>item.id===entry.id);
  if (index===-1) next[kind].push(entry);
  else next[kind][index]=entry;
}
function goto(view) {
  page=view;
  moduleMenu=false;
  if (view==="notes") module="notes";
  if (["today","plans","calendar","review","templates","tags","sources","export"].includes(view)) module="planner";
  render();
  window.scrollTo(0,0);
}
function start(modeName) {
  mode=modeName;
  if (mode==="local") {
    try { data=normalize(read("pp.data",newData())); } catch { data=newData(); }
  }
  goto("today");
}
function nav() {
  const tabs = module==="planner" ? [["today","今日"],["plans","计划"],["calendar","日历"],["settings","设置"]] : [["notes","列表"],["settings","设置"]];
  return tabs.map(([key,label])=>'<button type="button" data-action="page" data-id="'+key+'"'+(page===key?' aria-current="page"':'')+'>'+label+'</button>').join("");
}
function shell(content) {
  const editingNote = page==="note-editor";
  return '<div class="shell '+(editingNote?"note-full":"")+'"><header class="header">'+
    '<button class="module" type="button" data-action="modules" aria-expanded="'+moduleMenu+'">'+(module==="notes"?"备忘录":"时间管理")+' ▾</button>'+
    (moduleMenu?'<div class="module-menu">'+button("时间管理","page","today")+button("备忘录","page","notes")+'</div>':"")+
    '<nav class="nav" aria-label="当前模块">'+nav()+'</nav><span class="session-state">'+(mode==="home"?"家中会话":"仅当前设备")+
    '</span></header><main class="content">'+content+'</main>'+
    '<form class="command-bar" id="command"><input name="query" placeholder="例如：只看学习日程" aria-label="自然语言操作" required><button class="primary">执行</button></form>'+
    '<nav class="nav mobile-nav" aria-label="当前模块">'+nav()+'</nav></div>';
}
function startup() {
  const chooseHome = prefs.address && prefs.defaultSession==="home";
  app.innerHTML = '<div class="shell"><header class="header"><strong>个人规划</strong></header><main class="content stack">'+
    title("选择本次会话")+'<p class="muted">所有模块共用你选中的数据来源。</p><div class="cols equal"><section class="panel stack"><h2>与家中同步</h2>'+
    '<form id="home-form" class="stack">'+field("address","Tailscale 服务地址",prefs.address,"url",'required placeholder="https://你的设备.ts.net"')+
    field("key","访问密钥","","password","required")+'<button class="'+(chooseHome?"primary":"")+'">进入家中会话</button></form></section>'+
    '<section class="panel stack"><h2>仅当前设备</h2><p>使用这个浏览器的数据，可离线记事。</p>'+button("进入本机会话","start-local","",chooseHome?"quiet":"primary")+'</section></div>'+
    '<details><summary>Tailscale 连接教程</summary>'+guideContent()+'</details></main></div>';
}
const dayControl = (key,action) => button("‹",action,"-1")+ '<strong>'+esc(shortDay(key))+'</strong>'+button("›",action,"1");
function agenda(events, compact=false) {
  if (!events.length) return '<p class="empty">这一天还没有日程。</p>';
  const now = +new Date();
  const current = day === dateKey() && !compact;
  const active = current && events.some(item=>!item.allDay && +eventMoments(item).start<=now && now<+eventMoments(item).end);
  const nextIndex = current && !active ? events.findIndex(item=>!item.allDay && now<+eventMoments(item).start) : -1;
  const lastTimed = events.findLastIndex(item=>!item.allDay);
  return '<div class="agenda">'+events.map((item,i)=>{
    const {start,end}=eventMoments(item);
    const activeItem=active && !item.allDay && +start<=now && now<+end;
    const time=item.allDay?"全天":item.date<day?"延续":item.start+"–"+item.end;
    return '<article data-event-id="'+esc(item.id)+'" class="event-row '+(activeItem?"now-active":i===nextIndex?"now-between":current&&!active&&nextIndex===-1&&i===lastTimed?"now-after":"")+'">'+
      '<div class="event-time"><span class="mobile-only inline">'+esc(item.allDay||item.date<day?time:item.start)+'</span>'+
      '<span class="plan-meta">'+esc(time)+'</span></div><div class="event-body" style="'+tagStyle(item.tag)+'">'+
      '<label title="完成"><input data-complete="'+esc(item.id)+'" type="checkbox" aria-label="完成 '+esc(item.title)+'"'+check(item.completedAt)+'</label>'+
      '<button type="button" class="plain" data-action="edit-event" data-id="'+esc(item.id)+'">'+icon(item.icon)+esc(item.title)+'</button>'+
      (item.reminder?.enabled?'<span title="同步到 Apple 提醒事项" class="chip">提醒</span>':"")+
      tagChip(item.tag)+(item.source && !item.tag?'<span class="chip">外部</span>':"")+'</div></article>';
  }).join("")+'</div>';
}
function tagSelect(action,value=tagFilter) {
  return '<label class="muted">标签 <select data-change="'+action+'" aria-label="按标签筛选"><option value="">全部</option>'+
    data.tags.map(item=>'<option value="'+esc(item.id)+'"'+selected(item.id===value)+'>'+esc(item.name)+'</option>').join("")+'</select></label>';
}
const filterEvents = events => events.filter(item=>!tagFilter || item.tags?.includes(tagFilter) || item.tag===tagFilter);
function today() {
  const events = filterEvents(eventsOn(data.events,day));
  const planned = new Set(data.events.map(item=>item.planId).filter(Boolean));
  const pending = data.plans.filter(item=>!item.done && item.kind!=="goal" && !planned.has(item.id)).slice(0,10);
  return title("今日")+'<div class="toolbar">'+dayControl(day,"day")+button("今天","today-date")+tagSelect("tag-filter")+
    button("日模板","page","templates","quiet")+button("每日回顾","page","review","quiet")+button("＋ 新建日程","edit-event","","primary")+
    '</div><div class="cols"><section><h2>当天时间表</h2>'+agenda(events)+'</section><section><h2>待排任务</h2>'+
    (pending.map(item=>'<div class="data-row"><div><strong>'+esc(item.title)+'</strong><p class="muted">'+esc(item.minutes||30)+' 分钟</p></div>'+button("安排","schedule-plan",item.id)+'</div>').join("")||
      '<p class="empty">在计划列表添加待办后，可以从这里安排它。</p>')+
    '<div class="toolbar">'+button("＋ 新建计划","edit-plan","","quiet")+'</div></section></div>';
}
function priority(value) {
  const number = Number(value ?? 50);
  const names={75:"高",50:"中",25:"低"};
  return '<span class="priority '+(number>=75?"high":number>=50?"medium":"low")+'" title="优先级 '+esc(number)+'">'+esc(names[number]||number)+'</span>';
}
function plans() {
  const scheduled = new Set(data.events.map(item=>item.planId));
  const visible = data.plans.filter(item=>(item.kind||"task")===planKind && (!tagFilter||item.tag===tagFilter||item.tags?.includes(tagFilter)) &&
    (!planFilter || (planFilter==="overdue"&&!item.done&&item.due&&item.due<dateKey()) || (planFilter==="pending"&&!item.done&&!scheduled.has(item.id))))
    .sort((a,b)=>planSort==="priority" ? Number(b.priority ?? 50)-Number(a.priority ?? 50) : (a.due||"9999").localeCompare(b.due||"9999"));
  const rows = visible.map(item=>'<article class="plan-row" style="'+tagStyle(item.tag)+'"><div class="plan-title"><input data-plan-done="'+esc(item.id)+
    '" type="checkbox" aria-label="完成 '+esc(item.title)+'"'+check(item.done)+'><button type="button" class="plain" data-action="edit-plan" data-id="'+esc(item.id)+'">'+icon(item.icon)+esc(item.title)+
    '</button><small class="mobile-only muted">'+esc([tag(item.tag).name,item.due,item.minutes?item.minutes+" 分钟":""].filter(Boolean).join(" · "))+'</small></div><span class="plan-meta">'+tagChip(item.tag)+
    '</span><span class="plan-meta muted">'+esc(item.due||"无截止日")+'</span><span class="plan-meta muted">'+esc(item.minutes||30)+' 分钟</span>'+priority(item.priority)+button("安排","schedule-plan",item.id)+'</article>');
  return title("计划")+'<div class="toolbar">'+[["task","待办"],["goal","长期目标"],["inbox","收件箱"]].map(([key,label])=>button(label,"plan-kind",key,planKind===key?"quiet":"")).join("")+
    tagSelect("tag-filter")+'<select aria-label="状态筛选" data-change="plan-filter">'+[["","全部状态"],["overdue","已逾期／延期"],["pending","未安排"]].map(([key,label])=>
    '<option value="'+key+'"'+selected(key===planFilter)+'>'+label+'</option>').join("")+'</select><select aria-label="排序" data-change="plan-sort"><option value="due"'+selected(planSort==="due")+'>按截止日</option><option value="priority"'+
    selected(planSort==="priority")+'>按优先级</option></select>'+button("＋ 新建","edit-plan","","primary")+'</div><div class="small-stack">'+
    (rows.join("")||'<p class="empty">没有符合筛选条件的计划。</p>')+'</div>';
}

function calendar() {
  const weekStart = shiftDay(monthDate,-((localDate(monthDate).getDay()+6)%7));
  const monthStart=monthDate.slice(0,8)+"01";
  const gridStart=shiftDay(monthStart,-((localDate(monthStart).getDay()+6)%7));
  const calEvents = value => filterEvents(eventsOn(data.events,value)).filter(item=>calendarMode!=="month"||tag(item.tag).month!==false);
  const calButton = item => '<button class="cal-item" type="button" data-action="edit-event" data-id="'+esc(item.id)+'" style="'+tagStyle(item.tag)+'">'+esc((item.allDay?"":item.start+" ")+item.title)+'</button>';
  const tools = '<div class="toolbar">'+dayControl(monthDate,"calendar-date")+button("今天","calendar-today")+
    button("周","cal-mode","week",calendarMode==="week"?"quiet":"")+button("月","cal-mode","month",calendarMode==="month"?"quiet":"")+
    (calendarMode==="month"?button("简洁","month-mode","compact",prefs.monthMode==="compact"?"quiet":"")+button("详情","month-mode","detailed",prefs.monthMode==="detailed"?"quiet":""):"")+
    tagSelect("tag-filter")+button("日历来源","page","sources")+button("标签管理","page","tags")+button("导出","page","export","quiet")+'</div>';
  if (calendarMode==="week") {
    return title("周历")+tools+'<div class="week">'+Array.from({length:7},(_,i)=>shiftDay(weekStart,i)).map(value=>{
      const items=calEvents(value);
      return '<section class="week-day"><strong>'+esc(shortDay(value))+'</strong>'+(items.length?items.map(calButton).join(""):'<span class="cal-empty muted">空闲</span>')+'</section>';
    }).join("")+'</div>';
  }
  const cells=Array.from({length:42},(_,i)=>shiftDay(gridStart,i)).map(value=>{
    const items=calEvents(value), month=monthDate.slice(0,7);
    const displays=prefs.monthMode==="compact" ? '<span class="dots">'+items.slice(0,5).map(item=>'<i style="'+tagStyle(item.tag)+'"></i>').join("")+'</span>' :
      items.slice(0,2).map(item=>'<span class="cal-item" style="'+tagStyle(item.tag)+'">'+esc(item.title)+'</span>').join("")+
      (items.length>2?'<small>+'+(items.length-2)+'</small>':"");
    return '<button type="button" class="month-day '+(value.startsWith(month)?"":"outside")+'" data-action="select-day" data-id="'+value+
      '" aria-label="'+value+'，'+items.length+' 项" aria-pressed="'+(value===day)+'"><strong>'+Number(value.slice(-2))+'</strong>'+displays+'</button>';
  }).join("");
  return title(monthDate.slice(0,7).replace("-"," 年 ")+" 月")+tools+'<div class="month-grid">'+"一二三四五六日".split("").map(x=>'<span class="month-label">'+x+'</span>').join("")+cells+
    '</div><div class="toolbar"><h2>'+esc(shortDay(day))+'</h2>'+button("查看今日排程","page","today")+'</div>'+agenda(calEvents(day),true);
}

function textPreview(html) {
  const body = new DOMParser().parseFromString(String(html||""),"text/html").body;
  return body.textContent.replace(/\s+/g," ").trim();
}
function cleanNote(html) {
  const doc = new DOMParser().parseFromString(html,"text/html");
  const allowed = new Set(["P","DIV","BR","STRONG","B","I","EM","U","H2","H3","UL","LI","SPAN","FONT"]);
  for (const el of [...doc.body.querySelectorAll("*")].reverse()) {
    if (/^(SCRIPT|STYLE|IFRAME|OBJECT|SVG|MATH)$/.test(el.tagName)) { el.remove(); continue; }
    if (!allowed.has(el.tagName)) { el.replaceWith(...el.childNodes); continue; }
    const color=el.style.color||el.getAttribute("color");
    const size=el.style.fontSize;
    const fontSize=el.getAttribute("size");
    for (const attr of [...el.attributes]) el.removeAttribute(attr.name);
    if (color && /^(#[\da-f]{3,8}|rgba?\([\d., %]+\))$/i.test(color)) el.style.color=color;
    if (size && /^(1[0-9]|2[0-8])px$/.test(size)) el.style.fontSize=size;
    if (el.tagName==="FONT" && /^[2-5]$/.test(fontSize||"")) el.setAttribute("size",fontSize);
  }
  return doc.body.innerHTML;
}
const noteName = item => item.title || textPreview(item.body).slice(0,26) || "未命名备忘录";
function notes() {
  return title("备忘录")+'<div class="toolbar"><input id="note-search" type="search" placeholder="搜索标题或正文" aria-label="搜索备忘录">'+button("＋ 新建备忘录","edit-note","","primary")+
    '</div><div id="note-rows">'+noteRows("")+'</div>';
}
function noteRows(query) {
  const items=[...data.notes].sort((a,b)=>(b.updated||"").localeCompare(a.updated||""))
    .filter(item=>(noteName(item)+" "+textPreview(item.body)).toLowerCase().includes(query.toLowerCase()));
  return items.map(item=>'<article class="note-row"><div><button type="button" class="plain" data-action="edit-note" data-id="'+esc(item.id)+'">'+esc(noteName(item))+
    '</button><p class="muted">'+esc(textPreview(item.body).slice(0,95))+'</p></div>'+button("关联记录","note-backlinks",item.id)+'</article>').join("")||
    '<p class="empty">没有匹配的备忘录。</p>';
}
function noteEditor() {
  return '<form class="full-note" id="note-form"><div class="note-edit-top">'+button("返回","close-note")+
    '<button class="primary">完成</button></div><div class="note-title">'+field("title","标题",noteDraft.title)+'</div>'+
    '<div class="note-format" aria-label="文字格式">'+[["bold","B"],["italic","I"],["underline","U"],["insertUnorderedList","项目符号"],
      ["heading","小标题"],["paragraph","正文"]].map(([action,label])=>button(label,"format-note",action)).join("")+
    '<select data-change="note-size" aria-label="字号"><option>字号</option><option value="2">小</option><option value="3">标准</option><option value="5">大</option></select>'+
    '<label>颜色 <input type="color" aria-label="文字颜色" data-change="note-color" value="#5231c7"></label></div>'+
    '<div class="note-body" id="note-body" role="textbox" aria-label="备忘录正文" aria-multiline="true" contenteditable="true">'+cleanNote(noteDraft.body||"")+
    '</div><div class="note-links toolbar">'+button("关联记录","note-backlinks",noteDraft.id)+button("删除备忘录","remove-note",noteDraft.id,"danger")+'</div></form>';
}

function guideContent() {
  return '<div class="settings-doc">'+esc(guide.replace(/^#{1,3} /gm,"").replaceAll("`",""))+
    '</div><p><a href="./tailscale-setup.md" target="_blank" rel="noopener">打开完整教程</a></p>';
}
function settings() {
  const themeOptions=Object.entries(layout.tokens.themes).map(([key,value])=>'<button type="button" data-action="theme" data-id="'+key+
    '" aria-pressed="'+(prefs.theme===key)+'"><span class="swatch" style="--sample:'+value.accent+'"></span>'+esc(value.label)+'</button>').join("");
  const onlyHome = mode==="home"?'<p class="muted">在家中服务设置提醒同步密钥后，用 iPhone 快捷指令读取专用数据源。</p>'+
    '<p><code>'+esc(endpoint("/api/reminders"))+'</code></p>':'<p class="muted">家中会话可以把勾选的日程交给 iPhone 快捷指令同步。</p>';
  return '<div class="stack">'+title("设置")+'<section class="panel stack"><h2>家中连接</h2><form id="connection-form" class="stack">'+
    field("address","Tailscale HTTPS 地址",prefs.address,"url")+'<div class="row"><button name="intent" value="save" class="primary">保存地址</button><button name="intent" value="test">测试连接</button></div></form>'+
    '<label>下次预选 <select data-change="default-session"><option value="home"'+selected(prefs.defaultSession==="home")+'>与家中同步</option><option value="local"'+selected(prefs.defaultSession==="local")+'>仅当前设备</option></select></label>'+
    '<div>'+button("结束并切换会话","end-session")+'</div><details><summary>如何连接 Tailscale</summary>'+guideContent()+'</details></section>'+
    '<section class="panel stack"><h2>主题颜色</h2><div class="theme-options">'+themeOptions+'</div></section>'+
    '<section class="panel stack"><h2>Apple 提醒事项</h2>'+onlyHome+'<p><a href="./reminders-setup.md" target="_blank" rel="noopener">查看 iPhone 快捷指令配置</a></p></section>'+
    '<section class="panel stack"><h2>会话数据</h2><div class="row">'+button("导出 JSON 备份","backup")+
    '<label>从 JSON 恢复<input type="file" accept=".json,application/json" id="restore"></label></div></section></div>';
}

function tags() {
  return title("共享标签")+'<div class="toolbar">'+button("＋ 新建标签","edit-tag","","primary")+'</div>'+
    data.tags.map(item=>'<div class="data-row"><div>'+tagChip(item.id)+' <small class="muted">'+data.events.filter(e=>e.tags?.includes(item.id)||e.tag===item.id).length+
      ' 日程 · '+data.plans.filter(p=>p.tags?.includes(item.id)||p.tag===item.id).length+' 计划 · 月历'+(item.month?"显示":"隐藏")+
      '</small></div>'+button("编辑","edit-tag",item.id)+'</div>').join("");
}
function sources() {
  return '<div class="stack">'+title("日历来源")+'<section class="panel stack"><h2>导入 .ics</h2><label>选择日历文件<input id="import-ics" type="file" accept=".ics,text/calendar"></label></section>'+
    '<form class="panel stack" id="feed-form"><h2>订阅日历</h2>'+field("name","名称")+
    field("url","HTTPS 或 webcal 网址","","text","required")+'<div><button class="primary">新增订阅并刷新</button></div></form>'+
    data.feeds.map(feed=>'<div class="data-row"><strong>'+esc(feed.name)+'</strong><div class="row">'+button("刷新","refresh-feed",feed.id)+button("移除","remove-feed",feed.id,"danger")+'</div></div>').join("")+
    '</div>';
}
function exportView() {
  return '<form class="stack" id="export-form">'+title("日历导出")+
    '<div class="form-grid">'+field("from","开始日期","","date")+field("until","结束日期","","date")+'</div>'+
    '<fieldset><legend>按标签匹配任意一项</legend><div class="row">'+data.tags.map(item=>'<label class="checkbox"><input type="checkbox" name="tags" value="'+esc(item.id)+'">'+tagChip(item.id)+'</label>').join("")+
    '<label class="checkbox"><input type="checkbox" name="tags" value="untagged">无标签</label></div></fieldset>'+
    '<label class="checkbox"><input type="checkbox" name="external">包括外部来源</label><div id="export-count" class="panel"></div>'+
    '<div class="row"><button class="primary" name="intent" value="download">下载 .ics</button><button name="intent" value="subscribe" '+(mode==="home"?"":"disabled")+'>生成 Apple 订阅链接</button></div>'+
    (mode==="local"?'<p class="muted">持续订阅在家中会话中可用。</p>':"")+'</form>';
}
function exportFilter(form) {
  const fields=new FormData(form), tags=fields.getAll("tags");
  const external=fields.has("external");
  const range = {from:fields.get("from"),until:fields.get("until")};
  const matching=data.events.filter(e=>(external||!e.source)&&(!tags.length||tags.some(key=>key==="untagged"?(!e.tag&&!e.tags?.length):e.tag===key||e.tags?.includes(key))));
  return {tags,external,list:matching.filter(e=>(!range.from||e.date>=range.from)&&(!range.until||e.date<=range.until))};
}
function showExportCount() {
  const form=$("#export-form");
  if (form) {
    const items=exportFilter(form).list;
    $("#export-count").innerHTML='<strong>匹配 '+items.length+' 项</strong>'+items.slice(0,5).map(e=>'<p>'+esc(e.date)+'　'+esc(e.title)+'</p>').join("");
  }
}
function review() {
  const now=+new Date(), events=eventsOn(data.events,day).filter(e=>!e.source);
  const completed=events.filter(e=>e.completedAt);
  const late=completed.filter(e=>+new Date(e.completedAt)>+eventMoments(e).end).length;
  const missed=events.filter(e=>!e.completedAt&&+eventMoments(e).end<now).length;
  const rate=events.length?Math.round(100*completed.length/events.length):0;
  return '<div class="stack">'+title("每日回顾")+'<div class="row">'+dayControl(day,"day")+'</div><div class="panel stack"><h2>今日完成率 '+rate+'%</h2><progress value="'+rate+'" max="100"></progress><p>'+
    completed.length+' / '+events.length+' 项完成 · '+(completed.length-late)+' 项按时完成</p></div><div class="panel"><h2>未按计划 '+(late+missed)+' 项</h2><p>晚完成 '+late+' 项 · 已过时段 '+missed+' 项 · 仍可安排 '+(events.length-completed.length-missed)+' 项</p></div></div>';
}
function templates() {
  return '<div class="stack">'+title("日模板")+'<div class="row">'+button("＋ 新建模板","new-template","","primary")+button("从当天保存模板","template-from-day")+'</div>'+
    data.templates.map(item=>'<div class="data-row"><strong>'+esc(item.title)+'</strong><div class="row">'+button("编辑","edit-template",item.id)+button("套用","apply-template",item.id,"quiet")+'</div></div>').join("")+
    (data.templates.length?"":'<p class="empty">可以先排好一天，再把它存为模板。</p>')+'</div>';
}

const views={today,plans,calendar,notes,"note-editor":noteEditor,settings,tags,sources,export:exportView,review,templates};
function render() {
  if (!mode) { startup(); return; }
  app.innerHTML=shell(views[page]());
  showExportCount();
}

const dialogForm = (kind,heading,body,extra="") => '<form data-form="'+kind+'">'+title(heading)+body+
  '<div class="submit-bar">'+extra+button("取消","close-dialog")+'<button class="primary">保存</button></div></form>';
function dialog(content) {
  editor.innerHTML=content;
  if (!editor.open) editor.showModal();
}
const tagChoices = () => [["","无标签"],...data.tags.map(item=>[item.id,item.name])];
function tagFields(item) {
  return select("tag","主标签",tagChoices(),item.tag||"")+'<details><summary>其他标签</summary><div class="row">'+
    data.tags.map(tag=>'<label class="checkbox"><input type="checkbox" name="tags" value="'+esc(tag.id)+'"'+check(item.tags?.includes(tag.id) && item.tag!==tag.id)+'>'+tagChip(tag.id)+'</label>').join("")+
    '</div></details>';
}
function linksField(item) {
  return '<details><summary>关联备忘录'+(item.notes?.length ? "（"+item.notes.length+"）":"")+'</summary>'+
    (data.notes.length ? data.notes.map(note=>'<label class="checkbox"><input name="notes" type="checkbox" value="'+esc(note.id)+'"'+check(item.notes?.includes(note.id))+'>'+esc(noteName(note))+'</label>').join("") :
      '<p class="muted">可从左上角切换到备忘录，新建后回来关联。</p>')+'</details>';
}
function iconField(item) {
  return '<details><summary>图标'+(icons[item.icon] ? " · "+icons[item.icon]:"")+'</summary><div class="icon-picker">'+
    button("无图标","choose-icon","",item.icon?"":"selected")+Object.entries(icons).map(([key,label])=>
    '<button type="button" data-action="choose-icon" data-id="'+key+'" aria-pressed="'+(item.icon===key)+'">'+icon(key)+label+'</button>').join("")+
    '</div><input type="hidden" name="icon" value="'+esc(item.icon||"")+'"></details>';
}
function planEditor(item=null) {
  item ||= {id:id(),title:"",kind:planKind,priority:50,minutes:30};
  options.set("plan",item);
  dialog(dialogForm("plan",get("plans",item.id)?"编辑计划":"新建计划",
    field("title","名称",item.title,"text","required maxlength=200")+
    '<div class="form-grid">'+select("kind","类型",[["task","待办"],["goal","长期目标"],["inbox","收件箱"]],item.kind||"task")+
    field("priority","数字优先级",item.priority??50,"number","step=any required")+field("due","截止日",item.due||"","date")+'</div>'+
    '<div class="row">'+button("高","preset-priority","75")+button("中","preset-priority","50")+button("低","preset-priority","25")+'</div>'+
    tagFields(item)+iconField(item)+linksField(item)+'<details><summary>高级设置</summary>'+field("minutes","预计分钟数",item.minutes??30,"number","min=1 max=1440")+
    '<label>备注<textarea name="memo">'+esc(item.memo)+'</textarea></label>'+field("parentId","所属目标",item.parentId||"","hidden").replace("<label>所属目标","<label>")+
    (item.kind==="goal"?'<div class="row">'+button("新建下一步","goal-step",item.id)+'</div>':"")+'</details>'+
    (item.kind==="goal"?data.plans.filter(p=>p.parentId===item.id).map(p=>'<div class="data-row">'+esc(p.title)+button("编辑","edit-plan",p.id)+'</div>').join(""):""),
    get("plans",item.id)?button("删除","delete-plan",item.id,"danger"):""));
}

function eventEditor(item=null, context={}) {
  item ||= {id:id(),title:"",date:day,start:"09:00",end:"09:30",tags:[],notes:[]};
  options.set("event",{item,context});
  const transition = context.proposal ? '<div class="panel"><strong>自然语言变更预览</strong><p>'+esc(context.proposal)+'</p></div>' : "";
  const reminder = '<div class="small-stack"><label class="checkbox"><input name="reminder" type="checkbox"'+check(item.reminder?.enabled)+
    '>同步到 Apple 提醒事项</label><div class="form-grid">'+select("reminderKind","提醒方式",[["normal","普通"],["urgent","紧急"]],item.reminder?.urgent?"urgent":"normal")+
    field("reminderBefore","提前分钟",item.reminder?.minutes??10,"number","min=0 max=10080")+'</div>'+
    (mode==="local"?'<p class="muted">本机保留勾选。自动同步使用家中会话的数据。</p>':"")+'</div>';
  const timing = item.timing === "duration";
  const duration = (hm(item.end)-hm(item.start)+1440)%1440 || 30;
  dialog(dialogForm("event",context.template?"编辑模板时间块":get("events",item.id)?"编辑日程":"新建日程",
    (!context.template?'<div class="row">'+select("planImport","从计划带入",
      [["","选择计划"],...data.plans.filter(p=>!p.done&&p.kind!=="goal").map(p=>[p.id,p.title])],item.planId||"")+button("找空档","find-slot")+
      '<div id="slots" class="row" aria-live="polite"></div></div>':"")+
    field("title","标题",item.title,"text","required maxlength=200")+
    '<div class="form-grid">'+field("date","日期",item.date,"date","required")+field("start","开始",item.start,"time","required")+
    '<div><div class="field-top"><label id="ends-label" for="time-end">'+(timing?"持续分钟":"结束")+'</label>'+
    button(timing?"改用结束":"改用时长","timing-mode")+'</div><input id="time-end" name="timeEnd" type="'+(timing?"number":"time")+'" value="'+
    esc(timing?duration:item.end)+'" '+(timing?"min=1 max=1440":"")+' required><input type="hidden" name="timing" value="'+(timing?"duration":"end")+'"></div></div>'+
    '<label class="checkbox"><input name="allDay" type="checkbox"'+check(item.allDay)+'>全天</label>'+
    (context.template?"":reminder)+tagFields(item)+iconField(item)+linksField(item)+
    '<details><summary>高级设置</summary><label>备注<textarea name="memo">'+esc(item.memo)+'</textarea></label></details>'+transition,
    get("events",item.id) && !context.template ? button("删除","delete-event",item.id,"danger"):""));
  adjustEventForm(editor.querySelector("form"));
}
function adjustEventForm(form) {
  const disabled=form.elements.allDay.checked;
  form.elements.start.disabled=disabled;
  form.elements.timeEnd.disabled=disabled;
  if (form.elements.reminderKind) form.elements.reminderKind.disabled=!form.elements.reminder.checked;
  if (form.elements.reminderBefore) form.elements.reminderBefore.disabled=!form.elements.reminder.checked;
}
function durationFrom(form) {
  const amount=form.elements.timing.value==="duration" ? Number(form.elements.timeEnd.value) :
    (hm(form.elements.timeEnd.value)-hm(form.elements.start.value)+1440)%1440;
  return Number.isFinite(amount) && amount > 0 ? amount : 30;
}
function toggleTiming(form) {
  const amount = durationFrom(form), timed=form.elements.timing, input=form.elements.timeEnd;
  const next=timed.value === "end" ? "duration":"end";
  timed.value=next;
  input.type=next==="duration"?"number":"time";
  if (next==="duration") {input.min="1";input.max="1440";input.value=amount;}
  else {input.removeAttribute("min");input.removeAttribute("max");input.value=clock(hm(form.elements.start.value)+amount);}
  $("#ends-label").textContent=next==="duration"?"持续分钟":"结束";
  form.querySelector('[data-action="timing-mode"]').textContent=next==="duration"?"改用结束":"改用时长";
}
function templateForm() {
  if (!templateDraft) return;
  const {title:name,blocks,date,apply}=templateDraft;
  const conflicts = apply ? blocks.filter(block=>!block.allDay && data.events.some(e=>{
    const other=eventMoments(e);
    return overlap(eventMoments({...block,date,endDate:undefined}),other);
  })).length : 0;
  dialog('<form data-form="template">'+title(apply?"套用日模板":"编辑日模板")+
    (apply?field("date","套用日期",date,"date","required"):field("title","模板名称",name,"text","required"))+
    '<div class="small-stack">'+blocks.map((item,i)=>'<div class="data-row"><strong>'+esc((item.allDay?"全天":item.start+"–"+item.end)+"　"+item.title)+'</strong><div class="row">'+
      button("编辑","edit-template-block",i)+button("移除","remove-template-block",i,"danger")+'</div></div>').join("")+'</div><div class="row">'+button("＋ 时间块","new-template-block")+
    (conflicts?'<span class="muted">'+conflicts+' 项与已有日程冲突，请编辑或移除后再套用。</span>':"")+'</div>'+
    '<div class="submit-bar">'+button("取消","cancel-template")+'<button class="primary">'+(apply?"套用":"保存模板")+'</button></div></form>');
}
function readTemplateForm() {
  const form=editor.querySelector('[data-form="template"]');
  if (!form) return;
  if (form.elements.date) templateDraft.date=form.elements.date.value;
  if (form.elements.title) templateDraft.title=form.elements.title.value;
}
function openTemplate(item, apply=false) {
  templateDraft={id:item?.id||id(),title:item?.title||"",blocks:structuredClone(item?.blocks||[]),date:day,apply};
  templateForm();
}
async function updateIcs(text,source,feed) {
  const library=await import("./assets/ical.mjs");
  const imported=fromIcs(library.default||globalThis.ICAL,text,source);
  await commit(next=>{
    const current=new Map(next.events.filter(e=>e.source===source).map(e=>[e.id,e]));
    const nextEvents=imported.map(e=>{
      const old=current.get(e.id);
      return old ? {...e,tag:old.tag,tags:old.tags,notes:old.notes,icon:old.icon,completedAt:old.completedAt,reminder:old.reminder,
        ...(old.override?{title:old.title,date:old.date,endDate:old.endDate,start:old.start,end:old.end,allDay:old.allDay,override:true}:{})}:e;
    });
    next.events=next.events.filter(e=>e.source!==source).concat(nextEvents);
    if (feed) saveRecord(next,"feeds",feed);
  });
  render();
  notice("已读取 "+imported.length+" 个日历事项");
}
async function refreshFeed(feed) {
  const url=new URL(feed.url.replace(/^webcal:/i,"https:"));
  if (url.protocol!=="https:" || url.username || url.password) throw new Error("请提供 HTTPS 订阅网址");
  let text;
  try {
    const response=await fetch(url,{credentials:"omit"});
    if (!response.ok) throw new Error("订阅返回错误");
    text=await response.text();
  } catch {
    throw new Error("来源未允许浏览器直接读取。可下载 .ics 文件后导入。");
  }
  await updateIcs(text,feed.id,feed);
}
function download(content,mime,name) {
  const url=URL.createObjectURL(new Blob([content],{type:mime}));
  const a=document.createElement("a");
  a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const remove = (kind, key) => commit(next=>{next[kind]=next[kind].filter(item=>item.id!==key);});
const setItem = (kind, item) => commit(next=>saveRecord(next,kind,item));
let bodySelection=null;
document.addEventListener("selectionchange",()=>{
  const selection=window.getSelection(), body=$("#note-body");
  if (body && selection.rangeCount && body.contains(selection.anchorNode)) bodySelection=selection.getRangeAt(0).cloneRange();
});
function formatNote(command,value=null) {
  $("#note-body").focus();
  if (bodySelection && $("#note-body").contains(bodySelection.startContainer)) {
    const selection=window.getSelection();selection.removeAllRanges();selection.addRange(bodySelection);
  }
  document.execCommand(command,false,value);
}
function command(query) {
  if (/打开.*备忘|切换.*备忘/.test(query)) return goto("notes");
  if (/只看|筛选|只显示/.test(query)) {
    if (/延期|逾期/.test(query)) {planFilter="overdue"; return goto("plans");}
    const match=data.tags.find(item=>query.includes(item.name));
    if (match) {tagFilter=match.id;return goto(page==="plans"?"plans":page==="calendar"?"calendar":"today");}
  }
  if (/回顾|完成率/.test(query)) {if (/昨天/.test(query)) day=shiftDay(dateKey(),-1);return goto("review");}
  if (/月历/.test(query)) {calendarMode="month";if (/详情/.test(query)) prefs.monthMode="detailed";return goto("calendar");}
  if (/模板/.test(query)) return goto("templates");
  if (/计划/.test(query)&&/打开|切换/.test(query)) return goto("plans");
  if (/今日|时间表/.test(query)&&/打开|切换/.test(query)) return goto("today");
  const change=query.match(/(推迟|提前)(?:\s*)(\d+|一|两|二|三)(?:\s*)(小时|分钟)/);
  if (change) {
    const possible=eventsOn(data.events,day).filter(e=>!e.allDay && query.includes(e.title));
    if (possible.length===1) {
      const e=possible[0], n=Number(change[2])||{一:1,两:2,二:2,三:3}[change[2]], delta=n*(change[3]==="小时"?60:1)*(change[1]==="推迟"?1:-1);
      const first=hm(e.start)+delta, last=hm(e.end)+delta;
      if (first<0||last>=1440||last<=first) return notice("这次修改跨日，请打开日程手动选择日期。");
      return eventEditor({...e,start:clock(first),end:clock(last)},{proposal:e.start+"–"+e.end+" → "+clock(first)+"–"+clock(last)});
    }
  }
  notice("可试「只看已延期任务」「打开备忘录」或「把完整日程标题推迟 30 分钟」。");
}

const clicks = {
  modules:()=>{moduleMenu=!moduleMenu;render();if(moduleMenu) app.querySelector(".module-menu button")?.focus();},
  page:goto,
  "start-local":()=>start("local"),
  "end-session":()=>{mode=null;secret="";homeAddress="";data=newData();render();},
  "close-dialog":()=>editor.close(),
  day:value=>{day=shiftDay(day,Number(value));render();},
  "today-date":()=>{day=dateKey();render();},
  "calendar-date":value=>{
    if (calendarMode==="week") monthDate=shiftDay(monthDate,Number(value)*7);
    else {const d=localDate(monthDate.slice(0,8)+"01");d.setMonth(d.getMonth()+Number(value));monthDate=dateKey(d);day=monthDate;}
    render();
  },
  "calendar-today":()=>{day=monthDate=dateKey();render();},
  "select-day":value=>{day=value;render();},
  "plan-kind":value=>{planKind=value;render();},
  "cal-mode":value=>{calendarMode=value;render();},
  "month-mode":value=>{prefs.monthMode=value;savePrefs();render();},
  theme:value=>{prefs.theme=value;savePrefs();setTheme();render();},
  "edit-plan":key=>planEditor(get("plans",key)),
  "edit-event":key=>eventEditor(get("events",key)),
  "schedule-plan":key=>{
    const plan=get("plans",key);
    if (plan) eventEditor({id:id(),title:plan.title,date:day,start:"09:00",end:clock(540+(plan.minutes||30)),
      tag:plan.tag,tags:plan.tags,notes:plan.notes,icon:plan.icon,planId:plan.id});
  },
  "goal-step":key=>planEditor({id:id(),title:"",kind:"task",priority:get("plans",key)?.priority??50,minutes:30,parentId:key}),
  "preset-priority":value=>editor.querySelector('[name="priority"]').value=value,
  "timing-mode":()=>toggleTiming(editor.querySelector("form")),
  "choose-icon":(value,element)=>{
    const field=editor.querySelector('[name="icon"]');
    field.value=value;
    for (const entry of element.parentElement.querySelectorAll("button")) {
      entry.setAttribute("aria-pressed",entry.dataset.id===value?"true":"false");
      entry.classList.remove("selected");
    }
  },
  "find-slot":()=>{
    const form=editor.querySelector("form"), current=options.get("event").item;
    const found=availableSlots(data.events,form.elements.date.value,durationFrom(form),current.id);
    $("#slots").innerHTML=found.length?found.map(start=>button(start+"–"+clock(hm(start)+durationFrom(form)),"select-slot",start,"quiet")).join(""):'<span class="muted">没有足够长的空档。</span>';
  },
  "select-slot":start=>{
    const form=editor.querySelector("form"), duration=durationFrom(form);
    form.elements.start.value=start;
    if (form.elements.timing.value==="end") form.elements.timeEnd.value=clock(hm(start)+duration);
  },
  "delete-event":async key=>{if(confirm("删除这条日程？")){await remove("events",key);editor.close();render();}},
  "delete-plan":async key=>{if(confirm("删除这条计划？")){await remove("plans",key);editor.close();render();}},
  "remove-note":async key=>{
    if (get("notes",key)&&confirm("删除备忘录并解除关联？")) {
      await commit(next=>{
        next.notes=next.notes.filter(item=>item.id!==key);
        for (const item of [...next.events,...next.plans]) if(item.notes) item.notes=item.notes.filter(k=>k!==key);
      });
      noteDraft=null;goto("notes");
    }
  },
  "edit-note":key=>{noteDraft=get("notes",key)||{id:id(),title:"",body:""};module="notes";goto("note-editor");},
  "close-note":()=>{if(!textPreview($("#note-body").innerHTML) || $("#note-body").innerHTML===cleanNote(noteDraft.body||"") || confirm("放弃本次编辑？")){noteDraft=null;goto("notes");}},
  "format-note":key=>["heading","paragraph"].includes(key)?formatNote("formatBlock",key==="heading"?"h2":"p"):formatNote(key),
  "note-backlinks":key=>{
    const find=(items,action)=>items.filter(i=>i.notes?.includes(key)).map(i=>button(i.title,action,i.id));
    dialog(title("关联记录")+'<div class="toolbar">'+([...find(data.events,"edit-event"),...find(data.plans,"edit-plan")].join("")||"暂未关联")+'</div>'+button("关闭","close-dialog"));
  },
  "edit-tag":key=>{
    const item=get("tags",key)||{id:id(),name:"",tone:"study",month:true};
    options.set("tag",item);
    dialog(dialogForm("tag","编辑共享标签",field("name","名称",item.name,"text","required maxlength=40")+
      select("tone","配色",Object.entries(layout.tokens.tags).filter(([key])=>key!=="external").map(([key,value])=>[key,value.accent]),item.tone)+
      '<label class="checkbox"><input name="month" type="checkbox"'+check(item.month)+'>默认在月历显示</label>',
      get("tags",key)?button("移除标签","remove-tag",key,"danger"):""));
  },
  "remove-tag":async key=>{
    if(!confirm("移除共用标签？计划和日程会保留。"))return;
    await commit(next=>{
      next.tags=next.tags.filter(t=>t.id!==key);
      for (const item of [...next.events,...next.plans]) {if(item.tag===key)item.tag="";if(item.tags)item.tags=item.tags.filter(id=>id!==key);}
    });
    if(tagFilter===key)tagFilter="";
    editor.close();render();
  },
  "refresh-feed":key=>refreshFeed(get("feeds",key)),
  "remove-feed":async key=>{
    if (!confirm("移除该订阅及其导入的事件？")) return;
    await commit(next=>{next.feeds=next.feeds.filter(item=>item.id!==key);next.events=next.events.filter(item=>item.source!==key);});
    render();
  },
  backup:()=>download(JSON.stringify(data,null,2),"application/json","personal-planner-"+dateKey()+".json"),
  "new-template":()=>openTemplate(),
  "edit-template":key=>openTemplate(get("templates",key)),
  "apply-template":key=>openTemplate(get("templates",key),true),
  "template-from-day":()=>openTemplate({title:shortDay(day)+"模板",blocks:eventsOn(data.events,day).filter(e=>!e.source && e.date===day)}),
  "new-template-block":()=>{readTemplateForm();eventEditor({id:id(),title:"",date:templateDraft.date,start:"09:00",end:"09:30"},{template:true,index:templateDraft.blocks.length});},
  "edit-template-block":index=>{readTemplateForm();eventEditor({...templateDraft.blocks[index],date:templateDraft.date},{template:true,index:Number(index)});},
  "remove-template-block":index=>{readTemplateForm();templateDraft.blocks.splice(index,1);templateForm();},
  "cancel-template":()=>{templateDraft=null;editor.close();},
  "copy-link":async value=>{await navigator.clipboard.writeText(value);notice("已复制订阅链接");},
  "revoke-subscription":async value=>{if(confirm("吊销这个订阅链接？")){await api("/api/subscriptions/revoke",{body:{id:value}});editor.close();notice("链接已吊销");}},
};
document.addEventListener("click",async event=>{
  const target=event.target.closest("[data-action]");
  if (!target) return;
  const action=clicks[target.dataset.action];
  try { await action?.(target.dataset.id,target); } catch (error) {notice(error.message);}
});
document.addEventListener("pointerdown",event=>{
  if (event.target.closest('[data-action="format-note"]')) event.preventDefault();
});
document.addEventListener("input",event=>{
  if (event.target.id==="note-search") $("#note-rows").innerHTML=noteRows(event.target.value);
  if (event.target.closest("#export-form")) showExportCount();
});
document.addEventListener("change",async event=>{
  const target=event.target, action=target.dataset.change;
  try {
    if (target.hasAttribute("data-complete")) {
      const entry=get("events",target.dataset.complete);
      await setItem("events",{...entry,completedAt:target.checked?timestamp():null});
      render();
    } else if (target.hasAttribute("data-plan-done")) {
      await setItem("plans",{...get("plans",target.dataset.planDone),done:target.checked});
      render();
    } else if (action==="tag-filter") {tagFilter=target.value;render();}
    else if (action==="plan-sort") {planSort=target.value;render();}
    else if (action==="plan-filter") {planFilter=target.value;render();}
    else if (action==="default-session") {prefs.defaultSession=target.value;savePrefs();}
    else if (action==="note-color") formatNote("foreColor",target.value);
    else if (action==="note-size" && /^[235]$/.test(target.value)) formatNote("fontSize",target.value);
    else if (target.name==="allDay"||target.name==="reminder") adjustEventForm(target.form);
    else if (target.name==="planImport"&&target.value) {
      const item=get("plans",target.value), start=target.form.elements.start.value;
      target.form.elements.title.value=item.title;
      target.form.elements.tag.value=item.tag||"";
      target.form.elements.timeEnd.value=target.form.elements.timing.value==="duration"?item.minutes||30:clock(hm(start)+(item.minutes||30));
    } else if (target.id==="import-ics"&&target.files[0]) {
      await updateIcs(await target.files[0].text(),"file:"+target.files[0].name);
    } else if (target.id==="restore"&&target.files[0]&&confirm("恢复备份会替换当前会话的数据。继续？")) {
      const loaded=normalize(JSON.parse(await target.files[0].text()));
      await commit(next=>Object.assign(next,loaded));
      render();notice("已恢复备份");
    }
  } catch (error) {
    if (target.hasAttribute("data-complete")||target.hasAttribute("data-plan-done")) target.checked=!target.checked;
    notice(error.message);
  }
});
function selectedTags(fields) {
  return [...new Set([fields.get("tag"),...fields.getAll("tags")].filter(Boolean))];
}
async function saveForm(form, fields, value) {
  const kind=form.dataset.form;
  if (kind==="tag") {
    await setItem("tags",{...options.get("tag"),name:value.name.trim(),tone:value.tone,month:fields.has("month")});
  }
  if (kind==="plan") {
    const item=options.get("plan");
    await setItem("plans",{...item,title:value.title.trim(),kind:value.kind,priority:Number(value.priority),
      due:value.due,minutes:Number(value.minutes)||30,tag:value.tag,tags:selectedTags(fields),icon:value.icon,
      notes:fields.getAll("notes"),memo:value.memo,parentId:value.parentId});
  }
  if (kind==="event") {
    const {item,context}=options.get("event"), allDay=fields.has("allDay");
    const start=allDay?"00:00":value.start;
    const end=allDay?"00:00":value.timing==="duration"?clock(hm(start)+Number(value.timeEnd)):value.timeEnd;
    if (!allDay && value.timing==="end" && start===end) throw new Error("开始和结束不能相同");
    const endDate=allDay || end<=start ? shiftDay(value.date,1):value.date;
    const entry={...item,title:value.title.trim(),date:value.date,start,end,endDate,allDay,timing:value.timing,
      tag:value.tag,tags:selectedTags(fields),notes:fields.getAll("notes"),icon:value.icon,planId:value.planImport ||
      (context.template?item.planId:undefined),memo:value.memo,override:!!item.source,
      reminder:{enabled:fields.has("reminder"),urgent:value.reminderKind==="urgent",minutes:Number(value.reminderBefore??10)}};
    if (context.template) {
      templateDraft.blocks[context.index]=entry;templateForm();return;
    }
    await setItem("events",entry);
    day=entry.date;
  }
  if (kind==="template") {
    readTemplateForm();
    if (!templateDraft.blocks.length) throw new Error("请添加至少一个时间块");
    if (templateDraft.apply) {
      const date=templateDraft.date;
      const pending=templateDraft.blocks.map(({source,externalUid,...block})=>({...block,id:id(),date,
        endDate:block.allDay||block.end<=block.start?shiftDay(date,1):date,completedAt:null}));
      if (pending.some((e,i)=>!e.allDay&&[...data.events,...pending.slice(0,i)].some(other=>!other.allDay&&overlap(eventMoments(e),eventMoments(other))))) {
        throw new Error("仍有冲突，请编辑或移除后再套用");
      }
      await commit(next=>next.events.push(...pending));day=date;goto("today");
    } else await setItem("templates",{id:templateDraft.id,title:templateDraft.title,blocks:templateDraft.blocks});
    templateDraft=null;
  }
  editor.close();
  render();
}
document.addEventListener("submit",async event=>{
  const form=event.target, fields=new FormData(form), values=formData(form);
  event.preventDefault();
  try {
    if (form.dataset.form) return await saveForm(form,fields,values);
    if (form.id==="home-form") {
      const address=endpoint("/",values.address).origin;
      secret=values.key;
      const response=await api("/api/state",{address});
      homeAddress=address;prefs.address=address;savePrefs();revision=response.revision;data=normalize(response.data);start("home");
    }
    if (form.id==="connection-form") {
      const address=values.address?endpoint("/",values.address).origin:"";
      if (event.submitter?.value==="test") {
        if(!address)throw new Error("请输入服务地址");
        await api("/api/health",{address,anonymous:true});notice("家中服务可达");
      } else {
        prefs.address=address;savePrefs();notice("连接地址已保存");
      }
    }
    if (form.id==="note-form") {
      const body=$("#note-body"), text=body.innerText.trim().split("\n")[0];
      await setItem("notes",{...noteDraft,title:mobile.matches ? text.slice(0,70):values.title||text.slice(0,70),
        body:cleanNote(body.innerHTML),updated:timestamp()}); noteDraft=null;goto("notes");
    }
    if (form.id==="feed-form") await refreshFeed({id:id(),name:values.name||"订阅日历",url:values.url.trim()});
    if (form.id==="export-form") {
      const {tags,external,list}=exportFilter(form);
      if (event.submitter?.value==="subscribe") {
        if (!confirm("生成持续更新的私有链接？文件日期范围仅用于下载。")) return;
        const result=await api("/api/subscriptions",{body:{tags,external,zone:Intl.DateTimeFormat().resolvedOptions().timeZone}});
        const url=endpoint(result.path).href;
        dialog(title("Apple 日历订阅链接")+'<p>复制后，在 Apple 日历中选择「添加订阅日历」。</p>'+
          field("link","私有链接",url,"url","readonly")+'<div class="toolbar">'+button("复制链接","copy-link",url,"primary")+
          button("吊销链接","revoke-subscription",result.id,"danger")+button("关闭","close-dialog")+'</div>');
      } else download(writeIcs(list),"text/calendar;charset=utf-8","personal-planner.ics");
    }
    if (form.id==="command") command(values.query.trim());
  } catch (error) {notice(error.message);}
});

render();
setInterval(()=>{
  if (mode && page==="today" && !editor.open && !moduleMenu && !app.contains(document.activeElement)) render();
},30000);
