export type MediaReferenceKind = 'image' | 'video' | 'audio';
export type MediaReferenceCounts = Record<MediaReferenceKind, number>;
export const MEDIA_REFERENCE_NAMES = { image: 'Image', video: 'Video', audio: 'Audio' } as const;
export const MEDIA_REFERENCE_LABELS = { image: '图片', video: '视频', audio: '音频' } as const;
export type MediaReference = {
    start: number;
    text: string;
    kind: MediaReferenceKind;
    index: number;
    rawIndex: string;
    syntax: 'legacy' | 'canvas' | 'mention';
    numbered: boolean;
};
// Start an email match only at the start of a word. Retrying a greedy local
// part at every letter makes long, unbroken prompts quadratic.
export function mediaLiteralRanges(prompt: string) {
    return Array.from(prompt.matchAll(/(?:https?:\/\/|www\.)[^\s，。；！？]+|(?<![\w.+-])[\w.+-]+@[\w.-]+\.\w+/gi),
        m => ({ start: m.index!, end: m.index! + m[0].length }));
}
export const mediaExtension = /\.(?:jpe?g|png|webp|gif|avif|bmp|heic|heif|tiff?|mp4|mov|m4v|mkv|webm|avi|wav|mp3|m4a|aac|ogg|flac|opus)$/i;
const fileSuffix = new RegExp('^' + mediaExtension.source.slice(0,-1) + '(?![a-z0-9])','i');
export function mediaFilenameSuffix(prompt: string, end: number) {
    return prompt[end] === '.' ? fileSuffix.exec(prompt.slice(end,end+8))?.[0] || '' : '';
}
// The website accepts case variants and a name immediately followed by @ImageN.
// Keep the narrower public API syntax for old clients.
function mediaPattern(editor: boolean, canvasNames = false, history = false) {
    // Pasted scripts often put a Latin name immediately after a Chinese
    // numbered marker. Keep this extension out of the adapter/API grammar.
    const ordinal = canvasNames ? String.raw`(?<=[图片频])\d+(?=[A-Za-z])|\d*(?![A-Za-z0-9_])` : String.raw`\d*(?![A-Za-z0-9_])`;
    const prefix = editor ? '(?<![@＠])' : '(?<![\\w@＠])';
    // “参考视频2” may itself be a heading. Consume the @ together with the
    // optional word 参考 so a second rendering pass never adds another @.
    const canvas = prefix + '[@＠]参考';
    const shorthand = prefix + (editor ? '[@＠]' : '@');
    // Only the history importer can read an old unprefixed [ref_*] token.
    const legacy = prefix + (history ? '[@＠]?' : '[@＠]');
    // Numbered headings (视频2, 图片 3) are prose. Only explicit markers identify inputs.
    return new RegExp(String.raw`${legacy}\[ref_(?:(video|audio)(?:_(\d+))?|(\d+)(?:\.[a-zA-Z0-9]+)?)\]|${canvas}(图片|视频|音频)(\d+)(?!\d)|${prefix}[@＠](Image|Video|Audio|image|video|audio|图片|图|视频|音频)(${ordinal})|${shorthand}(\d+)(?![\w])`, editor ? 'gi' : 'g');
}
const editorPattern = mediaPattern(true), canvasPattern = mediaPattern(true,true), apiPattern = mediaPattern(false);
const historyPattern = mediaPattern(true,false,true);
/** Only token parsing lives here. Channel-specific transports/states never do. */
export function parseMediaReferences(prompt: string, syntax: 'editor' | 'canvas' | 'adapter' | 'api' | 'history' = 'editor'): MediaReference[] {
    if (syntax !== 'history' && !/[@＠]/.test(prompt)) return [];
    const aliases: Record<string, MediaReferenceKind> = { Image: 'image', image: 'image', Video: 'video', video: 'video', Audio: 'audio', audio: 'audio', 图: 'image', 图片: 'image', 视频: 'video', 音频: 'audio' };
    const tokens = syntax === 'history' ? historyPattern : syntax === 'canvas' ? canvasPattern : syntax === 'editor' ? editorPattern : apiPattern;
    const ranges = syntax !== 'api' ? mediaLiteralRanges(prompt) : [];
    let literal = 0;
    return Array.from(prompt.matchAll(tokens)).filter(m => {
        while (ranges[literal]?.end <= m.index!) literal++;
        if (ranges[literal]?.start <= m.index!) return false;
        const end = m.index! + m[0].length;
        // Canvas needs numbered prefixes to resolve pending file titles. A
        // literal filename in a website request is never a numbered slot.
        if (syntax !== 'api' && (syntax !== 'canvas' || m[4]) && mediaFilenameSuffix(prompt, end)) return false;
        return !m[6] || Boolean(m[7]) || !/^[A-Za-z]+$/.test(m[6]);
    }).map(m => {
        if (m[1] || m[3] !== undefined)
            return { start: m.index!, text: m[0], kind: (m[1] || 'image').toLowerCase() as MediaReferenceKind,
                index: m[3] !== undefined ? Number(m[3]) + 1 : Number(m[2] ?? 1), rawIndex: m[3] ?? m[2] ?? '1', syntax: 'legacy' as const, numbered: m[3] !== undefined || m[2] !== undefined };
        const kind = aliases[(m[4] || m[6] || '').toLowerCase()] || 'image', raw = m[5] ?? m[7] ?? m[8];
        return { start: m.index!, text: m[0], kind, index: Number(raw || 1), rawIndex: raw || '1',
            syntax: m[4] ? 'canvas' as const : 'mention' as const, numbered: Boolean(raw) };
    });
}
export function renderMediaReferences(prompt: string, options: {
    syntax?: 'editor' | 'adapter' | 'api' | 'history';
    names?: Record<MediaReferenceKind, string>;
    include?: (ref: MediaReference) => boolean;
    index?: (ref: MediaReference) => number;
} = {}): string {
    let result = '', offset = 0;
    for (const ref of parseMediaReferences(prompt,options.syntax ?? 'adapter')) {
        if (options.include && !options.include(ref))
            continue;
        const index = options.index ? options.index(ref) : ref.index;
        if (!Number.isSafeInteger(index) || index < 1)
            continue;
        result += prompt.slice(offset, ref.start) + '@' + (options.names || MEDIA_REFERENCE_NAMES)[ref.kind] + index;
        offset = ref.start + ref.text.length;
    }
    return result + prompt.slice(offset);
}
export function missingMediaReferences(prompt: string, counts: MediaReferenceCounts, include: (ref: MediaReference) => boolean = () => true, syntax: 'editor' | 'api' = 'editor'): MediaReference[] {
    return parseMediaReferences(prompt, syntax).filter(ref => include(ref) && (!Number.isSafeInteger(ref.index) || ref.index < 1 || ref.index > counts[ref.kind]));
}
/** Shared new-submission boundary. Keep legacy placeholders for their channel's
 * historical numbering; do not mutate arrays, reorder, deduplicate or drop media.
 */
export function prepareMediaSubmission<T>(prompt: string, assets: {
    images: T[];
    videos: T[];
    audios: T[];
}, frameCount = 0, editor = false) {
    const counts = { image: assets.images.length + frameCount, video: assets.videos.length, audio: assets.audios.length };
    const current = (ref: MediaReference) => ref.syntax === 'canvas' || ref.syntax === 'mention';
    const syntax = editor ? 'editor' : 'api';
    const missing = missingMediaReferences(prompt, counts, current, syntax);
    if (missing.length)
        throw new Error(`素材引用 ${missing[0].text} 没有对应素材，本次实际提交${counts[missing[0].kind]}个${MEDIA_REFERENCE_LABELS[missing[0].kind]}参考。请补齐素材或修正编号。`);
    return { prompt: renderMediaReferences(prompt, { include: current, syntax }), images: [...assets.images], videos: [...assets.videos], audios: [...assets.audios] };
}
