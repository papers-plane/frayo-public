import { StatusMessage } from "./studio/ui";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export const serverKey = "frayo.e2e1.origin";
export const accountKey = (origin: string) => "frayo.e2e1.account." + origin;
const targetKey = (origin: string, account: string, library: string) =>
  JSON.stringify(["frayo.e2e1.target", origin, account, library]);

interface Target {
  accountId: string; siteId: string; galleryId: string; libraryId: string;
  bindingId: string; audience: string; revision: number;
}
export type DraftTarget = Target & { origin: string };
interface Site { id: string }
interface Gallery extends Site { slug: string; revision: number; audience: string }
interface Device extends Site { label: string; current: boolean; revoked_at: string | null; expires_at: string }

function configured() { return localStorage.getItem(serverKey) || ""; }
export function draftTarget(library: string): DraftTarget | undefined {
  const origin = configured();
  const account = localStorage.getItem(accountKey(origin));
  if (!account) return;
  const data = localStorage.getItem(targetKey(origin,account,library));
  if (!data) return;
  try { return { ...JSON.parse(data) as Target, origin }; } catch { return; }
}

export function Connection({ library, onTargetChange }: { library?: string; onTargetChange?: () => void }) {
  const [origin,setOrigin] = useState(configured);
  const [login,setLogin] = useState("");
  const [password,setPassword] = useState("");
  const [label,setLabel] = useState("Windows Desktop");
  const [sites,setSites] = useState<Site[]>([]);
  const [site,setSite] = useState("");
  const [galleries,setGalleries] = useState<Gallery[]>([]);
  const [gallery,setGallery] = useState("");
  const [devices,setDevices] = useState<Device[]>([]);
  const [status,setStatus] = useState("尚未检测连接");
  const [checking,setChecking] = useState(() => !!localStorage.getItem(serverKey));
  const [formError, setFormError] = useState<{area: "address" | "login"; text: string}>();
  const [busy,setBusy] = useState(false);
  const saved = library && draftTarget(library);
  const savedOrigin = configured();
  const account = savedOrigin && localStorage.getItem(accountKey(savedOrigin));
  const visitorTarget = (site && gallery)
    ? { site, gallery }
    : saved && { site: saved.siteId, gallery: saved.galleryId };
  const [bindingNotice,setBindingNotice] = useState("");
  async function checkSaved() {
    const target = library && draftTarget(library);
    if (!target || target.origin !== new URL(origin).origin) return "";
    try {
      const live=await call<Target>("verifyBinding",{site:target.siteId,gallery:target.galleryId,library});
      if (target.audience !== live.audience)
        return "Gallery 受众已从 "+target.audience+" 变为 "+live.audience+"。草稿保留原受众，请重新选择并确认目标。";
      return "";
    } catch (error) {
      return "无法验证上次绑定 · "+String(error);
    }
  }
  const call = <T,>(kind: string, fields = {}) => invoke<T>("server_connection", {
    server: origin, action: { kind, ...fields }
  });
  function reset() {
    setSite(""); setGallery(""); setGalleries([]); setSites([]); setDevices([]);
  }
  async function refresh() {
    reset();
    await call("probe");
    const [allowed,registered] = await Promise.all([call<Site[]>("sites"), call<Device[]>("devices")]);
    setSites(allowed); setDevices(registered); setBindingNotice(await checkSaved()); setStatus("已连接并验证设备");
  }
  async function run(action: (loginStage: () => void) => Promise<void>, initialArea?: "address" | "login") {
    let area = initialArea;
    setBusy(true);
    setFormError(undefined);
    try { await action(() => { area = "login"; }); }
    catch (e) {
      reset();
      if (area) {
        setStatus("");
        setFormError({area, text: String(e)});
      } else setStatus(String(e));
    }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (localStorage.getItem(serverKey)) void run(refresh, "address");
  }, []);
  useEffect(() => {
    if (!checking || busy || origin !== configured() || !localStorage.getItem(accountKey(origin))) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const allowed = await call<Site[]>("sites");
        const choices = site ? await call<Gallery[]>("galleries",{site}) : [];
        const registered = await call<Device[]>("devices");
        const notice=await checkSaved();
        if (!live) return;
        setBindingNotice(notice);
        setSites(allowed); setDevices(registered);
        if (site) {
          setGalleries(choices);
          if (gallery && !choices.some(g=>g.id===gallery)) setGallery("");
        }
        setStatus(previous => previous.startsWith("已绑定") ? previous : "已连接并验证设备");
      } catch (error) {
        if (live) { reset(); setStatus(String(error)); }
      } finally {
        if (live) timer=setTimeout(poll,10000);
      }
    }
    timer=setTimeout(poll,10000);
    return ()=>{live=false;clearTimeout(timer);};
  }, [origin,site,gallery,busy,checking]);
  return <section className="server-connection" aria-label="服务器连接"><fieldset disabled={busy}>
    <legend>服务器与设备授权</legend>
    <p>{savedOrigin ? `当前服务器 ${savedOrigin}` : "尚未连接服务器"}</p>
    {account && <p>当前账号 ID {account}</p>}
    <label>服务器地址 <input aria-describedby="service-origin-help" placeholder="https://photos.example.org" value={origin} onChange={e => {
      reset(); setChecking(false); setOrigin(e.target.value); setPassword(""); setFormError(undefined); setStatus("地址已更改，请检测连接");
    }} /></label>
    <p id="service-origin-help">{/^https?:[/][/]127[.]0[.]0[.]1([:/]|$)/i.test(origin.trim())
      ? "127.0.0.1 指这台电脑。连接远程服务器前，请先建立本地端口转发并保持隧道开启。"
      : "请填支持客户端连接的 HTTPS 根地址或本地隧道地址，不要附加 /admin/ 或 /gallery/。"}</p>
    <button disabled={!origin.trim()} onClick={() => void run(async () => {
      const address=await call<string>("configure");
      await call("probe");
      localStorage.setItem(serverKey,address);
      onTargetChange?.();
      setOrigin(address); setChecking(true);
      if (localStorage.getItem(accountKey(address))) await refresh();
      else setStatus("服务器已连接，请登录并配对设备");
    }, "address")}>检测连接 / 重新连接</button>
    <StatusMessage message={formError?.area === "address" ? formError.text : ""} error />
    <label>所有者账号 <input autoComplete="off" value={login} onChange={e=>{setLogin(e.target.value);setFormError(undefined);}} /></label>
    <label>密码 <input type="password" autoComplete="off" value={password} onChange={e=>{setPassword(e.target.value);setFormError(undefined);}} /></label>
    <label>设备名称 <input value={label} onChange={e=>setLabel(e.target.value)} /></label>
    <button disabled={!origin.trim() || !login || !password || !label.trim()} onClick={()=>void run(async(loginStage)=>{
      const secret=password; setPassword("");
      await call("probe");
      loginStage();
      const device=await call<{accountId:string}>("pair",{login,password:secret,label});
      const address=new URL(origin).origin;
      localStorage.setItem(serverKey,address); localStorage.setItem(accountKey(address),device.accountId);
      onTargetChange?.();
      setOrigin(address); setChecking(true);
      await refresh();
    }, "address")}>登录并配对此设备</button>
    <StatusMessage message={formError?.area === "login" ? formError.text : ""} error />
    {savedOrigin && <div className="row">
      <button type="button" onClick={() => void run(async () => {
        await invoke("server_connection", { server: savedOrigin, action: { kind: "forget" } });
        localStorage.removeItem(accountKey(savedOrigin));
        localStorage.removeItem(serverKey);
        onTargetChange?.();
        setOrigin(""); setChecking(false); setBindingNotice(""); reset();
        setStatus("本机已解除连接，可继续离线整理。");
      })}>解除本机连接</button>
      <button type="button" onClick={() => void run(() => invoke("server_connection", {
        server: savedOrigin, action: { kind: "open" }
      }))}>打开管理后台</button>
      {visitorTarget && <button type="button" onClick={() => void run(() => invoke("server_connection", {
        server: localStorage.getItem("frayo.gallery." + savedOrigin) || savedOrigin,
        action: { kind: "open", ...visitorTarget }
      }))}>打开 Gallery</button>}
    </div>}
    <p role="status">{status}</p>
    {sites.length>0 && <><label>Site ID <select value={site} onChange={e=>{ const id=e.target.value;
      setGallery(""); setGalleries([]); setSite(id); setStatus("正在校验站点与 Gallery");
      if(id) void run(async()=>{setGalleries(await call<Gallery[]>("galleries",{site:id})); setStatus("已校验当前站点");});
    }}><option value="">选择 Site</option>{sites.map(s=><option key={s.id}>{s.id}</option>)}</select></label>
    <label>Gallery <select value={gallery} onChange={e=>setGallery(e.target.value)}>
      <option value="">选择 Gallery</option>{galleries.map(g=><option key={g.id} value={g.id}>{g.slug} · {g.audience} · {g.id}</option>)}
    </select></label>
    <button disabled={!library || !gallery || !site} onClick={()=>void run(async()=>{
      const t=await call<Target>("bind",{site,gallery,library});
      localStorage.setItem(targetKey(new URL(origin).origin,t.accountId,t.libraryId),JSON.stringify(t));
      onTargetChange?.();
      setBindingNotice(""); setStatus("已绑定当前图库 · "+t.bindingId);
    })}>绑定当前本地图库</button></>}
    {bindingNotice && <p role="alert">{bindingNotice}</p>}
    {saved && <p>已保存目标 · {saved.siteId} / {saved.galleryId} · {saved.audience}</p>}
    {!!devices.length && <details><summary>已授权的设备</summary>{devices.map(d=><p key={d.id}>{d.label} · {d.id} {d.current && "（本机）"} · {d.revoked_at ? "已撤销" : "有效至 "+d.expires_at}
      {!d.revoked_at && <button onClick={()=>void run(async()=>{await call("revoke",{device:d.id}); await refresh();})}>撤销设备</button>}</p>)}</details>}
  </fieldset></section>;
}
