import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { LoaderCircle, Sparkles } from 'lucide-react';
import { MEDIA_REFERENCE_LABELS as labels } from '../../../shared/mediaReferences';
import { getAuthSession, isCurrentAuthSession } from '../api/authSession';
import type { CanvasDocument } from '../canvas/model';
import { useAuthStore } from '../stores/authStore';
import { useSmartReferenceAuto } from '../hooks/useSmartReferenceAuto';
import type { SmartLibrary } from '../utils/smartAssetLibrary';
import {
  matchAssets,
  prepareSelection,
  selectionError,
  type SmartAsset,
  type SmartLimits,
  type SmartPlan,
  type SmartReferenceResult,
} from '../utils/smartReferences';
import './SmartReference.css';

export type { SmartAsset, SmartLimits, SmartReferenceResult };
type Props = {
  prompt: string;
  current: SmartAsset[];
  limits: SmartLimits;
  modelId?: string;
  paused?: boolean;
  document?: CanvasDocument;
  canvasPlan?: SmartPlan;
  excludeNodeId?: string;
  disabled?: boolean;
  compact?: boolean;
  headless?: boolean;
  mentionsOnly?: boolean;
  unboundReferences?: number[];
  inlineNotice?: boolean;
  className?: string;
  draftKey?: string;
  /** Optional edit counter. A history restore is not a new edit. */
  autoEditKey?: string | number;
  fastEdit?: boolean;
  /** A user attached named files or connected an existing canvas node. */
  attachmentEditKey?: string | number;
  onPendingChange?: (pending: boolean) => void;
  /** Flush a pending scan on submit. Only a current, unchanged draft can continue. */
  beforeSubmitRef?: MutableRefObject<(() => Promise<boolean>) | null>;
  onApply: (result: SmartReferenceResult) => void | Promise<void>;
};

type SilentSelection = {
  plan: SmartPlan;
  choices: (SmartAsset | null)[];
  capped: boolean;
  isCurrent: () => boolean;
  warning: string;
};

type Session = ReturnType<typeof getAuthSession>;
type LibraryLoad = { owner?: number; session: Session; promise: Promise<SmartLibrary> };
let sharedLoad: LibraryLoad | undefined;

// The workspace request already times out after 8s. A blocked IndexedDB open
// also needs a bound, especially while a quick submit awaits the catalog.
async function withLibraryTimeout(load: Promise<SmartLibrary>): Promise<SmartLibrary> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<SmartLibrary>(resolve => {
    timer = setTimeout(() => resolve({ entries: [], warning: '素材库读取超时' }), 9000);
  });
  try {
    return await Promise.race([load, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function readLibrary(owner: number | undefined, session: Session, automatic: boolean) {
  if (automatic && sharedLoad && sharedLoad.owner === owner && isCurrentAuthSession(sharedLoad.session)) return sharedLoad.promise;
  const promise = withLibraryTimeout(
    import('../utils/smartAssetLibrary').then(({ loadSmartLibrary }) => {
      if (!isCurrentAuthSession(session)) throw new Error('账号已切换，请重新匹配');
      return loadSmartLibrary(owner, !!session.token);
    }),
  );
  if (automatic) sharedLoad = { owner, session, promise };
  try {
    return await promise;
  } finally {
    if (sharedLoad?.promise === promise) sharedLoad = undefined;
  }
}

function sameDraft(a: Props, b: Props) {
  return (
    a.prompt === b.prompt
    && a.mentionsOnly === b.mentionsOnly
    && a.unboundReferences === b.unboundReferences
    && a.modelId === b.modelId
    && a.excludeNodeId === b.excludeNodeId
    && a.document?.id === b.document?.id
    && a.canvasPlan === b.canvasPlan
    && a.draftKey === b.draftKey
    && a.autoEditKey === b.autoEditKey
    && a.attachmentEditKey === b.attachmentEditKey
    && a.current.length === b.current.length
    && a.current.every((item, i) => {
      const other = b.current[i];
      return item.id === other.id && item.src === other.src && item.kind === other.kind && item.title === other.title && item.label === other.label;
    })
    && (['image', 'video', 'audio', 'total'] as const).every(key => a.limits[key] === b.limits[key])
  );
}

/**
 * Jimeng / LibTV style zero-popup silent resolution:
 * 1. Canvas matches require one eligible node in the current project;
 * 2. Standalone editors prefer an already attached asset;
 * 3. Only standalone editors may fall back to a library match;
 * 4. Automatically cap additions to fit within the active model's reference limits.
 */
function resolveSilentChoices(
  plan: SmartPlan,
  limits: SmartLimits,
  modelId?: string,
  currentBoardId?: string,
  attachedOnly = false,
): { choices: (SmartAsset | null)[]; capped: boolean } {
  const isKlingO3 = /^(?:funai-)?kling-o3$/i.test(modelId || '');
  const counts = {
    image: plan.current.filter(a => a.kind === 'image').length,
    video: plan.current.filter(a => a.kind === 'video').length,
    audio: plan.current.filter(a => a.kind === 'audio').length,
    total: plan.current.length,
  };
  const added = new Set<SmartAsset>();
  let capped = false;

  const choices = plan.groups.map(group => {
    if (currentBoardId && (group.candidates.length !== 1 || group.candidates[0].projectId !== currentBoardId)) return null;
    const best = group.candidates.find(c => plan.current.includes(c)) ?? group.candidates[0];
    if (!best || (attachedOnly && !plan.current.includes(best))) return null;

    if (plan.current.includes(best) || added.has(best)) {
      if (isKlingO3 && best.kind === 'image') {
        const currentImages = [...plan.current, ...added].filter(a => a.kind === 'image');
        if (currentImages.indexOf(best) >= 3) {
          capped = true;
          return null;
        }
      }
      return best;
    }

    const kindLimit = isKlingO3 && best.kind === 'image' ? Math.min(3, limits.image ?? 0) : (limits[best.kind] ?? 0);
    if (counts[best.kind] + 1 > kindLimit) {
      capped = true;
      return null;
    }
    if (limits.total != null && counts.total + 1 > limits.total) {
      capped = true;
      return null;
    }

    added.add(best);
    counts[best.kind] += 1;
    counts.total += 1;
    return best;
  });

  return { choices, capped };
}

export default function SmartReference(props: Props) {
  const owner = useAuthStore(state => state.user?.id);
  const [auto, setAuto] = useSmartReferenceAuto(owner, props.headless ? 'canvas' : 'generation');
  const [phase, setPhase] = useState<'auto' | 'manual' | 'apply'>();
  const busy = !!phase;
  // Batch quotes must not snapshot the old prompt while a matched file is
  // being fetched. Changing or removing the draft releases only its own lock.
  useLayoutEffect(() => {
    if (phase !== 'apply' || !props.onPendingChange) return;
    const notify = props.onPendingChange;
    notify(true);
    return () => notify(false);
  }, [phase, props.onPendingChange]);
  const [notice, setNotice] = useState('');
  const root = useRef<HTMLSpanElement>(null);
  const live = useRef(true);
  const working = useRef(false);
  const latest = useRef(props);
  const last = useRef({ owner, props, auto });
  const revision = useRef(0);
  const enableHere = useRef(false);
  const deferred = useRef(false);
  const attachmentsOnly = useRef(false);
  const scheduled = useRef<(() => void) | null>(null);
  const library = useRef<{ owner?: number; time: number; session: Session; data: SmartLibrary } | undefined>(undefined);
  const ownerRef = useRef(owner);
  const autoRef = useRef(auto);
  const appliedPrompt = useRef<string | undefined>(undefined);
  const restoreSelection = useRef<(() => void) | undefined>(undefined);
  const composing = useRef(false);

  useLayoutEffect(() => {
    ownerRef.current = owner;
    autoRef.current = auto;
  }, [owner, auto]);

  useLayoutEffect(() => {
    if (appliedPrompt.current === props.prompt) restoreSelection.current?.();
    restoreSelection.current = undefined;
  }, [props.prompt]);

  useEffect(() => {
    if (!auto) return;
    const start = () => {
      composing.current = true;
    };
    const end = () => {
      composing.current = false;
    };
    document.addEventListener('compositionstart', start);
    document.addEventListener('compositionend', end);
    return () => {
      end();
      document.removeEventListener('compositionstart', start);
      document.removeEventListener('compositionend', end);
    };
  }, [auto]);

  useLayoutEffect(() => {
    latest.current = props;
  });

  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      revision.current++;
      scheduled.current?.();
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3200);
    return () => clearTimeout(timer);
  }, [notice]);

  async function assets(automatic: boolean, session: Session) {
    const cache = library.current;
    if (!owner && session.token) return { entries: [], warning: '请等待账号加载后再匹配画布素材' };
    const cached =
      automatic && cache && cache.owner === owner && isCurrentAuthSession(cache.session) && Date.now() - cache.time < 30000;
    let data: SmartLibrary;
    try {
      data = cached ? cache.data : await readLibrary(owner, session, automatic);
    } catch {
      data = { entries: [], warning: '素材库暂时无法读取' };
    }
    if (!cached && live.current && owner === ownerRef.current && isCurrentAuthSession(session)) {
      library.current = data.warning ? undefined : { owner, session, time: Date.now(), data };
    }
    return data;
  }

  async function apply(selection: SilentSelection, submitted?: () => boolean) {
    if (!selection.isCurrent() || latest.current.disabled) throw new Error('提示词或素材已变化，请重新匹配');
    const attempt = revision.current;
    const result = prepareSelection(selection.plan, selection.choices, selection.isCurrent, (text, offset) => {
      appliedPrompt.current = text;
      const input = document.activeElement;
      if (!(input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) || input.value !== selection.plan.prompt) return;
      const { selectionStart, selectionEnd, selectionDirection, scrollTop, scrollLeft } = input;
      if (selectionStart == null || selectionEnd == null) return;
      restoreSelection.current = () => {
        if (document.activeElement !== input || input.value !== text) return;
        input.setSelectionRange(offset(selectionStart), offset(selectionEnd), selectionDirection);
        input.scrollTop = scrollTop;
        input.scrollLeft = scrollLeft;
      };
    });
    const error = selectionError(selection.plan.current, result.additions, latest.current.limits, latest.current.modelId, result.matched);
    if (error) throw new Error(error);
    setPhase('apply');
    await latest.current.onApply(result);
    if (live.current && revision.current === attempt) {
      const capHint = selection.capped ? '（超出上限项已忽略）' : '';
      const submitHint = submitted?.() ? '，请核对后再次点击' : '';
      setNotice('已引用 ' + result.matched.length + ' 项素材' + capHint + submitHint + (selection.warning ? ' · ' + selection.warning : ''));
    }
  }

  const run = async (automatic = false, submitted?: () => boolean, attached = false): Promise<boolean> => {
    const snapshot = latest.current;
    if (working.current || snapshot.disabled || (automatic && (snapshot.paused || !autoRef.current || composing.current))) return false;
    if (!snapshot.prompt.trim()) {
      if (!automatic) setNotice('先输入提示词，使用素材名称即可自动匹配');
      return false;
    }
    if (!automatic) scheduled.current?.();
    const attempt = revision.current;
    working.current = true;
    setPhase(automatic ? 'auto' : 'manual');
    setNotice('');
    try {
      const session = getAuthSession();
      const isCurrent = () =>
        live.current
        && revision.current === attempt
        && owner === ownerRef.current
        && (!automatic || (autoRef.current && !latest.current.paused && !composing.current))
        && isCurrentAuthSession(session)
        && sameDraft(snapshot, latest.current);
      // The canvas supplies a plan built exclusively from the active board.
      // Never hydrate the account library or other boards for a canvas scan.
      const source: SmartLibrary = attached || snapshot.mentionsOnly || snapshot.document
        ? { entries: [], warning: '' } : await assets(automatic, session);
      if (!isCurrent() || latest.current.disabled) return false;
      // Even an attachment-only scan must see duplicates elsewhere on this board.
      const plan: SmartPlan = snapshot.canvasPlan ?? matchAssets(snapshot.prompt, snapshot.current, source.entries, snapshot.limits, {
        mentionsOnly: snapshot.mentionsOnly, unboundReferences: snapshot.unboundReferences,
      });
      const warning = [
        source.warning,
        plan.unsupported.size ? '当前模式不支持' + Array.from(plan.unsupported, k => labels[k]).join('、') + '参考' : '',
      ]
        .filter(Boolean)
        .join(' · ');
      if (!plan.groups.length) {
        if (!automatic || warning) setNotice(warning || (plan.already ? '匹配的素材已引用' : '未匹配到素材，请检查提示词与素材名称'));
        return !plan.unsupported.size;
      }

      const { choices, capped } = resolveSilentChoices(plan, snapshot.limits, snapshot.modelId, snapshot.document?.id, attached);
      const next: SilentSelection = { plan, choices, capped, isCurrent, warning };
      const selected = prepareSelection(plan, choices);
      if (!selected.matched.length) {
        if (!automatic || warning || capped) {
          setNotice(warning || '当前模式参考素材已达上限');
        }
        return false;
      }
      await apply(next, submitted);
      return false;
    } catch (e) {
      if (live.current && revision.current === attempt) {
        appliedPrompt.current = undefined;
        restoreSelection.current = undefined;
        setNotice(e instanceof Error ? e.message : '读取素材失败，请重新匹配');
      }
    } finally {
      if (revision.current === attempt) {
        working.current = false;
        if (live.current) setPhase(undefined);
      }
    }
    return false;
  };

  const runRef = useRef(run);
  useLayoutEffect(() => {
    runRef.current = run;
  });

  useLayoutEffect(() => {
    const { props: prev, owner: previousOwner, auto: previousAuto } = last.current;
    last.current = { props, owner, auto };
    const switched =
      owner !== previousOwner
      || prev.draftKey !== props.draftKey
      || prev.document?.id !== props.document?.id
      || prev.excludeNodeId !== props.excludeNodeId;
    const edited = props.autoEditKey === undefined ? prev.prompt !== props.prompt : prev.autoEditKey !== props.autoEditKey;
    const attached = prev.attachmentEditKey !== props.attachmentEditKey;
    const applied = appliedPrompt.current === props.prompt;
    const enabled = enableHere.current;
    enableHere.current = false;
    const changed =
      switched
      || edited
      || attached
      || props.prompt !== prev.prompt
      || props.mentionsOnly !== prev.mentionsOnly
      || props.unboundReferences !== prev.unboundReferences
      || props.modelId !== prev.modelId
      || prev.current.length !== props.current.length
      || auto !== previousAuto
      || props.paused !== prev.paused;
    if (!changed && phase === 'apply') return;
    const waiting = deferred.current || !!scheduled.current;
    scheduled.current?.();
    if (switched || !auto) library.current = undefined;
    if (changed || (props.disabled && phase === 'auto')) {
      appliedPrompt.current = undefined;
      revision.current++;
      working.current = false;
      setPhase(undefined);
      if (switched || !auto) setNotice('');
    }
    deferred.current = false;
    if (switched || !auto || applied || prev.current.length > props.current.length || !props.prompt.trim()) return;
    // Do not load the library or install a submit guard for plain canvas prose.
    if (props.mentionsOnly && !/[@＠]/.test(props.prompt)) return;
    const resumed = waiting && prev.paused && !props.paused;
    if (!edited && !enabled && !attached && !resumed && (!waiting || props.prompt !== prev.prompt)) return;
    const onlyCurrent = !edited && !enabled && (waiting ? attachmentsOnly.current : attached);
    attachmentsOnly.current = onlyCurrent;
    if (props.paused || props.disabled) {
      deferred.current = true;
      return;
    }

    const guard = props.beforeSubmitRef;
    const version = revision.current;
    let timer: ReturnType<typeof setTimeout>;
    let result: Promise<boolean> | undefined;
    let submitted = false;
    function close() {
      clearTimeout(timer);
      if (scheduled.current === close) scheduled.current = null;
      if (guard?.current === flush) guard.current = null;
    }
    function scan() {
      clearTimeout(timer);
      if (scheduled.current !== close) return Promise.resolve(false);
      if (composing.current) {
        timer = setTimeout(scan, 250);
        return Promise.resolve(false);
      }
      result ??= runRef.current(true, () => submitted, onlyCurrent).finally(close);
      return result;
    }
    async function flush() {
      if (submitted || composing.current || scheduled.current !== close) return false;
      submitted = true;
      const draft = latest.current;
      return (await scan()) && live.current && revision.current === version && !latest.current.disabled && sameDraft(draft, latest.current);
    }
    scheduled.current = close;
    if (guard) guard.current = flush;
    timer = setTimeout(scan, props.fastEdit || onlyCurrent || enabled ? 0 : 350);
  }, [
    props.prompt,
    props.mentionsOnly,
    props.unboundReferences,
    props.current.length,
    props.paused,
    props.disabled,
    props.autoEditKey,
    props.attachmentEditKey,
    props.draftKey,
    props.excludeNodeId,
    props.document?.id,
    props.modelId,
    auto,
    owner,
  ]);

  const disabled = props.disabled || busy;
  const dark = !!notice && !!root.current?.closest('.studio-dark');
  if (props.headless) {
    return (
      <>
        <span ref={root} hidden data-canvas-ui />
        {!props.inlineNotice && notice && createPortal(<span className={'smart-ref-notice' + (dark ? ' is-dark' : '')} role="status" data-canvas-ui>{notice}</span>, document.body)}
        {props.inlineNotice && notice && <span role="status" className="smart-ref-inline-notice">{notice}</span>}
      </>
    );
  }
  return (
    <>
      <span ref={root} className={['smart-ref', props.compact ? 'is-compact' : '', props.className].filter(Boolean).join(' ')} data-canvas-ui>
        <button
          type="button"
          className="smart-ref-trigger"
          onClick={() => void run()}
          disabled={disabled}
          title="按提示词中的名称静默匹配并绑定素材（优先当前画板）"
          aria-label="智能引用"
        >
          {busy ? <LoaderCircle size={14} className="animate-spin" /> : <Sparkles size={14} />}智能引用
        </button>
        <button
          type="button"
          className="smart-ref-auto"
          role="switch"
          aria-label="自动匹配素材"
          aria-checked={auto}
          title="输入后自动静默识别并引用素材，无弹窗打断"
          onClick={() => {
            enableHere.current = !auto;
            setAuto(!auto);
          }}
        >
          自动<i />
        </button>
        {!props.inlineNotice && notice && createPortal(<span className={'smart-ref-notice' + (dark ? ' is-dark' : '')} role="status" data-canvas-ui>{notice}</span>, document.body)}
      </span>
      {props.inlineNotice && notice && <span role="status" className="smart-ref-inline-notice">{notice}</span>}
    </>
  );
}
