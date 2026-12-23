export async function api(path, options = {}) {
  const init = { method: options.method || "GET", credentials:"same-origin",
    headers:{"X-Frayo-Admin":"1"}, cache:"no-store" };
  if (options.body !== undefined) {
    init.headers["Content-Type"]="application/json";
    init.body=JSON.stringify(options.body);
  }
  const response = await fetch("/api/v1/admin"+path,init);
  const payload = response.status === 204 ? undefined : await response.json();
  if (!response.ok) {
    const error = new Error(typeof payload?.detail === "string" ? payload.detail : "操作失败");
    error.status=response.status;
    throw error;
  }
  return payload;
}

export function el(tag, attrs={}, ...children) {
  const node=document.createElement(tag);
  for(const [key,value] of Object.entries(attrs)) {
    if(value===null || value===undefined || value===false) continue;
    if(key.startsWith("on") && typeof value==="function") node.addEventListener(key.slice(2),value);
    else if(key==="checked" || key==="disabled" || key==="required" || key==="selected") node[key]=Boolean(value);
    else node.setAttribute(key,String(value));
  }
  for(const child of children.flat()) if(child!==null && child!==undefined) {
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function table(headers, rows) {
  if(!rows.length) return el("p",{class:"empty"},"暂无记录");
  return el("table",{},el("thead",{},el("tr",{},headers.map(h=>el("th",{scope:"col"},h)))),
    el("tbody",{},rows.map(row=>el("tr",{},row.map(v=>el("td",{},v))))));
}
export const toolbar=(...nodes)=>el("div",{class:"toolbar"},nodes);
export const panel=(title,...nodes)=>el("section",{class:"panel"},title?el("h2",{},title):null,nodes);
export const field=(label,node)=>el("label",{},label,node);
export const input=(name,value="",attrs={})=>el("input",{name,value,...attrs});
export const select=(name, choices, value)=>el("select",{name},choices.map(([k,v])=>el("option",{value:k,selected:k===value},v)));
export const status=value=>({draft:"草稿",uploading:"上传中",pending_review:"待审核",approved:"已批准",rejected:"已拒绝",
  published:"已发布",superseded:"已替代",withdrawn:"已撤回",expired:"已过期",invalid:"不可用",friends:"好友",
  public:"公开",owner:"所有者",reviewer:"审核员",publisher:"发布员",viewer:"访客"}[value]||value||"—");
export const date=value=>value?new Date(value).toLocaleString("zh-CN"):"—";
export const bytes=value=>value==null?"—":new Intl.NumberFormat("zh-CN",{maximumFractionDigits:2}).format(value/1048576)+" MiB";
export const short=value=>value?String(value).slice(0,8):"—";
export const name=value=>value?.name||value?.slug||short(value?.id);
export function values(form) { return Object.fromEntries(new FormData(form)); }
