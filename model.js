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

export function eventMoments(event) {
  const start = new Date(event.date + "T" + (event.allDay ? "00:00" : event.start));
  const endDate = event.endDate || (event.allDay || event.end <= event.start ? shiftDay(event.date, 1) : event.date);
  const end = new Date(endDate + "T" + (event.allDay ? "00:00" : event.end));
  return {start, end};
}

export function eventsOn(events, day) {
  return events.filter(item => item.date <= day && (item.date === day || eventMoments(item).end > new Date(day + "T00:00")))
    .sort((a,b) => (a.allDay ? "00:00" : a.date < day ? "00:01" : a.start).localeCompare(
      b.allDay ? "00:00" : b.date < day ? "00:01" : b.start));
}

export function dayIntervals(events, day, except) {
  return eventsOn(events, day).filter(event => !event.allDay && event.id !== except).map(event => {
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
    if (event.allDay) {
      lines.push("DTSTART;VALUE=DATE:"+event.date.replaceAll("-",""),"DTEND;VALUE=DATE:"+dateKey(end).replaceAll("-",""));
    } else lines.push("DTSTART:"+stamp(start),"DTEND:"+stamp(end));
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
    events.push({id:source+"|"+uid+"|"+(recurrence || ""),externalUid:recurrence ? undefined : uid,
      title:item.summary || "未命名日程", date:first.isDate ? first.toString() : dateKey(start),
      endDate:last.isDate ? last.toString() : dateKey(end), start:first.isDate ? "00:00":time(start),
      end:last.isDate ? "00:00":time(end),allDay:first.isDate,tag:"",tags:[],notes:[],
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
