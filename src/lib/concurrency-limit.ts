/**
 * Limiteur de concurrence : au plus `max` tâches en cours, les suivantes attendent
 * leur tour (ordre d'arrivée). Sert à ne pas occuper tout le pool de connexions
 * PostgreSQL d'une instance (5 connexions, attente de 5 s : `src/lib/prisma.ts`)
 * — revue adverse du 16/12/2026, recherche globale. Les tâches sont des
 * fonctions : une requête Prisma ne part qu'à l'appel de `then`.
 */
export function createConcurrencyLimiter(max: number) {
  let active = 0;
  const queue: Array<() => void> = [];

  const next = () => {
    if (active >= max) return;
    const start = queue.shift();
    if (!start) return;
    active++;
    start();
  };

  return function limit<T>(task: () => T | PromiseLike<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queue.push(() => {
        Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .finally(() => {
            active--;
            next();
          });
      });
      next();
    });
  };
}
