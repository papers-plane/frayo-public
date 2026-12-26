import {api,el,table,toolbar,panel,field,input,select,status,date,bytes,short,name,values} from "./core.js";
import {retryPlan} from "./media-retry.js";
import {readStoryDraft} from "./story-import.js";

const main=document.querySelector("#workspace"), nav=document.querySelector("#nav");
const account=document.querySelector("#account"), notice=document.querySelector("#notice");
const tabs=[["home","概览"],["settings","站点与画廊"],["photos","照片"],["review","待审核"],
  ["history","发布与版本"],["drafts","草稿"],["people","账号与好友"],["audit","审计"]];
const state={tab:"home",sites:[],galleries:[],selected:[],offset:0,q:"",oldest:false};
let generation=0;
let saving=false;
const sitePath=()=>"/sites/"+state.site;
const galleryPath=()=>sitePath()+"/galleries/"+state.gallery;
const releasePath=id=>galleryPath()+"/releases/"+id;
const get=path=>api(path);
const put=(path,body)=>api(path,{method:"PUT",body});
const post=(path,body)=>api(path,{method:"POST",body});
const button=(text,action,attrs={})=>el("button",{type:"button",onclick:action,...attrs},text);
const current=()=>state.galleries.find(g=>g.id===state.gallery);
const isOwner=()=>state.role==="owner";
const show=message=>{notice.textContent=message;};

function error(message){
  if(message.status===401){clearSession();login();}
  show(message.message);
}
async function perform(action, text="已保存"){
  if(saving)return;
  saving=true;
  main.inert=nav.inert=account.inert=true;
  show("正在保存…");
  try{
    const result=await action();
    show(typeof text==="function"?text(result):text);
    await render();
  }catch(e){error(e);}
  finally{
    saving=false;
    main.inert=nav.inert=account.inert=false;
  }
}
function reset(){state.release=null;state.editDraft=null;state.offset=0;}
function clearSession(){
  Object.assign(state,{user:null,site:null,gallery:null,sites:[],galleries:[],role:null,selected:[],q:"",oldest:false});
  reset();
}
function form(fields,label,submit){
  const action=el("button",{type:"submit",class:"primary"},label);
  const node=el("form",{},el("div",{class:"fields"},fields),action);
  node.onsubmit=async event=>{
    event.preventDefault();
    action.disabled=true;
    try{await submit(values(node));}catch(e){error(e);}finally{action.disabled=false;}
  };
  return node;
}
function login(){
  nearViewport.disconnect();
  thumbnails.length=0;
  ++generation;
  nav.replaceChildren();account.replaceChildren();
  main.replaceChildren(el("h1",{},"登录管理后台"),panel(null,form([
    field("账号",input("login","",{required:true,autocomplete:"username"})),
    field("密码",input("password","",{required:true,type:"password",autocomplete:"current-password"})),
  ],"登录",async data=>{
    await post("/session",data);
    state.user=await get("/session");state.tab="home";show("");await render();
  })),el("details",{},el("summary",{},"首次初始化 · 注册所有者并创建站点"),form([
    field("实例初始化码",input("setupCode","",{type:"password",required:true,autocomplete:"off"})),
    field("账号",input("login","",{required:true})),
    field("密码（至少 12 位）",input("password","",{type:"password",required:true,autocomplete:"new-password"})),
    field("个人站点名称",input("siteName","",{required:true})),
  ],"注册并建站",async data=>{
    await post("/register",data);
    login();show("已创建站点，请使用新账号登录并创建 Gallery");
  })));
  const first = main.querySelector("details");
  first.hidden = true;
  fetch("/api/v1/capabilities").then(r=>r.json()).then(c=>{
    if(c.mode==="self-hosted") first.hidden=false;
    else first.replaceWith(el("p",{},"Hosted 新用户请从 Desktop 使用邀请码注册。"));
  }).catch(()=>{});
}
async function context(serial){
  const sites=await get("/sites");
  if(serial!==generation)return;
  state.sites=sites;
  if(!state.sites.some(s=>s.id===state.site)){
    state.site=state.sites[0]?.id;state.gallery=null;reset();
  }
  const result=state.site?await get(sitePath()+"/galleries"):{role:null,galleries:[]};
  if(serial!==generation)return;
  state.role=result.role;state.galleries=result.galleries;
  if(!result.galleries.some(g=>g.id===state.gallery)){
    state.gallery=result.galleries[0]?.id;reset();
  }
}
function switcher(showGallery=true){
  const first=select("site",state.sites.map(s=>[s.id,name(s)]),state.site);
  first.onchange=()=>{state.site=first.value;state.gallery=null;state.selected=[];reset();void render();};
  const second=select("gallery",state.galleries.map(g=>[g.id,name(g)]),state.gallery);
  second.onchange=()=>{state.gallery=second.value;reset();void render();};
  return toolbar(field("Site",first),showGallery?field("Gallery",second):null,
    state.role?el("span",{class:"tag"},status(state.role)):null);
}
// Keep review thumbnails below the four shared delivery slots. Deferring
// src until a card approaches the viewport also covers collapsed chapters.
const thumbnails=[];
let loadingThumbnails=0;
function drainThumbnails(){
  while(loadingThumbnails<3 && thumbnails.length){
    const image=thumbnails.shift();
    if(!image.isConnected)continue;
    loadingThumbnails++;
    image.src=image.dataset.preview;
    image.decode().catch(()=>{}).finally(()=>{
      loadingThumbnails--;
      drainThumbnails();
    });
  }
}
const nearViewport=new IntersectionObserver(entries=>{
  for(const {target,isIntersecting} of entries){
    if(!isIntersecting || target.hasAttribute("src") || thumbnails.includes(target))continue;
    nearViewport.unobserve(target);
    thumbnails.push(target);
  }
  drainThumbnails();
},{rootMargin:"350px"});
async function render(){
  if(!state.user){login();return;}
  const serial=++generation;
  main.inert=true;
  main.setAttribute("aria-busy","true");
  nav.replaceChildren(...tabs.map(([key,label])=>button(label,()=>{
    state.tab=key;reset();show("");void render();
  },{"aria-current":key===state.tab?"page":null})));
  account.replaceChildren(el("span",{},state.user.login),button("退出",()=>void perform(async()=>{
    await api("/session",{method:"DELETE"});clearSession();
  },"已退出")));
  try{
    await context(serial);
    if(serial!==generation)return;
    const views={home:dashboard,settings,photos,review:versions,history:versions,drafts,people,audit};
    let nodes;
    if(["photos","review","history","drafts"].includes(state.tab)&&!state.gallery){
      nodes=[switcher(),el("p",{},"请先选择 Gallery。")];
    }else if(["people","audit"].includes(state.tab)&&!state.site){
      nodes=[el("p",{},"当前账号没有站点。")];
    }else nodes=await views[state.tab]();
    if(serial===generation){
      nearViewport.disconnect();
      thumbnails.length=0;
      main.replaceChildren(el("h1",{},tabs.find(x=>x[0]===state.tab)[1]),...nodes);
      main.querySelectorAll("img[data-preview]").forEach(img=>nearViewport.observe(img));
    }
  }catch(e){
    if(serial===generation){
      if(e.status!==401)main.replaceChildren(el("h1",{},"读取失败"),button("重试",()=>void render()));
      error(e);
    }
  }finally{
    if(serial===generation||!state.user){
      main.removeAttribute("aria-busy");
      main.inert=saving;
    }
  }
}

async function dashboard(){
  const {counts,recent,services,diskFreeBytes}=await get("/dashboard");
  const metrics=[["站点",counts.sites],["画廊",counts.galleries],["照片",counts.photos],["已发布照片",counts.published],
    ["待审核",counts.pending],["上传任务",counts.uploads],["已校验对象",bytes(counts.storage_bytes)],["磁盘余量",bytes(diskFreeBytes)]];
  const events=items=>table(["操作","对象","时间"],items.map(x=>[x.event,short(x.target_id),date(x.recorded_at)]));
  return [el("div",{class:"cards"},metrics.map(([label,value])=>el("div",{class:"metric"},label,el("strong",{},value)))),
    panel("服务状态",toolbar(...Object.entries(services).map(([key,ok])=>el("span",{class:"tag"},key+" · "+(ok?"正常":"不可用"))))),
    el("div",{class:"split"},panel("最近发布",events(recent.filter(x=>x.event.startsWith("publication.")))),
      panel("最近审核",events(recent.filter(x=>x.event.startsWith("review.")))))];
}
async function settings(){
  const site=state.sites.find(s=>s.id===state.site),gallery=current();
  const theme=isOwner()&&site?await get(sitePath()+"/visitor-theme"):null;
  const publicationTheme=isOwner()&&gallery?await get(galleryPath()+"/publication-theme"):null;
  const packageKey=entry=>entry.id+"@"+entry.version;
  const publicationForm=publicationTheme?form([
    field("主题版本",select("package",[["","沿用 Gallery 页面"], ...publicationTheme.catalog.map(entry=>
      [packageKey(entry),entry.name+" · "+entry.version])],publicationTheme.selection?packageKey(publicationTheme.selection):"")),
  ],"保存下次发布主题",data=>perform(()=>put(galleryPath()+"/publication-theme",{
    selection:publicationTheme.catalog.find(entry=>packageKey(entry)===data.package)
      ? {id:data.package.split("@")[0],version:data.package.split("@")[1]} : null,
  }))):null;
  const themeForm=theme?form([
    field("主题",select("theme",[["portfolio","摄影集"],["contact-sheet","接触印样"]],theme.id)),
    field("色彩",select("palette",[["paper","纸色"],["charcoal","炭黑"]],theme.config.palette)),
    field("默认布局",select("defaultLayout",[["masonry","瀑布流"],["grid","网格"]],theme.config.defaultLayout)),
    field("间距",select("spacing",[["airy","宽松"],["compact","紧凑"]],theme.config.spacing)),
  ],"保存访客主题",data=>perform(()=>put(sitePath()+"/visitor-theme",{
    id:data.theme,version:"1.0.0",config:{palette:data.palette,defaultLayout:data.defaultLayout,spacing:data.spacing},
  }))):null;
  const fields=value=>[
    field("名称",input("name",value?.name||"",{required:true,maxlength:120})),
    field("描述",el("textarea",{name:"description",maxlength:2000},value?.description||"")),
    field("状态",select("active",[["true","启用"],["false","停用"]],String(value?.active??true))),
  ];
  const siteForm=value=>form(fields(value),value?"保存站点":"创建站点",data=>perform(async()=>{
    data.active=data.active==="true";
    const updated=value?await put(sitePath(),data):await post("/sites",data);
    if(!value){state.site=updated.id;state.gallery=null;reset();}
  }));
  const galleryForm=value=>form([...fields(value),
    field("路径",input("slug",value?.slug||"",{required:true,pattern:"[a-z0-9]+(-[a-z0-9]+)*"})),
    field("受众",select("audience",[["friends","Friends"],["public","Public"],["private","Private"]],value?.audience||"friends")),
    el("p",{},"Public 对访客公开。Friends 仅供获授权的好友浏览。Private 在后台管理，访客不可浏览。Desktop 支持向 Public 或 Friends 提交。"),
    field("排序",input("position",value?.position??0,{type:"number",min:0,max:1000000,required:true})),
    field("拍摄信息",select("showCaptureMetadata",[["false","隐藏"],["true","展示已审核字段"]],String(value?.show_capture_metadata??false))),
    value?field("封面照片 ID",input("coverItemId",value.cover_item_id||"")):null,
  ],value?"保存 Gallery":"创建 Gallery",data=>perform(async()=>{
    data.active=data.active==="true";data.position=Number(data.position);data.coverItemId=data.coverItemId||null;
    data.showCaptureMetadata=data.showCaptureMetadata==="true";
    if(value?.current_release_id&&value.audience!==data.audience&&!confirm("切换受众会先下架当前版本。继续？"))return;
    const updated=value?await put(galleryPath(),data):await post(sitePath()+"/galleries",data);
    state.gallery=updated.id;
  }));
  return [switcher(),el("div",{class:"split"},state.user.can_create_site?panel("新建站点",siteForm(null)):null,
    isOwner()&&site?panel("编辑站点",siteForm(site)):null,isOwner()&&site?panel("新建 Gallery",galleryForm(null)):null,
    isOwner()&&gallery?panel("编辑 Gallery",galleryForm(gallery)):null,
    themeForm?panel("访客主题 · "+theme.version,themeForm):null,
    publicationForm?panel("发布主题",el("p",{},"新 Studio 版本会记录此选择。"),publicationForm):null),
    panel("当前发布",table(["Gallery","受众","状态","当前版本"],state.galleries.map(g=>[
      name(g),status(g.audience),g.active?"启用":"停用",g.current_release_id?
      button(short(g.current_release_id),()=>{state.gallery=g.id;state.release=g.current_release_id;state.tab="history";void render();}):"—"
    ])))];
}
function pages(size,count){
  return toolbar(button("上一页",()=>{state.offset=Math.max(0,state.offset-size);void render();},{disabled:state.offset===0}),
    "第 "+(state.offset/size+1)+" 页",
    button("下一页",()=>{state.offset+=size;void render();},{disabled:count<size}));
}
function setCover(itemId){
  const g=current();
  void perform(()=>put(galleryPath(),{
    name:name(g),slug:g.slug,description:g.description,active:g.active,
    audience:g.audience,position:g.position,coverItemId:itemId,
  }),"已更新 Gallery 封面");
}
function addPhoto(ref){
  if(!state.selected.some(x=>x.galleryId===ref.galleryId&&x.releaseId===ref.releaseId&&x.itemId===ref.itemId))
    state.selected.push(ref);
  show("草稿选区 · "+state.selected.length+" 张");
}
async function photos(){
  const rows=await get(galleryPath()+"/photos?"+new URLSearchParams({q:state.q,oldest:state.oldest,offset:state.offset}));
  return [switcher(),panel(null,form([
    field("照片名或文件名",input("q",state.q,{maxlength:180})),
    field("时间",select("oldest",[["false","最新优先"],["true","最早优先"]],String(state.oldest))),
  ],"搜索",async data=>{state.q=data.q;state.oldest=data.oldest==="true";state.offset=0;await render();})),
    panel("已上传照片",table(["名称","受众","上传时间","版本","校验",""],rows.map(row=>[
      row.name,status(row.audience),date(row.created_at),button(short(row.release_id),()=>{
        state.release=row.release_id;state.tab="history";void render();}),row.available?"可用":"不可用",
      isOwner()?toolbar(button("加入草稿",()=>addPhoto({galleryId:state.gallery,releaseId:row.release_id,itemId:row.id,label:row.name}),
        {disabled:!row.available}),button("设为封面",()=>setCover(row.id),{disabled:!row.available}),button("编辑名称",()=>{
          const label=prompt("照片名称",row.name);if(label?.trim())void perform(()=>put(
            releasePath(row.release_id)+"/items/"+row.id+"/label",{name:label}));
        })):null,
    ])),pages(60,rows.length))];
}

async function versions(){
  const pending=state.tab==="review";
  const rows=await get(galleryPath()+"/releases?"+new URLSearchParams({pending,offset:state.offset}));
  const nodes=[switcher(),panel(pending?"待审核版本":"版本历史",
    table(["版本","状态","上传设备","上传时间","照片","容量","受众",""],rows.map(r=>[
      short(r.id),status(r.state),r.device_label||"—",date(r.created_at),r.photo_count,bytes(r.reserved_bytes),status(r.audience),
      button("查看",()=>{state.release=r.id;void render();})
    ])),pages(50,rows.length))];
  if(!pending&&rows.length>1){
    const choices=rows.map(r=>[r.id,short(r.id)+" · "+status(r.state)]),output=el("div");
    nodes.push(panel("比较版本",form([
      field("版本 A",select("a",choices,rows[0].id)),field("版本 B",select("b",choices,rows[1].id)),
    ],"比较",async data=>{
      const [a,b]=await Promise.all([get(releasePath(data.a)),get(releasePath(data.b))]);
      const differences=[];
      for(let i=0;i<Math.max(a.items.length,b.items.length);i++){
        const x=a.items[i],y=b.items[i];
        if(x?.renditions.display?.sha256!==y?.renditions.display?.sha256)differences.push([i+1,x?.name||"—",y?.name||"—"]);
      }
      output.replaceChildren(table(["字段","版本 A","版本 B"],[
        ["照片",a.photo_count,b.photo_count],["受众",status(a.audience),status(b.audience)],["状态",status(a.state),status(b.state)]
      ]),table(["顺序","版本 A","版本 B"],differences));
    }),output));
  }
  if(state.release)nodes.push(await details(state.release));
  return nodes;
}

function chapterEditor(path, theme, releaseId, items, state){
  const title=theme.definition.name+" · "+theme.definition.version;
  if(theme.sealed||theme.definition.apiMajor!==2||!["pending_review","approved"].includes(state))return panel("版本主题",el("p",{},title),
    ...theme.chapters.map(chapter=>el("p",{},chapter.title+" · "+chapter.layout)));
  const container=el("div",{}), rows=[];
  const choices=items.map((item,i)=>[item.id,`${i+1}. ${item.name}`]);
  const index=id=>items.findIndex(item=>item.id===id);
  function add(chapter){
    const start=rows.length?index(rows.at(-1).last.value)+1:0;
    if(!chapter&&start>=items.length){show("请先缩短上一章的范围");return;}
    const row={
      title:input("chapter-title",chapter?.title||"",{required:true,maxlength:120}),
      text:el("textarea",{maxlength:500},chapter?.text||""),
      layout:select("layout",["Grid","Masonry","Editorial","Story","Justified"].map(name=>[name,name]),chapter?.layout||"Grid"),
      first:select("first",choices,chapter?.itemIds[0]??items[start].id),
      last:select("last",choices,chapter?.itemIds.at(-1)??items.at(-1).id),
      cover:select("cover",[["","无封面"],...choices],chapter?.coverId??""),
    };
    const node=el("fieldset",{},field("章节名称",row.title),field("介绍",row.text),field("版面",row.layout),
      field("首张",row.first),field("末张",row.last),field("封面",row.cover),button("移除章节",()=>{
        rows.splice(rows.indexOf(row),1);node.remove();
      }));
    rows.push(row);container.append(node);
  }
  theme.chapters.forEach(add);
  const pasted=el("textarea",{maxlength:100_000,rows:3});
  const preview=el("div",{"aria-live":"polite"});
  pasted.addEventListener("input",()=>preview.replaceChildren());
  function previewImport(){
    try{
      const chapters=readStoryDraft(pasted.value,releaseId,items);
      preview.replaceChildren(
        table(["章节","照片范围","章节封面"],chapters.map(chapter=>[
          chapter.title,
          `${index(chapter.itemIds[0])+1}–${index(chapter.itemIds.at(-1))+1}`,
          chapter.coverId ? String(index(chapter.coverId)+1) : "—",
        ])),
        button("应用到编辑表单",()=>{
          container.replaceChildren();
          rows.length=0;
          chapters.forEach(add);
          preview.replaceChildren(el("p",{},"已填入表单。检查章节并点「保存章节」后生效。"));
        }),
      );
    }catch(e){preview.replaceChildren(el("p",{role:"alert"},e.message));}
  }
  const editor=form([container,button("添加章节",()=>add())],"保存章节",()=>perform(()=>put(path,{chapters:rows.map(row=>({
    title:row.title.value,text:row.text.value,layout:row.layout.value,coverId:row.cover.value||null,
    itemIds:items.slice(index(row.first.value),index(row.last.value)+1).map(item=>item.id),
  }))})));
  const importer=el("details",{},el("summary",{},"导入 Desktop 章节草稿"),
    field("粘贴此版本的章节草稿",pasted),button("预览导入",previewImport),preview);
  return panel("版本主题及章节",el("p",{},title),el("p",{},"按发布顺序分配每张照片。封面从本章选择。"),importer,editor);
}

// Render only known structural tags. Review must not navigate to author URLs,
// load remote resources, or infer media access from the creative document.
function creativeReview(r,release){
  const site=r.creative;
  if(!site||r.withdrawn)return null;
  const photos=new Map(r.items.map(item=>[item.id,item]));
  const alt=new Map(site.media.map(m=>[m.id,m.alt]));
  const pages=new Map(site.pages.map(p=>[p.id,p.title]));
  function image(id,label,caption){
    const item=photos.get(id);
    const part=["thumbnail","display"].map(role=>{
      const entry=item?.renditions?.[role];
      return entry?.verified&&entry.url==="/api/v1/admin"+release+"/media/"+id+"/"+role?entry:null;
    }).find(Boolean);
    return el("article",{class:"photo"},
      part?el("img",{"data-preview":part.url,alt:alt.get(id)||item.name,decoding:"async",
        onerror:e=>e.currentTarget.replaceWith(el("small",{},"预览不可用"))}):el("small",{},"预览不可用"),
      el("p",{},label+" · "+(item?.name||"未找到照片")),
      caption?el("p",{},caption):null,alt.get(id)?el("small",{},"替代文字 · "+alt.get(id)):null);
  }
  const tags=new Map(Object.entries({doc:"div",paragraph:"p",blockquote:"blockquote",bulletList:"ul",
    orderedList:"ol",listItem:"li",codeBlock:"pre",table:"table",tableRow:"tr",tableCell:"td",
    tableHeader:"th",hardBreak:"br",horizontalRule:"hr"}));
  const marks=new Map(Object.entries({bold:"strong",italic:"em",strike:"s",code:"code",underline:"u",highlight:"mark"}));
  function rich(node){
    if(node.type==="text"){
      let value=node.text;
      for(const mark of node.marks||[]){
        if(marks.has(mark.type))value=el(marks.get(mark.type),{},value);
        if(mark.type==="link")value=el("span",{},value,el("small",{},"（链接 · "+mark.attrs?.href+"）"));
      }
      return value;
    }
    const tag=node.type==="heading"?"h4":tags.get(node.type);
    if(!tag)return el("small",{},"无法预览此内容");
    const children=(node.content||[]).map(rich);
    return tag==="table"?el(tag,{},el("tbody",{},children)):el(tag,{},children);
  }
  const labels=new Map(Object.entries({heading:"标题",chapter:"章节",text:"正文",photos:"图组",compare:"前后对比",
    quote:"引用",space:"留白",divider:"分隔线",parameters:"摄影参数",video:"视频占位",related:"关联页面",toc:"目录"}));
  function block(b,i){
    const shots=b.shots||[];
    return el("section",{},el("small",{class:"muted"},[i+1,labels.get(b.kind)||"其他区块",b.layout,
      b.style?.hidden?"默认隐藏":"",b.mobile?.hidden?"手机隐藏":""].filter(Boolean).join(" · ")),
      shots.length?el("div",{class:"photo-grid"},shots.map((s,n)=>image(s.id,
        [b.kind==="compare"?(n?"后":"前"):"图 "+(n+1),s.style?.ratio??b.style?.ratio,
         s.style?.hidden?"隐藏":""].filter(Boolean).join(" · "),s.caption))):null,
      b.rich?rich(b.rich):b.text?el(["heading","chapter"].includes(b.kind)?"h3":b.kind==="quote"?"blockquote":"p",{},b.text):null,
      b.kind==="divider"?el("hr"):null,b.target?el("p",{},pages.get(b.target)||"关联页面不可用"):null);
  }
  return panel("网站内容审核",el("h3",{},site.title),el("p",{},site.description||""),
    el("small",{},"按页面和区块顺序核对文字、图注与媒体。缩略图显示完整画面，链接仅展示地址。"),
    site.logo||site.cover?el("div",{class:"photo-grid"},site.logo?image(site.logo,"网站标志"):null,
      site.cover?image(site.cover,"网站封面"):null):null,
    ...site.pages.map((p,i)=>el("details",{open:i===0},el("summary",{},(i+1)+" · "+p.title+" · "+p.template),
      el("p",{class:"muted"},[site.home===p.id?"首页":"",p.mode,"/"+p.slug,p.author,p.date,p.category,...p.tags||[]].filter(Boolean).join(" · ")),
      p.description?el("p",{},p.description):null,p.seoTitle?el("p",{},"搜索标题 · "+p.seoTitle):null,
      p.cover?el("div",{class:"photo-grid"},image(p.cover,"页面封面")):null,p.blocks.map(block))));
}
async function details(id){
  const gallery=current(), publicationPath=galleryPath()+"/publications";
  const release=releasePath(id), r=await get(release);
  const chapterPath=release+"/theme-chapters";
  const releaseTheme=isOwner()&&r.page&&!r.withdrawn?(await get(chapterPath)).theme:null;
  const checks=[];
  const reason=el("textarea",{placeholder:"拒绝原因","aria-label":"拒绝原因",maxlength:1000});
  function mark(decision){
    const itemIds=checks.filter(x=>x.checked).map(x=>x.value);
    if(!itemIds.length){show("请先选择照片");return;}
    if(decision==="reject"&&!reason.value.trim()){show("请填写拒绝原因");return;}
    void perform(()=>put(release+"/items/review",{
      itemIds,decision,reason:reason.value,manifestSha256:r.manifest_sha256,
    }),`已记录 ${itemIds.length} 张照片的决定`);
  }
  function publish(action,label,success){
    if(!confirm(label+"「"+name(gallery)+"」中的此版本？"))return;
    void perform(()=>post(publicationPath,{action,operationId:crypto.randomUUID(),
      expectedRevision:gallery.revision,releaseId:action==="unpublish"?null:id}),success);
  }
  const cells=r.items.map(item=>{
    const image=item.renditions.thumbnail?.url||item.renditions.display?.url;
    const check=input("review-item",item.id,{type:"checkbox","aria-label":"选择 "+item.name});
    checks.push(check);
    return el("article",{class:"photo"},image?el("img",{"data-preview":image,decoding:"async",alt:item.name,
      onerror:e=>e.currentTarget.replaceWith(el("small",{},"预览不可用"))}):el("p",{},"预览不可用"),
      el("p",{},item.name),item.approvedCapture?el("details",{},el("summary",{},"申请展示的拍摄信息"),
        ...Object.entries(item.approvedCapture).filter(([,value])=>value!=null).map(([field,value])=>
          el("p",{},field+" · "+value))):null,item.caption&&item.caption!==item.name?el("p",{class:"muted"},item.caption):null,
      item.tags.length?el("p",{class:"muted"},item.tags.join(" · ")):null,r.canReview?el("label",{},check,item.decision?status(item.decision.decision)+(item.decision.reason?" · "+item.decision.reason:""):"待审核"):null,
      el("details",{},el("summary",{},"三级副本"),...Object.entries(item.renditions).map(([role,part])=>
        el("p",{},part.url?el("a",{href:part.url,target:"_blank",rel:"noopener"},role):role,
          " · "+part.width+"×"+part.height+" · "+part.mime+" · "+bytes(part.bytes)+" · "+(part.verified?"已校验":"未校验"),
          el("br"),el("small",{},part.sha256)))),
      isOwner()?button("加入草稿",()=>addPhoto({galleryId:state.gallery,releaseId:id,itemId:item.id,label:item.name}),
        {disabled:!item.renditions.display?.url}):null);
  });
  const publisher=["owner","publisher"].includes(state.role);
  const media=r.mediaProcessing;
  const restoring=!gallery.current_release_id;
  const reviewed=r.items.filter(item=>item.decision).length;
  return panel("版本 "+short(id),el("p",{},[name(gallery),status(r.state),status(r.audience),
    r.device_label||"Web / 旧版本",date(r.created_at),r.photo_count+" 张",bytes(r.reserved_bytes),
    r.allVerified?"完整性已核对":"部分不可用"].join(" · ")),
    creativeReview(r,release),
    releaseTheme ? chapterEditor(chapterPath,releaseTheme,r.id,r.items,r.state) : null,
    el("details",{},el("summary",{},"版本技术信息"),el("small",{},"清单 SHA-256 "+r.manifest_sha256),
      r.page?el("pre",{},JSON.stringify(r.page,null,2)):null),
    mediaProgress(media,r.mediaJobs||[],r.items,release),
    toolbar(
      publisher&&r.state==="approved"?button("发布",()=>publish("publish","发布","版本已发布"),
        {class:"primary",disabled:media?.ready===false}):null,
      publisher&&r.state==="superseded"?button(restoring?"恢复发布":"回滚至此版本",
        ()=>publish("rollback",restoring?"恢复发布":"回滚至",restoring?"已恢复发布":"已回滚至所选版本")):null,
      isOwner()&&r.state==="published"?button("普通下架",()=>publish("unpublish","下架","版本已下架，可从版本历史恢复")):null,
      isOwner()&&!r.withdrawn?button("紧急撤回",()=>{
        const why=prompt("请输入紧急撤回原因。此操作将阻止此版本及派生版本的访问和恢复。");
        if(why?.trim()&&confirm("确认撤回此版本及派生版本？"))
          void perform(()=>post(release+"/withdraw",{reason:why}),"撤回已生效");
      },{class:"danger"}):null),
    r.canReview?el("p",{role:"status"},`已审核 ${reviewed} / ${r.items.length} 张。请审核全部照片后提交。`):null,
    r.canReview?toolbar(button("全选",()=>checks.forEach(check=>{check.checked=true;})),
      button("批准所选",()=>mark("approve")),button("拒绝所选",()=>mark("reject"),{class:"danger"}),
      button("提交审核决定",()=>perform(()=>post(release+"/review/finalize",{manifestSha256:r.manifest_sha256}),
        "审核结果已提交"),{class:"primary",disabled:reviewed!==r.items.length})):null,
    r.canReview?reason:null,el("div",{class:"photo-grid"},cells),
    el("h2",{},"审核记录"),table(["决定","原因","人员","时间"],r.reviews.map(x=>[x.decision==="approve"?"批准":"拒绝",x.reason,short(x.reviewer_id),date(x.recorded_at)])),
    el("h2",{},"发布记录"),table(["动作","修订","人员","时间"],r.publicationHistory.map(x=>[x.action,x.revision,short(x.actor_id),date(x.recorded_at)])));
}

function mediaProgress(media,jobs,items,release){
  if(!media?.required)return null;
  const progress=`照片处理完成 ${media.succeeded} / ${media.total} 项`;
  if(media.ready)return el("p",{class:"hint",role:"status"},progress+"。");
  const labels=new Map();
  for(const item of items){
    for(const [role,part] of Object.entries(item.renditions)){
      if(!labels.has(part.sha256))labels.set(part.sha256,new Map());
      const photos=labels.get(part.sha256);
      if(!photos.has(item.id))photos.set(item.id,{name:item.name,roles:[]});
      photos.get(item.id).roles.push({thumbnail:"缩略图",display:"展示图",full:"大图"}[role]);
    }
  }
  const states={queued:"排队中",running:"处理中",retrying:"等待自动重试",
    failed:"处理失败",timed_out:"处理超时",cancelled:"已取消"};
  const rows=jobs.map(job=>{
    const endpoint=release+"/media-jobs/"+job.id;
    const act=(action,feedback)=>perform(()=>post(endpoint,{action,updatedAt:job.updatedAt}),feedback);
    const retry=job.recovery==="resubmit"?"重新提交处理":"重试";
    const attempts=`本轮 ${job.attempts} / ${job.maxAttempts} · 累计 ${job.totalAttempts}`;
    const photos=labels.get(job.sourceSha256);
    const copies=photos?[...photos.values()].map(photo=>photo.name+" · "+photo.roles.join("、")).join("；"):"照片副本";
    return [copies,
      job.cancelling?"正在取消":states[job.state],attempts,job.message,
      job.canRetry?button(retry,()=>act("retry","已加入媒体处理队列")):
        job.canCancel?button("取消处理",()=>act("cancel","取消请求已受理")):null];
  });
  const plan=retryPlan(release,jobs,post);
  const retryAll=()=>{
    if(saving||!confirm(`重试当前版本的 ${plan.count} 个失败任务？已完成、已取消和其他版本的任务不受影响。`))return;
    void perform(()=>plan.run((n,total)=>show(`正在提交重试 ${n} / ${total}…`)),
      ({accepted,skipped,unknown})=>`已加入队列 ${accepted} 项。`
        +(skipped?`状态已变化，跳过 ${skipped} 项。`:"")
        +(unknown?`另有 ${unknown} 项未确认，请检查连接并刷新媒体状态。`:"请刷新媒体状态查看处理进度。"));
  };
  const failures=media.failed?`，失败或取消 ${media.failed} 项`:"";
  return el("section",{class:"media-jobs","aria-label":"照片处理"},
    el("p",{class:"hint",role:"status"},progress+failures+"。处理完成后可发布。"),
    toolbar(button("刷新媒体状态",()=>render()),
      plan.count?button(`重试当前版本失败任务（${plan.count}）`,retryAll):null),
    rows.length?el("details",{open:media.failed>0},el("summary",{},"查看媒体任务"),
      table(["照片副本","状态","尝试次数","说明","操作"],rows)):null);
}

async function drafts(){
  const rows=await get(galleryPath()+"/drafts");
  const list=state.selected;
  function move(i,delta){
    [list[i],list[i+delta]]=[list[i+delta],list[i]];void render();
  }
  return [switcher(),isOwner()?panel(state.editDraft?"编辑草稿":"新建草稿",toolbar(button("清空选区",()=>{
    state.selected=[];state.editDraft=null;void render();})),
    table(["顺序","照片","调整"],list.map((row,i)=>[i+1,row.label||short(row.itemId),toolbar(
      button("上移",()=>move(i,-1),{disabled:i===0}),button("下移",()=>move(i,1),{disabled:i===list.length-1}),
      button("移除",()=>{list.splice(i,1);void render();}))])),
    form([field("名称",input("name",state.editDraft?.name||"",{required:true,maxlength:120}))],"保存到当前 Gallery",data=>{
      if(!list.length){show("请先选择照片");return Promise.resolve();}
      return perform(async()=>{
        const body={name:data.name,items:list.map(({galleryId,releaseId,itemId})=>({galleryId,releaseId,itemId}))};
        if(state.editDraft)await put(galleryPath()+"/drafts/"+state.editDraft.id,body);
        else await post(galleryPath()+"/drafts",body);
        state.editDraft=null;state.selected=[];
      });
    })):null,panel("草稿列表",table(["草稿","受众","照片","更新",""],rows.map(row=>[
      row.name,status(row.audience),row.items.length,date(row.updated_at),
      row.release_id?button("查看审核版本",()=>{state.release=row.release_id;state.tab="review";void render();}):
        isOwner()?toolbar(button("编辑",()=>{state.editDraft=row;state.selected=[...row.items];void render();}),
          button("提交审核",()=>{if(confirm("冻结草稿并提交审核？"))void perform(async()=>{
            const result=await post(galleryPath()+"/drafts/"+row.id+"/submit");
            state.release=result.id;state.tab="review";
          },"已生成待审核版本");},{class:"primary"})):null,
    ])))];
}
async function people(){
  if(!isOwner())return [switcher(false),el("p",{},"仅站点所有者可管理账号。")];
  const members=await get(sitePath()+"/members");
  return [switcher(false),panel("添加账号",form([
    field("账号",input("login","",{required:true,maxlength:120,autocomplete:"off"})),
    field("初始密码",input("password","",{required:true,minlength:12,type:"password",autocomplete:"new-password"})),
    field("角色",select("role",[["reviewer","审核员"],["publisher","发布员"],["viewer","访客"]],"reviewer")),
  ],"创建账号",data=>perform(()=>post(sitePath()+"/members",data),"账号已创建"))),
    panel("账号与 Friends",table(["账号","角色","状态","好友访问",""],members.map(row=>[
      row.login||short(row.id),status(row.role),row.enabled?"启用":"停用",row.friend?"已授权":"未授权",
      toolbar(button(row.friend?"撤销好友访问":"授予好友访问",()=>perform(
        ()=>put(sitePath()+"/members/"+row.id+"/friend",{granted:!row.friend}))),
      row.manageable?button(row.enabled?"停用账号":"启用账号",()=>perform(
        ()=>put(sitePath()+"/members/"+row.id+"/access",{enabled:!row.enabled}))):null),
    ])))];
}
async function audit(){
  if(!isOwner())return [switcher(false),el("p",{},"仅站点所有者可查看审计。")];
  const rows=await get(sitePath()+"/audit?offset="+state.offset);
  return [switcher(false),panel(null,table(["时间","操作","操作人","对象"],rows.map(row=>[
    date(row.recorded_at),row.event,short(row.actor_id),short(row.target_id),
  ])),pages(100,rows.length))];
}

try{state.user=await get("/session");await render();}
catch(e){login();if(e.status!==401)error(e);}
