// Match all rows against the unmodified cast. Otherwise a rename can change
// which person or product the next instruction appears to describe.
const key = value => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/gu, '');

export function replacementSettings(value, tags, invalid) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 16) invalid('最多添加 16 项人物或商品替换');
  const used = new Set();
  const sources = new Set();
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
    const sourceRoleId = text(item.sourceRoleId);
    if (item.sourceRoleId !== undefined && (!sourceRoleId || sources.has(sourceRoleId))) invalid('请选择不同的原片资产');
    if (sourceRoleId) sources.add(sourceRoleId);
    return {kind:item.kind, from, to, tag, ...(sourceRoleId ? {sourceRoleId} : {})};
  });
}

function findOriginal(plan, row) {
  const pool = plan.characters.filter(role => (role.kind || 'person') === row.kind);
  if (row.sourceRoleId) return pool.filter(role => role.id === row.sourceRoleId);
  const query = key(row.from);
  if (!query) return pool;
  const exact = pool.filter(role => [role.name, ...(role.aliases || [])].some(name => key(name) === query));
  if (exact.length) return exact;
  // A complete appearance can identify a subject. Avoid fuzzy name or
  // adjective matching, since it can replace a different cast member.
  return pool.filter(role => key(role.appearance) === query);
}

// Give the writer and the reviewer the same ordered images. Global
// references remain available, but replacement photos are local to the
// scenes containing the selected person or product.
export function referencesForPart(input, part) {
  if (!input?.replacements?.some(row=>row.sourceRoleId)) return input;
  const ids=new Set(part.timeline.map(cue=>cue.sourceId || cue.id.replace(/[a-z]$/,'')));
  const skipped=new Set(input.replacements.filter(row=>row.tag && row.shotIds?.length &&
    !row.shotIds.some(id=>ids.has(id))).map(row=>row.tag));
  return skipped.size ? {...input,images:input.images.filter(image=>!skipped.has(image.tag))} : input;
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
    if (row.sourceRoleId && !original) throw Error('原片资产关联已变化，请重新选择');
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
    // A previous upload stays in version history but cannot become the new
    // subject's image, even when this replacement is text only.
    if (row.sourceRoleId) role.assetRevision = (role.assetRevision || 0) + 1;
    delete role.referenceShotId;
    role.referenceShotIds = [];
    if (row.tag) tagged.set(row.tag, role.id);
  }
  return tagged;
}
