import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export interface Catalog {
  library: string;
  revision: string;
}
export type Bounds = [number, number, number, number];
export interface Criteria {
  since?: string;
  until?: string;
  make?: string;
  model?: string;
  lens?: string;
  format?: string;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  stars?: number;
  flag?: string;
  tag?: string;
  topic?: string;
  gps?: boolean;
  complete?: boolean;
  bounds?: Bounds;
  place?: Bounds;
  day?: string;
}
export function query<T>(catalog: Catalog, request: object) {
  return invoke<T>("explore", { ...catalog, request });
}
// Keep late responses, including those from a previously visible location, out of the next view.
export function useQuery<T>({ library, revision }: Catalog, request: object | null, refresh = 0) {
  const key = JSON.stringify([library, revision, request, refresh]);
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>();
  useEffect(() => {
    let live = true;
    const [id, rev, body] = JSON.parse(key);
    if (body)
      query<T>({ library: id, revision: rev }, body).then(
        (data) => {
          if (live) setState({ key, data });
        },
        (err) => {
          if (live) setState({ key, error: String(err) });
        },
      );
    return () => {
      live = false;
    };
  }, [key]);
  return state?.key === key ? state : { data: undefined, error: undefined };
}
