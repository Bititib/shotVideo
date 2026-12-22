import { statfs } from 'node:fs/promises';

export function diskCapacity({ blocks, bavail, bsize }: {blocks:number; bavail:number; bsize:number}) {
  const total = blocks * bsize;
  const free = Math.max(0, bavail * bsize);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free)) throw Error('invalid disk capacity');
  const ratio = free / total;
  const level = free < 2 * 1024 ** 3 || ratio <= .05 ? 'critical'
    : free < 5 * 1024 ** 3 || ratio <= .15 ? 'warning' : 'ok';
  return { total, free, level };
}

export async function readDiskCapacity() {
  return diskCapacity(await statfs('data'));
}

export function monitorDiskCapacity() {
  let previous = '', lastWarning = 0;
  const check = async () => {
    const status = await readDiskCapacity().catch(() => ({level:'unknown'}));
    if (status.level !== previous || (status.level !== 'ok' && Date.now() - lastWarning >= 3600000)) {
      if (status.level !== 'ok') console.warn('[disk-capacity]', status);
      else if (previous) console.info('[disk-capacity] recovered', status);
      previous = status.level;
      lastWarning = Date.now();
    }
  };
  void check();
  setInterval(check, 60000).unref();
}
