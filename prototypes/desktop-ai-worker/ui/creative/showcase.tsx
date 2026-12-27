import {createRoot} from "react-dom/client";
import {useState,useEffect} from "react";
import {Creative} from "./Creative";
import {Reader} from "./Renderer";
import {validate,type Record4} from "./store";
import "../styles.css";
import "../studio/studio.css";
declare global {interface Window {edition?:Record4}}
function Exhibition(){
 const [editing,edit]=useState(!window.edition);
 const [width,setWidth]=useState(innerWidth);
 useEffect(()=>{const sync=()=>setWidth(innerWidth);window.addEventListener("resize",sync);return()=>window.removeEventListener("resize",sync)},[]);
 if(editing)return <Creative initial={localStorage.cs4||"0"} backLabel="返回" albums={[]} dark={false} exit={()=>edit(!window.edition)}/>;
 const site=validate(window.edition!.site);
 return <div className="studio-ui" style={{display:"block",height:"auto",overflow:"visible"}}>
 <Reader site={site} initial={site.pages[0].id} device={width<600?"mobile":width<1000?"tablet":"desktop"}/>
 <button style={{position:"fixed",bottom:14,right:16,zIndex:20,background:"#315fe8",color:"white"}} onClick={()=>{localStorage.cs4=site.id.slice(4);edit(true)}}>编辑本机副本</button></div>
}
createRoot(document.getElementById("root")!).render(<Exhibition/>);
