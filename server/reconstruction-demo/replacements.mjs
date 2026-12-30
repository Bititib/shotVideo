// Match all rows against the unmodified cast. Otherwise a rename can change
// which person or product the next instruction appears to describe.
const key = value => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/gu, '');

export function replacementSettings(value, tags, invalid) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 16) invalid('最多添加 16 项人物或商品替换');
  const used = new Set();
  function text(s = '') {
    if (typeof s !== 'string' || s.length > 480 || /data:|@视频|\x00/i.test(s)) invalid('替换对象须为 480 字以内的文字');
    return s.replace(/\s+/gu, ' ').trim();
  }
  return value.map(item => {
    if (!['person','product'].includes(item?.kind)) invalid('只能替换人物或商品');
    const from = text(item.from), to = text(item.to), tag = text(item.tag);
    if (!to && !tag) invalid('请填写替换内容或上传参考图');
    if (tag && (!tags.has(tag) || used.has(tag))) invalid('替换对象必须关联本次上传的唯一参考图');
    if (tag) used.add(tag);
    return {kind:item.kind, from, to, tag};
  });
}

function findOriginal(plan, row) {
  const pool = plan.characters.filter(role => (role.kind || 'person') === row.kind);
  const query = key(row.from);
  if (!query) return pool;
  const exact = pool.filter(role => [role.name, ...(role.aliases || [])].some(name => key(name) === query));
  if (exact.length) return exact;
  // A complete appearance can identify a subject. Avoid fuzzy name or
  // adjective matching, since it can replace a different cast member.
  return pool.filter(role => key(role.appearance) === query);
}

export function applyReplacements(plan, rows) {
  const matches = rows.map(row => findOriginal(plan, row));
  const linked = new Set(plan.shots.flatMap(s => s.characters || []));
  const tagged = new Map();
  for (const [index,row] of rows.entries()) {
    const pool = matches[index];
    const original = pool.length === 1 && linked.has(pool[0].id) &&
      !matches.some((other,i) => i !== index && other.length === 1 && other[0] === pool[0]) ? pool[0] : null;
    const kind = row.kind === 'person' ? '人物' : '商品';
    const role = original || {kind:row.kind, id:'replacement_' + (index+1)};
    if (!original) {
      while (plan.characters.some(r => r.id === role.id)) role.id += '_';
      role.replacementPending = true;
      const target = row.from || '原片' + kind;
      role.replacementReason = (pool.length ? '无法唯一定位' : '未识别到') + '「' + target + '」，请在资产制作中确认替换对象并关联分镜';
      plan.characters.push(role);
    }
    const fallback = '新' + kind + (index+1);
    const name = row.to.split(/[，。；,;\n]/u)[0].trim();
    const aliases = [...(role.aliases || []), role.name, row.from, row.tag.slice(1)].filter(Boolean);
    role.aliases = [...new Set(aliases)];
    role.name = name && name.length <= 40 ? name : fallback;
    role.appearance = row.to || ('按用户上传的' + kind + '参考图保持外观一致');
    role.replacement = true;
    delete role.referenceShotId;
    role.referenceShotIds = [];
    if (row.tag) tagged.set(row.tag, role.id);
  }
  return tagged;
}
