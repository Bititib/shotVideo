// Market codes live below translations: Indonesian "id" must never replace a cue ID.
export const storyLanguages = Object.freeze({
  en:'英语', es:'西班牙语', zh:'中文', ja:'日语', id:'印尼语', th:'泰语', vi:'越南语', ms:'马来语',
});

export function mainLine(line, settings) {
  const language = settings?.language || 'en';
  if (language === 'original') return line?.original || '';
  if (!Object.hasOwn(storyLanguages,language)) return '';
  const value = line?.translations?.[language] ?? (language === 'id' ? undefined : line?.[language]);
  return typeof value === 'string' ? value : '';
}

export function setLineText(line, language, text) {
  if (!Object.hasOwn(storyLanguages,language)) throw new Error('请选择目标市场语言');
  return { ...line, translations:{...line.translations,[language]:text},
    ...(['zh','en'].includes(language) ? {[language]:text} : {}) };
}
