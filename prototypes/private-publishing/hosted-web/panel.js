"use strict";
const page = document.querySelector("section"), nav = document.querySelector("nav");
const error = document.querySelector("[role=alert]");
const names = ["数据总览","邀请码管理","用户管理","服务器资源","诊断工单"];
const labels = {storageMiB:"总存储 MiB",photos:"照片上限",fileMiB:"单副本 MiB（最多 50）",daily:"每天张数",sites:"站点上限",days:"内测天数"};
const date = x => new Date(x).toLocaleString("zh-CN");
const size = n => n == null ? "不可用" : n < 1048576 ? n+" B" : (n/1048576).toFixed(2)+" MiB";
const sum = (list,key) => list.reduce((a,x)=>a+Number(x[key]),0);
function node(tag,...children) {
  const e=document.createElement(tag);
  e.append(...children);
  return e;
}
async function api(path,method="GET",data) {
  const response=await fetch("/api/v1/admin/hosted/"+path,{method,headers:{"X-Frayo-Admin":"1","Content-Type":"application/json"},body:JSON.stringify(data)});
  if(response.status===401) {
    login();
    if (method==="GET") throw Error("");
  }
  if(!response.ok) throw Error("请求失败 "+response.status+" · "+((await response.json()).detail||"请重试"));
  return response.json();
}
async function run(task) {
  error.textContent="";
  try { await task(); } catch(e) { error.textContent=e.message; }
}
function button(label,action) {
  const b=node("button",label);
  b.type="button";
  b.onclick=()=>run(async()=>{b.disabled=true;try{await action();}finally{b.disabled=false;}});
  return b;
}
function form(fields,title,action) {
  const f=node("form");
  for(const [key,label,type="text",value=""] of fields) {
    const i=node("input");
    Object.assign(i,{name:key,type,value,required:key!=="note",autocomplete:"off"});
    if(type==="number") i.min=1;
    f.append(node("label",label,i));
  }
  const submit=node("button",title);
  f.append(submit);
  f.onsubmit=e=>{
    e.preventDefault();
    const data=Object.fromEntries(new FormData(f));
    for(const i of f.querySelectorAll("input[type=number]")) data[i.name]=Number(i.value);
    run(async()=>{ submit.disabled=true;try{await action(data);}finally{submit.disabled=false;} });
  };
  return f;
}
function login(){
  nav.replaceChildren();
  const f=form([["login","管理员账号"],["password","密码","password"],["otp","动态验证码","password"]],"登录管理台",async data=>{
    await api("session","POST",data);await render(0);
  });
  f.className="login";
  page.replaceChildren(node("h1","登录 Hosted 管理台"),f);
}
function cards(values){
  const c=node("div",...Object.entries(values).map(([k,v])=>node("article",k,node("b",v))));
  c.className="cards";page.append(c);
}
function table(headers,rows){
  const t=node("table",node("thead",node("tr",...headers.map(h=>node("th",h)))),
    node("tbody",...rows.map(row=>node("tr",...row.map(v=>node("td",v))))));
  const box=node("div",t);box.className="table";page.append(box);
}
const fields = limits => Object.entries(labels).map(([k,v])=>[k,v,"number",limits[k]]);
const settings = data => Object.fromEntries(Object.keys(labels).map(k=>[k,data[k]]));
function invites(list,defaults){
  const expiry=new Date(Date.now()+30*86400000-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16);
  const f=form([["note","备注"],["count","创建数量","number",1],["maxUses","每码可用次数","number",1],
    ["expiresAt","截止时间","datetime-local",expiry],...fields(defaults)],"创建邀请码",async data=>{
    const created=await api("invites","POST",{note:data.note,count:data.count,maxUses:data.maxUses,
      expiresAt:new Date(data.expiresAt).toISOString(),limits:settings(data)});
    const once=node("pre","仅本次可见，请安全保存\n"+created.map(x=>x.code).join("\n"));
    once.append(button("已保存，隐藏",()=>once.remove()));
    page.prepend(once);
    await render(1,once);
  });
  page.append(f,node("h2","发放与兑换记录"));
  table(["备注 / 编号","已用 / 上限","到期","状态","操作","兑换记录"],list.map(i=>{
    const path="invites/"+i.id;
    const actions=node("div",button(i.enabled?"禁用":"恢复",async()=>{await api(path,"PUT",{enabled:!i.enabled});await render(1);}));
    if(!i.uses)actions.append(button("删除",async()=>{if(confirm("删除未使用的邀请码？")){await api(path,"DELETE");await render(1);}}));
    return [(i.note||"未备注")+" · "+i.id.slice(0,8),i.uses+" / "+i.max_uses,date(i.expires_at),
      !i.enabled?"已禁用":i.expired?"已过期":i.uses>=i.max_uses?"已用完":"可用",actions,
      i.redemptions.map(r=>r.login+" · "+date(r.at)).join("，")||"—"];
  }));
}
function users(list){
  page.append(node("h2","内测进度"),node("p","含建站时生成的初始系列。最近活动按注册、登录、设备配对和申请上传计算。"));
  const state={uploading:"传输中",pending_review:"待审核",approved:"审核通过",rejected:"已拒绝",
    canceled:"已取消",cancelled:"已取消",expired:"已过期",invalid:"校验失败"};
  table(["用户","注册","站点","系列","最近上传","已发布系列","最近活动","已用存储"],list.map(u=>[
    u.login,u.enabled?"已注册":"已停用",new Set((u.sites||[]).map(s=>s.id)).size,
    (u.sites||[]).filter(s=>s.gallery).length,state[u.latest]||u.latest||"尚未上传",
    u.published,u.last_active?date(u.last_active):"—",size(u.bytes)
  ]));
  page.append(node("h2","账户与配额"));
  for(const u of list){
    const update=async changes=>{
      await api("users/"+u.id,"PUT",{enabled:u.enabled,paused:u.paused,limits:u.limits,...changes});
      await render(2);
    };
    const d=node("details",node("summary",u.login+"　 ·　"+(u.enabled?u.paused?"暂停上传":"正常":"已禁用")+"　 ·　"+size(u.bytes)+"　 ·　"+u.photos+" 张"),
      node("p","注册于 "+date(u.registered_at)+"　邀请码来源 "+u.note+" / "+u.invitation_id));
    for(const s of u.sites||[]){
      const a=node("a",s.name+" · "+s.id);
      if(s.gallery)a.href="/gallery/sites/"+s.id+"/galleries/"+s.gallery;
      d.append(node("p",a));
    }
    d.append(button(u.paused?"恢复上传":"暂停上传",()=>update({paused:!u.paused})),
      button(u.enabled?"禁用账户":"恢复账户",()=>confirm("确认修改账户访问权限？")&&update({enabled:!u.enabled})),
      form(fields(u.limits),"保存配额",data=>update({limits:settings(data)})));
    page.append(d);
  }
  if(!list.length)page.append("暂无注册用户");
}
async function render(tab,once){
  const [list,codes,r]=await Promise.all([api("users"),api("invites"),api("resources")]);
  nav.replaceChildren(...names.map((n,i)=>{
    const b=button(n,()=>render(i));if(tab===i)b.className="on";return b;
  }),button("退出登录",async()=>{await api("session","DELETE");login();}));
  page.replaceChildren(node("h1",names[tab]));
  if(once)page.append(once);
  const health={"数据库":r.database?"在线":"异常","对象服务":r.storage?"在线":"异常","对象桶占用":size(r.objectBytes)};
  if(tab===0){
    cards({"注册用户":list.length,"近 30 天活跃":list.filter(u=>u.active).length,"邀请码":codes.length,
      "已有兑换":codes.filter(i=>i.uses).length,"剩余可用码":codes.filter(i=>i.enabled&&!i.expired&&i.uses<i.max_uses).length,
      "用户存储":size(sum(list,"bytes")),"已上传照片":sum(list,"photos"),"本月提交张次":sum(r.days,"photos"),
      "本月提交量":size(sum(r.days,"bytes")),"Server":r.database&&r.storage?"正常":"异常",...health});
    page.append(node("p","用户存储按已验证的展示副本计。按用户去重统计照片，月度提交含重复发布。"));
  } else if(tab===1)invites(codes,r.defaults);
  else if(tab===2)users(list);
  else if(tab===4){
    const rows=await api("diagnostics");
    page.append(node("p","最近 200 份用户确认提交的诊断摘要。下载将记入管理审计记录。"));
    table(["提交时间","用户","问题类型","症状摘要","版本","诊断编号","附件"],rows.map(t=>{
      const link=node("a","下载 ZIP");
      link.href="/api/v1/admin/hosted/diagnostics/"+t.id+"/download";
      const category={upload:"上传",connection:"连接",gallery:"发布",other:"其他"};
      return [date(t.created_at),t.login,category[t.kind],t.description,t.version,t.id,link];
    }));
  }
  else {
    cards({...health,"失败上传请求":r.failures});
    page.append(node("h2","用户存储排行"));
    table(["用户","存储","照片"],list.map(u=>[u.login,size(u.bytes),u.photos]));
    page.append(node("h2","本月每日提交 · UTC"));
    table(["日期","张次","大小"],r.days.map(d=>[d.day,d.photos,size(d.bytes)]));
  }
}
run(()=>render(0));
