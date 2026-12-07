// Геозона подтверждения посещения.
// Учитываем не только расстояние до места, но и заявленную браузером точность GPS.
export const VISIT_RADIUS_METERS = 65;
export const MAX_VISIT_ACCURACY_METERS = 35;
export const MAX_VISIT_FIX_AGE_MS = 15_000;

export function getVisitEligibility(distanceMeters, accuracyMeters, timestamp, now = Date.now()) {
  if (![distanceMeters, accuracyMeters, timestamp, now].every(Number.isFinite)
      || distanceMeters < 0 || accuracyMeters < 0) {
    return { eligible: false, reason: "no-fix" };
  }

  if (accuracyMeters > MAX_VISIT_ACCURACY_METERS) {
    return { eligible: false, reason: "inaccurate" };
  }

  const age = now - timestamp;
  if (age < -5_000 || age > MAX_VISIT_FIX_AGE_MS) {
    return { eligible: false, reason: "stale" };
  }

  // Требуем, чтобы даже с учётом погрешности GPS пользователь оставался
  // внутри геозоны. Это снижает риск случайной отметки с соседней улицы.
  if (distanceMeters + accuracyMeters > VISIT_RADIUS_METERS) {
    return { eligible: false, reason: "too-far" };
  }

  return { eligible: true, reason: "near" };
}
