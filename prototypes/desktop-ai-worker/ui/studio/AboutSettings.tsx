import { getVersion } from "@tauri-apps/api/app";
import { useEffect, useState } from "react";
import { Feedback } from "./Feedback";

export function AboutSettings() {
  const [version, setVersion] = useState("");
  useEffect(() => { void getVersion().then(setVersion).catch(() => setVersion("版本读取失败")); }, []);
  return <>
    <p>FRAYO Desktop {version}</p>
    <Feedback />
  </>;
}
