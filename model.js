import {newFinance} from "./finance.js?v=0.11.0";

export const id = () => crypto.randomUUID();
const formatters=new Map();
function zoneParts(date,zone) {
  if (!formatters.has(zone)) formatters.set(zone,new Intl.DateTimeFormat("en-GB",{timeZone:zone,
    year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}));
  return Object.fromEntries(formatters.get(zone).formatToParts(date).map(({type,value})=>[type,value]));
}
export function dateKey(d=new Date(), zone) {
  if (zone) {const {year,month,day}=zoneParts(d,zone);return `${year}-${month}-${day}`;}
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
}
export function timeKey(d,zone) {
  if (zone) {const {hour,minute}=zoneParts(d,zone);return `${hour}:${minute}`;}
  return clock(d.getHours()*60+d.getMinutes());
}
export const localDate = key => new Date(key + "T12:00:00");
export const shiftDay = (key, days) => {
  const date = localDate(key);
  date.setDate(date.getDate() + days);
  return dateKey(date);
};
export const hm = value => {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
};
export const displayClock = minutes => [Math.floor(minutes/60),minutes%60].map(n=>String(n).padStart(2,"0")).join(":");
export const clock = value => displayClock(((value%1440)+1440)%1440);
export const planningMinute = (minute,boundary=0) => minute<boundary?minute+1440:minute;
export const clockDuration = (start,end) => ((hm(end)-hm(start)+1440)%1440)||1440;

export function planningDate(date=new Date(),zone,boundary=0) {
  const key=dateKey(date,zone);
  return hm(timeKey(date,zone))<boundary?shiftDay(key,-1):key;
}

function zonedDate(date,time,zone) {
  if (!zone) return new Date(date+"T"+time);
  const wall=Date.parse(date+"T"+time+":00Z");
  if (!Number.isFinite(wall)) return new Date(NaN);
  const projected=stamp=>{
    const {year,month,day,hour,minute,second}=zoneParts(new Date(stamp),zone);
    return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  };
  const candidates=[wall-86400000,wall+86400000].map(reference=>wall+reference-projected(reference)).sort((a,b)=>a-b);
  const exact=candidates.find(candidate=>projected(candidate)===wall);
  return new Date(exact??candidates.find(candidate=>projected(candidate)>wall)??candidates[0]);
}

function relativeMinute(date,time,base) {
  return (Date.parse(date+"T00:00Z")-Date.parse(base+"T00:00Z"))/60000+hm(time||"");
}
// An instant has equal start and end. It can coincide with another start.
export const overlap = (a, b) => a.start===b.start || (a.start<b.end && b.start<a.end);
export const defaultNames = {study:"学习", work:"工作", life:"生活", exercise:"运动", routine:"日常", rest:"游玩"};

export function newData() {
  return {events:[], plans:[], notes:[], templates:[], feeds:[], ...newFinance(),
    tags:Object.entries(defaultNames).map(([id, name]) => ({id, name, tone:id, month:id !== "routine"}))};
}

export function normalize(input) {
  if (!input || typeof input !== "object" || !Array.isArray(input.events)) throw new Error("备份格式无效");
  const result = newData();
  for (const key of Object.keys(result)) {
    if (Array.isArray(input[key])) {
      result[key] = input[key].filter(item => item && typeof item.id === "string");
    }
  }
  return result;
}

export const sourceTagId = source => source ? "calendar-source:"+source : "";

function sourceName(source, feed) {
  let name=String(feed?.name??"").trim();
  if (source.startsWith("file:")) name=source.slice(5).replace(/\.ics$/i, "").trim();
  else if ((!name||name==="订阅日历")&&typeof feed?.url==="string") {
    try { name=new URL(feed.url.replace(/^webcal:/i,"https:")).hostname.replace(/^www\./i, ""); }
    catch {}
  }
  return Array.from(name||"导入日历").slice(0,40).join("");
}

export function ensureSourceTags(data) {
  const sources = new Map(data.feeds.filter(feed=>feed.id).map(feed=>[feed.id,feed]));
  for (const item of data.events) {
    if (typeof item.source==="string"&&item.source&&!sources.has(item.source)) sources.set(item.source,null);
  }
  if (!sources.size) return false;

  const known = new Set(data.tags.map(tag=>tag.id));
  const tones=Object.keys(defaultNames);
  let changed=false;
  for (const [source,feed] of sources) {
    const key=sourceTagId(source);
    if (known.has(key)) continue;
    const hash=Array.from(source).reduce((value,char)=>(value*31+char.codePointAt(0))>>>0,0);
    data.tags.push({id:key,name:sourceName(source,feed),tone:tones[hash%tones.length],month:true,importSource:source});
    known.add(key);
    changed=true;
  }
  data.events=data.events.map(item=>{
    if (!sources.has(item.source)) return item;
    const key=sourceTagId(item.source), main=known.has(item.tag)?item.tag:key;
    const tags=Array.isArray(item.tags)?item.tags:[];
    if (main===item.tag&&tags.includes(key)) return item;
    changed=true;
    return {...item,tag:main,tags:tags.includes(key)?tags:[...tags,key]};
  });
  return changed;
}

export function isPoint(event) {
  return event.point ?? (!event.allDay && !event.flexible && !!event.start && event.start===event.end && event.endDate===event.date);
}

export function eventEndDate(event) {
  if (event.flexible) return shiftDay(event.date,1);
  if (isPoint(event)) return event.date;
  return event.endDate || (event.allDay || event.end <= event.start ? shiftDay(event.date,1) : event.date);
}

export function eventMoments(event,zone,boundary=0) {
  const dayOnly=event.allDay||event.flexible;
  const start = zonedDate(event.date,dayOnly?displayClock(boundary):event.start,zone);
  const end = zonedDate(eventEndDate(event),dayOnly?displayClock(boundary):isPoint(event)?event.start:event.end,zone);
  return {start, end};
}

export function eventsOn(events,day,boundary=0) {
  const key=item=>item.flexible?-2:item.allDay?-1:Math.max(0,relativeMinute(item.date,item.start,day)-boundary);
  return events.filter(item=>{
    if (item.allDay||item.flexible) return item.date<=day&&eventEndDate(item)>day;
    const start=relativeMinute(item.date,item.start,day);
    if (isPoint(item)) return start>=boundary&&start<boundary+1440;
    const end=relativeMinute(eventEndDate(item),item.end,day);
    return start<boundary+1440&&end>boundary;
  }).sort((a,b)=>key(a)-key(b));
}

export function dayIntervals(events,day,except,boundary=0,{includePoints=false}={}) {
  return eventsOn(events,day,boundary).flatMap(event=>{
    if (event.allDay||event.flexible||event.id===except) return [];
    const point=isPoint(event);
    if (point&&!includePoints) return [];
    const start=Math.max(0,relativeMinute(event.date,event.start,day)-boundary);
    const end=point?start:Math.min(1440,relativeMinute(eventEndDate(event),event.end,day)-boundary);
    return point||end>start?[{event,start,end}]:[];
  });
}

export function availableSlots(events,day,duration,except,preferred=9*60,boundary=0) {
  if (!day || !Number.isInteger(duration) || duration<1 || duration>1440) return [];
  const busy=dayIntervals(events,day,except,boundary);
  const candidates=[];
  let end=0;
  for (const slot of [...busy,{start:1440,end:1440}]) {
    if (slot.start-end>=duration) {
      const latest=slot.start-duration;
      const near=Math.max(end,Math.min(latest,preferred));
      const step=Math.max(30,duration);
      candidates.push(...[near,near-step,near+step,near-2*step,near+2*step,end,latest]
        .filter(start=>start>=end && start<=latest));
    }
    end=Math.max(end,slot.end);
  }
  return [...new Set(candidates)].sort((a,b)=>Math.abs(a-preferred)-Math.abs(b-preferred)||a-b).slice(0,4).map(value=>displayClock(value+boundary));
}

export function shiftTemplateBlocks(blocks,amount,boundary=0) {
  if (!Number.isInteger(amount)||!amount||Math.abs(amount)>1439) throw new Error("请输入 1 到 1439 的整数分钟数");
  if (!blocks.some(item=>!item.allDay&&!item.flexible)) throw new Error("模板里暂无可平移的定时项目");
  return blocks.map(item=>{
    if (item.allDay||item.flexible) return item;
    const point=isPoint(item), start=planningMinute(hm(item.start||""),boundary)+amount;
    if (!Number.isFinite(start)||start<boundary||start>=boundary+1440) {
      throw new Error(`「${item.title}」的开始时间会超出所选日期，请缩小平移量`);
    }
    return {...item,start:clock(start),end:clock(start+(point?0:clockDuration(item.start,item.end))),point,endDate:undefined};
  });
}

export function canonicalJSON(value) {
  return JSON.stringify(value, (_, item) => item && typeof item==="object" && !Array.isArray(item) ?
    Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])) : item);
}

const sameValue = (a,b) => a===b || canonicalJSON(a)===canonicalJSON(b);
const scheduleFields = ["date","endDate","start","end","allDay","point","flexible","durationMinutes","timing"];
const tagFields = ["tag","tags"];

function rebaseRecord(before,edited,current,kind) {
  if (!before||!edited||!current) return {value:edited,conflict:true};
  const fields=new Set([...Object.keys(before),...Object.keys(edited)]);
  const groups=[];
  for (const group of (kind==="events"?[scheduleFields,tagFields]:[tagFields])) {
    if (group.some(key=>fields.has(key))) {
      groups.push(group);
      for (const key of group) fields.delete(key);
    }
  }
  const value={...current};
  let conflict=false;
  for (const group of [...groups,...[...fields].map(key=>[key])]) {
    if (group.every(key=>sameValue(before[key],edited[key]))) continue;
    if (group[0]==="updated"&&kind==="notes") {
      value.updated=[edited.updated,current.updated].filter(Boolean).sort().at(-1);
      continue;
    }
    if (group.some(key=>!sameValue(before[key],current[key]))&&group.some(key=>!sameValue(edited[key],current[key]))) conflict=true;
    for (const key of group) {
      if (Object.hasOwn(edited,key)) value[key]=edited[key];
      else delete value[key];
    }
  }
  return {value,conflict};
}

// Reapply the edits made against a snapshot without replacing unrelated changes.
export function rebaseArchive(base,edited,current) {
  const data={}, conflicts=[];
  for (const kind of Object.keys(base)) {
    const before=new Map(base[kind].map(item=>[item.id,item]));
    const pending=new Map(edited[kind].map(item=>[item.id,item]));
    const latest=new Map(current[kind].map(item=>[item.id,item]));
    for (const key of new Set([...before.keys(),...pending.keys()])) {
      const old=before.get(key), next=pending.get(key), remote=latest.get(key);
      if (sameValue(old,next)||sameValue(next,remote)) continue;
      const merged=sameValue(old,remote)?{value:next}:rebaseRecord(old,next,remote,kind);
      if (merged.conflict) conflicts.push({kind,id:key});
      if (merged.value) latest.set(key,merged.value);
      else latest.delete(key);
    }
    let rows=[...latest.values()];
    if (kind==="plans") {
      const common=new Set(base.plans.map(item=>item.id).filter(key=>pending.has(key)&&latest.has(key)));
      const order=list=>list.filter(item=>common.has(item.id)).map(item=>item.id);
      const oldOrder=order(base.plans), newOrder=order(edited.plans), remoteOrder=order(rows);
      if (!sameValue(oldOrder,newOrder)) {
        if (!sameValue(oldOrder,remoteOrder)&&!sameValue(newOrder,remoteOrder)) conflicts.push({kind,id:null});
        let index=0;
        rows=rows.map(item=>common.has(item.id)?latest.get(newOrder[index++]):item);
      }
    }
    data[kind]=rows;
  }
  return {data,conflicts};
}

export function mergeArchives(current, other, preferOther=false) {
  const result={}, changes={added:0, conflicting:0};
  for (const key of Object.keys(newData())) {
    const rows=new Map(current[key].map(item=>[item.id,item]));
    for (const item of other[key]) {
      const existing=rows.get(item.id);
      if (!existing) {rows.set(item.id,item);changes.added++;}
      else if(canonicalJSON(existing)!==canonicalJSON(item)) {
        changes.conflicting++;
        if(preferOther) rows.set(item.id,item);
      }
    }
    result[key]=[...rows.values()];
  }
  return {data:result,...changes};
}

const escapeIcs = text => String(text ?? "").replaceAll("\\","\\\\").replace(/\r?\n/g,"\\n").replace(/[;,]/g,value=>"\\"+value);
const stamp = date => date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export function writeIcs(events,zone) {
  const lines = ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Personal Planner//ZH","CALSCALE:GREGORIAN"];
  for (const event of events) {
    const {start,end} = eventMoments(event,zone);
    if (!Number.isFinite(+start) || !Number.isFinite(+end)) continue;
    lines.push("BEGIN:VEVENT", "UID:"+escapeIcs(event.externalUid || event.id+"@personal-planner"),
      "DTSTAMP:"+stamp(new Date()),"SUMMARY:"+escapeIcs(event.title));
    if (event.allDay || event.flexible) {
      lines.push("DTSTART;VALUE=DATE:"+event.date.replaceAll("-",""),"DTEND;VALUE=DATE:"+eventEndDate(event).replaceAll("-",""));
      if (event.flexible&&isPoint(event)) lines.push("X-PERSONAL-PLANNER-FLEXIBLE:POINT");
      else if (event.flexible&&Number.isInteger(event.durationMinutes)&&event.durationMinutes>=1&&event.durationMinutes<=1440) {
        lines.push("X-PERSONAL-PLANNER-FLEXIBLE:"+event.durationMinutes);
      }
    } else {
      lines.push("DTSTART:"+stamp(start));
      if (!isPoint(event)) lines.push("DTEND:"+stamp(end));
    }
    if (event.memo) lines.push("DESCRIPTION:"+escapeIcs(event.memo));
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR","");
  return lines.join("\r\n");
}

export function fromIcs(ICAL,text,source,zone) {
  const calendar = new ICAL.Component(ICAL.parse(text));
  for (const component of calendar.getAllSubcomponents("vtimezone")) {
    const zone = new ICAL.Timezone({component});
    ICAL.TimezoneService.register(zone);
  }
  const all = calendar.getAllSubcomponents("vevent").map(component => new ICAL.Event(component));
  const horizon = new Date(); horizon.setDate(horizon.getDate()+366);
  const earliest = new Date(); earliest.setDate(earliest.getDate()-90);
  const events = [];
  const add = (item, first, last, recurrence) => {
    if (!first || !last) return;
    const start = first.toJSDate(), end = last.toJSDate();
    if (!Number.isFinite(+start) || !Number.isFinite(+end)) return;
    const wall=(value,instant)=>value.isDate?{date:value.toString(),time:"00:00"}:value.zone?.tzid==="floating"?
      {date:value.toString().slice(0,10),time:displayClock(value.hour*60+value.minute)}:{date:dateKey(instant,zone),time:timeKey(instant,zone)};
    const firstWall=wall(first,start),lastWall=wall(last,end);
    const uid = item.uid || item.summary || first.toString();
    const flexValue=String(item.component.getFirstPropertyValue("x-personal-planner-flexible")??"");
    const minutes=Number(flexValue);
    const flexible=first.isDate&&(flexValue==="POINT"||(/^\d{1,4}$/.test(flexValue)&&minutes>=1&&minutes<=1440));
    const point=flexible?flexValue==="POINT":!first.isDate&&+start===+end;
    events.push({id:source+"|"+uid+"|"+(recurrence || ""),externalUid:recurrence ? undefined : uid,
      title:item.summary || "未命名日程",date:firstWall.date,endDate:lastWall.date,start:flexible?"":firstWall.time,
      end:flexible?"":lastWall.time,allDay:first.isDate&&!flexible,point,flexible,
      ...(flexible&&!point?{durationMinutes:minutes}:{}),tag:"",tags:[],notes:[],
      memo:item.description || "",source});
  };
  for (const item of all.filter(item => !item.isRecurrenceException())) {
    if (!item.isRecurring()) {
      add(item,item.startDate,item.endDate,"");
      continue;
    }
    for (const exception of all.filter(other=>other.uid===item.uid&&other.isRecurrenceException())) {
      item.relateException(exception);
    }
    const iterator = item.iterator();
    for (let i=0;i<10000;i++) {
      const next = iterator.next();
      if (!next || next.toJSDate()>horizon) break;
      if (next.toJSDate()<earliest) continue;
      const occurrence = item.getOccurrenceDetails(next);
      if (occurrence.item.component.getFirstPropertyValue("status") !== "CANCELLED") {
        add(occurrence.item,occurrence.startDate,occurrence.endDate,next.toString());
      }
    }
  }
  return events;
}
