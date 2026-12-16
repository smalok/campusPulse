export interface Coordinates {
  latitude: number;
  longitude: number;
}

export interface PreviousAttemptSample {
  latitude: number | null;
  longitude: number | null;
  createdAt: Date | string;
}

export interface GeofenceValidationInput {
  eventLocation: Coordinates;
  radiusMeters: number;
  studentLocation: Coordinates;
  accuracyMeters?: number | null;
  recentAttempts?: PreviousAttemptSample[];
  now?: Date;
}

export interface GeofenceValidationResult {
  valid: boolean;
  distanceMeters: number;
  maxAllowedMeters: number;
  spoofRiskFlag: 'LOW' | 'MEDIUM' | 'HIGH';
  outcome:
    | 'ACCEPTED'
    | 'REJECTED_OUT_OF_RADIUS'
    | 'REJECTED_LOW_ACCURACY'
    | 'REJECTED_SUSPICIOUS';
  reason: string;
  verificationNote: string;
}

const EARTH_RADIUS_METERS = 6371008.8;

export function isValidCoordinate(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  return true;
}

/**
 * Calculates geodesic surface distance in meters using the Haversine formula.
 */
export function calculateDistanceMeters(a: Coordinates, b: Coordinates): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return Math.round(EARTH_RADIUS_METERS * c * 100) / 100;
}

/**
 * Evaluates student coordinates against event geofence and anti-spoofing heuristics.
 * Note: GPS alone cannot cryptographically guarantee physical presence, so this
 * combines strict radius checks, accuracy bounds, null-island rejection, and
 * impossible travel velocity detection across recent attempts.
 */
export function validateAttendanceGeofence(
  input: GeofenceValidationInput,
): GeofenceValidationResult {
  const { eventLocation, radiusMeters, studentLocation, accuracyMeters, recentAttempts = [] } = input;
  const now = input.now ?? new Date();

  if (
    !isValidCoordinate(eventLocation.latitude, eventLocation.longitude) ||
    !isValidCoordinate(studentLocation.latitude, studentLocation.longitude)
  ) {
    return {
      valid: false,
      distanceMeters: -1,
      maxAllowedMeters: radiusMeters,
      spoofRiskFlag: 'HIGH',
      outcome: 'REJECTED_SUSPICIOUS',
      reason: 'Invalid geographical coordinates submitted.',
      verificationNote: 'Invalid latitude/longitude payload',
    };
  }

  // Reject null island (0, 0) unless the event itself is near (0, 0)
  const isNearNullIsland =
    Math.abs(studentLocation.latitude) < 0.0001 && Math.abs(studentLocation.longitude) < 0.0001;
  const eventNearNullIsland =
    Math.abs(eventLocation.latitude) < 0.01 && Math.abs(eventLocation.longitude) < 0.01;
  if (isNearNullIsland && !eventNearNullIsland) {
    return {
      valid: false,
      distanceMeters: calculateDistanceMeters(eventLocation, studentLocation),
      maxAllowedMeters: radiusMeters,
      spoofRiskFlag: 'HIGH',
      outcome: 'REJECTED_SUSPICIOUS',
      reason: 'Location coordinates (0, 0) appear invalid or mocked. Please enable accurate device GPS.',
      verificationNote: 'Null-island coordinate rejected',
    };
  }

  const distanceMeters = calculateDistanceMeters(eventLocation, studentLocation);

  // Reject negative or severely inaccurate GPS readings
  if (typeof accuracyMeters === 'number' && Number.isFinite(accuracyMeters) && accuracyMeters < 0) {
    return {
      valid: false,
      distanceMeters,
      maxAllowedMeters: radiusMeters,
      spoofRiskFlag: 'HIGH',
      outcome: 'REJECTED_SUSPICIOUS',
      reason: 'Invalid negative GPS accuracy reported by device.',
      verificationNote: 'Rejected negative GPS accuracy value',
    };
  }

  const maxAcceptableAccuracy = Math.max(150, radiusMeters * 2.5);
  if (
    typeof accuracyMeters === 'number' &&
    Number.isFinite(accuracyMeters) &&
    accuracyMeters > maxAcceptableAccuracy
  ) {
    return {
      valid: false,
      distanceMeters,
      maxAllowedMeters: radiusMeters,
      spoofRiskFlag: 'MEDIUM',
      outcome: 'REJECTED_LOW_ACCURACY',
      reason: `GPS signal accuracy is too coarse (±${Math.round(accuracyMeters)}m). Move near a window or enable High Accuracy location and try again.`,
      verificationNote: `Rejected due to low GPS accuracy (±${Math.round(accuracyMeters)}m)`,
    };
  }

  // Anti-spoofing velocity check: detect impossible teleportation from a recent attempt within 10 minutes
  let spoofRiskFlag: 'LOW' | 'MEDIUM' | 'HIGH' = 'LOW';
  for (const prev of recentAttempts) {
    if (prev.latitude == null || prev.longitude == null) continue;
    if (Math.abs(prev.latitude) < 0.0001 && Math.abs(prev.longitude) < 0.0001) continue;
    const prevTime = prev.createdAt instanceof Date ? prev.createdAt : new Date(prev.createdAt);
    const deltaSeconds = (now.getTime() - prevTime.getTime()) / 1000;
    if (deltaSeconds > 0 && deltaSeconds <= 600) {
      const jumpMeters = calculateDistanceMeters(
        { latitude: prev.latitude, longitude: prev.longitude },
        studentLocation,
      );
      const speedMps = jumpMeters / Math.max(deltaSeconds, 1);
      // Faster than ~70 m/s (~252 km/h) across > 500m in short window indicates coordinate jump/spoofing
      if (jumpMeters > 500 && speedMps > 70) {
        return {
          valid: false,
          distanceMeters,
          maxAllowedMeters: radiusMeters,
          spoofRiskFlag: 'HIGH',
          outcome: 'REJECTED_SUSPICIOUS',
          reason:
            'Suspicious sudden location jump detected between recent check-in attempts. Attendance blocked for manual review.',
          verificationNote: `Impossible travel velocity detected (${Math.round(jumpMeters)}m in ${Math.round(deltaSeconds)}s)`,
        };
      }
      if (jumpMeters > 200 && speedMps > 35) {
        spoofRiskFlag = 'MEDIUM';
      }
    }
  }

  // Check exact synthetic 0m accuracy flag sometimes reported by mock GPS injectors
  if (typeof accuracyMeters === 'number' && accuracyMeters === 0) {
    spoofRiskFlag = 'MEDIUM';
  }

  if (distanceMeters > radiusMeters) {
    return {
      valid: false,
      distanceMeters,
      maxAllowedMeters: radiusMeters,
      spoofRiskFlag,
      outcome: 'REJECTED_OUT_OF_RADIUS',
      reason: `You are ${Math.round(distanceMeters)}m away from the event location. You must be within ${radiusMeters}m to mark attendance.`,
      verificationNote: `Outside geofence (${Math.round(distanceMeters)}m > ${radiusMeters}m)`,
    };
  }

  const accuracySuffix =
    typeof accuracyMeters === 'number' && Number.isFinite(accuracyMeters)
      ? ` (±${Math.round(accuracyMeters)}m GPS accuracy)`
      : '';

  return {
    valid: true,
    distanceMeters,
    maxAllowedMeters: radiusMeters,
    spoofRiskFlag,
    outcome: 'ACCEPTED',
    reason: 'Location verified within permitted radius.',
    verificationNote: `Verified within ${radiusMeters}m geofence at ${Math.round(distanceMeters)}m${accuracySuffix}`,
  };
}
