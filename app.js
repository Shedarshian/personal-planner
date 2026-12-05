import {id, dateKey, timeKey, planningDate, planningMinute, displayClock, clockDuration, localDate, shiftDay, hm, clock, isPoint, eventEndDate, eventMoments, eventsOn,
  availableSlots, dayIntervals, canonicalJSON, mergeArchives, rebaseArchive, newData, normalize, sourceTagId, ensureSourceTags,
  writeIcs, fromIcs, overlap, shiftTemplateBlocks} from "./model.js?v=0.11.0";
import {amountFromExpression, budgetId, categoryAncestors, categoryTree, financeFields, financeKinds,
  financeTotals, formatAmount, isFinanceMonth, newFinance, validateFinance} from "./finance.js?v=0.11.0";

const [layout, guide] = await Promise.all([
  fetch("./ui-layout.json?v=0.11.0").then(response => response.json()),
  fetch("./tailscale-setup.md?v=0.10.15").then(response => response.text()),
]);
const iconGroups = layout.iconGroups;
const icons = new Set(iconGroups.flatMap(group=>Object.keys(group.icons)));
const $ = selector => document.querySelector(selector);
const app = $("#app"), editor = $("#editor");
const visualViewport = window.visualViewport;
const mobile = matchMedia("(max-width:"+ (layout.responsive.breakpointPx-1) +"px)");
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const saveLocal = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const weekStartSetting=layout.sharedRules.weekStart;
const todayPlanDefault=layout.sharedRules.todayPendingPlans.defaultThreshold;
const prefs = {...{theme:"iris",address:"",calendarMode:"week",monthMode:"compact",weekStart:weekStartSetting.default,timing:"end",extendedDay:false,timeZone:"",showCommand:layout.sharedRules.commandBar.defaultVisible,todayPlanThreshold:todayPlanDefault,showBelowTodayThreshold:layout.sharedRules.todayPendingPlans.showBelowDefault,localSlot:"local-main",homeSlot:"main"},...read("pp.settings",{})};
const todayPlanThreshold=()=>Number.isFinite(prefs.todayPlanThreshold)?prefs.todayPlanThreshold:todayPlanDefault;
const savePrefs = () => saveLocal("pp.settings",prefs);
const deviceZone=Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC";
const timeZone=()=>prefs.timeZone||deviceZone;
const boundary=()=>prefs.extendedDay?360:0;
const todayDate=()=>planningDate(new Date(),timeZone(),boundary());
const civilToday=()=>dateKey(new Date(),timeZone());
const agendaEvents=(items,date)=>eventsOn(items,date,boundary());
const busyIntervals=(items,date,except)=>dayIntervals(items,date,except,boundary());
const conflictIntervals=(items,date)=>dayIntervals(items,date,undefined,boundary(),{includePoints:true});
const moments=item=>eventMoments(item,timeZone(),boundary());
let data = newData(), mode = "local", revision = 0, secret = "", homeAddress = "", page = "today", module = "planner";
let day = todayDate(), monthDate = day, calendarMode = prefs.calendarMode, monthMode = prefs.monthMode, planFilter = "", planSort = "manual";
let settingsPage = "connection", planDrag = null, planPick = null, feedHelp = null;
let moduleMenu = false, saving = false, noteDraft = null, templateDraft = null, options = new Map();
let noteBaseline=null, noteReturn="notes";
let financeMonth=civilToday().slice(0,7), financeFilter="", homeFinance=false;
let slots = [], activeSlot = "local-main", booting = false;
let archiveEpoch=0, syncingHome=false, refreshingSubscriptions=false, nextFeedRefresh=0, backgroundRenderPending=false;
const syncInterval=layout.sharedRules.archives.syncPollMs;
const feedRefreshInterval=layout.sharedRules.feedRefresh.intervalMinutes*60*1000;
const feedJobs=new Set();
const slotSuggestions = new WeakMap();
const occupancyStates = new WeakMap();
const occupancyLayout = layout.sharedRules.occupancy;
const filters = {today:new Set(),plans:new Set(),calendar:new Set(),kinds:new Set()};
const planKinds = layout.planKinds;
const settingsPages = layout.navigation.settings;
const templateShift = layout.sharedRules.templateShift;
const templateBlockStart = layout.sharedRules.templateBlockStart;
const pagesBack = {review:"today","template-edit":"templates",sources:"calendar",export:"calendar"};
const modules = {planner:["时间管理","today"],notes:["备忘录","notes"],finance:["收支管理","finance"]};
const financePages = new Set(layout.navigation.finance.map(([key])=>key).filter(key=>key!=="settings"));
const archivePath = (path,key=activeSlot) => path+"?archive="+encodeURIComponent(key);
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const button = (label, action, args="", style="") => '<button type="button" class="'+style+'" data-action="'+action+'" data-id="'+esc(args)+'">'+esc(label)+'</button>';
const check = bool => bool ? " checked" : "";
const selected = bool => bool ? " selected" : "";
const title = name => "<h1>"+esc(name)+"</h1>";
const field = (name,label,value="",type="text",extra="") =>
  '<label>'+esc(label)+'<input name="'+name+'" type="'+type+'" value="'+esc(value)+'" '+extra+'></label>';
const select = (name,label,choices,value) => '<label>'+esc(label)+'<select name="'+name+'">'+choices.map(([key,text])=>
  '<option value="'+esc(key)+'"'+selected(key===value)+'>'+esc(text)+'</option>').join("")+"</select></label>";
const icon = name => icons.has(name) ? '<img class="icon" src="./assets/icons/'+name+'.svg" alt="">' : "";
const shortDay = value => new Intl.DateTimeFormat("zh-CN",{month:"numeric",day:"numeric",weekday:"short"}).format(localDate(value));
const get = (kind, key) => data[kind].find(item=>item.id===key);
const untagged = {name:"",tone:"external"};
const tag = key => get("tags",key) || untagged;
const sourceIgnoresConflicts = source => Boolean(source&&tag(sourceTagId(source)).ignoreConflicts);
const ignoresConflicts = item => item.ignoreConflict||sourceIgnoresConflicts(item.source);
const hex = value => /^#[\da-f]{6}$/i.test(value) ? value : "";
const rgb = color => [1,3,5].map(offset=>parseInt(color.slice(offset,offset+2),16));
const customColour = (color, target, ratio) => "#"+rgb(color).map(channel=>Math.round(channel*(1-ratio)+target*ratio).toString(16).padStart(2,"0")).join("");
const tagPresets = layout.tokens.tagPresets;

function tagColours(key,override="") {
  const value = tag(key);
  const color=hex(override)||hex(value.color);
  if (color) return {ink:customColour(color,0,.65),background:customColour(color,255,.77),accent:color};
  return layout.tokens.tags[value.tone] || layout.tokens.tags.external;
}
const colourStyle = ({ink,background,accent}) => `--tag-ink:${ink};--tag-bg:${background};--tag-accent:${accent}`;
const tagStyle = key => colourStyle(tagColours(key));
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
for (const [part,color] of Object.entries(layout.tokens.conflict)) {
  if (hex(color)) document.documentElement.style.setProperty("--conflict-"+part,color);
}

function endpoint(path, address=homeAddress || prefs.address) {
  const value=address.trim();
  const loopback=/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i;
  const url = new URL(loopback.test(value)?"http://"+value:value || location.origin);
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
    signal:AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    if (response.status===401) throw new Error("访问密钥无效");
    const error = await response.json().catch(()=>({}));
    throw Object.assign(new Error(error.error || `连接失败（${response.status}）`),{status:response.status});
  }
  return response.json();
}
const hasFinanceData = value => Object.entries(newFinance()).some(([key,initial])=>canonicalJSON(value[key])!==canonicalJSON(initial));
const financeUpgrade = "家中服务需要更新并重启后才能同步收支。";
const plannerPayload = value => Object.fromEntries(Object.entries(value).filter(([key])=>!financeFields.includes(key)));

function homePayload(value,supported=homeFinance) {
  if (supported) return value;
  if (hasFinanceData(value)) throw new Error(financeUpgrade);
  return plannerPayload(value);
}

async function commit(update,{replay=false,merge=true,base=data,finance=false}={}) {
  if (saving) throw new Error("上一条修改正在保存");
  const apply=current=>{
    const next=structuredClone(current);
    update(next);
    ensureSourceTags(next);
    if (finance) validateFinance(next);
    return next;
  };
  const wanted=apply(base);
  if (canonicalJSON(wanted)===canonicalJSON(base)) return false;
  let accepted="";
  const reconcile=current=>{
    if (replay) return apply(current);
    const rebased=rebaseArchive(base,wanted,current);
    ensureSourceTags(rebased.data);
    if (rebased.conflicts.length) {
      const signature=canonicalJSON(rebased.conflicts.map(({kind,id})=>[kind,id,id?current[kind].find(item=>item.id===id):current[kind].map(item=>item.id)]));
      if (signature!==accepted&&!confirm("另一设备也改了同一处。确定保留你这次的改动？取消可继续编辑。")) throw new Error("已取消保存");
      accepted=signature;
    }
    if (finance) validateFinance(rebased.data);
    return rebased.data;
  };
  let next=base===data?wanted:reconcile(data);
  if (base!==data&&canonicalJSON(next)===canonicalJSON(data)) return false;
  saving = true;
  try {
    if (mode === "home") {
      let currentRevision=revision;
      for (let attempt=0; ; attempt++) {
        try {
          revision=(await api("/api/state",{body:{archive:activeSlot,revision:currentRevision,data:homePayload(next)}})).revision;
          break;
        } catch (error) {
          if (error.status!==409) throw error;
          if (!merge||attempt>=3) throw new Error("另一设备已更新存档，请稍后重试。");
          const remote=preparedArchive(await api(archivePath("/api/state")));
          homeFinance=remote.finance;
          currentRevision=remote.revision;
          next=reconcile(remote.data);
          if (canonicalJSON(next)===canonicalJSON(remote.data)) {revision=currentRevision;break;}
        }
      }
    } else {
      const records=localSlots();
      const record=records.find(item=>item.id===activeSlot);
      if (!record || record.revision!==revision) throw new Error("本机存档已在其他标签页修改，请刷新后重试");
      record.data=next;record.revision++;
      saveLocal("pp.archives",records);
      revision=record.revision;
    }
    data=next;
    return true;
  } finally { saving=false; }
}
function saveRecord(next, kind, entry) {
  const index = next[kind].findIndex(item=>item.id===entry.id);
  if (index===-1) next[kind].push(entry);
  else next[kind][index]=entry;
}
function goto(view) {
  planPick=null;
  page=view;
  moduleMenu=false;
  if (view==="notes") module="notes";
  if (financePages.has(view)) module="finance";
  if (["today","plans","calendar","review","templates","template-edit","tags","sources","export"].includes(view)) module="planner";
  render();
  window.scrollTo(0,0);
}
function heading(name, view=page) {
  return '<div class="section-heading">'+(pagesBack[view]?button("返回","back",pagesBack[view],"quiet"):"")+title(name)+'</div>';
}
function localSlots() {
  const records=read("pp.archives",null);
  if (Array.isArray(records) && records.length) return records;
  let previous;
  try {previous=normalize(read("pp.data",newData()));} catch {previous=newData();}
  return [{id:"local-main",name:"本机默认",revision:0,data:previous}];
}
function preparedArchive(record) {
  const value=normalize(record.data);
  return {data:value,revision:record.revision,finance:record.finance===true,upgraded:ensureSourceTags(value)};
}
function loadLocal(key=prefs.localSlot) {
  const records=localSlots(), record=records.find(slot=>slot.id===key)||records[0];
  const resolved=preparedArchive(record);
  data=resolved.data;revision=resolved.revision;activeSlot=record.id;
  if (resolved.upgraded) {
    record.data=data;record.revision=revision+1;
    try {saveLocal("pp.archives",records);revision=record.revision;}
    catch {notice("来源标签已显示，将在下次成功保存时写入存档");}
  }
}
function savedHomeConnection() {
  const connection=read("pp.home",null);
  return typeof connection?.origin==="string"&&typeof connection.key==="string"&&connection.key?connection:null;
}
function homeSession() {
  try {
    if (!prefs.address||sessionStorage.getItem("pp.home-paused")) return null;
    const origin=endpoint("/",prefs.address).origin;
    const saved=savedHomeConnection();
    if (saved) return saved.origin===origin?saved:null;
    const legacy=JSON.parse(sessionStorage.getItem("pp.home"));
    if (legacy?.origin!==origin||typeof legacy.key!=="string"||!legacy.key) return null;
    try {
      saveLocal("pp.home",{origin,key:legacy.key});
      sessionStorage.removeItem("pp.home");
    } catch { /* Keep the legacy connection usable if persistent storage is unavailable. */ }
    return legacy;
  } catch {return null;}
}
async function createArchive(name, value, importKey) {
  if (mode==="home" || booting) return api("/api/archives",{body:{name,data:homePayload(value),importKey}});
  const record={id:id(),name,revision:0,data:value};
  saveLocal("pp.archives",[...localSlots(),record]);
  return record;
}
async function saveSourceMigration(key, remote) {
  for (let attempt=0; remote.upgraded&&attempt<2; attempt++) {
    try {
      const saved=await api("/api/state",{body:{archive:key,revision:remote.revision,data:homePayload(remote.data,remote.finance)}});
      return {...remote,revision:saved.revision,upgraded:false};
    } catch (error) {
      if (error.status!==409) break;
      remote=preparedArchive(await api(archivePath("/api/state",key)));
    }
  }
  if (remote.upgraded) notice("来源标签已显示，将在下次成功保存时写入存档");
  return remote;
}
async function openArchive(key) {
  if (saving) throw new Error("正在保存，请稍后切换存档");
  saving=true;
  try {
    if (mode==="home") {
      const remote=await saveSourceMigration(key,preparedArchive(await api(archivePath("/api/state",key))));
      data=remote.data;revision=remote.revision;homeFinance=remote.finance;activeSlot=key;prefs.homeSlot=key;
    } else {loadLocal(key);prefs.localSlot=activeSlot;}
    archiveEpoch++;nextFeedRefresh=0;
    savePrefs();
  } finally {saving=false;}
}

function editingSurface() {
  if (editor.open||moduleMenu||planDrag||planPick||["note-editor","template-edit","export"].includes(page)||app.querySelector(".filter-menu[open]")) return true;
  const active=document.activeElement;
  if (app.contains(active)&&active?.matches("input:not([type=checkbox]):not([type=radio]),textarea,[contenteditable=true]")) return true;
  const feed=$("#feed-form"), connection=$("#connection-form");
  return Boolean($("#command input")?.value||feed&&(feed.elements.name.value||feed.elements.url.value)||
    connection&&(connection.elements.address.value!==prefs.address||connection.elements.key.value));
}
async function syncHome() {
  if (mode!=="home"||saving||booting||syncingHome||document.hidden||editingSurface()) return;
  const epoch=archiveEpoch, previousRevision=revision, previousSlots=slots;
  const current=()=>mode==="home"&&epoch===archiveEpoch&&revision===previousRevision&&slots===previousSlots&&!saving&&!editingSurface();
  syncingHome=true;
  try {
    const list=(await api("/api/archives")).archives;
    if (!current()) return;
    const record=list.find(item=>item.id===activeSlot);
    const remote=record&&record.revision>revision?preparedArchive(await api(archivePath("/api/state"))):null;
    if (!current()) return;
    const names=rows=>rows.map(({id,name})=>[id,name]);
    const changed=canonicalJSON(names(list))!==canonicalJSON(names(slots));
    slots=list;
    if (remote&&remote.revision>revision) {data=remote.data;revision=remote.revision;homeFinance=remote.finance;}
    if (changed||remote&&remote.revision>previousRevision) render();
  } catch {
    // Retry on the next foreground check.
  } finally {syncingHome=false;}
}
async function boot() {
  loadLocal();
  const connection=homeSession();
  if (!connection) {render();return;}
  booting=true;render();
  const local=data, localName=localSlots().find(slot=>slot.id===activeSlot).name;
  const meaningful = value => Object.keys(value).some(key=>key!=="tags" && !financeFields.includes(key) && value[key].length) ||
    canonicalJSON(value.tags)!==canonicalJSON(newData().tags) || hasFinanceData(value);
  try {
    secret=connection.key;homeAddress=connection.origin;
    slots=(await api("/api/archives")).archives;
    const key=slots.some(slot=>slot.id===prefs.homeSlot)?prefs.homeSlot:"main";
    let remote=preparedArchive(await api(archivePath("/api/state",key))), chosen=key;
    homeFinance=remote.finance;
    if (meaningful(local) && canonicalJSON(local)!==canonicalJSON(remote.data)) {
      const firstEmptyDefault=key==="main" && slots.length===1 && !meaningful(remote.data);
      const snapshotData=hasFinanceData(local)?local:plannerPayload(local);
      const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalJSON(snapshotData)));
      const importKey=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
      const now=new Date();
      const backupTime=timeKey(now,timeZone())+":"+String(now.getSeconds()).padStart(2,"0");
      const snapshot=await createArchive("本机备份 · "+localName.slice(0,40)+" · "+dateKey(now,timeZone())+" "+backupTime,local,importKey);
      if (snapshot.created) notice("本机数据已另存到新的家中存档");
      if (firstEmptyDefault) {
        chosen=snapshot.id;remote=preparedArchive(await api(archivePath("/api/state",chosen)));
      }
      slots=(await api("/api/archives")).archives;
    }
    remote=await saveSourceMigration(chosen,remote);
    mode="home";data=remote.data;revision=remote.revision;homeFinance=remote.finance;activeSlot=chosen;prefs.homeSlot=chosen;savePrefs();
  } catch (error) {
    secret="";homeAddress="";
    notice("已进入本机。家中连接失败："+(error.message==="找不到接口"?"请先更新家中 server.py":error.message));
  } finally {booting=false;render();}
}
function nav() {
  const tabs = layout.navigation[module] || [["notes","列表"],["settings","设置"]];
  const activePage={"template-edit":"templates","note-editor":"notes"}[page]||page;
  return tabs.map(([key,label])=>'<button type="button" data-action="page" data-id="'+key+'"'+(activePage===key?' aria-current="page"':'')+'>'+label+'</button>').join("");
}
function shell(content) {
  const editingNote = page==="note-editor";
  const showCommand=prefs.showCommand&&module!=="finance";
  return '<div class="shell'+(editingNote?" note-full":"")+(showCommand?" has-command":"")+'"><header class="header">'+
    '<button class="module" type="button" data-action="modules" aria-expanded="'+moduleMenu+'">'+modules[module][0]+' ▾</button>'+
    (moduleMenu?'<div class="module-menu">'+Object.values(modules).map(([label,view])=>button(label,"page",view)).join("")+'</div>':"")+
    '<nav class="nav" aria-label="当前模块">'+nav()+'</nav><span class="session-state">'+(mode==="home"?"家中":"本机")+' · '+
    esc((mode==="home"?slots:localSlots()).find(slot=>slot.id===activeSlot)?.name || "默认存档")+
    '</span></header><main class="content">'+content+'</main>'+
    (showCommand?'<form class="command-bar" id="command"><input name="query" placeholder="例如：只看学习日程" aria-label="自然语言操作" required><button class="primary command-submit"><span>执行</span></button></form>':"")+
    '<nav class="nav mobile-nav" aria-label="当前模块">'+nav()+'</nav></div>';
}
const dayControl = (key,action) => button("‹",action,"-1")+ '<strong>'+esc(shortDay(key))+'</strong>'+button("›",action,"1");
const clocked = item => !item.allDay&&!item.flexible;
const itemDay = item => clocked(item)&&hm(item.start||"")<boundary()?shiftDay(item.date,-1):item.date;
const startClock = item => displayClock(planningMinute(hm(item.start),boundary()));
function endClock(item) {
  if (!prefs.extendedDay) return item.end;
  const offset=(Date.parse(eventEndDate(item))-Date.parse(itemDay(item)))/60000+hm(item.end);
  return offset<=1800?displayClock(offset):"次日 "+item.end;
}
const planDue = (due,finished=false) => '<time datetime="'+esc(due)+'" class="due-date '+(!finished&&due<civilToday()?"overdue":"")+'">'+esc(due)+'</time>';
function eventMeta(item) {
  const plan=get("plans",item.planId);
  const value=Object.hasOwn(item,"priority")?item.priority:plan?plan.priority??50:null;
  return {priority:value==null||value===""?null:Number(value),
    due:Object.hasOwn(item,"due")?item.due:plan?.due||""};
}
function eventNotes(item) {
  return [...new Set(Array.isArray(item?.notes)?item.notes:[])].map(key=>get("notes",key)).filter(Boolean);
}
function eventNoteLink(item) {
  const notes=eventNotes(item);
  if (!notes.length) return "";
  const label=notes.length===1?"打开备忘录「"+noteName(notes[0])+"」":"查看 "+notes.length+" 篇关联备忘录";
  return '<button type="button" class="event-note-link" data-action="event-notes" data-id="'+esc(item.id)+
    '" aria-label="打开关联备忘录" title="'+esc(label)+'">'+icon("notebook-pen")+'</button>';
}
function agendaGaps(events,intervals) {
  const {baseGapPx,maxExtraGapPx,capMinutes}=layout.sharedRules.agendaSpacing;
  let occupiedUntil=-Infinity;
  return events.map((item,index)=>{
    const defaultGap=index?baseGapPx:0;
    const slot=intervals.get(item.id), previous=intervals.get(events[index-1]?.id);
    if (!slot) return defaultGap;
    const freeMinutes=slot.start-occupiedUntil;
    occupiedUntil=Math.max(occupiedUntil,slot.end);
    if (!previous) return defaultGap;
    if (freeMinutes>0) return baseGapPx+maxExtraGapPx*Math.min(freeMinutes,capMinutes)/capMinutes;
    return freeMinutes===0&&previous.end===slot.start&&!overlap(previous,slot)?0:baseGapPx;
  });
}
function agenda(events, {date=day,compact=false,draft=false,source=events,showDeadlines=false,timeline=false}={}) {
  if (!events.length) return '<p class="empty">这一天还没有日程。</p>';
  const now = +new Date();
  const current = date === todayDate() && !compact && !draft;
  const activeItems = new Set(current?events.filter(item=>{
    if (!clocked(item)) return false;
    const {start,end}=moments(item);
    return +start<=now && now<+end+(isPoint(item)?60000:0);
  }).map(item=>item.id):[]);
  const nextIndex = current && !activeItems.size ? events.findIndex(item=>clocked(item) && now<+moments(item).start) : -1;
  const lastTimed = events.findLastIndex(clocked);
  const intervals=new Map(conflictIntervals(source,date).map(item=>[item.event.id,item]));
  const gaps=timeline?agendaGaps(events,intervals):[];
  const colours=events.map(item=>tagColours(item.tag));
  return '<div class="agenda'+(timeline?' agenda-timeline':'')+'">'+events.map((item,i)=>{
    const point=isPoint(item), activeItem=activeItems.has(item.id);
    const continuation=itemDay(item)<date;
    const time=item.flexible?(point?"时刻待定":"不定时"):item.allDay?"全天":continuation?"延续":point?startClock(item):startClock(item)+"–"+endClock(item);
    const types=layout.sharedRules.eventTypes;
    const shape=item.flexible?types.flexible.edge:point?types.point.edge:"";
    const meta=eventMeta(item);
    const thisSlot=intervals.get(item.id), previous=intervals.get(events[i-1]?.id);
    const collisions=thisSlot?[...intervals.values()].filter(other=>other!==thisSlot && overlap(other,thisSlot)):[];
    const warning=!ignoresConflicts(item) && collisions.some(other=>!ignoresConflicts(other.event));
    const adjacent=warning && previous && !ignoresConflicts(previous.event) && overlap(thisSlot,previous);
    const rowClasses=["event-row"];
    if (activeItem) rowClasses.push("now-active");
    else if (i===nextIndex) rowClasses.push("now-between");
    else if (current&&!activeItems.size&&nextIndex===-1&&i===lastTimed) rowClasses.push("now-after");
    if (i>0&&gaps[i]===0) {
      rowClasses.push("event-joined-above");
      if (colours[i].background.toLowerCase()===colours[i-1].background.toLowerCase()) rowClasses.push("event-color-divider");
    }
    if (gaps[i+1]===0) rowClasses.push("event-joined-below");
    const gapStyle=timeline&&i>0?' style="--agenda-gap:'+gaps[i]+'px"':"";
    const group=draft&&templateDraft.groups.find(group=>group.id===item.templateGroupId);
    const noteLink=draft?"":eventNoteLink(item), primaryTag=tagChip(item.tag);
    const noteAndTag=noteLink&&primaryTag?'<span class="event-tag-links">'+noteLink+primaryTag+'</span>':noteLink+primaryTag;
    return '<article data-event-id="'+esc(item.id)+'" class="'+rowClasses.join(" ")+'"'+gapStyle+'>'+
      '<div class="event-time '+(collisions.length?"time-conflict ":"")+(shape?'shape-edge event-time-shaped" data-shape="'+shape:'')+'">'+
      (adjacent?'<span class="overlap-marker" role="img" aria-label="与上一条日程时间冲突"></span>':"")+
      (shape?'<span>'+esc(time)+'</span>':('<span class="mobile-only inline">'+esc(item.allDay||continuation?time:startClock(item))+'</span>'+
        '<span class="plan-meta">'+esc(time)+'</span>'))+
      (item.flexible&&!point?'<small>'+esc(item.durationMinutes)+' 分钟</small>':"")+
      (warning?'<span class="time-warning" title="时间冲突，可在日程编辑中忽略提示" aria-label="时间冲突">!</span>':"")+
      '</div><div class="event-body '+(draft?"draft-event":"")+'" style="'+colourStyle(colours[i])+'">'+
      (draft?"":'<input data-complete="'+esc(item.id)+'" type="checkbox" aria-label="完成 '+esc(item.title)+'"'+check(item.completedAt)+'>')+
      '<button type="button" class="plain" data-action="'+(draft?"edit-template-block":"edit-event")+'" data-id="'+esc(item.id)+'"'+
      (compact?' title="'+esc(item.title)+'"':"")+'>'+icon(item.icon)+esc(item.title)+'</button><span class="event-badges">'+
      (item.reminder?.enabled&&!item.flexible?'<span title="同步到 Apple 提醒事项" class="chip">提醒</span>':"")+
      (Number.isFinite(meta.priority)?priority(meta.priority):"")+
      (showDeadlines&&item.showDue&&meta.due?'<span class="chip event-due">截止 '+planDue(meta.due,item.completedAt)+'</span>':"")+
      (group?'<span class="chip">'+esc(group.name)+'</span>':"")+
      noteAndTag+(sourceTagId(item.source)!==item.tag?tagChip(sourceTagId(item.source)):"")+
      (draft?button("移除","remove-template-block",item.id,"danger"):"")+'</span></div></article>';
  }).join("")+'</div>';
}
const planKind = kind => planKinds.find(([key])=>key===kind)||planKinds[0];
function filterMenu(key, label, choices) {
  const active=filters[key];
  return '<details class="filter-menu" data-filter-menu="'+key+'"><summary>'+label+'：'+(active.size?active.size+" 项":"全部")+'</summary>'+
    '<div class="filter-options"><button type="button" class="quiet" data-action="clear-filter" data-id="'+key+'">显示全部</button>'+
    choices.map(([value,name,style])=>'<label class="tag-choice'+(key==="kinds"?' shape-edge plan-outline kind-choice" data-shape="'+style:'')+'" '+
      (style===true?'style="'+tagStyle(value)+'"':"")+'><input type="checkbox" data-filter="'+key+'" value="'+esc(value)+'"'+
      check(active.has(value))+'>'+esc(name)+'</label>').join("")+'</div></details>';
}
const tagSelect = key => filterMenu(key,"标签",data.tags.map(item=>[item.id,item.name,true]));
const matchesTags = (item, key) => !filters[key].size || [item.tag,...(item.tags||[])].some(t=>filters[key].has(t));
function updateFilter(key, value) {
  planPick=null;
  render();
  const menu=app.querySelector('[data-filter-menu="'+key+'"]');
  if (menu) {
    menu.open=true;
    const target=[...menu.querySelectorAll("input")].find(node=>node.value===value);
    (target||menu.querySelector("summary")).focus();
  }
}
function today() {
  const full = agendaEvents(data.events,day);
  const events = full.filter(item=>matchesTags(item,"today"));
  const planned = new Set(data.events.map(item=>item.planId).filter(Boolean));
  const unscheduled=data.plans.filter(item=>!item.done&&!planned.has(item.id));
  const threshold=todayPlanThreshold(), showBelow=prefs.showBelowTodayThreshold;
  const pending=sortedPlans(showBelow?unscheduled:unscheduled.filter(item=>Number(item.priority??50)>=threshold));
  const filterAction=showBelow?"隐藏":"显示";
  const pendingHeader='<div class="pending-row plan-header"><span class="plan-header-actions">'+sortHeading("manual","计划")+sortHeading("due","截止日")+
    '</span><span class="pending-priority-controls">'+sortHeading("priority","优先级")+
    '<button type="button" class="pending-filter-button'+(showBelow?' selected':'')+'" data-action="toggle-today-priority" title="'+
    filterAction+'优先级低于 '+threshold+' 的计划">'+filterAction+'低优先级</button></span></div>';
  return title("今日")+'<div class="toolbar">'+dayControl(day,"day")+button("今天","today-date")+tagSelect("today")+
    button("每日回顾","page","review","quiet")+button("＋ 新建日程","edit-event","","primary")+
    '</div><div class="cols"><section><h2>当天时间表</h2>'+agenda(events,{source:full,showDeadlines:true,timeline:true})+'</section><section><h2>待排任务</h2>'+
    (unscheduled.length?pendingHeader:"")+
    (pending.length?'<div class="small-stack">'+pending.map(item=>planRow(item,true)).join("")+'</div>':
      '<p class="empty">'+(unscheduled.length?"没有达到最低优先级的待排任务。":"在计划列表添加待办后，可以从这里安排它。")+'</p>')+
    '<div class="toolbar">'+button("＋ 新建计划","edit-plan","","quiet")+'</div></section></div>';
}
function priority(value) {
  const number = Number(value ?? 50);
  const names={75:"高",50:"中",25:"低"};
  return '<span class="priority '+(number>=75?"high":number>=50?"medium":"low")+'" title="优先级 '+esc(number)+'">'+esc(names[number]||number)+'</span>';
}
const priorityTone = number => number>=75?"high":number>=50?"medium":"low";
function sortedPlans(items) {
  if (planSort==="manual") return items;
  const direction=planSort.endsWith("-up")?1:-1;
  if (planSort.startsWith("due-")) return items.sort((a,b)=>a.due&&b.due?direction*a.due.localeCompare(b.due):Number(!a.due)-Number(!b.due));
  return items.sort((a,b)=>direction*(Number(a.priority??50)-Number(b.priority??50)));
}
function sortHeading(key,label) {
  const active=planSort==="manual"?key==="manual":planSort.startsWith(key+"-");
  const arrow=key==="manual"?"":active?(planSort.endsWith("-up")?" ↑":" ↓"):" ↕";
  return '<button type="button" data-action="sort-plans" data-id="'+key+'" class="sort-heading" aria-pressed="'+active+
    '" aria-label="'+(key==="manual"?"恢复手动顺序":"按"+label+"排序"+arrow)+'">'+label+arrow+'</button>';
}
function planRow(item,pending=false) {
  const key=esc(item.id), label=esc(item.title), picked=planPick===item.id;
  const [kind,kindName,shape]=planKind(item.kind);
  const handle='<button class="drag-handle" type="button" draggable="true" data-action="choose-plan-order" data-id="'+key+
    '" aria-pressed="'+picked+'" aria-label="调整 '+label+' 的顺序" title="拖动排序，也可按方向键或依次点击两个手柄">⠿</button>';
  const mainTag=tagChip(item.tag);
  const deadline=item.due?planDue(item.due,item.done):"";
  const subtitle=mainTag+(deadline?'<small>截止 '+deadline+'</small>':"")+'<small class="muted">'+esc(item.minutes||30)+' 分钟</small>';
  return '<article class="'+(pending?"pending-row":"plan-row")+' shape-edge plan-outline" data-plan-row="'+key+'" data-kind="'+kind+'" data-shape="'+shape+
    '" style="'+tagStyle(item.tag)+'"><div class="plan-title"><span class="visually-hidden">'+kindName+'</span>'+
    (planSort==="manual"?handle:"")+'<input data-plan-done="'+key+'" type="checkbox" aria-label="完成 '+label+'"'+check(item.done)+'>'+
    '<div class="plan-name"><button type="button" class="plain" data-action="edit-plan" data-id="'+key+'">'+icon(item.icon)+label+'</button>'+
    '<div class="'+(pending?"":"mobile-only ")+'plan-subtitle">'+subtitle+'</div>'+
    '</div></div>'+(pending?"":'<span class="plan-meta plan-labels">'+mainTag+'</span><span class="plan-meta muted">'+(deadline||"无截止日")+
      '</span><span class="plan-meta muted">'+esc(item.minutes||30)+' 分钟</span>')+priority(item.priority)+button("安排","schedule-plan",item.id)+'</article>';
}
function focusPlanHandle(key) {
  [...app.querySelectorAll(".drag-handle")].find(handle=>handle.dataset.id===key)?.focus();
}
async function movePlan(key, anchor, after) {
  if (key===anchor || !get("plans",key) || !get("plans",anchor)) return;
  await commit(next=>{
    const [item]=next.plans.splice(next.plans.findIndex(plan=>plan.id===key),1);
    const target=next.plans.findIndex(plan=>plan.id===anchor);
    next.plans.splice(target+(after?1:0),0,item);
  });
  planPick=null;
  render();
  focusPlanHandle(key);
}
function plans() {
  const scheduled = new Set(data.events.map(item=>item.planId));
  const visible = sortedPlans(data.plans.filter(item=>(!filters.kinds.size || filters.kinds.has(item.kind||"task")) && matchesTags(item,"plans") &&
    (!planFilter || (planFilter==="overdue"&&!item.done&&item.due&&item.due<civilToday()) || (planFilter==="pending"&&!item.done&&!scheduled.has(item.id)))));
  return title("计划")+'<div class="toolbar">'+filterMenu("kinds","类型",planKinds)+
    tagSelect("plans")+'<select aria-label="状态筛选" data-change="plan-filter">'+[["","全部状态"],["overdue","已逾期／延期"],["pending","未安排"]].map(([key,label])=>
    '<option value="'+key+'"'+selected(key===planFilter)+'>'+label+'</option>').join("")+'</select>'+button("＋ 新建","edit-plan","","primary")+'</div>'+
    '<div class="plan-row plan-header"><span class="plan-header-actions">'+sortHeading("manual","计划")+'<span class="mobile-only">'+sortHeading("due","截止日")+'</span></span>'+
    '<span class="plan-meta">标签</span><span class="plan-meta">'+sortHeading("due","截止日")+'</span><span class="plan-meta">预计</span>'+sortHeading("priority","优先级")+'<span></span></div><div class="small-stack">'+
    (visible.map(item=>planRow(item)).join("")||'<p class="empty">没有符合筛选条件的计划。</p>')+'</div>';
}

function calendar() {
  const firstWeekday=prefs.weekStart==="sunday"?0:1, weekdays="日一二三四五六";
  const weekdayLabels=(weekdays.slice(firstWeekday)+weekdays.slice(0,firstWeekday)).split("");
  const startOfWeek=value=>shiftDay(value,-((localDate(value).getDay()-firstWeekday+7)%7));
  const weekStart=startOfWeek(monthDate);
  const monthStart=monthDate.slice(0,8)+"01";
  const gridStart=startOfWeek(monthStart);
  const calEvents = value => agendaEvents(data.events,value).filter(item=>{
    if (!matchesTags(item,"calendar")) return false;
    const source=sourceTagId(item.source);
    return calendarMode!=="month" || (tag(item.tag).month!==false&&tag(source).month!==false) ||
      filters.calendar.has(item.tag)||filters.calendar.has(source);
  });
  const range = calendarMode==="week"?shortDay(weekStart)+" — "+shortDay(shiftDay(weekStart,6)):
    monthDate.slice(0,7).replace("-"," 年 ")+" 月";
  const tools = '<div class="toolbar">'+button("‹","calendar-date","-1")+'<strong>'+esc(range)+'</strong>'+
    button("›","calendar-date","1")+button("↶ 今天","calendar-today","","calendar-jump")+
    '<div class="calendar-segment" role="group" aria-label="日历显示方式">'+[["week","周列表"],["month","月列表"]].map(([key,label])=>
      '<button type="button" data-action="cal-mode" data-id="'+key+'" aria-pressed="'+(calendarMode===key)+'">'+label+'</button>').join("")+'</div>'+
    (calendarMode==="month"?button("简洁","month-mode","compact",monthMode==="compact"?"quiet":"")+button("详情","month-mode","detailed",monthMode==="detailed"?"quiet":""):"")+
    tagSelect("calendar")+button("导入","page","sources")+button("导出","page","export","quiet")+'</div>';
  const today=todayDate();
  const daySection=(value,items)=>'<section data-calendar-day="'+value+'" tabindex="-1" class="calendar-day '+(value===today?"calendar-today":"")+'"><h2>'+
    esc(shortDay(value))+(value===today?' <span class="chip">今天</span>':"")+'</h2>'+
    (calendarMode==="week"&&!items.length?'<p class="muted">无日程</p>':agenda(items,{date:value,compact:true,source:agendaEvents(data.events,value)}))+'</section>';
  if (calendarMode==="week") {
    return title("周列表")+tools+'<div class="calendar-list week-list" role="region" aria-label="周'+weekdayLabels[0]+'至周'+weekdayLabels[6]+'" tabindex="0">'+
      Array.from({length:7},(_,i)=>shiftDay(weekStart,i)).map(value=>daySection(value,calEvents(value))).join("")+'</div>';
  }
  const cells=Array.from({length:42},(_,i)=>shiftDay(gridStart,i)).map(value=>{
    const items=calEvents(value), month=monthDate.slice(0,7);
    const displays=monthMode==="compact" ? '<span class="dots">'+items.slice(0,5).map(item=>'<i style="'+tagStyle(item.tag)+'"></i>').join("")+'</span>' :
      items.slice(0,2).map(item=>'<span class="cal-item" style="'+tagStyle(item.tag)+'">'+esc(item.title)+'</span>').join("")+
      (items.length>2?'<small>+'+(items.length-2)+'</small>':"");
    return '<button type="button" class="month-day '+(value.startsWith(month)?"":"outside")+'" data-action="select-day" data-id="'+value+
      '" aria-label="'+value+'，'+items.length+' 项" aria-pressed="'+(value===monthDate)+'"><strong>'+Number(value.slice(-2))+'</strong>'+displays+'</button>';
  }).join("");
  const start=localDate(monthStart);
  start.setMonth(start.getMonth()+1,0);
  const list=Array.from({length:start.getDate()},(_,i)=>shiftDay(monthStart,i)).map(value=>{
    const items=calEvents(value);
    return items.length||value===monthDate||value===today?daySection(value,items):"";
  });
  return title("月列表")+tools+'<div class="month-grid">'+weekdayLabels.map(label=>'<span class="month-label">'+label+'</span>').join("")+cells+
    '</div><div class="calendar-list">'+list.join("")+'</div>';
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

function finishNote() {
  noteDraft=noteBaseline=null;
  goto(noteReturn);
}

const financeCategoryMap = () => new Map(data.financeCategories.map(category=>[category.id,category]));
const financePath = (categories,key) => categoryAncestors(categories,key).reverse().map(category=>category.name).join(" / ");
const financeMonthEntries = () => data.financeEntries.filter(entry=>entry.date.slice(0,7)===financeMonth);
const financeWritable = () => mode!=="home" || homeFinance;
const financeAvailability = () => financeWritable()?"":'<p class="panel">'+financeUpgrade+' <a href="./tailscale-setup.md">家中连接教程</a></p>';

function financeMonthControl() {
  return '<div class="finance-month"><button type="button" data-action="finance-month-step" data-id="-1" aria-label="上个月">‹</button>'+
    '<input type="month" id="finance-month" data-change="finance-month" aria-label="月份" value="'+financeMonth+'" ' +
    'min="0001-01" max="9999-12" pattern="[0-9]{4}-[0-9]{2}" placeholder="YYYY-MM">'+
    '<button type="button" data-action="finance-month-step" data-id="1" aria-label="下个月">›</button></div>';
}

function changeFinanceMonth(month,focus) {
  if (!isFinanceMonth(month)) throw new Error("月份格式为 YYYY-MM");
  financeMonth=month;
  render();
  app.querySelector(focus)?.focus();
}

function financeBadge(category) {
  const color=hex(category.color)||"#646477";
  return '<span class="finance-icon" style="--folder-color:'+color+'">'+(icon(category.icon)||icon("folder-open"))+'</span>';
}

function financeLedger() {
  const categories=financeCategoryMap(), entries=financeMonthEntries();
  const {expense,income}=financeTotals(entries,categories);
  const amounts=[["income","收入",income],["expense","支出",expense],["net","结余",income-expense]];
  const rows=entries.filter(entry=>!financeFilter||entry.kind===financeFilter)
    .sort((a,b)=>b.date.localeCompare(a.date)||b.id.localeCompare(a.id)).map(entry=>{
      const category=categories.get(entry.categoryId), linked=eventNotes(entry);
      const amount=(entry.kind==="expense"?"−":"+")+formatAmount(entry.amount);
      return '<li class="finance-row">'+(category?financeBadge(category):"")+'<div class="finance-row-label">'+
        button(entry.title||"未命名流水","finance-edit-entry",entry.id,"plain")+'<p class="muted"><time datetime="'+esc(entry.date)+'">'+
        esc(entry.date)+'</time> · '+esc(financePath(categories,entry.categoryId))+'</p></div><div class="finance-row-actions">'+
        (linked.length?button("备忘录","finance-notes",entry.id,"quiet"):"")+'<strong class="finance-number finance-'+esc(entry.kind)+'">'+amount+'</strong></div></li>';
    }).join("");
  return '<section class="finance-view stack"><div class="row space">'+title("收支流水")+financeMonthControl()+'</div>'+financeAvailability()+
    '<dl class="finance-summary">'+amounts.map(([kind,label,amount])=>'<div><dt>'+label+'</dt><dd class="finance-number finance-'+kind+'">'+formatAmount(amount)+'</dd></div>').join("")+'</dl>'+
    '<div class="row space"><div class="row" role="group" aria-label="流水筛选">'+[["","全部"],...Object.entries(financeKinds)].map(([kind,label])=>
      '<button type="button" data-action="finance-filter" data-id="'+kind+'" aria-pressed="'+(financeFilter===kind)+'"'+(financeFilter===kind?' class="selected"':"")+'>'+label+'</button>').join("")+
    '</div>'+(financeWritable()?button("＋ 记一笔","finance-new-entry","","primary"):"")+'</div>'+
    (rows?'<ul class="finance-list" aria-label="流水明细">'+rows+'</ul>':'<p class="empty">'+(financeFilter?"本月没有"+financeKinds[financeFilter]+"记录。":"本月还没有收支记录。")+'</p>')+'</section>';
}

function financeCategoryView() {
  const group=([kind,label])=>{
    const rows=categoryTree(data.financeCategories,kind).map(({category,depth})=>
      '<li class="finance-row finance-folder" style="--depth:'+Math.min(depth,5)+'">'+financeBadge(category)+
      '<div class="finance-row-label">'+button(category.name,"finance-edit-category",category.id,"plain")+'</div>'+
      (financeWritable()?button("＋ 子分类","finance-subcategory",category.id,"quiet"):"")+'</li>').join("");
    return '<section class="finance-group stack"><div class="row space"><h2>'+label+'分类</h2>'+
      (financeWritable()?button("＋ 新建分类","finance-new-category",kind,"quiet"):"")+'</div>'+
      (rows?'<ul class="finance-list" aria-label="'+label+'分类">'+rows+'</ul>':'<p class="empty">暂无分类。</p>')+'</section>';
  };
  return '<section class="finance-view stack">'+title("收支分类")+financeAvailability()+
    '<div class="finance-groups">'+Object.entries(financeKinds).map(group).join("")+'</div></section>';
}

function financeBudgetView() {
  const {amounts}=financeTotals(financeMonthEntries(),financeCategoryMap());
  const budgets=new Map(data.financeBudgets.map(budget=>[budget.id,budget.amount]));
  const group=([kind,label])=>{
    const rows=categoryTree(data.financeCategories,kind).map(({category,depth})=>{
      const monthly=budgets.get(budgetId(category.id,financeMonth)), amount=monthly??budgets.get(budgetId(category.id,""));
      const used=amounts.get(category.id)||0n;
      const goal=amount===undefined?null:BigInt(amount), income=kind==="income";
      const difference=goal===null?0n:goal-used;
      const status=goal===null?"未设置预算":difference>0n?(income?"距目标 ":"剩余 ")+formatAmount(difference):
        income?"已达目标":difference<0n?"超支 "+formatAmount(-difference):"已用完";
      const progress=goal===null?"":'<progress max="100" value="'+(used>=goal?100:used*100n/goal)+'" aria-label="'+esc(category.name+label+"预算进度")+'"></progress>';
      return '<li class="finance-budget-row finance-folder" style="--depth:'+Math.min(depth,5)+'">'+financeBadge(category)+
        '<div class="finance-row-label"><strong>'+esc(category.name)+'</strong><p class="muted">已'+label+' '+formatAmount(used)+
        (goal===null?"":' / '+formatAmount(goal)+(monthly===undefined?" · 默认":" · 本月"))+'</p>'+progress+'</div><div class="finance-budget-status">'+
        '<span class="muted '+(!income&&difference<0n?"danger":"")+'">'+status+'</span>'+
        (financeWritable()?button(goal===null?"设置预算":"调整预算","finance-edit-budget",category.id,"quiet"):"")+'</div></li>';
    }).join("");
    return '<section class="stack"><h2>'+label+'预算</h2>'+(rows?'<ul class="finance-list" aria-label="'+label+'预算">'+rows+'</ul>':'<p class="empty">暂无分类。</p>')+'</section>';
  };
  return '<section class="finance-view stack"><div class="row space">'+title("月度预算")+financeMonthControl()+'</div>'+financeAvailability()+
    '<p class="muted">各文件夹的实际金额包含所有子分类。本月预算优先于默认月预算。</p>'+
    '<div class="finance-groups">'+Object.entries(financeKinds).map(group).join("")+'</div></section>';
}

function financeCategoryChoices(kind,excluded="") {
  const categories=financeCategoryMap();
  return categoryTree(data.financeCategories,kind).flatMap(({category})=>categoryAncestors(categories,category.id).some(item=>item.id===excluded)?[]:
    [[category.id,financePath(categories,category.id)]]);
}

function financeDialog(kind,name,body,extra="") {
  if (!financeWritable()) throw new Error(financeUpgrade);
  dialog(dialogForm(kind,name,body+'<p class="finance-error" role="alert" data-finance-error hidden></p>',extra));
}

function financeEntryEditor(item) {
  const today=civilToday(), kind=item?.kind||financeFilter||"expense";
  const date=item?.date||(today.startsWith(financeMonth)?today:financeMonth+"-01");
  options.set("finance-entry",item);
  financeDialog("finance-entry",item?"编辑收支":"记一笔",
    '<div class="form-grid">'+select("kind","收支类型",Object.entries(financeKinds),kind)+field("date","日期",date,"date","required")+'</div>'+
    field("title","标题",item?.title,"text","required maxlength=120")+
    '<label>分类<select required name="categoryId" data-finance-category>'+financeEntryChoices(kind,item?.categoryId)+'</select></label>'+
    field("amount","金额",item?formatAmount(item.amount,{group:false}):"","text",'required maxlength="120" inputmode="decimal" placeholder="例如 120＋30×2"')+
    '<details class="finance-calculator"><summary>计算器</summary><div class="finance-keypad" role="group" aria-label="四则运算按键">'+
    ["7","8","9","÷","4","5","6","×","1","2","3","−","0",".","⌫","+","清空","＝"].map(key=>button(key,"finance-calc",key,key==="＝"?"primary":"")).join("")+
    '</div></details>'+linksField(item||{})+'<details><summary>高级设置</summary><label>备注<textarea name="memo" maxlength="2000">'+
    esc(item?.memo)+'</textarea></label></details>',item?button("删除流水","finance-delete-entry",item.id,"danger"):"");
  const amount=editor.querySelector('[name="amount"]');
  amount.setSelectionRange(amount.value.length,amount.value.length);
}

function financeEntryChoices(kind,value) {
  const choices=financeCategoryChoices(kind);
  return '<option value="">'+(choices.length?"请选择分类":"请先在分类页新建分类")+'</option>'+
    choices.map(([key,name])=>'<option value="'+esc(key)+'"'+selected(key===value)+'>'+esc(name)+'</option>').join("");
}

function financeCategoryEditor(kind,item,parentId="") {
  options.set("finance-category",{kind,item});
  financeDialog("finance-category",item?"编辑分类":"新建"+financeKinds[kind]+"分类",
    field("name","分类名称",item?.name,"text","required maxlength=60")+
    select("parentId","上级文件夹",[["","顶层文件夹"],...financeCategoryChoices(kind,item?.id)],item?.parentId??parentId)+
    iconField(item||{icon:"folder-open"})+tagColourField(item||{color:kind==="income"?"#277853":"#7958b2"},"分类颜色"),
    item?button("删除分类","finance-delete-category",item.id,"danger"):"");
}

function financeBudgetEditor(category) {
  options.set("finance-budget",{category,month:financeMonth});
  const amount=month=>{
    const budget=get("financeBudgets",budgetId(category.id,month));
    return budget?formatAmount(budget.amount,{group:false}):"";
  };
  financeDialog("finance-budget","设置月度预算",'<p>'+esc(financePath(financeCategoryMap(),category.id))+'</p>'+
    field("defaultAmount","默认月预算",amount(""),"text","maxlength=120 inputmode=decimal")+
    field("monthAmount",financeMonth+" 月预算",amount(financeMonth),"text","maxlength=120 inputmode=decimal")+
    '<p class="muted">本月留空时沿用默认值。清空对应字段可移除该项预算设置。</p>');
}

function financeFeedback(form,message="") {
  const feedback=form?.querySelector("[data-finance-error]");
  if (!feedback) return false;
  feedback.textContent=message;
  feedback.hidden=!message;
  if (message) feedback.scrollIntoView({block:"nearest"});
  return true;
}

function financeCalculate(key,form) {
  const amount=form.elements.amount;
  if (key==="清空") amount.value="";
  else if (key==="＝") amount.value=formatAmount(amountFromExpression(amount.value,{allowZero:true}),{group:false});
  else {
    const {selectionStart:start,selectionEnd:end}=amount;
    const erase=key==="⌫", from=erase&&start===end?Math.max(0,start-1):start;
    if (erase||amount.value.length-(end-from)<amount.maxLength) amount.setRangeText(erase?"":key,from,end,"end");
  }
  financeFeedback(form);
}

async function financeSave(kind, fields, value) {
  if (!financeWritable()) throw new Error(financeUpgrade);
  const base=options.get("dialog-baseline");
  const save=(collection,entry)=>commit(next=>saveRecord(next,collection,entry),{base,finance:true});
  if (kind==="finance-entry") {
    const item=options.get(kind), title=value.title.trim(), amount=amountFromExpression(value.amount);
    if (!title) throw new Error("请输入流水标题");
    await save("financeEntries",{id:item?.id||id(),kind:value.kind,title,date:value.date,amount,
      categoryId:value.categoryId,notes:fields.getAll("notes"),memo:value.memo.trim()});
    financeMonth=value.date.slice(0,7);
    if (financeFilter && financeFilter!==value.kind) financeFilter="";
  } else if (kind==="finance-category") {
    const {item,kind:direction}=options.get(kind), name=value.name.trim();
    if (!name) throw new Error("请输入分类名称");
    await save("financeCategories",{id:item?.id||id(),kind:direction,name,parentId:value.parentId,icon:value.icon,color:hex(value.color)});
  } else {
    const {category,month}=options.get(kind);
    const limits=[["",value.defaultAmount],[month,value.monthAmount]].map(([month,input])=>({id:budgetId(category.id,month),
      categoryId:category.id,month,amount:input.trim()?amountFromExpression(input,{allowZero:true}):null}));
    await commit(next=>{
      for (const limit of limits) {
        if (limit.amount===null) next.financeBudgets=next.financeBudgets.filter(budget=>budget.id!==limit.id);
        else saveRecord(next,"financeBudgets",limit);
      }
    },{base,finance:true});
  }
  editor.close();
  if (page!=="note-editor") render();
}

async function financeDelete(collection,key) {
  if (!financeWritable()) throw new Error(financeUpgrade);
  const category=collection==="financeCategories";
  if (category&&(data.financeCategories.some(item=>item.parentId===key)||data.financeEntries.some(item=>item.categoryId===key)||
      data.financeBudgets.some(item=>item.categoryId===key))) throw new Error("请先移走子分类和流水，并清除该分类的预算。");
  if (!confirm(category?"删除这个空分类？":"删除这笔流水？")) return;
  await commit(next=>{next[collection]=next[collection].filter(item=>item.id!==key);},{base:options.get("dialog-baseline"),finance:true});
  editor.close();
  if (page!=="note-editor") render();
}

function guideContent() {
  return '<div class="settings-doc">'+esc(guide.replace(/^#{1,3} /gm,"").replaceAll("`",""))+
    '</div><p><a href="./tailscale-setup.md" target="_blank" rel="noopener">打开完整教程</a></p>';
}
function settings() {
  const themeOptions=Object.entries(layout.tokens.themes).map(([key,value])=>'<button type="button" data-action="theme" data-id="'+key+
    '" aria-pressed="'+(prefs.theme===key)+'"><span class="swatch" style="--sample:'+value.accent+'"></span>'+esc(value.label)+'</button>').join("");
  const onlyHome = mode==="home"?'<p class="muted">在家中服务设置提醒同步密钥后，用 iPhone 快捷指令读取专用数据源。</p>'+
    '<p><code>'+esc(endpoint(archivePath("/api/reminders")+"&zone="+encodeURIComponent(timeZone())+"&dayStart="+boundary()/60))+'</code></p>':'<p class="muted">家中会话可以把勾选的日程交给 iPhone 快捷指令同步。</p>';
  const records=mode==="home"?slots:localSlots();
  const keySaved=Boolean(prefs.address&&savedHomeConnection()?.origin===prefs.address);
  const connection='<section class="panel stack"><h2>家中连接</h2><form id="connection-form" class="stack">'+
    field("address","本机或 Tailscale 地址",prefs.address,"text",'inputmode="url" placeholder="127.0.0.1:8787"')+
    field("key","访问密钥","","password",'autocomplete="off"'+(keySaved?' placeholder="已保存，可填写新密钥"':''))+
    '<p class="muted">点「刷新并应用」会保存当前设置并连接。访问密钥保存在当前浏览器，清空地址并保存可移除密钥。</p>'+
    '<div class="row"><button type="submit" name="intent" value="save" class="primary">保存连接设置</button><button type="submit" name="intent" value="test">测试连接</button>'+
    '<button type="submit" name="intent" value="apply">刷新并应用</button>'+(prefs.address?button("刷新并使用本机","use-local"):"")+'</div></form>'+
    '<details><summary>如何连接 Tailscale</summary>'+guideContent()+'</details></section>';
  const archives='<section class="panel stack"><h2>存档</h2><p class="muted">当前使用'+(mode==="home"?"家中":"本机")+'存档。切换、创建、合并均保留原存档。</p>'+
    '<div class="row"><label>存档位 <select data-change="slot" aria-label="选择存档位">'+records.map(slot=>
      '<option value="'+esc(slot.id)+'"'+selected(slot.id===activeSlot)+'>'+esc(slot.name)+'</option>').join("")+'</select></label>'+
    button("＋ 新建存档","new-archive","","quiet")+button("重命名存档","rename-archive")+button("合并存档","merge-archive")+'</div></section>'+
    '<section class="panel stack"><h2>备份</h2><div class="row">'+button("导出 JSON 备份","backup")+
    '<label>从 JSON 恢复<input type="file" accept=".json,application/json" id="restore"></label></div></section>';
  const zones=[...new Set(["UTC",deviceZone,"Asia/Tokyo","Asia/Shanghai","Asia/Hong_Kong","Asia/Singapore","Europe/London","America/New_York","America/Los_Angeles",
    ...(Intl.supportedValuesOf?.("timeZone")||[])])];
  const schedule='<section class="panel stack"><h2>日程时间</h2><label class="checkbox"><input type="checkbox" data-change="extended-day"'+check(prefs.extendedDay)+
    '>30 小时制（06:00–30:00）</label><label>时区<select aria-label="时区" data-change="time-zone"><option value="">跟随设备（'+esc(deviceZone)+'）</option>'+
    zones.map(zone=>'<option value="'+esc(zone)+'"'+selected(prefs.timeZone===zone)+'>'+esc(zone)+'</option>').join("")+'</select></label>'+
    '<label>默认输入方式 <select data-change="timing-default"><option value="end"'+selected(prefs.timing==="end")+
    '>输入结束时间</option><option value="duration"'+selected(prefs.timing==="duration")+'>输入持续时长</option></select></label></section>'+
    '<section class="panel stack"><h2>日历显示</h2><div class="form-grid"><label>默认日历视图<select data-change="calendar-default"><option value="week"'+selected(prefs.calendarMode==="week")+
    '>周列表</option><option value="month"'+selected(prefs.calendarMode==="month")+'>月列表</option></select></label><label>默认月历密度<select data-change="month-default"><option value="compact"'+
    selected(prefs.monthMode==="compact")+'>简洁</option><option value="detailed"'+selected(prefs.monthMode==="detailed")+'>详情</option></select></label>'+
    '<label>每周起始日<select data-change="week-start">'+weekStartSetting.options.map(([key,label])=>
      '<option value="'+esc(key)+'"'+selected(prefs.weekStart===key)+'>'+esc(label)+'</option>').join("")+'</select></label></div></section>'+
    '<section class="panel stack"><h2>今日待排任务</h2><label>最低优先级<input type="number" step="any" inputmode="decimal" data-change="today-plan-threshold" value="'+todayPlanThreshold()+'"></label></section>'+
    '<section class="panel stack"><h2>Apple 提醒事项</h2>'+onlyHome+'<p><a href="./reminders-setup.md" target="_blank" rel="noopener">查看 iPhone 快捷指令配置</a></p></section>';
  const appearance='<section class="panel stack"><h2>主题颜色</h2><div class="theme-options">'+themeOptions+'</div></section>'+
    '<section class="panel stack"><h2>底部工具栏</h2><label class="checkbox"><input type="checkbox" data-change="show-command"'+check(prefs.showCommand)+'>显示自然语言对话</label></section>';
  const about='<section class="panel stack"><h2>关于 Personal Planner</h2><p>用于整理日程、长期计划和备忘录。</p><p>软件版本 <strong>v'+esc(layout.revision)+
    '</strong></p><div class="row"><a href="'+esc(layout.about.authorUrl)+'" target="_blank" rel="noopener noreferrer">作者 GitHub</a><a href="'+
    esc(layout.about.issuesUrl)+'" target="_blank" rel="noopener noreferrer">反馈问题</a></div></section>';
  const sections={connection,archives,schedule,appearance,about};
  return '<div class="stack">'+title("设置")+'<div class="settings-layout"><nav class="settings-nav" aria-label="设置分类">'+
    settingsPages.map(([key,label])=>'<button type="button" data-action="settings-page" data-id="'+key+'"'+
      (settingsPage===key?' aria-current="page"':'')+'>'+label+'</button>').join("")+
    '</nav><div class="stack settings-content">'+sections[settingsPage]+'</div></div></div>';
}

function tags() {
  return heading("标签管理")+'<div class="toolbar">'+button("＋ 新建标签","edit-tag","","primary")+'</div>'+
    data.tags.map(item=>'<div class="data-row"><div>'+tagChip(item.id)+' <small class="muted">'+data.events.filter(e=>e.tags?.includes(item.id)||e.tag===item.id).length+
      ' 日程 · '+data.plans.filter(p=>p.tags?.includes(item.id)||p.tag===item.id).length+' 计划 · 月历'+(item.month?"显示":"隐藏")+
      (item.importSource?" · 日历来源":"")+
      '</small></div>'+button("编辑","edit-tag",item.id)+'</div>').join("");
}
function feedHelpMarkup() {
  return feedHelp?'<p>'+esc(feedHelp.message)+'</p><p><a href="'+esc(feedHelp.url)+
    '" target="_blank" rel="noopener noreferrer">日历源链接</a>。电脑上可右键选择「链接另存为」，文件名填 calendar.ics，再在上方导入。</p>':"";
}
function calendarSourceRows() {
  const sourceTags=data.tags.filter(activeSourceTag);
  if (!sourceTags.length) return "";
  const subscriptions=new Set(data.feeds.map(feed=>feed.id));
  return '<section class="panel stack"><h2>已导入的日历</h2>'+sourceTags.map(item=>'<div class="data-row calendar-source-row"><strong>'+esc(item.name)+'</strong>'+
    '<div class="row"><label class="checkbox"><input type="checkbox" data-change="source-ignore-conflicts" value="'+esc(item.id)+
    '" aria-label="'+esc(item.name)+' · 忽略冲突提示"'+check(item.ignoreConflicts)+'>忽略冲突提示</label>'+
    (subscriptions.has(item.importSource)?button("刷新","refresh-feed",item.importSource)+button("移除","remove-feed",item.importSource,"danger"):"")+
    '</div></div>').join("")+'</section>';
}
function sources() {
  return '<div class="stack">'+heading("导入")+'<p class="muted">导入后会自动创建来源标签，可在「标签」中改名、配色和调整月历显示。</p>'+
    '<section class="panel stack"><h2>导入 .ics</h2><label>选择日历文件<input id="import-ics" type="file" accept=".ics,text/calendar"></label></section>'+
    '<form class="panel stack" id="feed-form"><h2>订阅日历</h2>'+field("name","名称")+
    field("url","HTTPS 或 webcal 网址","","text","required")+'<div><button class="primary">新增订阅并刷新</button></div></form>'+
    '<div id="feed-help" class="panel stack" role="status"'+(feedHelp?"":" hidden")+'>'+feedHelpMarkup()+'</div>'+
    calendarSourceRows()+'</div>';
}
function exportView() {
  return '<form class="stack" id="export-form">'+heading("日历导出")+
    '<div class="form-grid">'+field("from","开始日期","","date")+field("until","结束日期","","date")+'</div>'+
    '<fieldset><legend>按标签匹配任意一项</legend><div class="row">'+data.tags.map(item=>'<label class="checkbox"><input type="checkbox" name="tags" value="'+esc(item.id)+'">'+tagChip(item.id)+'</label>').join("")+
    '<label class="checkbox"><input type="checkbox" name="tags" value="untagged">无标签</label></div></fieldset>'+
    '<label class="checkbox"><input type="checkbox" name="external">包括导入的日程</label><div id="export-count" class="panel"></div>'+
    '<div class="row"><button class="primary" name="intent" value="download">下载 .ics</button><button name="intent" value="subscribe" '+(mode==="home"?"":"disabled")+'>生成 Apple 订阅链接</button></div>'+
    (mode==="local"?'<p class="muted">持续订阅在家中会话中可用。</p>':"")+'</form>';
}
function exportFilter(form) {
  const fields=new FormData(form), tags=fields.getAll("tags");
  const external=fields.has("external");
  const range = {from:fields.get("from"),until:fields.get("until")};
  const matching=data.events.filter(e=>(external||!e.source)&&(!tags.length||tags.some(key=>key==="untagged"?(!e.tag&&!e.tags?.length):e.tag===key||e.tags?.includes(key))));
  return {tags,external,list:matching.filter(e=>{
    const date=itemDay(e);
    return (!range.from||date>=range.from)&&(!range.until||date<=range.until);
  })};
}
function showExportCount() {
  const form=$("#export-form");
  if (form) {
    const items=exportFilter(form).list;
    $("#export-count").innerHTML='<strong>匹配 '+items.length+' 项</strong>'+items.slice(0,5).map(e=>'<p>'+esc(itemDay(e))+'　'+esc(e.title)+'</p>').join("");
  }
}
function review() {
  const now=+new Date(), events=agendaEvents(data.events,day).filter(e=>!e.source);
  const completed=events.filter(e=>e.completedAt);
  const effectiveEnd=item=>+moments(item).end+(clocked(item)&&isPoint(item)?60000:0);
  const late=completed.filter(e=>+new Date(e.completedAt)>effectiveEnd(e)).length;
  const missed=events.filter(e=>!e.completedAt&&effectiveEnd(e)<now).length;
  const rate=events.length?Math.round(100*completed.length/events.length):0;
  return '<div class="stack">'+heading("每日回顾")+'<div class="row">'+dayControl(day,"day")+'</div><div class="panel stack"><h2>今日完成率 '+rate+'%</h2><progress value="'+rate+'" max="100"></progress><p>'+
    completed.length+' / '+events.length+' 项完成 · '+(completed.length-late)+' 项按时完成</p></div><div class="panel"><h2>未按计划 '+(late+missed)+' 项</h2><p>晚完成 '+late+' 项 · 已过时段 '+missed+' 项 · 仍可安排 '+(events.length-completed.length-missed)+' 项</p></div></div>';
}
function templateIdentity(item) {
  const tags=[...new Set([item.tag,...(Array.isArray(item.tags)?item.tags:[])])];
  const chips=tags.map(tagChip).join("");
  return '<div class="template-identity"><strong class="template-name" style="'+colourStyle(tagColours(item.tag,item.color))+'">'+icon(item.icon)+esc(item.title)+'</strong>'+
    (chips?'<div class="template-tags">'+chips+'</div>':"")+'</div>';
}
function templates() {
  return '<div class="stack">'+heading("日模板")+'<div class="row">'+button("＋ 新建模板","new-template","","primary")+button("从当天保存模板","template-from-day")+'</div>'+
    data.templates.map(item=>'<div class="data-row template-list-row">'+templateIdentity(item)+'<div class="row template-list-actions">'+button("编辑","edit-template",item.id)+
      button("套用","apply-template",item.id,"quiet")+button("删除","delete-template",item.id,"danger")+'</div></div>').join("")+
    (data.templates.length?"":'<p class="empty">可以先排好一天，再把它存为模板。</p>')+'</div>';
}

const views={today,plans,calendar,notes,"note-editor":noteEditor,settings,tags,sources,export:exportView,review,templates,"template-edit":templateView,
  finance:financeLedger,"finance-categories":financeCategoryView,"finance-budgets":financeBudgetView};
function render() {
  backgroundRenderPending=false;
  if (booting) {
    app.innerHTML='<main class="shell"><div class="content"><h1>个人规划</h1><p>正在连接家中存档…</p></div></main>';return;
  }
  const weekScroll=app.querySelector(".week-list")?.scrollLeft;
  app.innerHTML=shell(views[page]());
  const week=weekScroll&&app.querySelector(".week-list");
  if (week) week.scrollLeft=weekScroll;
  showExportCount();
}

const dialogForm = (kind,heading,body,extra="") => '<form class="dialog-form" data-form="'+kind+'"><header class="dialog-heading">'+title(heading)+
  '</header><div class="dialog-scroll">'+body+'</div>'+
  '<div class="submit-bar">'+extra+button("取消","close-dialog")+'<button class="primary">保存</button></div></form>';

function fitEditorToViewport() {
  if (!editor.open || !visualViewport) return;
  const {width,height,offsetLeft,offsetTop,scale}=visualViewport;
  const {clientWidth,clientHeight}=document.documentElement;
  const fit=scale>1 || width<clientWidth-1 || height<clientHeight-1;
  editor.toggleAttribute("data-fit-viewport",fit);
  if (!fit) return;
  editor.style.setProperty("--editor-view-x",(offsetLeft+width/2)+"px");
  editor.style.setProperty("--editor-view-y",(offsetTop+height/2)+"px");
  editor.style.setProperty("--editor-view-width",width+"px");
  editor.style.setProperty("--editor-view-height",height+"px");
}
visualViewport?.addEventListener("resize",fitEditorToViewport);
visualViewport?.addEventListener("scroll",fitEditorToViewport);

function dialog(content,wide=false) {
  options.set("dialog-baseline",data);
  editor.classList.toggle("editor-wide",wide);
  editor.innerHTML=content;
  editor.classList.toggle("editor-fixed",Boolean(editor.querySelector(".dialog-form")));
  if (!editor.open) editor.showModal();
  fitEditorToViewport();
}
function tagColourField(item,legend="标签颜色",attributes="") {
  const color=(hex(item.color)||layout.tokens.tags[item.tone]?.accent||layout.tokens.tags.study.accent).toLowerCase();
  return '<fieldset class="tag-field stack"'+attributes+'><legend>'+esc(legend)+'</legend><div class="tag-palette" aria-label="预设颜色">'+
    tagPresets.map(preset=>'<button type="button" class="tag-swatch" style="--sample:'+preset.color+'" title="'+esc(preset.label)+
      '" aria-label="'+esc(preset.label)+'" aria-pressed="'+(color===preset.color)+'" data-action="tag-preset" data-id="'+preset.color+'"></button>').join("")+
    '</div><div class="tag-rgb"><label>调色盘<input type="color" name="color" value="'+color+'"></label>'+
    rgb(color).map((value,index)=>field("rgb"+index,"RGB"[index],value,"number","min=0 max=255 required")).join("")+'</div></fieldset>';
}
function setTagColour(form,color,updateRGB=true) {
  form.elements.color.value=color;
  if (updateRGB) rgb(color).forEach((value,i)=>{form.elements["rgb"+i].value=value;});
  for (const button of form.querySelectorAll(".tag-swatch")) {
    button.setAttribute("aria-pressed",String(button.dataset.id===color));
  }
}
function tagFields(item) {
  const source=sourceTagId(item.source);
  const choices=(name,type)=>data.tags.filter(t=>type==="radio"||t.id!==source).map(t=>'<label class="tag-choice" style="'+tagStyle(t.id)+'"><input type="'+type+'" name="'+name+
    '" value="'+esc(t.id)+'"'+check(type==="radio"?item.tag===t.id:item.tags?.includes(t.id)&&item.tag!==t.id)+'>'+esc(t.name)+'</label>').join("");
  const noTag=source?"":'<label class="tag-choice"><input type="radio" name="tag" value=""'+check(!item.tag)+'>无标签</label>';
  return '<fieldset class="tag-field"><legend>主标签</legend><div class="row">'+noTag+choices("tag","radio")+
    '</div></fieldset><details><summary>其他标签</summary><div class="row">'+choices("tags","checkbox")+'</div></details>';
}
function linksField(item) {
  return '<details><summary>关联备忘录'+(item.notes?.length ? "（"+item.notes.length+"）":"")+'</summary>'+
    (data.notes.length ? data.notes.map(note=>'<label class="checkbox"><input name="notes" type="checkbox" value="'+esc(note.id)+'"'+check(item.notes?.includes(note.id))+'>'+esc(noteName(note))+'</label>').join("") :
      '<p class="muted">可从左上角切换到备忘录，新建后回来关联。</p>')+'</details>';
}
function iconGallery(group,selectedIcon) {
  const iconButton=(key,label,content) => '<button type="button" data-action="choose-icon" data-id="'+key+'" title="'+esc(label)+
    '" aria-label="'+esc(label)+'" aria-pressed="'+(selectedIcon===key)+'">'+content+'</button>';
  return iconButton("","无图标",'<span aria-hidden="true">∅</span>')+
    Object.entries(group.icons).map(([key,label])=>iconButton(key,label,icon(key))).join("");
}
function iconField(item) {
  const selectedIcon=item.icon||"";
  const group=iconGroups.find(group=>Object.hasOwn(group.icons,selectedIcon))||iconGroups[0];
  return '<details class="icon-field"><summary>图标 <span data-icon-selection>'+icon(item.icon)+'</span></summary><div class="icon-categories" role="group" aria-label="图标分类">'+
    iconGroups.map(entry=>'<button type="button" data-action="icon-group" data-id="'+entry.id+'" aria-pressed="'+(group===entry)+'">'+esc(entry.label)+'</button>').join("")+
    '</div><div class="icon-picker" role="group" aria-label="'+esc(group.label)+'图标">'+iconGallery(group,selectedIcon)+
    '</div><input type="hidden" name="icon" value="'+esc(selectedIcon)+'"></details>';
}
function priorityEditor(value=50) {
  return '<div class="priority-control"><label class="priority-input '+priorityTone(value)+'">数字优先级<input name="priority" type="number" step="any" required value="'+esc(value)+'"></label>'+
    '<div class="row">'+button("高","preset-priority","75","priority high")+button("中","preset-priority","50","priority medium")+button("低","preset-priority","25","priority low")+'</div></div>';
}
function planEditor(item=null) {
  item ||= {id:id(),title:"",kind:"task",priority:50,minutes:30};
  options.set("plan",item);
  dialog(dialogForm("plan",get("plans",item.id)?"编辑计划":"新建计划",
    field("title","名称",item.title,"text","required maxlength=200")+
    '<div class="form-grid">'+select("kind","类型",planKinds,item.kind||"task")+
    field("due","截止日",item.due||"","date")+field("minutes","预计分钟数",item.minutes??30,"number","min=1 max=1440 required")+'</div>'+
    priorityEditor(item.priority??50)+
    tagFields(item)+iconField(item)+linksField(item)+'<details><summary>高级设置</summary>'+
    '<label>备注<textarea name="memo">'+esc(item.memo)+'</textarea></label>'+field("parentId","所属目标",item.parentId||"","hidden").replace("<label>所属目标","<label>")+
    (item.kind==="goal"?'<div class="row">'+button("新建下一步","goal-step",item.id)+'</div>':"")+'</details>'+
    (item.kind==="goal"?data.plans.filter(p=>p.parentId===item.id).map(p=>'<div class="data-row">'+esc(p.title)+button("编辑","edit-plan",p.id)+'</div>').join(""):""),
    get("plans",item.id)?button("删除","delete-plan",item.id,"danger"):""));
}

const inputClockType = () => prefs.extendedDay?"text":"time";
const inputClockPattern = "[0-2]?[0-9]:[0-5][0-9]|30:00";
function readClock(value,end=false) {
  if (!/^\d{1,2}:[0-5]\d$/.test(value||"")) return NaN;
  const minute=planningMinute(hm(value),boundary());
  return minute<boundary()+1440+(end?1:0)?minute:NaN;
}
const editorEndClock = minute => prefs.extendedDay?displayClock(minute>1800?minute-1440:minute):clock(minute);

const templateMaxHour=()=>prefs.extendedDay?templateBlockStart.extendedMaxHour:templateBlockStart.maxHour;
function templateStartPicker(start) {
  const [hour,minute]=start.split(":");
  const part=(name,label,current,max,step)=>{
    const values=Array.from({length:max/step+1},(_,index)=>String(index*step).padStart(2,"0"));
    return '<div class="template-time-part"><input name="'+name+'" aria-label="'+label+'" value="'+esc(current)+'" inputmode="numeric" pattern="[0-9]{1,2}" required>'+
      '<select data-time-part="'+name+'" aria-label="选择'+label+'"><option value="">▾</option>'+
      values.map(value=>'<option>'+value+'</option>').join("")+'</select></div>';
  };
  return '<div data-event-fields="start"><div class="field-top"><label id="template-start-label" data-start-label>开始</label></div>'+
    '<div class="template-start-picker" role="group" aria-labelledby="template-start-label">'+
    part("startHour","小时",hour,templateMaxHour(),1)+'<span aria-hidden="true">:</span>'+
    part("startMinute","分钟",minute,templateBlockStart.maxMinute,templateBlockStart.stepMinutes)+'</div></div>';
}
function eventStartMinute(form) {
  const {start,startHour,startMinute}=form.elements;
  if (start) return readClock(start.value);
  const hour=Number(startHour.value), minute=Number(startMinute.value);
  if (!/^\d{1,2}$/.test(startHour.value)||!/^\d{1,2}$/.test(startMinute.value)||hour>templateMaxHour()||minute>templateBlockStart.maxMinute) return NaN;
  return planningMinute((hour*60+minute)%1440,boundary());
}

function eventEditor(item=null, context={}) {
  item ||= {id:id(),title:"",date:day,start:"09:00",end:"09:30",tags:[],notes:[]};
  options.set("event",{item,context});
  const linked=get("plans",item.planId);
  const existing=get("events",item.id)&&!context.template;
  const meta=eventMeta(item), point=isPoint(item);
  const transition = context.proposal ? '<div class="panel"><strong>自然语言变更预览</strong><p>'+esc(context.proposal)+'</p></div>' : "";
  const reminder = '<div class="form-grid" data-event-fields="reminder">'+select("reminderKind","提醒方式",[["normal","普通"],["urgent","紧急"]],item.reminder?.urgent?"urgent":"normal")+
    field("reminderBefore","提前分钟",item.reminder?.minutes??10,"number","min=0 max=10080")+'</div>'+
    (mode==="local"?'<p class="muted" data-event-fields="reminder">本机保留勾选。自动同步使用家中会话的数据。</p>':"");
  const metadata='<div class="row"><label class="checkbox"><input name="usePriority" type="checkbox"'+check(Number.isFinite(meta.priority))+'>优先级</label>'+
    '<label class="checkbox"><input name="useDue" type="checkbox"'+check(meta.due)+'>截止日</label></div>'+
    '<div data-event-fields="priority">'+priorityEditor(meta.priority??50)+'</div><div class="row event-deadline" data-event-fields="due">'+
    field("due","截止日期",meta.due,"date","required")+'<label class="checkbox"><input name="showDue" type="checkbox"'+check(item.showDue)+'>在今日显示截止日</label></div>';
  const timing = (item.timing || prefs.timing) === "duration";
  const date=context.template?templateDraft.date:itemDay(item);
  const rawStart=clocked(item)?item.start||"09:00":"09:00";
  const start=displayClock(planningMinute(hm(rawStart),boundary()));
  const duration=item.durationMinutes||(clocked(item)&&!point&&item.end?clockDuration(rawStart,item.end):30);
  const end=editorEndClock(hm(start)+duration);
  const timeAttrs=prefs.extendedDay?' pattern="'+inputClockPattern+'" placeholder="例如 26:00"':"";
  const startInput='<input id="time-start" type="'+inputClockType()+'" name="start" value="'+esc(start)+'"'+timeAttrs+' required>';
  const startField=context.template?templateStartPicker(start):'<div class="time-input" data-event-fields="start"><label><span data-start-label>开始</span>'+startInput+'</label></div>';
  dialog(dialogForm("event",context.template?"编辑模板时间块":existing?"编辑日程":"新建日程",
    '<div class="event-editor-grid">'+(!context.template?'<aside id="day-occupancy" class="panel"><div data-axis></div><div id="slots" class="slot-list" aria-live="polite" hidden></div></aside>':"")+
    '<div class="editor-fields">'+(linked?'<p class="muted">来自计划 · '+esc(linked.title)+'</p>':"")+
    field("title","标题",item.title,"text","required maxlength=200")+
    '<div class="form-grid event-times">'+(!context.template?'<div class="event-date">'+field("date",prefs.extendedDay?"计划日":"日期",date,"date","required")+'</div>':'<input type="hidden" name="date" value="'+esc(date)+'">')+
    startField+
    '<div data-event-fields="range"><div class="field-top"><label id="ends-label" for="time-end">'+(timing?"持续分钟":"结束")+'</label>'+
    button(timing?"改用结束":"改用时长","timing-mode")+'</div><input id="time-end" name="timeEnd" type="'+(timing?"number":inputClockType())+'" value="'+
    esc(timing?duration:end)+'" '+(timing?"min=1 max=1440":timeAttrs)+' required></div><input type="hidden" name="timing" value="'+(timing?"duration":"end")+'">'+
    '<div data-event-fields="float-duration">'+field("floatMinutes","持续分钟",duration,"number","min=1 max=1440 required")+'</div></div>'+
    (context.template&&!templateDraft.apply?select("templateGroupId","可选选项组",[["","始终套用"],...templateDraft.groups.map(group=>[group.id,group.name])],item.templateGroupId||""):"")+
    '<div class="event-options"><label class="checkbox"><input name="allDay" type="checkbox"'+check(item.allDay)+'>全天</label>'+
    '<label class="checkbox"><input name="point" type="checkbox"'+check(point)+'>时刻</label>'+
    '<label class="checkbox"><input name="flexible" type="checkbox"'+check(item.flexible)+'>不定时</label>'+
    (!context.template?'<button type="button" data-action="find-slot" aria-controls="slots">找空档</button>'+
      '<label class="checkbox" data-reminder-label><input name="reminder" aria-label="同步到 Apple 提醒事项" type="checkbox"'+check(item.reminder?.enabled)+
      '><span class="desktop-only">同步到 Apple 提醒事项</span><span class="mobile-only">Apple 提醒</span></label>':"")+'</div>'+
    (context.template?"":reminder)+(existing?(sourceIgnoresConflicts(item.source)?'<p class="muted" data-event-fields="conflicts">此日历来源已忽略冲突提示。</p>':
      '<label class="checkbox" data-event-fields="conflicts"><input name="ignoreConflict" type="checkbox"'+check(item.ignoreConflict)+'>忽略冲突图标</label>'):"")+
    metadata+tagFields(item)+iconField(item)+linksField(item)+
    '<details><summary>高级设置</summary><label>备注<textarea name="memo">'+esc(item.memo)+'</textarea></label></details>'+transition+'</div></div>',
    (existing&&linked?button("退回待排","return-to-plan",item.id,"quiet"):"")+(existing?button("删除","delete-event",item.id,"danger"):"")),!context.template);
  adjustEventForm(editor.querySelector("form"));
}
function adjustEventForm(form,changed="") {
  const {allDay,point,flexible,reminder,usePriority,useDue}=form.elements;
  if (changed==="allDay"&&allDay.checked) point.checked=flexible.checked=false;
  if ((changed==="point"&&point.checked)||(changed==="flexible"&&flexible.checked)) allDay.checked=false;
  const hasStart=!allDay.checked&&!flexible.checked, hasRange=hasStart&&!point.checked;
  form.querySelector("[data-start-label]").textContent=point.checked?"时刻":"开始";
  const visible={start:hasStart,range:hasRange,"float-duration":flexible.checked&&!point.checked,conflicts:hasStart,
    reminder:reminder?.checked&&!flexible.checked, priority:usePriority.checked,due:useDue.checked};
  for (const field of form.querySelectorAll("[data-event-fields]")) {
    field.hidden=!visible[field.dataset.eventFields];
    for (const input of field.querySelectorAll("input,select,button")) input.disabled=field.hidden;
  }
  const find=form.querySelector('[data-action="find-slot"]');
  if (find) find.disabled=!hasStart;
  if (reminder) {
    reminder.disabled=flexible.checked;
    form.querySelector("[data-reminder-label]").title=flexible.checked?"定下具体时刻后可同步提醒":"";
  }
  renderOccupancy(form);
}
function occupancyState(form) {
  if (!occupancyStates.has(form)) {
    const level=Math.max(0,occupancyLayout.zoomLevels.indexOf(read("pp.occupancyZoom",1)));
    occupancyStates.set(form,{level,drag:null});
  }
  return occupancyStates.get(form);
}
function draftAxisPosition(start,duration) {
  const offset=start-boundary(), end=Math.min(1440,offset+duration);
  const label=displayClock(start)+(duration?"–"+displayClock(start+duration):"");
  return {at:offset/14.4+"%",length:(end-offset)/14.4+"%",label};
}
function renderSlotPreview(form) {
  const axis=form.querySelector(".axis");
  const state=slotSuggestions.get(form);
  const start=state?.preview?hm(state.preview):NaN;
  let preview=axis?.querySelector(".axis-preview");
  if (!axis||!Number.isFinite(start)||start===eventStartMinute(form)) {preview?.remove();return;}
  if (!preview) {
    preview=document.createElement("span");
    preview.className="axis-block axis-preview";
    preview.title="预览空档";
    preview.setAttribute("aria-label","预览空档");
    axis.append(preview);
  }
  const position=draftAxisPosition(start,state.duration);
  preview.style.setProperty("--at",position.at);
  preview.style.setProperty("--length",position.length);
}
function renderOccupancy(form) {
  const panel=form.querySelector("[data-axis]");
  if (!panel) return;
  const scrollTop=panel.querySelector(".axis-viewport")?.scrollTop;
  const {level,drag}=occupancyState(form), zoom=occupancyLayout.zoomLevels[level];
  const date=form.elements.date.value;
  const startOfDay=boundary();
  const intervals=busyIntervals(data.events,date,options.get("event").item.id);
  const marks=Array.from({length:12*zoom+1},(_,index)=>'<span class="axis-mark" style="--at:'+index/(12*zoom)*100+'%">'+displayClock(startOfDay+index*120/zoom)+'</span>');
  const laneEnds=[];
  const blocks=intervals.map(slot=>{
    let lane=laneEnds.findIndex(end=>end<=slot.start);
    if(lane<0)lane=laneEnds.length;
    laneEnds[lane]=slot.end;
    return {...slot,lane};
  });
  const block=(start,end,style,extra,label) => '<span class="axis-block '+extra+'" style="'+style+
    ';--at:'+start/14.4+'%;--length:'+(end-start)/14.4+'%" title="'+esc(label)+'" aria-label="'+esc(label)+'"></span>';
  const start=eventStartMinute(form), point=form.elements.point.checked;
  const hasDraft=!form.elements.start.disabled&&Number.isFinite(start);
  const draft=hasDraft?draftAxisPosition(start,point?0:durationFrom(form)):null;
  const proposed=draft?'<span class="axis-block axis-draft'+(point?' axis-point':'')+(drag?' is-dragging':'')+
    '" style="--at:'+draft.at+';--length:'+draft.length+'" tabindex="0" role="slider" aria-label="日程开始时间" aria-orientation="vertical"'+
    ' aria-valuemin="'+startOfDay+'" aria-valuemax="'+(startOfDay+1439)+'" aria-valuenow="'+start+'" aria-valuetext="'+draft.label+'" title="'+draft.label+'"></span>':"";
  panel.innerHTML='<div class="axis-heading"><h2>当日占用</h2><div class="axis-zoom" role="group" aria-label="时间轴缩放">'+
    '<button type="button" data-action="zoom-occupancy" data-id="-1" aria-label="缩小时间轴"'+(level===0?' disabled':'')+'>−</button>'+
    '<span aria-live="polite">'+zoom+'×</span><button type="button" data-action="zoom-occupancy" data-id="1" aria-label="放大时间轴"'+
    (level===occupancyLayout.zoomLevels.length-1?' disabled':'')+'>＋</button></div></div><p class="muted">'+(date?esc(shortDay(date)):"选择日期")+
    (draft?' · 拖动虚线框调整时间':'')+'</p><div class="axis-viewport"'+(zoom>1?' tabindex="0" role="region" aria-label="滚动查看时间轴"':'')+'>'+
    '<div class="axis" style="--axis-zoom:'+zoom+'">'+marks.join("")+blocks.map(slot=>{
      const width=100/Math.max(1,laneEnds.length);
      return block(slot.start,slot.end,tagStyle(slot.event.tag)+';--left:'+width*slot.lane+'%;--width:'+width+'%',"",
        displayClock(startOfDay+slot.start)+"–"+displayClock(startOfDay+slot.end)+(tag(slot.event.tag).name?" · "+tag(slot.event.tag).name:""));
    }).join("")+proposed+'</div></div>';
  renderSlotPreview(form);
  const viewport=panel.querySelector(".axis-viewport");
  if (scrollTop!==undefined) viewport.scrollTop=scrollTop;
  else if (draft&&zoom>1) {
    const outline=viewport.querySelector(".axis-draft"), axis=outline.parentElement;
    viewport.scrollTop=axis.offsetTop+outline.offsetTop+(outline.offsetHeight-viewport.clientHeight)/2;
  }
}
function zoomOccupancy(form,delta) {
  const state=occupancyState(form), level=state.level+delta;
  if (level<0||level>=occupancyLayout.zoomLevels.length) return;
  const previous=form.querySelector(".axis-viewport"), axis=previous.querySelector(".axis");
  const draft=axis.querySelector(".axis-draft"), center=previous.scrollTop+previous.clientHeight/2;
  const draftCenter=draft?axis.offsetTop+draft.offsetTop+draft.offsetHeight/2:NaN;
  const anchor=(draftCenter>=previous.scrollTop&&draftCenter<=previous.scrollTop+previous.clientHeight?draftCenter:center)-axis.offsetTop;
  const ratio=anchor/axis.clientHeight;
  state.level=level;
  renderOccupancy(form);
  const next=form.querySelector(".axis-viewport"), nextAxis=next.querySelector(".axis");
  next.scrollTop=nextAxis.offsetTop+ratio*nextAxis.clientHeight-next.clientHeight/2;
  const zoomIn=form.querySelector('[data-action="zoom-occupancy"][data-id="'+delta+'"]');
  (zoomIn.disabled?form.querySelector('[data-action="zoom-occupancy"]:enabled'):zoomIn)?.focus({preventScroll:true});
  saveLocal("pp.occupancyZoom",occupancyLayout.zoomLevels[level]);
}
function durationFrom(form) {
  const difference=readClock(form.elements.timeEnd.value,true)-eventStartMinute(form);
  const amount=form.elements.timing.value==="duration"?Number(form.elements.timeEnd.value):
    difference===1440?1440:(difference+1440)%1440;
  return Number.isFinite(amount) && amount > 0 ? amount : 30;
}
function toggleTiming(form) {
  clearSlotSuggestions(form);
  const amount = durationFrom(form), timed=form.elements.timing, input=form.elements.timeEnd;
  const next=timed.value === "end" ? "duration":"end";
  timed.value=next;
  input.type=next==="duration"?"number":inputClockType();
  if (next==="duration") {input.removeAttribute("pattern");input.removeAttribute("placeholder");input.min="1";input.max="1440";input.value=amount;}
  else {
    input.removeAttribute("min");input.removeAttribute("max");
    if (prefs.extendedDay) {input.pattern=inputClockPattern;input.placeholder="例如 26:00";}
    const start=eventStartMinute(form);
    input.value=Number.isFinite(start)?editorEndClock(start+amount):"";
  }
  $("#ends-label").textContent=next==="duration"?"持续分钟":"结束";
  form.querySelector('[data-action="timing-mode"]').textContent=next==="duration"?"改用结束":"改用时长";
  renderOccupancy(form);
}
function clearSlotSuggestions(form) {
  slotSuggestions.delete(form);
  const list=form.querySelector("#slots");
  if (list) {list.hidden=true;list.replaceChildren();}
}
function showSlotSuggestions(form) {
  const list=form.querySelector("#slots");
  if (!list || form.elements.start.disabled || slotSuggestions.has(form)) return;
  const point=form.elements.point.checked, duration=point?1:durationFrom(form), start=readClock(form.elements.start.value);
  const current=options.get("event").item;
  const startOfDay=boundary();
  const choices=availableSlots(data.events,form.elements.date.value,duration,current.id,(Number.isFinite(start)?start:540)-startOfDay,startOfDay)
    .filter(key=>hm(key)!==start);
  slotSuggestions.set(form,{duration,choices,applied:null,preview:null,original:null});
  list.innerHTML=choices.length?'<h3>可用空档</h3><div class="row">'+choices.map(key=>{
    const end=hm(key)+duration;
    return '<button type="button" data-action="select-slot" data-id="'+key+'" aria-pressed="false" title="点击套用，再点一次还原">'+
      key+(point?'':'–'+displayClock(end))+'</button>';
  }).join("")+'</div>':'<p class="muted">这一天没有可替换的空档。</p>';
  list.hidden=false;
}
function setOccupiedStart(form,start,duration) {
  const {start:startInput,timeEnd,timing,point}=form.elements;
  startInput.value=displayClock(start);
  if (!point.checked&&timing.value==="end") timeEnd.value=editorEndClock(start+duration);
}
function moveOccupancyDraft(form,start,duration) {
  const limit=boundary();
  start=Math.min(limit+1439,Math.max(limit,start));
  if (start===eventStartMinute(form)) return;
  const outline=form.querySelector(".axis-draft");
  if (!outline) return;
  clearSlotSuggestions(form);
  form.querySelector(".axis-preview")?.remove();
  setOccupiedStart(form,start,duration);
  const position=draftAxisPosition(start,duration);
  outline.style.setProperty("--at",position.at);
  outline.style.setProperty("--length",position.length);
  outline.setAttribute("aria-valuenow",start);
  outline.setAttribute("aria-valuetext",position.label);
  outline.title=position.label;
}
function applySlotSuggestion(form,start) {
  const state=slotSuggestions.get(form);
  if (!state?.choices.includes(start)) return;
  const {start:startInput,timeEnd:endInput}=form.elements;
  if (state.applied===start) {
    startInput.value=state.original.start;
    endInput.value=state.original.end;
    state.applied=null;
    state.original=null;
  } else {
    state.original ||= {start:startInput.value,end:endInput.value};
    setOccupiedStart(form,hm(start),state.duration);
    state.applied=start;
  }
  for (const choice of form.querySelectorAll('[data-action="select-slot"]')) {
    choice.setAttribute("aria-pressed",String(choice.dataset.id===state.applied));
  }
  renderOccupancy(form);
}
function placeTemplateBlock(block,date) {
  const civil=clocked(block)&&hm(block.start||"")<boundary()?shiftDay(date,1):date;
  const entry={...block,date:civil,point:isPoint(block),endDate:undefined};
  return {...entry,endDate:eventEndDate(entry)};
}
function includedTemplateBlocks() {
  return templateDraft.blocks.filter(block=>!templateDraft.excludedGroups.has(block.templateGroupId));
}
function shiftedTemplateBlocks() {
  const {shiftMinutes}=templateDraft, blocks=includedTemplateBlocks();
  return shiftMinutes?shiftTemplateBlocks(blocks,shiftMinutes,boundary()):blocks;
}
function templateShiftLimits() {
  const first=boundary(), last=first+1439;
  const starts=includedTemplateBlocks().filter(clocked).map(block=>planningMinute(hm(block.start||""),first));
  if (!starts.length||!starts.every(start=>start>=first&&start<=last)) return [0,0];
  return [first-Math.min(...starts),last-Math.max(...starts)];
}
function updateTemplateShift(form,requested,control,refresh=false) {
  const [min,max]=templateShiftLimits();
  const offset=Math.max(min,Math.min(max,requested));
  const {shiftRange,shiftAmount}=form.elements;
  if (control!==shiftRange) {
    const range=Math.max(templateShift.sliderHalfRangeMinutes,Math.abs(offset));
    shiftRange.min=-range;
    shiftRange.max=range;
  }
  shiftRange.value=offset;
  if (control!==shiftAmount) shiftAmount.value=offset;
  if (refresh||offset!==templateDraft.shiftMinutes) {
    templateDraft.shiftMinutes=offset;
    form.querySelector("#template-preview").innerHTML=templatePreview();
    form.querySelector("[data-template-apply]").disabled=!includedTemplateBlocks().length;
  }
  const status=form.querySelector("#template-shift-status");
  status.hidden=offset===requested;
  status.textContent=status.hidden?"":min===0&&max===0?"这份模板没有可平移的时间范围。":"已到所选日期的时间边界。";
}
function templatePreview() {
  const {date,apply}=templateDraft, blocks=shiftedTemplateBlocks();
  const entries=agendaEvents(blocks.map(block=>placeTemplateBlock(block,date)),date);
  const existing=apply?agendaEvents(data.events,date):[];
  const source=apply?entries.concat(data.events):entries;
  const entryIds=new Set(entries.map(item=>item.id)), conflictIds=new Set();
  for (const value of [date,shiftDay(date,1)]) {
    const intervals=conflictIntervals(source,value);
    for (const slot of intervals) if (entryIds.has(slot.event.id)&&intervals.some(other=>slot!==other&&overlap(slot,other))) conflictIds.add(slot.event.id);
  }
  const conflicts=conflictIds.size;
  return '<div class="toolbar">'+button("＋ 新建时间块","new-template-block","", "quiet")+
    (conflicts?'<span class="muted">'+conflicts+' 项存在时间冲突'+(apply?"。仍可套用，套用后在今日处理。":"。可点击安排修改。")+'</span>':"")+
    '</div><div class="cols '+(apply?"":"template-only")+'"><section><h2>'+ (apply?"待套用时间表":"模板时间表")+'</h2>'+agenda(entries,{date,draft:true,source})+
    '</section>'+(apply?'<section><h2>已有安排</h2>'+agenda(existing,{date,compact:true,source})+'</section>':"")+'</div>';
}
function templateAppearance(item) {
  const hasColor=Boolean(hex(item.color));
  return '<details class="template-appearance"'+(item.appearanceOpen?' open':'')+'><summary>模板颜色、标签和图标</summary><div class="stack">'+
    '<label class="checkbox"><input type="checkbox" name="useTemplateColor"'+check(hasColor)+'>自定义模板颜色</label>'+
    tagColourField({color:item.color||tagColours(item.tag).accent},"模板配色",' data-template-colour'+(hasColor?'':' hidden disabled'))+
    tagFields(item)+iconField(item)+'</div></details>';
}
function templateGroups() {
  const {groups,groupsOpen,excludedGroups,apply}=templateDraft;
  if (apply) return groups.length?'<fieldset class="tag-field"><legend>可选选项组</legend><div class="row">'+groups.map(group=>
    '<label class="checkbox"><input type="checkbox" data-change="template-include-group" value="'+esc(group.id)+'"'+check(!excludedGroups.has(group.id))+'>'+esc(group.name)+'</label>').join("")+'</div></fieldset>':"";
  return '<details class="template-groups"'+(groupsOpen?' open':'')+'><summary>可选选项组（'+groups.length+'）</summary><div class="small-stack">'+groups.map((group,index)=>
    '<div class="template-group-row"><input type="text" data-template-group="'+esc(group.id)+'" aria-label="组 '+(index+1)+' 名称" maxlength="32" value="'+esc(group.name)+'">'+
    button("移除组","remove-template-group",group.id,"danger")+'</div>').join("")+
    '<div>'+button("＋ 新增组","add-template-group","","quiet")+'</div></div></details>';
}
function templateView() {
  if (!templateDraft) return heading("日模板");
  const {title:name,date,apply,shiftMinutes}=templateDraft;
  const range=Math.max(templateShift.sliderHalfRangeMinutes,Math.abs(shiftMinutes));
  return '<form id="template-form" class="stack" data-form="template">'+heading(apply?"套用日模板":"编辑日模板")+
    (apply?templateIdentity(templateDraft)+'<div class="template-apply-options">'+field("date","套用日期",date,"date","required")+templateGroups()+'</div>':
      field("title","模板名称",name,"text","required")+templateAppearance(templateDraft)+templateGroups())+
    (apply?'<div class="template-shift"><label for="template-shift-amount">'+esc(templateShift.label)+'</label><div class="template-shift-controls">'+
      '<input name="shiftRange" type="range" min="'+(-range)+'" max="'+range+'" value="'+shiftMinutes+'" aria-label="'+esc(templateShift.sliderLabel)+'">'+
      '<input id="template-shift-amount" name="shiftAmount" type="text" value="'+shiftMinutes+'">'+
      button(templateShift.resetLabel,"reset-template-shift")+'</div><p id="template-shift-status" class="muted" role="status" hidden></p></div>':"")+
    '<div id="template-preview">'+templatePreview()+'</div>'+
    '<div class="toolbar template-submit">'+button("取消","cancel-template")+'<button class="primary"'+(apply?' data-template-apply'+(includedTemplateBlocks().length?'':' disabled'):'')+'>'+
    (apply?"套用到当天":"保存模板")+'</button></div></form>';
}
function readTemplateForm() {
  const form=$("#template-form");
  if (!form) return;
  if (form.elements.date) templateDraft.date=form.elements.date.value;
  if (form.elements.title) {
    const fields=new FormData(form);
    Object.assign(templateDraft,{title:form.elements.title.value,tag:fields.get("tag")||"",tags:selectedTags(fields),
      icon:fields.get("icon")||"",color:hex(fields.get("color")),appearanceOpen:form.querySelector(".template-appearance").open,
      groupsOpen:form.querySelector(".template-groups").open});
    for (const input of form.querySelectorAll("[data-template-group]")) {
      const group=templateDraft.groups.find(group=>group.id===input.dataset.templateGroup);
      if (group&&input.value.trim()) group.name=input.value.trim();
    }
  }
}
function refreshTemplateDraft() {
  if (!includedTemplateBlocks().some(clocked)) templateDraft.shiftMinutes=0;
  render();
}
function openTemplate(item, apply=false) {
  templateDraft={id:item?.id||id(),title:item?.title||"",color:hex(item?.color),tag:item?.tag||"",tags:item?.tags||[],icon:item?.icon||"",
    groups:Array.isArray(item?.groups)?structuredClone(item.groups):[],excludedGroups:new Set(),
    blocks:structuredClone(item?.blocks||[]).map(block=>({...block,id:id()})),date:day,apply,shiftMinutes:templateShift.defaultMinutes,baseline:data};
  goto("template-edit");
}
async function updateIcs(text,source,feed,{epoch=archiveEpoch,automatic=false,existing=false,zone=feed?.timeZone||timeZone()}={}) {
  const library=await import("./assets/ical.mjs");
  let imported;
  try {
    if (!/^BEGIN:VCALENDAR(?:\r?\n)/i.test(text.trimStart())) throw new Error();
    imported=fromIcs(library.default||globalThis.ICAL,text.trimStart(),source,zone);
  } catch {
    throw new Error("读取到的内容无法解析为 .ics 日历");
  }
  if (epoch!==archiveEpoch||automatic&&(saving||editingSurface())) return false;
  const changed=await commit(next=>{
    if (existing) {
      const currentFeed=next.feeds.find(item=>item.id===feed.id);
      if (!currentFeed||currentFeed.url!==feed.url||(currentFeed.timeZone&&currentFeed.timeZone!==zone)) return;
    }
    const current=new Map(next.events.filter(e=>e.source===source).map(e=>[e.id,e]));
    const nextEvents=imported.map(e=>{
      const old=current.get(e.id);
      return old ? {...e,tag:old.tag,tags:old.tags,notes:old.notes,icon:old.icon,completedAt:old.completedAt,reminder:old.reminder,ignoreConflict:old.ignoreConflict,
        priority:old.priority,due:old.due,showDue:old.showDue,
        ...(old.override?{title:old.title,date:old.date,endDate:old.endDate,start:old.start,end:old.end,allDay:old.allDay,
          point:isPoint(old),flexible:old.flexible,durationMinutes:old.durationMinutes,timing:old.timing,override:true}:{})}:e;
    });
    const replacements=new Map(nextEvents.map(item=>[item.id,item]));
    next.events=next.events.flatMap(item=>{
      if (item.source!==source) return [item];
      const replacement=replacements.get(item.id);
      replacements.delete(item.id);
      return replacement?[replacement]:[];
    });
    next.events.push(...replacements.values());
    if (feed) saveRecord(next,"feeds",{...feed,timeZone:zone});
  },{replay:true});
  if (!automatic) {feedHelp=null;render();notice("已读取 "+imported.length+" 个日历事项");}
  else if (changed) {
    if (editingSurface()) backgroundRenderPending=true;
    else render();
  }
  return true;
}
async function requestFeed(feed,{epoch,automatic,existing}) {
  if (!feed) return;
  let url;
  try { url=new URL(feed.url.replace(/^webcal:/i,"https:")); }
  catch { throw new Error("请输入完整的 HTTPS 或 webcal 订阅网址"); }
  if (url.protocol!=="https:" || url.username || url.password) throw new Error("请提供 HTTPS 订阅网址");
  let text, message;
  if (mode==="home") {
    try { text=(await api("/api/calendar/import",{body:{url:url.href}})).ics; }
    catch (error) {
      message=error.message==="找不到接口"||error.message.startsWith("这个接口支持 Eventernote")?
        "请更新并重启家中服务，再刷新这个日历订阅。":error.message;
    }
  }
  if (typeof text!=="string") {
    try {
      const response=await fetch(url,{credentials:"omit",signal:AbortSignal.timeout(10000)});
      if (response.ok) text=await response.text();
      else message||=`来源返回 HTTP ${response.status}。`;
    } catch {
      message||="浏览器未能读取此订阅。连接家中服务后可以再试，或下载 .ics 后导入。";
    }
  }
  if (typeof text!=="string") {
    if (automatic||epoch!==archiveEpoch) return;
    feedHelp={url:url.href,message:message||"未能读取此订阅。"};
    const help=$("#feed-help");
    if (help) { help.innerHTML=feedHelpMarkup(); help.hidden=false; }
    return;
  }
  return updateIcs(text,feed.id,feed,{epoch,automatic,existing});
}
async function refreshFeed(feed,{automatic=false,existing=false}={}) {
  if (!feed) return;
  const epoch=archiveEpoch, job=epoch+":"+feed.id;
  if (feedJobs.has(job)) return;
  feedJobs.add(job);
  try {return await requestFeed(feed,{epoch,automatic,existing});}
  finally {feedJobs.delete(job);}
}
async function refreshSubscriptions() {
  if (booting||saving||refreshingSubscriptions||document.hidden||editingSurface()||!data.feeds.length||Date.now()<nextFeedRefresh) return;
  const epoch=archiveEpoch;
  nextFeedRefresh=Date.now()+feedRefreshInterval;
  refreshingSubscriptions=true;
  try {
    for (const feed of [...data.feeds]) {
      if (epoch!==archiveEpoch) return;
      if (saving||editingSurface()||document.hidden) {nextFeedRefresh=Date.now()+syncInterval;return;}
      try {
        if (await refreshFeed(feed,{automatic:true,existing:true})===false&&epoch===archiveEpoch) {
          nextFeedRefresh=Date.now()+syncInterval;
          return;
        }
      } catch {
        // A subscription can be temporarily unavailable without blocking other sources.
      }
    }
  } finally {refreshingSubscriptions=false;}
}
function download(content,mime,name) {
  const url=URL.createObjectURL(new Blob([content],{type:mime}));
  const a=document.createElement("a");
  a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const remove = (kind, key) => commit(next=>{next[kind]=next[kind].filter(item=>item.id!==key);});
const setItem = (kind,item,base=data) => commit(next=>saveRecord(next,kind,item),{base});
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
    if (match) {
      const view=["plans","calendar"].includes(page)?page:"today";
      filters[view]=new Set([match.id]);return goto(view);
    }
  }
  if (/回顾|完成率/.test(query)) {if (/昨天/.test(query)) day=shiftDay(todayDate(),-1);return goto("review");}
  if (/月历/.test(query)) {calendarMode="month";if (/详情/.test(query)) monthMode="detailed";return goto("calendar");}
  if (/模板/.test(query)) return goto("templates");
  if (/计划/.test(query)&&/打开|切换/.test(query)) return goto("plans");
  if (/今日|时间表/.test(query)&&/打开|切换/.test(query)) return goto("today");
  const change=query.match(/(推迟|提前)(?:\s*)(\d+|一|两|二|三)(?:\s*)(小时|分钟)/);
  if (change) {
    const possible=agendaEvents(data.events,day).filter(e=>clocked(e) && query.includes(e.title));
    if (possible.length===1) {
      const e=possible[0], n=Number(change[2])||{一:1,两:2,二:2,三:3}[change[2]], delta=n*(change[3]==="小时"?60:1)*(change[1]==="推迟"?1:-1);
      try {
        const moved=placeTemplateBlock(shiftTemplateBlocks([e],delta,boundary())[0],itemDay(e));
        const format=item=>isPoint(item)?startClock(item):startClock(item)+"–"+endClock(item);
        return eventEditor(moved,{proposal:format(e)+" → "+format(moved)});
      } catch (error) { return notice(error.message); }
    }
  }
  notice("可试「只看已延期任务」「打开备忘录」或「把完整日程标题推迟 30 分钟」。");
}

function focusCalendarDay(value) {
  render();
  const target=app.querySelector('[data-calendar-day="'+value+'"]');
  target?.focus({preventScroll:true});
  target?.scrollIntoView({block:"nearest",inline:"nearest"});
}

function archiveMergeForm() {
  const local=localSlots().filter(slot=>mode==="home"||slot.id!==activeSlot);
  const home=mode==="home"?slots.filter(slot=>slot.id!==activeSlot):[];
  const choices=[...local.map(slot=>["local:"+slot.id,"本机 · "+slot.name]),
    ...home.map(slot=>["home:"+slot.id,"家中 · "+slot.name])];
  if (!choices.length) return notice("先新增另一个存档，再进行合并");
  options.delete("merge-preview");
  dialog(dialogForm("archive-merge","合并到新存档",
    '<p class="muted">以当前存档和一个所选存档为来源。相同的记录合并，同 ID 的不同版本按下方选择保留。两个原存档都会保留。</p>'+
    select("source","另一个存档",choices,choices[0][0])+
    select("preference","同一条记录有差异时",[["current","保留当前存档版本"],["other","保留所选存档版本"]],"current")+
    field("name","合并后的存档名称","合并 · "+civilToday(),"text","required maxlength=80")+
    '<div class="panel" data-merge-preview hidden aria-live="polite"></div>'));
  editor.querySelector('[type="submit"], button:not([type])').textContent="预览合并";
}

async function mergeSource(value) {
  const [location,key]=value.split(":");
  if (location==="local") {
    const record=localSlots().find(slot=>slot.id===key);
    if (!record) throw new Error("该存档不存在");
    return preparedArchive(record).data;
  }
  if (mode==="home" && location==="home") return preparedArchive(await api(archivePath("/api/state",key))).data;
  throw new Error("该存档不可用");
}

function activeSourceTag(item) {
  return item?.importSource && (data.feeds.some(feed=>feed.id===item.importSource)||data.events.some(event=>event.source===item.importSource));
}

async function saveNewArchive(name,value) {
  if (saving) throw new Error("正在保存，请稍后再试");
  if(!name.trim()) throw new Error("请输入存档名称");
  const record=await createArchive(name.trim(),value);
  if (mode==="home") slots=(await api("/api/archives")).archives;
  await openArchive(record.id);
  editor.close();render();notice("已切换到新存档："+record.name);
}
async function renameArchive(name,{key,previous}) {
  if (saving) throw new Error("正在保存，请稍后重试");
  name=name.trim();
  if (!name||Array.from(name).length>80) throw new Error("请输入 1–80 个字符的名称");
  saving=true;
  try {
    if (mode==="home") {
      const changed=await api("/api/archives/rename",{body:{archive:key,name,previousName:previous}});
      slots=slots.map(slot=>slot.id===key?{...slot,name:changed.name}:slot);
    } else {
      const records=localSlots();
      const record=records.find(slot=>slot.id===key);
      if (!record) throw new Error("找不到存档");
      if (record.name!==previous&&record.name!==name) throw new Error("此存档已在另一标签页重命名。请重新打开重命名窗口。");
      record.name=name;
      saveLocal("pp.archives",records);
    }
    editor.close();render();notice("已重命名存档");
  } finally {saving=false;}
}

function setPriorityColour(input) {
  input.closest(".priority-input")?.classList.remove("high","medium","low");
  if(input.value!=="") input.closest(".priority-input")?.classList.add(priorityTone(Number(input.value)));
}

const clicks = {
  modules:()=>{moduleMenu=!moduleMenu;render();if(moduleMenu) app.querySelector(".module-menu button")?.focus();},
  page:goto,
  back:goto,
  "finance-month-step":key=>{
    const [year,month]=financeMonth.split("-").map(Number);
    const offset=(year-1)*12+month-1+Number(key);
    if (offset<0 || offset>=9999*12) return;
    const next=String(Math.floor(offset/12)+1).padStart(4,"0")+"-"+String(offset%12+1).padStart(2,"0");
    changeFinanceMonth(next,'[data-action="finance-month-step"][data-id="'+key+'"]');
  },
  "finance-filter":key=>{
    financeFilter=key;render();app.querySelector('[data-action="finance-filter"][aria-pressed=true]')?.focus();
  },
  "finance-new-entry":()=>financeEntryEditor(),
  "finance-edit-entry":key=>{const item=get("financeEntries",key);if(item) financeEntryEditor(item);},
  "finance-delete-entry":key=>financeDelete("financeEntries",key),
  "finance-new-category":kind=>financeCategoryEditor(kind),
  "finance-edit-category":key=>{const item=get("financeCategories",key);if(item) financeCategoryEditor(item.kind,item);},
  "finance-subcategory":key=>{const item=get("financeCategories",key);if(item) financeCategoryEditor(item.kind,null,key);},
  "finance-delete-category":key=>financeDelete("financeCategories",key),
  "finance-edit-budget":key=>{const item=get("financeCategories",key);if(item) financeBudgetEditor(item);},
  "finance-calc":(key,target)=>financeCalculate(key,target.form),
  "finance-notes":key=>openLinkedNotes(get("financeEntries",key)),
  "toggle-today-priority":()=>{
    prefs.showBelowTodayThreshold=!prefs.showBelowTodayThreshold;
    savePrefs();render();app.querySelector('[data-action="toggle-today-priority"]')?.focus();
  },
  "settings-page":key=>{settingsPage=key;render();app.querySelector('.settings-nav [aria-current="page"]')?.focus();},
  "sort-plans":(key,target)=>{
    planPick=null;
    const first=key==="due"?"-up":"-down", second=key==="due"?"-down":"-up";
    const withinMobile=!!target.closest(".mobile-only");
    planSort=key==="manual"||planSort===key+second?"manual":planSort===key+first?key+second:key+first;
    render();[...app.querySelectorAll('[data-action="sort-plans"][data-id="'+key+'"]')].find(node=>!!node.closest(".mobile-only")===withinMobile)?.focus();
  },
  "choose-plan-order":async key=>{
    if (planPick && planPick!==key) {
      const index=value=>data.plans.findIndex(item=>item.id===value);
      return movePlan(planPick,key,index(planPick)<index(key));
    }
    planPick=planPick===key?null:key;
    render();focusPlanHandle(key);
    if (planPick) notice("选择另一个排序手柄作为放置位置，或按方向键移动");
  },
  "use-local":()=>{if(!saving){sessionStorage.setItem("pp.home-paused","1");location.reload();}},
  "new-archive":()=>dialog(dialogForm("archive-new","新建空存档",field("name","存档名称","","text","required maxlength=80"))),
  "rename-archive":()=>{
    const record=(mode==="home"?slots:localSlots()).find(slot=>slot.id===activeSlot);
    if (!record) return;
    options.set("archive-rename",{key:record.id,previous:record.name});
    dialog(dialogForm("archive-rename","重命名存档",field("name","存档名称",record.name,"text","required maxlength=80")));
  },
  "merge-archive":archiveMergeForm,
  "close-dialog":()=>editor.close(),
  day:value=>{day=shiftDay(day,Number(value));render();},
  "today-date":()=>{day=todayDate();render();},
  "calendar-date":value=>{
    if (calendarMode==="week") monthDate=shiftDay(monthDate,Number(value)*7);
    else {const d=localDate(monthDate.slice(0,8)+"01");d.setMonth(d.getMonth()+Number(value));monthDate=dateKey(d);day=monthDate;}
    render();
  },
  "calendar-today":()=>{monthDate=todayDate();focusCalendarDay(monthDate);},
  "select-day":value=>{monthDate=value;focusCalendarDay(value);},
  "clear-filter":key=>{filters[key].clear();updateFilter(key);},
  "cal-mode":value=>{calendarMode=value;render();},
  "month-mode":value=>{monthMode=value;render();},
  theme:value=>{prefs.theme=value;savePrefs();setTheme();render();},
  "edit-plan":key=>planEditor(get("plans",key)),
  "edit-event":key=>eventEditor(get("events",key)),
  "schedule-plan":key=>{
    const plan=get("plans",key);
    if (plan) {
      const duration=Number(plan.minutes)||30, end=clock(540+duration);
      eventEditor({id:id(),title:plan.title,date:day,start:"09:00",end,endDate:end<="09:00"?shiftDay(day,1):day,
        timing:duration===1440?"duration":undefined,tag:plan.tag,tags:plan.tags,notes:plan.notes,icon:plan.icon,planId:plan.id,
        priority:plan.priority??50,due:plan.due||""});
    }
  },
  "goal-step":key=>planEditor({id:id(),title:"",kind:"task",priority:get("plans",key)?.priority??50,minutes:30,parentId:key}),
  "preset-priority":value=>{const input=editor.querySelector('[name="priority"]');input.value=value;setPriorityColour(input);},
  "timing-mode":()=>toggleTiming(editor.querySelector("form")),
  "choose-icon":(value,element)=>{
    const picker=element.closest(".icon-field"), field=picker.querySelector('[name="icon"]');
    field.value=value;
    for (const entry of element.parentElement.querySelectorAll("button")) {
      entry.setAttribute("aria-pressed",String(entry.dataset.id===value));
    }
    picker.querySelector("[data-icon-selection]").innerHTML=icon(value);
  },
  "icon-group":(value,element)=>{
    const group=iconGroups.find(entry=>entry.id===value), picker=element.closest(".icon-field");
    if (!group) return;
    for (const entry of element.parentElement.querySelectorAll("button")) {
      entry.setAttribute("aria-pressed",String(entry===element));
    }
    const gallery=picker.querySelector(".icon-picker");
    gallery.setAttribute("aria-label",group.label+"图标");
    gallery.innerHTML=iconGallery(group,picker.querySelector('[name="icon"]').value);
  },
  "find-slot":(_,target)=>{
    showSlotSuggestions(target.form);
    if (mobile.matches) target.form.querySelector("#slots")?.scrollIntoView({block:"nearest"});
  },
  "zoom-occupancy":(direction,target)=>zoomOccupancy(target.form,Number(direction)),
  "select-slot":(start,target)=>applySlotSuggestion(target.form,start),
  "return-to-plan":async key=>{
    const entry=get("events",key), plan=get("plans",entry?.planId);
    if (!plan || !confirm("退回这条日程？原计划的截止日和优先级会保留。")) return;
    const otherScheduled=data.events.some(event=>event.id!==key&&event.planId===plan.id);
    await commit(next=>{
      next.events=next.events.filter(event=>event.id!==key);
      if (!otherScheduled) saveRecord(next,"plans",{...plan,done:false});
    });
    editor.close();render();
    notice(otherScheduled?"已移除此安排。这项计划还有其他已排日程。":"原计划已退回待排任务");
  },
  "delete-event":async key=>{if(confirm("删除这条日程？")){await remove("events",key);editor.close();render();}},
  "delete-plan":async key=>{if(confirm("删除这条计划？")){await remove("plans",key);editor.close();render();}},
  "remove-note":async key=>{
    if (get("notes",key)&&confirm("删除备忘录并解除关联？")) {
      await commit(next=>{
        next.notes=next.notes.filter(item=>item.id!==key);
        for (const item of [...next.events,...next.plans,...next.financeEntries]) if(item.notes) item.notes=item.notes.filter(k=>k!==key);
      });
      finishNote();
    }
  },
  "edit-note":key=>{
    if (editor.open) editor.close();
    noteReturn=financePages.has(page)?page:"notes";
    noteDraft=get("notes",key)||{id:id(),title:"",body:""};noteBaseline=data;module="notes";goto("note-editor");
  },
  "event-notes":key=>openLinkedNotes(get("events",key)),
  "close-note":()=>{
    const title=$("#note-form").elements.title.value;
    const changed=title!==(noteDraft.title||"")||$("#note-body").innerHTML!==cleanNote(noteDraft.body||"");
    if (!changed||confirm("放弃本次编辑？")) finishNote();
  },
  "format-note":key=>["heading","paragraph"].includes(key)?formatNote("formatBlock",key==="heading"?"h2":"p"):formatNote(key),
  "note-backlinks":key=>{
    const find=(items,action)=>items.filter(i=>i.notes?.includes(key)).map(i=>button(i.title,action,i.id));
    const records=[...find(data.events,"edit-event"),...find(data.plans,"edit-plan"),...find(data.financeEntries,"finance-edit-entry")];
    dialog(title("关联记录")+'<div class="toolbar">'+(records.join("")||"暂未关联")+'</div>'+button("关闭","close-dialog"));
  },
  "edit-tag":key=>{
    const item=get("tags",key)||{id:id(),name:"",tone:"study",month:true};
    options.set("tag",item);
    dialog(dialogForm("tag","编辑共享标签",field("name","名称",item.name,"text","required maxlength=40")+tagColourField(item)+
      '<label class="checkbox"><input name="month" type="checkbox"'+check(item.month)+'>默认在月历显示</label>',
      get("tags",key)&&!activeSourceTag(item)?button("移除标签","remove-tag",key,"danger"):""));
  },
  "tag-preset":(color,target)=>setTagColour(target.form,color),
  "remove-tag":async key=>{
    if(activeSourceTag(get("tags",key))||!confirm("移除共用标签？计划和日程会保留。"))return;
    await commit(next=>{
      next.tags=next.tags.filter(t=>t.id!==key);
      for (const item of [...next.events,...next.plans,...next.templates,...next.templates.flatMap(template=>template.blocks||[])]) {
        if (item.tag===key) item.tag="";
        if (item.tags) item.tags=item.tags.filter(id=>id!==key);
      }
    });
    for(const filter of Object.values(filters)) filter.delete(key);
    editor.close();render();
  },
  "refresh-feed":key=>refreshFeed(get("feeds",key),{existing:true}),
  "remove-feed":async key=>{
    if (!confirm("移除该订阅及其导入的事件？")) return;
    await commit(next=>{next.feeds=next.feeds.filter(item=>item.id!==key);next.events=next.events.filter(item=>item.source!==key);});
    render();
  },
  backup:()=>download(JSON.stringify(data,null,2),"application/json","personal-planner-"+civilToday()+".json"),
  "new-template":()=>openTemplate(),
  "edit-template":key=>openTemplate(get("templates",key)),
  "apply-template":key=>openTemplate(get("templates",key),true),
  "delete-template":async key=>{
    const template=get("templates",key);
    if (!template||!confirm("删除日模板「"+template.title+"」？已套用的日程会保留。")) return;
    await remove("templates",key);
    render();
    notice("已删除日模板");
  },
  "template-from-day":()=>openTemplate({title:shortDay(day)+"模板",blocks:agendaEvents(data.events,day).filter(e=>!e.source&&itemDay(e)===day)}),
  "add-template-group":()=>{
    readTemplateForm();
    const groups=templateDraft.groups;
    let number=groups.length+1;
    while (groups.some(group=>group.name==="组"+number)) number++;
    const key=id();
    groups.push({id:key,name:"组"+number});
    render();
    app.querySelector('[data-template-group="'+key+'"]')?.select();
  },
  "remove-template-group":key=>{
    readTemplateForm();
    templateDraft.groups=templateDraft.groups.filter(group=>group.id!==key);
    for (const block of templateDraft.blocks) if (block.templateGroupId===key) delete block.templateGroupId;
    render();
  },
  "reset-template-shift":(_,target)=>updateTemplateShift(target.form,0),
  "new-template-block":()=>{
    readTemplateForm();
    const first=boundary(), last=first+1439, offset=templateDraft.shiftMinutes;
    const start=Math.max(first+Math.max(0,offset),Math.min(540,last+Math.min(0,offset)));
    eventEditor({id:id(),title:"",date:templateDraft.date,start:clock(start),end:clock(start+30)},{template:true,index:templateDraft.blocks.length});
  },
  "edit-template-block":key=>{
    readTemplateForm();
    const block=shiftedTemplateBlocks().find(block=>block.id===key), index=templateDraft.blocks.findIndex(block=>block.id===key);
    if(block)eventEditor(placeTemplateBlock(block,templateDraft.date),{template:true,index});
  },
  "remove-template-block":key=>{readTemplateForm();templateDraft.blocks=templateDraft.blocks.filter(block=>block.id!==key);refreshTemplateDraft();},
  "cancel-template":()=>{templateDraft=null;goto("templates");},
  "copy-link":async value=>{await navigator.clipboard.writeText(value);notice("已复制订阅链接");},
  "revoke-subscription":async value=>{if(confirm("吊销这个订阅链接？")){await api("/api/subscriptions/revoke",{body:{id:value}});editor.close();notice("链接已吊销");}},
};
function openLinkedNotes(item) {
  const notes=eventNotes(item);
  if (notes.length===1) return clicks["edit-note"](notes[0].id);
  if (notes.length) dialog(title("关联备忘录")+'<div class="small-stack">'+
    notes.map(note=>button(noteName(note),"edit-note",note.id)).join("")+'</div><div class="submit-bar">'+button("关闭","close-dialog")+'</div>');
}
document.addEventListener("click",async event=>{
  const target=event.target.closest("[data-action]");
  if (!target) return;
  const action=clicks[target.dataset.action];
  try { await action?.(target.dataset.id,target); } catch (error) {
    if (!target.dataset.action.startsWith("finance-") || !financeFeedback(target.form,error.message)) notice(error.message);
  }
});
document.addEventListener("pointerdown",event=>{
  if (event.target.closest('[data-action="format-note"]')) event.preventDefault();
});
document.addEventListener("keydown",event=>{
  if (event.key==="Enter"&&event.target.hasAttribute("data-template-group")) {
    event.preventDefault();
    event.target.blur();
  }
  if (event.key==="Enter"&&["shiftAmount","shiftRange"].includes(event.target.name)&&event.target.form?.id==="template-form") {
    event.preventDefault();
    event.target.form.querySelector('[data-action="reset-template-shift"]')?.focus();
  }
});
function slotHover(event,entering) {
  const target=event.target.closest('button[data-action="select-slot"]');
  if (!target || event.pointerType==="touch") return;
  const form=target.form;
  const state=slotSuggestions.get(form);
  if (state) {state.preview=entering?target.dataset.id:null;renderSlotPreview(form);}
}
for (const type of ["pointerover","focusin"]) editor.addEventListener(type,event=>slotHover(event,true));
for (const type of ["pointerout","focusout"]) editor.addEventListener(type,event=>slotHover(event,false));
editor.addEventListener("pointerdown",event=>{
  const outline=event.target.closest(".axis-draft");
  if (!outline||event.button!==0) return;
  const panel=outline.closest("[data-axis]"), form=panel.closest("form");
  const state=occupancyState(form);
  if (state.drag) return;
  event.preventDefault();
  outline.focus({preventScroll:true});
  const viewport=panel.querySelector(".axis-viewport"), axis=viewport.querySelector(".axis");
  state.drag={pointer:event.pointerId,y:event.clientY,scroll:viewport.scrollTop,height:axis.clientHeight,start:eventStartMinute(form),
    duration:form.elements.point.checked?0:durationFrom(form)};
  axis.querySelector(".axis-draft")?.classList.add("is-dragging");
  panel.setPointerCapture(event.pointerId);
});
editor.addEventListener("pointermove",event=>{
  const panel=event.target.closest("[data-axis]"), form=panel?.closest("form"), drag=form&&occupancyStates.get(form)?.drag;
  if (!drag||drag.pointer!==event.pointerId||!drag.height) return;
  const viewport=panel.querySelector(".axis-viewport"), step=occupancyLayout.dragStepMinutes;
  const pixels=event.clientY-drag.y+viewport.scrollTop-drag.scroll;
  moveOccupancyDraft(form,drag.start+Math.round(pixels*1440/(drag.height*step))*step,drag.duration);
});
function endOccupancyDrag(event) {
  const panel=event.target.closest("[data-axis]"), form=panel?.closest("form"), state=form&&occupancyStates.get(form);
  if (state?.drag?.pointer!==event.pointerId) return;
  state.drag=null;
  panel.querySelector(".axis-draft")?.classList.remove("is-dragging");
}
for (const type of ["pointerup","pointercancel","lostpointercapture"]) editor.addEventListener(type,endOccupancyDrag);
editor.addEventListener("keydown",event=>{
  const outline=event.target.closest(".axis-draft");
  if (!outline||!["ArrowUp","ArrowDown","Home","End"].includes(event.key)) return;
  event.preventDefault();
  const form=outline.closest("form"), step=occupancyLayout.dragStepMinutes;
  const start=event.key==="Home"?boundary():event.key==="End"?boundary()+1439:eventStartMinute(form)+(event.key==="ArrowUp"?-step:step);
  moveOccupancyDraft(form,start,form.elements.point.checked?0:durationFrom(form));
  outline.scrollIntoView({block:"nearest",inline:"nearest"});
});
function clearPlanDrop() {
  app.querySelector(".drop-before,.drop-after")?.classList.remove("drop-before","drop-after");
}
function planDropTarget(event) {
  const row=event.target.closest("[data-plan-row]");
  if (!planDrag || !row || row.dataset.planRow===planDrag) return null;
  const {top,height}=row.getBoundingClientRect();
  return {row,after:event.clientY>top+height/2};
}
app.addEventListener("dragstart",event=>{
  const handle=event.target.closest(".drag-handle");
  if (!handle) return;
  planDrag=handle.dataset.id;
  event.dataTransfer.setData("text/plain",planDrag);
  event.dataTransfer.effectAllowed="move";
});
app.addEventListener("dragover",event=>{
  const target=planDropTarget(event);
  clearPlanDrop();
  if (!target) return;
  event.preventDefault();
  event.dataTransfer.dropEffect="move";
  target.row.classList.add(target.after?"drop-after":"drop-before");
});
app.addEventListener("drop",async event=>{
  const target=planDropTarget(event), source=planDrag;
  clearPlanDrop();planDrag=null;
  if (!target) return;
  event.preventDefault();
  try { await movePlan(source,target.row.dataset.planRow,target.after); } catch (error) { notice(error.message); }
});
app.addEventListener("dragend",()=>{clearPlanDrop();planDrag=null;});
app.addEventListener("keydown",async event=>{
  const handle=event.target.closest(".drag-handle");
  if (!handle || !["ArrowUp","ArrowDown"].includes(event.key)) return;
  event.preventDefault();
  const after=event.key==="ArrowDown", row=handle.closest("[data-plan-row]");
  const other=after?row.nextElementSibling:row.previousElementSibling;
  if (!other?.dataset.planRow) return;
  try { await movePlan(handle.dataset.id,other.dataset.planRow,after); } catch (error) { notice(error.message); }
});
document.addEventListener("input",event=>{
  if (event.target.form?.dataset.form?.startsWith("finance-")) financeFeedback(event.target.form);
  if (event.target.id==="note-search") $("#note-rows").innerHTML=noteRows(event.target.value);
  if (event.target.closest("#export-form")) showExportCount();
  if (event.target.name==="priority") setPriorityColour(event.target);
  const form=event.target.form;
  if (form?.id==="template-form"&&["shiftAmount","shiftRange"].includes(event.target.name)) {
    const value=event.target.value.trim(), amount=Number(value);
    if (/^[+-]?\d+$/.test(value)&&Number.isSafeInteger(amount)) updateTemplateShift(form,amount,event.target);
  }
  if (form?.dataset.form==="tag"||(form?.dataset.form==="template"&&form.elements.color)) {
    if (event.target.name==="color") setTagColour(form,event.target.value);
    else if (/^rgb[0-2]$/.test(event.target.name)) {
      const channels=[0,1,2].map(i=>form.elements["rgb"+i]);
      if (channels.every(input=>input.validity.valid)) {
        setTagColour(form,"#"+channels.map(input=>Number(input.value).toString(16).padStart(2,"0")).join(""),false);
      }
    }
  }
});
document.addEventListener("change",async event=>{
  const target=event.target, action=target.dataset.change;
  try {
    if (action==="finance-month") {
      changeFinanceMonth(target.value,"#finance-month");
    } else if (target.form?.dataset.form==="finance-entry" && target.name==="kind") {
      target.form.querySelector("[data-finance-category]").innerHTML=financeEntryChoices(target.value);
    } else if (target.hasAttribute("data-complete")) {
      const entry=get("events",target.dataset.complete);
      await setItem("events",{...entry,completedAt:target.checked?timestamp():null});
      render();
    } else if (target.hasAttribute("data-plan-done")) {
      await setItem("plans",{...get("plans",target.dataset.planDone),done:target.checked});
      render();
    } else if (target.dataset.filter && filters[target.dataset.filter]) {
      const key=target.dataset.filter;
      if (target.checked) filters[key].add(target.value); else filters[key].delete(target.value);
      updateFilter(key,target.value);
    }
    else if (action==="plan-filter") {planFilter=target.value;planPick=null;render();}
    else if (action==="timing-default") {prefs.timing=target.value;savePrefs();}
    else if (action==="calendar-default") {calendarMode=prefs.calendarMode=target.value;savePrefs();}
    else if (action==="month-default") {monthMode=prefs.monthMode=target.value;savePrefs();}
    else if (action==="week-start") {prefs.weekStart=target.value;savePrefs();}
    else if (action==="today-plan-threshold") {
      const value=target.valueAsNumber;
      if (!Number.isFinite(value)) {target.value=todayPlanThreshold();return notice("请输入有效的优先级数字");}
      prefs.todayPlanThreshold=value;savePrefs();
    }
    else if (action==="show-command") {
      prefs.showCommand=target.checked;savePrefs();render();app.querySelector('[data-change="show-command"]')?.focus();
    }
    else if (action==="source-ignore-conflicts") {
      const item=get("tags",target.value);
      if (!activeSourceTag(item)) return;
      const ignoreConflicts=target.checked;
      target.disabled=true;
      try {await setItem("tags",{...item,ignoreConflicts});}
      finally {target.disabled=false;}
    }
    else if (action==="extended-day"||action==="time-zone") {
      const previous=todayDate();
      if (action==="extended-day") prefs.extendedDay=target.checked;
      else prefs.timeZone=target.value;
      if (day===previous) day=todayDate();
      if (monthDate===previous) monthDate=todayDate();
      savePrefs();render();app.querySelector('[data-change="'+action+'"]')?.focus();
    }
    else if (action==="slot") {await openArchive(target.value);render();}
    else if (action==="note-color") formatNote("foreColor",target.value);
    else if (action==="note-size" && /^[235]$/.test(target.value)) formatNote("fontSize",target.value);
    else if (target.dataset.timePart&&target.form?.dataset.form==="event"&&target.value) {
      target.form.elements[target.dataset.timePart].value=target.value;
      target.value="";
    } else if (target.form?.dataset.form==="event"&&["allDay","point","flexible","reminder","useDue","usePriority","start","timeEnd","date"].includes(target.name)) {
      if (["allDay","point","flexible","start","timeEnd","date"].includes(target.name)) clearSlotSuggestions(target.form);
      adjustEventForm(target.form,target.name);
    } else if (action==="template-include-group") {
      if (target.checked) templateDraft.excludedGroups.delete(target.value);
      else templateDraft.excludedGroups.add(target.value);
      updateTemplateShift(target.form,templateDraft.shiftMinutes,undefined,true);
    } else if (target.form?.id==="template-form"&&target.name==="useTemplateColor") {
      const colour=target.form.querySelector("[data-template-colour]");
      colour.disabled=colour.hidden=!target.checked;
    } else if (target.form?.id==="template-form"&&target.name==="shiftAmount") {
      target.value=templateDraft.shiftMinutes;
    } else if (target.form?.dataset.form==="template"&&target.name==="date"&&target.value) {
      readTemplateForm();render();
    } else if (target.id==="import-ics"&&target.files[0]) {
      await updateIcs(await target.files[0].text(),"file:"+target.files[0].name);
    } else if (target.id==="restore"&&target.files[0]&&confirm("恢复备份会替换当前会话的数据。继续？")) {
      const loaded=normalize(JSON.parse(await target.files[0].text()));
      validateFinance(loaded);
      await commit(next=>Object.assign(next,loaded),{merge:false});
      render();notice("已恢复备份");
    }
  } catch (error) {
    if (action==="finance-month") target.value=financeMonth;
    if (target.hasAttribute("data-complete")||target.hasAttribute("data-plan-done")) target.checked=!target.checked;
    if (action==="slot") target.value=activeSlot;
    if (action==="source-ignore-conflicts") target.checked=Boolean(get("tags",target.value)?.ignoreConflicts);
    notice(error.message);
  }
});
function selectedTags(fields) {
  return [...new Set([fields.get("tag"),...fields.getAll("tags")].filter(Boolean))];
}
async function saveForm(form, fields, value) {
  const kind=form.dataset.form;
  if (kind.startsWith("finance-")) return financeSave(kind,fields,value);
  if(kind==="archive-new") return saveNewArchive(value.name,newData());
  if(kind==="archive-rename") return renameArchive(value.name,options.get("archive-rename"));
  if(kind==="archive-merge") {
    const merged=mergeArchives(data,await mergeSource(value.source),value.preference==="other");
    validateFinance(merged.data);
    const signature=canonicalJSON({slot:activeSlot,revision,name:value.name,source:value.source,preference:value.preference,data:merged.data});
    if (signature===options.get("merge-preview")) return saveNewArchive(value.name,merged.data);
    options.set("merge-preview",signature);
    const preview=form.querySelector("[data-merge-preview]");
    preview.textContent="会新增 "+merged.added+" 条记录，处理 "+merged.conflicting+" 条同 ID 差异。两个原存档都会保留。";
    preview.hidden=false;
    form.querySelector('[type="submit"], button:not([type])').textContent="创建合并存档";
    return;
  }
  if (kind==="tag") {
    const item=options.get("tag");
    const preset=tagPresets.find(token=>token.color===value.color);
    await setItem("tags",{...item,name:value.name.trim(),tone:preset?.tone||item.tone,
      color:preset?.tone?undefined:hex(value.color),month:fields.has("month")},options.get("dialog-baseline"));
  }
  if (kind==="plan") {
    const item=options.get("plan");
    await setItem("plans",{...item,title:value.title.trim(),kind:value.kind,priority:Number(value.priority),
      due:value.due,minutes:Number(value.minutes)||30,tag:value.tag,tags:selectedTags(fields),icon:value.icon,
      notes:fields.getAll("notes"),memo:value.memo,parentId:value.parentId},options.get("dialog-baseline"));
  }
  if (kind==="event") {
    const {item,context}=options.get("event"), allDay=fields.has("allDay"), point=fields.has("point"), flexible=fields.has("flexible");
    let schedule={date:value.date,start:allDay?"00:00":"",end:allDay?"00:00":"",allDay,point,flexible,endDate:shiftDay(value.date,1)};
    if (!allDay&&!flexible) {
      const start=eventStartMinute(form);
      if (context.template&&!Number.isFinite(start)) throw new Error("小时须在 0–"+templateMaxHour()+"，分钟须在 0–60");
      let end=point?start:value.timing==="duration"?start+Number(value.timeEnd):readClock(value.timeEnd,true);
      if (!Number.isFinite(start)||!Number.isFinite(end)) throw new Error(prefs.extendedDay?"开始时间须在 06:00–29:59，结束时间可到 30:00":"请输入有效时间");
      if (!point&&start===end) throw new Error("开始和结束不能相同");
      if (end<start) end+=1440;
      schedule={...schedule,date:shiftDay(value.date,Math.floor(start/1440)),start:clock(start),end:clock(end),endDate:shiftDay(value.date,Math.floor(end/1440))};
    }
    const entry={...item,...schedule,title:value.title.trim(),timing:value.timing,
      durationMinutes:flexible&&!point?Number(value.floatMinutes):undefined,
      priority:fields.has("usePriority")?Number(value.priority):null,due:fields.has("useDue")?value.due:"",showDue:fields.has("showDue"),
      tag:value.tag,tags:selectedTags(fields),notes:fields.getAll("notes"),icon:value.icon,planId:item.planId,
      memo:value.memo,override:!!item.source,ignoreConflict:form.elements.ignoreConflict?.checked??item.ignoreConflict??false,
      reminder:{enabled:form.elements.reminder?.checked??false,urgent:value.reminderKind?value.reminderKind==="urgent":!!item.reminder?.urgent,
        minutes:Number(value.reminderBefore??item.reminder?.minutes??10)}};
    if (context.template) {
      if (form.elements.templateGroupId) entry.templateGroupId=value.templateGroupId||undefined;
      const offset=templateDraft.shiftMinutes;
      templateDraft.blocks[context.index]=offset&&clocked(entry)?shiftTemplateBlocks([entry],-offset,boundary())[0]:entry;
      editor.close();refreshTemplateDraft();return;
    }
    await setItem("events",entry,options.get("dialog-baseline"));
    day=value.date;
  }
  if (kind==="template") {
    readTemplateForm();
    if (!templateDraft.blocks.length) throw new Error("请添加至少一个时间块");
    if (templateDraft.apply) {
      const date=templateDraft.date;
      const pending=shiftedTemplateBlocks().map(({source,externalUid,templateGroupId,...block})=>({...placeTemplateBlock(block,date),completedAt:null,ignoreConflict:false}));
      if (!pending.length) throw new Error("请至少选择一个要套用的时间块");
      await commit(next=>pending.forEach(entry=>saveRecord(next,"events",entry)));day=date;goto("today");
    } else {
      const {id,title,blocks,tag,tags,icon,color,groups}=templateDraft;
      await setItem("templates",{id,title,blocks,tag,tags,icon,color,groups},templateDraft.baseline);goto("templates");
    }
    templateDraft=null;
  }
  editor.close();
  render();
}
document.addEventListener("submit",async event=>{
  const form=event.target, fields=new FormData(form), values=formData(form);
  event.preventDefault();
  if (form.dataset.submitting) return;
  form.dataset.submitting="true";
  try {
    if (form.dataset.form) return await saveForm(form,fields,values);
    if (form.id==="connection-form") {
      const intent=event.submitter?.value, enteredAddress=values.address.trim();
      const address=enteredAddress?endpoint("/",enteredAddress).origin:"";
      if (intent==="test") {
        if(!address)throw new Error("请输入服务地址");
        await api("/api/health",{address,anonymous:true});notice("家中服务可达");
      } else {
        if (intent==="apply"&&(saving||booting)) throw new Error("请等待当前操作结束后再刷新");
        const previous=savedHomeConnection()||homeSession();
        const key=values.key.trim()||(previous?.origin===address?previous.key:"");
        if (intent==="apply"&&address&&!key) throw new Error("请输入访问密钥");
        if (address&&key) saveLocal("pp.home",{origin:address,key});
        else if (!address) localStorage.removeItem("pp.home");
        sessionStorage.removeItem("pp.home");
        sessionStorage.removeItem("pp.home-paused");
        prefs.address=address;savePrefs();
        if (intent==="apply") {location.reload();return;}
        render();notice(address&&!key?"地址已保存，填写访问密钥后刷新":"设置已保存，刷新后生效");
      }
    }
    if (form.id==="note-form") {
      const body=$("#note-body"), text=body.innerText.trim().split("\n")[0];
      await setItem("notes",{...noteDraft,title:values.title.trim()||text.slice(0,70),
        body:cleanNote(body.innerHTML),updated:timestamp()},noteBaseline);finishNote();
    }
    if (form.id==="feed-form") await refreshFeed({id:id(),name:values.name||"订阅日历",url:values.url.trim()});
    if (form.id==="export-form") {
      const {tags,external,list}=exportFilter(form);
      if (event.submitter?.value==="subscribe") {
        if (!confirm("生成持续更新的私有链接？文件日期范围仅用于下载。")) return;
        const result=await api("/api/subscriptions",{body:{archive:activeSlot,tags,external,zone:timeZone()}});
        const url=endpoint(result.path).href;
        dialog(title("Apple 日历订阅链接")+'<p>复制后，在 Apple 日历中选择「添加订阅日历」。</p>'+
          field("link","私有链接",url,"url","readonly")+'<div class="toolbar">'+button("复制链接","copy-link",url,"primary")+
          button("吊销链接","revoke-subscription",result.id,"danger")+button("关闭","close-dialog")+'</div>');
      } else download(writeIcs(list,timeZone()),"text/calendar;charset=utf-8","personal-planner.ics");
    }
    if (form.id==="command") command(values.query.trim());
  } catch (error) {if (!financeFeedback(form,error.message)) notice(error.message);}
  finally {delete form.dataset.submitting;}
});

function checkBackgroundUpdates() {
  if (backgroundRenderPending&&!editingSurface()&&!document.hidden) render();
  void syncHome();
  void refreshSubscriptions();
}
void boot().then(checkBackgroundUpdates);
setInterval(checkBackgroundUpdates,syncInterval);
document.addEventListener("visibilitychange",checkBackgroundUpdates);
window.addEventListener("focus",checkBackgroundUpdates);
setInterval(()=>{
  if (mode && page==="today" && !editor.open && !moduleMenu && !app.contains(document.activeElement)) render();
},30000);
