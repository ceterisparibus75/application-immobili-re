export function roomFolder(value: string) {
  const parts = value.split("/").map((s) => s.trim());
  if (parts.some((s) => !s || s.startsWith(".") || s.includes("\\") || /\p{Cc}/u.test(s))) return null;
  const folder = parts.join("/");
  return folder.length <= 120 ? folder : null;
}
export function localFolder(relative: string) {
  const parts = relative.split("/");
  parts.pop();
  return roomFolder(parts.join("/") || "Documents");
}
export function folderCounts(pieces: { section: string }[]) {
  const counts = new Map<string, number>();
  for (const piece of pieces) {
    const chain = piece.section.split("/");
    for (let i = 1; i <= chain.length; i++) {
      const name = chain.slice(0, i).join("/");
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b, "fr", { numeric: true }));
}
