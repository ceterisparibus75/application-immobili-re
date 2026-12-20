type Profile = {
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  email?: string | null;
};

/** Les invitations historiques stockent parfois le seul patronyme dans name. */
export function displayName(user: Profile): string {
  const first = user.firstName?.trim();
  const last = user.lastName?.trim();
  const name = user.name?.trim().replace(/\s+/g, " ");
  if (first && last) return `${first} ${last}`;
  if (first && name) {
    const prefix = first.replace(/\s+/g, " ").toLocaleLowerCase("fr");
    if (!(`${name.toLocaleLowerCase("fr")} `).startsWith(`${prefix} `)) return `${first} ${name}`;
  }
  return name || last || first || user.email || "";
}
