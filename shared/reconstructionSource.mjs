// Previewing the source is always allowed. This check only controls sending
// its pixels back as generation inputs. Apply it even to saved overrides.
export function canReuseSource(plan, shot) {
  if (!shot || !plan) return false;
  const ids = shot.characters || [];
  if (plan.characters?.some(c => c.replacement && ids.includes(c.id))) return false;
  // The script rewrite route can return a new cast without replacement IDs.
  const old = plan.originalPlan;
  if (!old?.shots || !old.characters) return true;
  const original = old.shots.find(s => s.id === shot.id);
  if (!original) return false;
  const subjects = (cast, bound) => cast.filter(c => bound?.includes(c.id) &&
    (!c.kind || c.kind === 'person' || c.kind === 'product'))
    .map(c => [c.id, c.kind || 'person', c.name, c.appearance]);
  return JSON.stringify(subjects(old.characters, original.characters)) === JSON.stringify(subjects(plan.characters, ids));
}
