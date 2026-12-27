import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import * as trial from "../ui/creative/templateTrial.ts";
import { layouts, uid } from "../ui/creative/types.ts";

// Node's native TypeScript loader cannot load React TSX. Transpile this project
// module only; no DOM or renderer is involved in these immutable operation tests.
const source = readFileSync(new URL("../ui/creative/Editor.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  fileName: "Editor.tsx",
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
});
const require = createRequire(import.meta.url);
const loaded: Record<string, Function> = {};
const imports = new Map([
  ["./types", { layouts, uid }], ["react", require("react")], ["react/jsx-runtime",require("react/jsx-runtime")],
  ["./templateTrial",trial], ["./Renderer", {}], ["./Blog", {}], ["./Layout", {}], ["./editor.css", {}]
]);
new Function("exports", "require", outputText)(loaded,(name: string) => {
  assert.ok(imports.has(name)); return imports.get(name);
});
const { move, separate } = loaded;

test("drag insertion handles forward and backward movement with stable IDs", () => {
  const ids = Object.freeze(["a","b","c","d"]);
  assert.deepEqual(move(ids,0,4),["b","c","d","a"]);
  assert.deepEqual(move(ids,2,0),["c","a","b","d"]);
  assert.deepEqual(move(ids,1,2),ids);
  assert.equal(move(ids,-1,2),ids);
  assert.equal(move(ids,0,5),ids);
});

test("inserting text between shots preserves order, captions, overrides and unique block IDs",()=>{
  const photos = { id:"a",version:1,kind:"photos",layout:"Editorial",text:"intro",mobile:{columns:1},
    shots:[{id:"x",caption:"one"},{id:"y",mobile:{x:30}},{id:"x",caption:"three"}] };
  const before = structuredClone(photos);
  const text = {id:"b",version:1,kind:"text",text:"step 2"};
  const [one,two,three]=separate(photos,1,text);
  assert.equal(one.id,"a");
  assert.equal(two,text);
  assert.notEqual(three.id,"a");
  assert.notEqual(three.id,"b");
  assert.deepEqual(three.mobile,photos.mobile);
  assert.deepEqual([...one.shots,...three.shots],photos.shots);
  assert.equal(three.text,undefined);
  assert.deepEqual(photos,before);
  assert.deepEqual(separate(photos,0,text),[text,photos]);
  assert.deepEqual(separate(photos,3,text),[photos,text]);
});

test("moving one shot never mutates the source block, even with repeated references",()=>{
  const one=Object.freeze({id:"x",caption:"A"});
  const two=Object.freeze({id:"x",caption:"B"});
  const list=Object.freeze([one,two]);
  assert.deepEqual(move(list,0,2),[two,one]);
  assert.equal(list[0],one);
});
