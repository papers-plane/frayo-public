import {build} from "vite";
import fs from "node:fs";
const bundle=await build({configFile:false,base:"./",publicDir:false,build:{write:false,cssCodeSplit:false,rollupOptions:{input:"ui/creative/visitor.tsx"}}});
const js=bundle.output.find(e=>e.type==="chunk"),css=bundle.output.find(e=>e.fileName.endsWith(".css"));
if(bundle.output.length!==2)throw Error("Reader must use one script and one stylesheet");
const head='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>FRAYO</title>';
const reset="body{margin:0;display:block;overflow:auto}#root{height:auto;overflow:visible;display:block}";
const body='<body style="margin:0;display:block;overflow:auto"><div id="root" style="height:auto;overflow:visible;display:block"></div>';
fs.mkdirSync("server-reader/assets",{recursive:true});
fs.writeFileSync("server-reader/"+js.fileName,js.code);
fs.writeFileSync("server-reader/"+css.fileName,css.source+reset);
fs.writeFileSync("server-reader/index.html",head+'<link rel="stylesheet" href="./'+css.fileName+'">\x3cbody><div id="root"></div><script type="module" src="./'+js.fileName+'"></script></body></html>');
fs.mkdirSync("preview-dist",{recursive:true});
fs.writeFileSync("preview-dist/index.html",head+"<style>"+css.source+"</style>"+body+'<script type="module">'+js.code.replaceAll("</script","<\\/script")+"</script></body></html>");

