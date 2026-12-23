import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { serverKey } from "../Connection";
import { StatusMessage } from "./ui";
import "./feedback.css";

type Report = {id:string; kind:string; description:string; version:string;
  events:{eventId:string}[];partial:boolean};

export function Feedback(){
  const dialog=useRef<HTMLDialogElement>(null);
  const [input,text]=useState("");
  const [kind,type]=useState("upload");
  const [report,show]=useState<Report>();
  const [busy,lock]=useState(false);
  const [message,say]=useState("");
  const [sent,finish]=useState(false);
  const origin=localStorage.getItem(serverKey)||"";
  function reset(){show(undefined);say("");finish(false);}
  async function generate(){
    reset();lock(true);
    try {show(await invoke<Report>("generate_diagnostic",{input,kind,origin}));}
    catch {say("无法生成诊断包，请检查本机可用空间。");}
    finally {lock(false);}
  }
  async function upload(){
    if(!report || !origin || sent || busy)return;
    lock(true);say("正在提交…");
    try {
      await invoke("upload_diagnostic",{origin,id:report.id,confirmed:true});
      finish(true);say("工单已提交，请保留诊断编号。");
    } catch {say("未确认提交。本地 ZIP 已保留，请检查 Hosted 配对与网络后重试。");}
    finally {lock(false);}
  }
  return <section className="feedback">
    <h3>帮助与反馈</h3>
    <button onClick={()=>dialog.current?.showModal()}>提交问题</button>
    <dialog ref={dialog} aria-label="提交问题">
      <small>FRAYO　 /　帮助与反馈</small>
      <h2>提交问题</h2>
      <label>问题类型<select disabled={busy} value={kind} onChange={e=>{type(e.target.value);reset();}}>
        <option value="upload">上传与续传</option><option value="connection">连接与登录</option>
        <option value="gallery">发布与展示</option><option value="other">其他</option>
      </select></label>
      <label>问题描述<textarea disabled={busy} maxLength={700} value={input}
        placeholder="例如，重启后上传中断，无法续传" onChange={e=>{text(e.target.value);reset();}}/></label>
      <p>原文仅用于本机提取常见症状。ZIP 仅含下方摘要、版本、编号、问题类型与最近 7 天脱敏事件、系统及服务版本。请勿填写隐私信息。</p>
      <button className="primary" disabled={busy||!input.trim()} onClick={generate}>生成并保存诊断 ZIP</button>
      <button onClick={()=>dialog.current?.close()}>关闭</button>
      {report && <article>
        <small>已保存至本机　 /　{report.version}　 /　{report.kind}</small>
        <h3>{report.description}</h3>
        <code>{report.id}</code>
        <details><summary>查看脱敏内容 · {report.events.length} 条事件{report.partial?" · 记录不完整，优先保留故障":""}</summary>
          <pre>{JSON.stringify(report,null,2)}</pre></details>
        <p>{origin ? "仅可提交至 Hosted · "+origin : "离线工作台 · 仅保存本地副本"}</p>
        <button onClick={()=>invoke("open_diagnostics").catch(()=>say("无法打开目录"))}>打开保存目录</button>
        {origin && <button disabled={busy||sent} onClick={upload}>确认并上传</button>}
      </article>}
      <StatusMessage message={message} />
    </dialog>
  </section>;
}
