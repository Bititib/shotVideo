const text = value => typeof value === 'string' ? value.trim() : '';
const unique = items => [...new Set(items.filter(Boolean))];
// The editable list is literal (including punctuation). Expand the common
// cross-language residue groups, without applying them to unrelated projects.
const groups = [
  ['大蒜','蒜片','黑蒜','生蒜','蒜瓣','蒜味','蒜粉','garlic'],
  ['血压','高血压','血压计','测压','blood pressure','blood-pressure','hypertension'],
  ['雪茄','cigar','cigars'],
];
const fold = value => text(value).normalize('NFKC').toLowerCase().replace(/[\s\u200b-\u200d\ufeff]+/gu,'');
const aliases = new Map(groups.flatMap(group => group.map(term => [fold(term),group.map(fold)])));

export function banList(banned) {
  return unique(text(banned).split(/[,，、;；\n|/]+/u).map(text)).map(term =>
    ({term,keys:aliases.get(fold(term)) || [fold(term)]}));
}

export function scan(terms,value) {
  const normalized = fold(value);
  return terms.filter(({keys}) => keys.some(key => key && normalized.includes(key))).map(item => item.term);
}

export function bannedHits(banned,value) {
  return scan(banList(banned),value);
}

export function highlightedTerms(terms) {
  return unique(terms.flatMap(({term}) => groups.find(group => group.some(w => fold(w) === fold(term))) || [term]));
}
