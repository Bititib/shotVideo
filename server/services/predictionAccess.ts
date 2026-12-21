/** One policy for the profile, navigation, and every prediction API. */
export function predictionsEnabled() {
  return process.env.PREDICTION_ENABLED === '1'
}

export function canPredict(userId?: number, role?: string) {
  if (!predictionsEnabled() || !userId) return false
  return role === 'admin' || role === 'super_admin' ||
    (process.env.PREDICTION_USERS || '').split(',').some(id => id.trim() === String(userId))
}
