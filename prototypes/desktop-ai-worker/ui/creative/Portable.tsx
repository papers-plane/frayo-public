import {createRoot} from "react-dom/client";
import {useEffect,useState} from "react";
import {Reader} from "./Renderer";
import {validate} from "./store";
import "../styles.css";
import "../studio/studio.css";

const site=validate(JSON.parse(document.getElementById("edition")!.textContent!));
document.title=site.title;
function Portable(){
 const [w,set]=useState(innerWidth);
 useEffect(()=>{
   const sync=()=>set(innerWidth);
   window.addEventListener("resize",sync);
   return ()=>window.removeEventListener("resize",sync);
 },[]);
 return <div className="studio-ui" style={{height:"auto",overflow:"visible",display:"block"}}>
  <Reader site={site} initial={site.home??site.pages[0].id} device={w<600?"mobile":w<1000?"tablet":"desktop"}/>
 </div>
}
createRoot(document.getElementById("root")!).render(<Portable/>);
