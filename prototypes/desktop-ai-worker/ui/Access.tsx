import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { accountKey, serverKey } from "./Connection.tsx";
import { BrandMark, StatusMessage } from "./studio/ui";
import "./access.css";

type Mode = "hosted" | "self-hosted";
type Profile = { origin: string; mode: Mode; account: string; gallery?: string };
const hosted = import.meta.env.VITE_FRAYO_HOSTED_ORIGIN || "";
const profiles = "frayo.connections.v1";
const call = <T,>(server: string, kind: string, args = {}) =>
  invoke<T>("server_connection", {server, action: {kind, ...args}});

async function check(server: string, mode: Mode) {
  if (!server) throw Error("此安装包尚未配置 Hosted 服务地址");
  const origin = await call<string>(server,"configure");
  const c = await call<{mode:Mode;desktopUpload:number;upload?:{kind:string};manifestVersions:number[]}>(origin,"probe");
  if (mode !== c.mode || c.desktopUpload !== 2 || c.upload?.kind !== "server-multipart-v1" || !c.manifestVersions?.includes(4))
    throw Error("服务器模式或发布 API 不兼容，请检查服务地址。");
  await call(origin,"ready");
  return origin;
}

export function Access({dark, done}:{dark:boolean;done:()=>void}) {
  const [mode,choose] = useState<Mode>();
  const [url,setUrl] = useState("");
  const [register,setRegister] = useState(true);
  const [message,setMessage] = useState("");
  const [failed,setFailed] = useState(false);
  const [messageArea,setMessageArea] = useState<"connection" | "account">("connection");
  const [busy,setBusy] = useState(false);
  const saved: Profile[] = JSON.parse(localStorage.getItem(profiles) || "[]");
  const server = mode === "hosted" && hosted ? hosted : url;
  async function run(work:(accountStage:()=>void)=>Promise<void>) {
    setBusy(true);setFailed(false);setMessageArea("connection");setMessage("正在检查服务器…");
    try { await work(() => {setMessageArea("account");setMessage("正在验证账号…");}); }
    catch(e) { setFailed(true);setMessage(String(e)); }
    finally { setBusy(false); }
  }
  async function enter(profile:Profile) {
    const {origin,account} = profile;
    const sites = await call<unknown[]>(origin,"sites");
    if (!sites.length) throw Error("此账号尚未创建 Site，请在站点后台初始化。");
    if (profile.gallery) localStorage.setItem("frayo.gallery."+origin,profile.gallery);
    else localStorage.removeItem("frayo.gallery."+origin);
    localStorage.setItem(accountKey(origin),account);
    localStorage.setItem(serverKey,origin);
    localStorage.setItem(profiles,JSON.stringify([profile,...saved.filter(s=>s.origin!==origin)]));
    done();
  }
  function select(next?:Mode) {
    choose(next);setMessage("");setUrl("");setRegister(true);
  }
  return <main className={dark ? "studio-ui access dark" : "studio-ui access"}><div className="scroll"><section className="sheet">
    <header className="row access-brand"><BrandMark /> <strong>FRAYO</strong> <small>Desktop</small></header>
    <h1>{mode ? mode==="hosted"?"FRAYO Hosted":"连接自己的服务器":"选择作品的发布方式"}</h1>
    <p>{mode ? "连接后会验证 API、数据库与存储服务。":"同一个工作台，自由选择托管方式。原图始终留在本机。"}</p>
    <fieldset disabled={busy}>
      {!mode ? <>
        <div className="choices">
          <button className="access-choice" onClick={()=>select("hosted")}><b>使用 FRAYO 提供的服务器</b>凭邀请码注册，自动创建个人站点。<em>开始使用　→</em></button>
          <button className="access-choice" onClick={()=>select("self-hosted")}><b>使用自己的服务器</b>连接 VPS、Docker 或 NAS 上的 FRAYO。<em>连接服务器　→</em></button>
        </div>
        {saved.map(p=><button className="profile" key={p.origin} onClick={()=>run(async()=>{
          if(p.mode==="hosted" && hosted && new URL(hosted).origin!==p.origin) throw Error("Hosted 地址已更改，请重新登录");
          await check(p.origin,p.mode);
          if(localStorage.getItem(accountKey(p.origin))!==p.account) throw Error("请重新登录此服务器");
          await enter(p);
        })}>{p.mode}　{p.origin}　→</button>)}
        <button className="primary" onClick={done}>返回工作台 · 可离线使用</button>
      </> : <form key={mode} onSubmit={event=>{
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const login = data.get("login"), password = data.get("password");
        void run(async(accountStage)=>{
          const origin=await check(server,mode);
          const domain=String(data.get("gallery") || "").trim();
          const gallery=domain ? await call<string>(domain,"configure") : undefined;
          accountStage();
          if(register) {
            await call(origin,"register",{login,password,code:data.get("code"),name:data.get("name")});
            setRegister(false);
          }
          const result=await call<{accountId:string}>(origin,"pair",{login,password,label:"FRAYO Desktop"});
          await enter({origin,mode,account:result.accountId,gallery});
        });
      }}>
        {mode==="hosted" && hosted?<p>{server}</p>:<label>{mode==="hosted"?"仅填写官方确认的 Hosted 地址":"Server URL · 自定义域名"}
          <input name="url" required type="url" placeholder="https://photos.example.org" value={url} onChange={e=>{setUrl(e.target.value);setMessage("");}}/></label>}
        {mode==="self-hosted" && <label>Gallery 公开域名（选填，仅用于打开与复制链接）
          <input name="gallery" key={url} type="url" placeholder="默认与 Server 同源"/></label>}
        <button type="button" onClick={()=>run(async()=>setMessage((await check(server,mode))+" · API v1 / Manifest v4 · 就绪"))}>检查连接</button>
        <StatusMessage message={messageArea === "connection" ? message : ""} error={failed} />
        <div key={server+register}>
          {register && <><label>{mode==="hosted"?"邀请码":"实例初始化码 · 由自己的服务器提供"}<input type="password" name="code" autoComplete="off" required/></label>
            <label>个人站点名称<input name="name" maxLength={120} required/></label></>}
          <label>账号<input name="login" required maxLength={120} autoComplete="off"/></label>
          <label>密码<input type="password" name="password" required minLength={register?12:1} autoComplete="off"/></label>
        </div>
        <StatusMessage message={messageArea === "account" ? message : ""} error={failed} />
        <div className="row">
          <button className="primary">{register?"注册并进入工作台":"登录并进入工作台"}</button>
          <button type="button" onClick={()=>{setRegister(!register);setMessage("");}}>{register?"已有账号，登录":"首次注册"}</button>
          <button type="button" onClick={()=>select()}>返回</button>
        </div>
      </form>}
    </fieldset>
    {!mode && <StatusMessage message={message} error={failed} />}
  </section></div></main>;
}
