import { lstatSync } from 'node:fs';
import { sqlite } from '../db/index.js';

// Only an explicit new write or a freshly restored working copy can enter the
// maintenance queue. Never infer ownership from a folder, timestamp or suffix.
export type LocalTask = { relative_path:string; stamp:string; kind:'retry'|'working' };

function fileStamp(file:string) {
  const stat = lstatSync(file, {throwIfNoEntry:false});
  if (stat?.isFile() && stat.size) return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/');
}

export function registerLocalTask(file:string, key:string, kind:LocalTask['kind']) {
  try {
    const stamp = fileStamp(file);
    if (!stamp) return;
    sqlite.prepare('INSERT OR REPLACE INTO r2_local_tasks(relative_path,stamp,kind) VALUES(?,?,?)')
      .run(key,stamp,kind);
    return {relative_path:key,stamp,kind};
  } catch {
    console.warn('[r2] 无法登记临时文件任务，保留本地文件');
  }
}

export function localTasks() {
  return sqlite.prepare('SELECT relative_path,stamp,kind FROM r2_local_tasks').all() as LocalTask[];
}

export function finishLocalTask(task:LocalTask) {
  sqlite.prepare('DELETE FROM r2_local_tasks WHERE relative_path=? AND stamp=? AND kind=?')
    .run(task.relative_path,task.stamp,task.kind);
}

export function sameLocalFile(task:LocalTask, file:string) {
  return task.stamp===fileStamp(file) && Boolean(sqlite.prepare(
    'SELECT 1 FROM r2_local_tasks WHERE relative_path=? AND stamp=? AND kind=?'
  ).get(task.relative_path,task.stamp,task.kind));
}
