export const id = () => crypto.randomUUID();
export const dateKey = (d = new Date()) =>
  [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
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
export const clock = value => {
  const minutes = ((value % 1440) + 1440) % 1440;
  return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, "0")).join(":");
};
export const overlap = (a, b) => a.start < b.end && b.start < a.end;
export const defaultNames = {study:"学习", work:"工作", life:"生活", exercise:"运动", routine:"日常", rest:"游玩"};

export function newData() {
  return {events:[], plans:[], notes:[], templates:[], feeds:[],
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

export function eventMoments(event) {
  const dayOnly=event.allDay||event.flexible;
  const start = new Date(event.date + "T" + (dayOnly ? "00:00" : event.start));
  const end = new Date(eventEndDate(event) + "T" + (dayOnly ? "00:00" : isPoint(event) ? event.start : event.end));
  return {start, end};
}

export function eventsOn(events, day) {
  const key = item => item.flexible?"0":item.allDay?"1":"2"+(item.date<day?"00:00":item.start);
  return events.filter(item => item.date <= day && (item.date === day || eventMoments(item).end > new Date(day + "T00:00")))
    .sort((a,b) => key(a).localeCompare(key(b)));
}

export function dayIntervals(events, day, except) {
  return eventsOn(events, day).filter(event => !event.allDay && !event.flexible && !isPoint(event) && event.id !== except).map(event => {
    const {start, end}=eventMoments(event);
    const minute = value => value.getHours()*60+value.getMinutes();
    return {event, start:dateKey(start)<day?0:minute(start), end:dateKey(end)>day?1440:minute(end)};
  }).filter(slot=>slot.end>slot.start).sort((a,b)=>a.start-b.start);
}

export function availableSlots(events, day, duration, except, preferred=9*60) {
  if (!day || !Number.isInteger(duration) || duration<1 || duration>1440) return [];
  const busy=dayIntervals(events,day,except);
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
  return [...new Set(candidates)].sort((a,b)=>Math.abs(a-preferred)-Math.abs(b-preferred)||a-b).slice(0,4).map(clock);
}

export function canonicalJSON(value) {
  return JSON.stringify(value, (_, item) => item && typeof item==="object" && !Array.isArray(item) ?
    Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])) : item);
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

export function writeIcs(events) {
  const lines = ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Personal Planner//ZH","CALSCALE:GREGORIAN"];
  for (const event of events) {
    const {start,end} = eventMoments(event);
    if (!Number.isFinite(+start) || !Number.isFinite(+end)) continue;
    lines.push("BEGIN:VEVENT", "UID:"+escapeIcs(event.externalUid || event.id+"@personal-planner"),
      "DTSTAMP:"+stamp(new Date()),"SUMMARY:"+escapeIcs(event.title));
    if (event.allDay || event.flexible) {
      lines.push("DTSTART;VALUE=DATE:"+event.date.replaceAll("-",""),"DTEND;VALUE=DATE:"+dateKey(end).replaceAll("-",""));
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

export function fromIcs(ICAL, text, source) {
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
    const time = d => clock(d.getHours()*60+d.getMinutes());
    const uid = item.uid || item.summary || first.toString();
    const flexValue=String(item.component.getFirstPropertyValue("x-personal-planner-flexible")??"");
    const minutes=Number(flexValue);
    const flexible=first.isDate&&(flexValue==="POINT"||(/^\d{1,4}$/.test(flexValue)&&minutes>=1&&minutes<=1440));
    const point=flexible?flexValue==="POINT":!first.isDate&&+start===+end;
    events.push({id:source+"|"+uid+"|"+(recurrence || ""),externalUid:recurrence ? undefined : uid,
      title:item.summary || "未命名日程", date:first.isDate ? first.toString() : dateKey(start),
      endDate:last.isDate ? last.toString() : dateKey(end), start:flexible?"":first.isDate?"00:00":time(start),
      end:flexible?"":last.isDate?"00:00":time(end),allDay:first.isDate&&!flexible,point,flexible,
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
