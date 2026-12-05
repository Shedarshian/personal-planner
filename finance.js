export const financeKinds = {expense:"支出",income:"收入"};
export const financeFields = ["financeCategories","financeEntries","financeBudgets"];

export function newFinance() {
  const category = (id,kind,name,icon,color,parentId="") => ({id,kind,name,icon,color,parentId});
  return {
    financeCategories:[
      category("expense-food","expense","餐饮","utensils","#c75b29"),
      category("expense-groceries","expense","食材","shopping-basket","#ab6f24","expense-food"),
      category("expense-transport","expense","交通","train-front","#386bb7"),
      category("expense-home","expense","居住","house","#7958b2"),
      category("expense-shopping","expense","购物","shopping-bag","#b73367"),
      category("expense-health","expense","医疗健康","heart-pulse","#b84452"),
      category("expense-leisure","expense","休闲娱乐","ticket","#087e78"),
      category("expense-other","expense","其他支出","receipt","#646477"),
      category("income-salary","income","工资","briefcase-business","#277853"),
      category("income-extra","income","兼职与副业","hand-coins","#386bb7"),
      category("income-interest","income","利息与投资","trending-up","#7958b2"),
      category("income-other","income","其他收入","wallet","#646477"),
    ],
    financeEntries:[],financeBudgets:[],
  };
}

export function isFinanceMonth(value) {
  return typeof value==="string" && /^(?!0000)\d{4}-(?:0[1-9]|1[012])$/.test(value);
}

function isFinanceDate(value) {
  if (typeof value!=="string" || value.length!==10 || !isFinanceMonth(value.slice(0,7))) return false;
  const date=new Date(value+"T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10)===value;
}

// Evaluate decimal operands as fractions so only the final result is rounded.
export function amountFromExpression(input,{allowZero=false}={}) {
  const expression=input.trim().replace(/[０-９]/g,char=>String(char.charCodeAt(0)-0xff10))
    .replace(/[＋－−×＊÷／．（）]/g,char=>({"＋":"+","－":"-","−":"-","×":"*","＊":"*","÷":"/","／":"/","．":".","（":"(","）":")"})[char]);
  if (expression.length>120) throw new Error("计算式最多 120 个字符");
  const tokens=expression.match(/\d+(?:\.\d*)?|\.\d+|[+\-*/()]|[^\s]/g)||[];
  const invalid=()=>new Error("请输入有效金额或四则运算式，例如 120＋30×2");
  let cursor=0;
  function operand() {
    const token=tokens[cursor++];
    if (token==="(") {
      const result=calculate();
      if (tokens[cursor++]!==")") throw invalid();
      return result;
    }
    if (token==="+" || token==="-") {
      const [value,scale]=operand();
      return [token==="-"?-value:value,scale];
    }
    if (!token || !/^[\d.]+$/.test(token) || token===".") throw invalid();
    const [whole,digits=""]=token.split(".");
    return [BigInt(whole+digits),10n**BigInt(digits.length)];
  }
  function product() {
    let [value,scale]=operand();
    while (tokens[cursor]==="*" || tokens[cursor]==="/") {
      const operator=tokens[cursor++];
      const [right,denominator]=operand();
      if (operator==="/") {
        if (!right) throw new Error("除数不能为零");
        value*=denominator; scale*=right;
      } else {
        value*=right; scale*=denominator;
      }
    }
    return [value,scale];
  }
  function calculate() {
    let [value,scale]=product();
    while (tokens[cursor]==="+" || tokens[cursor]==="-") {
      const operator=tokens[cursor++];
      const [right,denominator]=product();
      value=value*denominator+(operator==="+"?right:-right)*scale;
      scale*=denominator;
    }
    return [value,scale];
  }
  let [value,scale]=calculate();
  if (cursor!==tokens.length) throw invalid();
  if (scale<0n) {value=-value;scale=-scale;}
  if (value<0n) throw new Error("金额不能是负数");
  const cents=(value*200n+scale)/(2n*scale);
  if (!allowZero && !cents) throw new Error("金额须大于 0");
  if (cents>BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("金额超出可记录范围");
  return Number(cents);
}

export function formatAmount(cents,{group=true}={}) {
  const amount=BigInt(cents), absolute=amount<0n?-amount:amount;
  const whole=absolute/100n, fraction=String(absolute%100n).padStart(2,"0");
  return (amount<0n?"−":"")+(group?whole.toLocaleString("zh-CN"):whole)+"."+fraction;
}

export function categoryAncestors(categories, id) {
  const trail=[];
  const seen=new Set();
  let category=categories.get(id);
  while (category && !seen.has(category.id)) {
    seen.add(category.id);
    trail.push(category);
    category=categories.get(category.parentId);
  }
  return trail;
}

export function categoryTree(categories, kind) {
  const groups=new Map();
  for (const category of categories) {
    if (category.kind!==kind) continue;
    const siblings=groups.get(category.parentId)||[];
    siblings.push(category);
    groups.set(category.parentId,siblings);
  }
  const rows=[];
  const pending=(groups.get("")||[]).map(category=>({category,depth:0})).reverse();
  while (pending.length) {
    const row=pending.pop();
    rows.push(row);
    const children=groups.get(row.category.id)||[];
    for (let index=children.length-1;index>=0;index--) pending.push({category:children[index],depth:row.depth+1});
  }
  return rows;
}

export const budgetId = (categoryId,month) => month+":"+categoryId;

export function financeTotals(entries, categories) {
  const amounts=new Map(), totals={expense:0n,income:0n};
  for (const entry of entries) {
    const amount=BigInt(entry.amount);
    totals[entry.kind]+=amount;
    for (const category of categoryAncestors(categories,entry.categoryId)) {
      amounts.set(category.id,(amounts.get(category.id)||0n)+amount);
    }
  }
  return {...totals,amounts};
}

export function validateFinance({financeCategories,financeEntries,financeBudgets}) {
  const categories=new Map(financeCategories.map(category=>[category.id,category]));
  const siblings=new Set();
  if (categories.size!==financeCategories.length) throw new Error("分类 ID 重复");
  if (new Set(financeEntries.map(entry=>entry.id)).size!==financeEntries.length ||
      new Set(financeBudgets.map(budget=>budget.id)).size!==financeBudgets.length) throw new Error("流水或预算 ID 重复");
  for (const category of categories.values()) {
    const parent=categories.get(category.parentId);
    if (!category.id || !Object.hasOwn(financeKinds,category.kind) || typeof category.name!=="string" || !category.name.trim() ||
        (category.parentId!=="" && parent?.kind!==category.kind)) throw new Error("分类或上级文件夹无效");
    const ancestors=categoryAncestors(categories,category.id);
    if (ancestors.at(-1).parentId) throw new Error("分类不能移动到自身或下级文件夹");
    const sibling=JSON.stringify([category.kind,category.parentId,category.name.trim().toLowerCase()]);
    if (siblings.has(sibling)) throw new Error("同一层级已有同名分类");
    siblings.add(sibling);
  }
  for (const entry of financeEntries) {
    if (!entry.id || !Object.hasOwn(financeKinds,entry.kind) || categories.get(entry.categoryId)?.kind!==entry.kind ||
        !isFinanceDate(entry.date) || !Number.isSafeInteger(entry.amount) || entry.amount<=0) throw new Error("流水的分类、日期或金额无效");
  }
  for (const budget of financeBudgets) {
    if (!categories.has(budget.categoryId) || (budget.month!=="" && !isFinanceMonth(budget.month)) ||
        budget.id!==budgetId(budget.categoryId,budget.month) || !Number.isSafeInteger(budget.amount) || budget.amount<0) {
      throw new Error("预算的分类、月份或金额无效");
    }
  }
}
