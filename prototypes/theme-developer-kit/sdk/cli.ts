import {
  lstatSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { manifest, gallery, pack, parse, unpack, maxBytes } from "./index.ts";
function read(path: string) {
  const f = lstatSync(path);
  if (!f.isFile() || f.size > maxBytes)
    throw Error("Expected regular file <=16 KiB");
  return readFileSync(path, "utf8");
}
function save(dir: string, file: string, body: string) {
  mkdirSync(dir, { recursive: true });
  if (lstatSync(dir).isSymbolicLink()) throw Error("Unsafe destination");
  const path = dir + "/" + file;
  try {
    writeFileSync(path, body, { flag: "wx" });
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== "EEXIST" ||
      read(path) !== body
    )
      throw Error("Output conflict. Bump version: " + path);
  }
  console.log(path);
}
const [action, file] = process.argv.slice(2);
if (action === "import") {
  if (!file?.endsWith(".frayo-theme"))
    throw Error("Provide a .frayo-theme package");
  const theme = await unpack(read(file));
  save(
    "imports",
    theme.id + "@" + theme.version + ".json",
    JSON.stringify(theme),
  );
} else if (action === "check" || action === "export") {
  const theme = manifest(parse(read(file || "starter-template/theme.json")));
  const body = await pack(theme);
  await unpack(body);
  if (action === "export")
    save("packages", theme.id + "@" + theme.version + ".frayo-theme", body);
  else {
    const assets = new Set(
      readdirSync("public/plates").map((n) => "/plates/" + n),
    );
    for (const name of ["Editorial", "Grid"])
      gallery(parse(read("demo-data/" + name + ".json")), assets);
    console.log("Theme and galleries valid", theme.id, theme.version);
  }
} else throw Error("Expected check, import or export");
