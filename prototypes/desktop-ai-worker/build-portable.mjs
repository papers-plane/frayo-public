import {build} from "vite";
import fs from "node:fs";
const {output}=await build({configFile:false,base:"./",publicDir:false,build:{
 write:false,cssCodeSplit:false,rollupOptions:{input:"ui/creative/Portable.tsx"}
}});
const js=output.find(e=>e.type==="chunk").code;
const css=output.find(e=>e.fileName.endsWith(".css")).source;
if(output.length!==2)throw Error("Unexpected portable reader dependency");
fs.mkdirSync("preview-dist",{recursive:true});
const head=`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FRAYO</title><style>${css}body{margin:0;display:block;overflow:auto}#root{height:auto;display:block;overflow:visible}</style>`;
fs.writeFileSync("preview-dist/offline.html",head+'<body><div id="root"></div><script id="edition" type="application/json">__FRAYO_SITE__</script><script type="module">'+js.replaceAll("</script","<\\/script")+"</script></body></html>");
