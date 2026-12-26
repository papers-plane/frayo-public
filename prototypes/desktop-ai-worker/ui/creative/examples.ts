import type {Site,Page,Block,Layout} from "./types";
export const names=["Minimal Portrait","Landscape Portfolio","Model Showcase","Model Making Journal","Personal Photography Blog","空白网站"];
export function example(n:number):Site{
 let seq=0;
 const block=(kind:Block["kind"],text?:string):Block=>({id:"b"+ ++seq,version:1,kind,text});
 const photo=(layout:Layout,ids:string,caption?:string):Block=>({...block("photos"),layout,shots:ids.split(" ").map((id,i)=>({id,caption:i===0?caption:undefined}))});
 const text=(v:string)=>block("text",v), ch=(v:string)=>block("chapter",v);
 const page=(mode:Page["mode"],template:string,title:string,description:string,...blocks:Block[]):Page=>({id:"page"+ ++seq,mode,title,description,template,slug:"story-"+seq,blocks,published:true,author:"Paper Plane",cover:blocks.find(b=>b.shots)?.shots?.[0].id});
 const hero=(id:string,ratio="16/9"):Block=>({...photo("Full Width",id),style:{ratio,fit:"cover"},mobile:{ratio:"4/3"}});
 const table={...text(""),rich:{type:"doc",content:[{type:"table",content:[["区域","配方（体积份）","表面"],["肩甲","橙 5 · 红 1","半光"],["骨架","铁灰 3 · 黑 1","消光"],["面甲","白 9 · 灰 1","半光"]].map((row,i)=>({type:"tableRow",content:row.map(value=>({type:i?"tableCell":"tableHeader",content:[{type:"paragraph",content:[{type:"text",text:value}]}]}))}))}]}};
 const journal=page("Story","Technical Tutorial","戟虎模型制作与改色记录","一台微缩步行机的两种配色。图像为本次制作的三维示意，配方供试色参考。",
 hero("m2"),block("toc"),ch("01　开箱与分色"),text("按关节、外甲和武器分盘。先读完关节安装顺序，再从板件上剪下外甲，给左右零件贴上不同编号。"),
 photo("Split","m3 m5","先确认面甲和支架之间的间隙"),ch("02　调色试验"),text("先在废板件上喷底色，等完全干燥后，在同一盏灯下比较明度。"),table,
 ch("03　素组、打磨与遮盖"),text("素组时把肩甲转到极限位置，标出相互摩擦的边缘。打磨接缝，清洁粉尘，分区遮盖铰链与面甲。"),photo("Full Width","m1","冷色方案 · 检查轮廓"),
 ch("04　喷涂与细节"),text("主色集中在肩部和腿甲。让背部双炮保持低明度，避免抢走面部的视觉重心。"),photo("Grid","m4 m5 m3"),
 ch("05　改色前后"),{...photo("Full Width","m1 m2"),kind:"compare"},text("移动分界线比较同一机位。暖色把视线带回了头部，也让关节的明暗界线更清晰。"),
 ch("06　成品与总结"),photo("Mosaic","m0 m2 m3 m4 m5"),block("quote","下一次，我会把试色板和成品放在一起拍下来。"));
 const posts=["山谷里，最后一班光","给人像留一道暗边","模型的轮廓光","整理一次出行的底片"].map((title,i)=>{
 const covers=["p6","p0","m2","p8"],desc=["沿湖走了一圈，直到水面不再起风。","先观察阴影，再决定相机的位置。","用一条窄光分开深色背景和金属。","把相似的照片放在一起，留下有变化的瞬间。"][i];
 return {...page("Blog",["Photo Journal Blog","Editorial Blog","Technical Tutorial","Minimal Blog"][i],title,desc,hero(covers[i]),ch("拍摄笔记"),text(["三脚架架在低处，水面几乎占掉半个画面。等远处的云离开山脊，我才按下快门。","靠窗的一侧亮起来以后，让人物朝远离窗户的方向转一点。暗部刚好勾出面颊的边缘。","把灯挪到模型后方，沿着肩甲寻找一条连续反光。再用白卡补亮眼睛。","第一遍只看缩略图，第二遍再放大对焦点。相似画面之间优先看手势和眼神。"][i]),photo("Split",["p7 p8","p1 p4","m3 m4","p9 p10"][i]),block("quote",desc)),date:"2026-0"+(6-i)+"-18",category:["风光","人像","模型","随笔"][i],tags:["摄影","手记"],archived:i===3}
 });
 const pages=[
 [page("Gallery","Minimal Portfolio","人与光","肖像习作　/　自然光与工作室",photo("Split","p0 p4"),photo("Justified","p1 p3 p2")),
 page("Story","Editorial Magazine","关于我","Paper Plane · 纸飞机",{...photo("Editorial","p1"),text:"我拍摄人物与他们身边的光。这个作品集收录了一组关于视线、距离和环境的练习。" })],
 [page("Gallery","Modern Portfolio","群山以外","从清晨第一束光，到湖畔最后一片倒影。",hero("p6","21/9"),photo("Magazine","p5 p9 p7 p8 p10")),page("Story","Photo Journal","山间札记","旅行日记",photo("Full Width","p8"),text("雾在山腰散开。沿着湖面向西走，风带来了松林的气味。"),photo("Carousel","p7 p10 p5"))],
 [page("Gallery","Darkroom","戟虎　/　01","微缩机械专题　·　形体、装甲与运动",hero("m0"),block("toc"),ch("装甲"),photo("Split","m2 m3"),text("将暖色肩甲与面部放在一起，观察主色如何沿外轮廓移动。"),ch("结构"),photo("Grid","m3 m4 m5"),text("双炮、膝轴与面甲。把同一组灯光移到三个尺度上。"),{...photo("Full Width","m1 m2"),kind:"compare"}),page("Gallery","Model Showcase","细部图集","结构研究",photo("Mosaic","m5 m2 m4 m3 m0"))],
 [journal,posts[2]],posts,[page("Gallery","Minimal Portfolio","我的作品集","")]][n];
 const ids=[...new Set(pages.flatMap(a=>a.blocks.flatMap(b=>b.shots?.map(s=>s.id)??[])))];
 return {id:"show"+n,title:names[n],version:1,pages,media:ids.map(id=>({id,src:"/creative/"+id+".jpg",alt:id.startsWith("m")?"戟虎 · "+id.slice(1):"摄影习作 "+id.slice(1),width:1440,height:({p0:1800,p1:2160,p2:2160,p3:2160,p4:2160,p8:858,p9:2160} as Record<string,number>)[id]??960}))};
}
