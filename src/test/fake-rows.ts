/**
 * Mini-évaluateur de filtres Prisma pour les tests de scénario : applique un
 * `updateMany` sur des lignes en mémoire en respectant `where` (égalité, `in`,
 * `null`, `lte`, `gte`, `lt`, `OR`, `AND`). Suffisant pour vérifier qu'une
 * écriture conditionnelle refuse bien une transition interdite.
 */

type Row = Record<string, unknown>;

function compare(value: unknown, condition: unknown): boolean {
  if (condition === null) return value === null || value === undefined;
  if (condition instanceof Date) return value instanceof Date && value.getTime() === condition.getTime();
  if (typeof condition !== "object") return value === condition;
  const c = condition as Record<string, unknown>;
  for (const [op, operand] of Object.entries(c)) {
    const v = value instanceof Date ? value.getTime() : value;
    const o = operand instanceof Date ? operand.getTime() : operand;
    switch (op) {
      case "in":
        if (!(operand as unknown[]).includes(value)) return false;
        break;
      case "notIn":
        if ((operand as unknown[]).includes(value)) return false;
        break;
      case "not":
        if (compare(value, operand)) return false;
        break;
      case "equals":
        if (!compare(value, operand)) return false;
        break;
      case "lte":
        if (v == null || (v as number) > (o as number)) return false;
        break;
      case "lt":
        if (v == null || (v as number) >= (o as number)) return false;
        break;
      case "gte":
        if (v == null || (v as number) < (o as number)) return false;
        break;
      case "gt":
        if (v == null || (v as number) <= (o as number)) return false;
        break;
      default:
        throw new Error(`Opérateur non pris en charge par fake-rows : ${op}`);
    }
  }
  return true;
}

export function matchesWhere(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  for (const [key, condition] of Object.entries(where)) {
    if (key === "OR") {
      if (!(condition as Record<string, unknown>[]).some((sub) => matchesWhere(row, sub))) return false;
    } else if (key === "AND") {
      const list = Array.isArray(condition) ? condition : [condition];
      if (!(list as Record<string, unknown>[]).every((sub) => matchesWhere(row, sub))) return false;
    } else if (!compare(row[key], condition)) {
      return false;
    }
  }
  return true;
}

/** `updateMany` en mémoire : renvoie `{ count }` comme Prisma. */
export function fakeUpdateMany(rows: Row[]) {
  return async (args: { where?: Record<string, unknown>; data: Record<string, unknown> }) => {
    let count = 0;
    for (const row of rows) {
      if (matchesWhere(row, args.where)) {
        applyData(row, args.data);
        count += 1;
      }
    }
    return { count };
  };
}

/** Applique `data` à une ligne (`{ increment }` / `{ decrement }` compris). */
export function applyData(row: Row, data: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === "object" && !(value instanceof Date) && !Array.isArray(value)) {
      const op = value as { increment?: number; decrement?: number };
      if (typeof op.increment === "number") {
        row[key] = Number(row[key] ?? 0) + op.increment;
        continue;
      }
      if (typeof op.decrement === "number") {
        row[key] = Number(row[key] ?? 0) - op.decrement;
        continue;
      }
    }
    row[key] = value;
  }
}
