interface Dated {
  createdAt: string;
}

const time = (item: Dated) => new Date(item.createdAt).getTime();

/** Array.sort comparators on `createdAt`. */
export const byNewest = (a: Dated, b: Dated): number => time(b) - time(a);
export const byOldest = (a: Dated, b: Dated): number => time(a) - time(b);
