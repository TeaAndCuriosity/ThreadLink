import { useEffect, useState } from "react";
import { downloadClient } from "../services/downloadClient";

const sharedIconCache: Record<string, string> = {};
const pendingExts = new Set<string>();

export function getExtensionFromName(fileName: string): string {
  const clean = (fileName || "").split("?")[0].split("#")[0];
  const dot = clean.lastIndexOf(".");
  if (dot < 0) return "";
  return clean.slice(dot + 1).trim().toLowerCase();
}

export function useFileTypeIcons(fileNames: string[]): Record<string, string> {
  const [icons, setIcons] = useState<Record<string, string>>(() => ({ ...sharedIconCache }));

  const extsKey = Array.from(
    new Set(
      fileNames
        .map(getExtensionFromName)
        .filter((e) => e.length > 0 && e.length <= 16),
    ),
  )
    .sort()
    .join(",");

  useEffect(() => {
    if (!extsKey) return;
    const allExts = extsKey.split(",");
    const missing = allExts.filter((e) => !(e in sharedIconCache) && !pendingExts.has(e));
    if (missing.length === 0) {
      setIcons({ ...sharedIconCache });
      return;
    }

    missing.forEach((e) => pendingExts.add(e));
    let cancelled = false;
    void downloadClient
      .getFileTypeIcons(missing)
      .then((fetched) => {
        for (const ext of missing) {
          pendingExts.delete(ext);
          if (fetched[ext]) {
            sharedIconCache[ext] = fetched[ext];
          } else {
            sharedIconCache[ext] = "";
          }
        }
        if (!cancelled) {
          setIcons({ ...sharedIconCache });
        }
      })
      .catch(() => {
        missing.forEach((e) => pendingExts.delete(e));
      });

    return () => {
      cancelled = true;
    };
  }, [extsKey]);

  return icons;
}
