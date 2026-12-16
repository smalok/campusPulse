import React, { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  APIProvider,
  AdvancedMarker,
  Map as GoogleMap,
  Pin,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { Crosshair, MapPin, Search } from 'lucide-react';
import { useAutocompleteSuggestions } from './useAutocompleteSuggestions.ts';

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || '';

interface CircleOverlayProps {
  center: { lat: number; lng: number };
  radiusMeters: number;
}

function GeofenceCircleOverlay({ center, radiusMeters }: CircleOverlayProps) {
  const map = useMap();
  const circleRef = useRef<google.maps.Circle | null>(null);

  useEffect(() => {
    if (!map || typeof google === 'undefined' || !google.maps?.Circle) return;

    if (!circleRef.current) {
      circleRef.current = new google.maps.Circle({
        map,
        center,
        radius: radiusMeters,
        strokeColor: '#1d4ed8',
        strokeOpacity: 0.9,
        strokeWeight: 2,
        fillColor: '#3b82f6',
        fillOpacity: 0.16,
        clickable: false,
      });
    } else {
      circleRef.current.setCenter(center);
      circleRef.current.setRadius(radiusMeters);
      circleRef.current.setMap(map);
    }

    return () => {
      // Cleanup handled on unmount below
    };
  }, [map, center.lat, center.lng, radiusMeters]);

  useEffect(() => {
    return () => {
      if (circleRef.current) {
        circleRef.current.setMap(null);
        circleRef.current = null;
      }
    };
  }, []);

  return null;
}

interface CameraControllerProps {
  center: { lat: number; lng: number };
}

function MapCameraSync({ center }: CameraControllerProps) {
  const map = useMap();
  const lastPanRef = useRef<string>('');

  useEffect(() => {
    const key = `${center.lat.toFixed(5)},${center.lng.toFixed(5)}`;
    if (map && lastPanRef.current !== key) {
      lastPanRef.current = key;
      map.panTo(center);
    }
  }, [map, center.lat, center.lng]);

  return null;
}

interface PlaceSearchBarProps {
  onSelectPlace: (loc: { lat: number; lng: number; name?: string }) => void;
}

function PlaceSearchBar({ onSelectPlace }: PlaceSearchBarProps) {
  const placesLib = useMapsLibrary('places');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const { suggestions, isLoading, error, retry, resetSession } = useAutocompleteSuggestions(query);

  const handleSelect = useCallback(
    async (suggestion: google.maps.places.AutocompleteSuggestion) => {
      if (!placesLib || !suggestion.placePrediction) return;
      const place = suggestion.placePrediction.toPlace();
      try {
        await place.fetchFields({
          fields: ['displayName', 'formattedAddress', 'location'],
        });
        const loc = place.location;
        if (loc) {
          onSelectPlace({
            lat: Number(loc.lat().toFixed(6)),
            lng: Number(loc.lng().toFixed(6)),
            name: place.displayName || place.formattedAddress || undefined,
          });
        }
        setQuery(place.displayName || suggestion.placePrediction.text.text || '');
        setOpen(false);
        resetSession();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        console.error('Failed to fetch place fields:', err);
      }
    },
    [placesLib, onSelectPlace, resetSession],
  );

  return (
    <div className="relative">
      <label htmlFor="gmp-place-search" className="sr-only">
        Search campus building or place
      </label>
      <div className="relative">
        <Search
          className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
          aria-hidden="true"
        />
        <input
          id="gmp-place-search"
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          placeholder="Search college building, lab, or address..."
          className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
        />
      </div>

      {error && (
        <div className="mt-1.5 text-xs text-red-700 flex items-center justify-between bg-red-50 border border-red-200 rounded-md px-2.5 py-1.5">
          <span>Place search temporarily unavailable.</span>
          <button type="button" onClick={retry} className="underline font-medium">
            Retry
          </button>
        </div>
      )}

      {open && (isLoading || suggestions.length > 0) && (
        <ul className="absolute z-30 mt-1 w-full bg-white border border-slate-200 rounded-lg shadow-lg max-h-56 overflow-y-auto divide-y divide-slate-100">
          {isLoading && suggestions.length === 0 && (
            <li className="px-3 py-2 text-xs text-slate-500">Searching places...</li>
          )}
          {suggestions.map((s) => {
            const pred = s.placePrediction;
            if (!pred) return null;
            return (
              <li key={pred.placeId || pred.text.text}>
                <button
                  type="button"
                  onClick={() => void handleSelect(s)}
                  className="w-full text-left px-3 py-2 text-sm text-slate-700 hover:bg-blue-50 hover:text-blue-900 flex items-center gap-2 transition-colors"
                >
                  <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                  <span className="truncate">{pred.text.text}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

interface OsmFallbackMapProps {
  latitude: number;
  longitude: number;
  radiusMeters: number;
  readOnly: boolean;
  studentLocation: { latitude: number; longitude: number } | null;
  heightClass: string;
  onLocationChange?: (coords: { latitude: number; longitude: number; locationName?: string }) => void;
}

function OsmLeafletFallbackMap({
  latitude,
  longitude,
  radiusMeters,
  readOnly,
  studentLocation,
  heightClass,
  onLocationChange,
}: OsmFallbackMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const eventMarkerRef = useRef<L.CircleMarker | null>(null);
  const studentMarkerRef = useRef<L.CircleMarker | null>(null);
  const circleRef = useRef<L.Circle | null>(null);
  const onChangeRef = useRef(onLocationChange);
  onChangeRef.current = onLocationChange;

  const [osmQuery, setOsmQuery] = useState('');
  const [osmBusy, setOsmBusy] = useState(false);
  const [osmResults, setOsmResults] = useState<Array<{ display_name: string; lat: string; lon: string }>>([]);
  const [osmError, setOsmError] = useState<string | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [latitude, longitude],
      zoom: 17,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const circle = L.circle([latitude, longitude], {
      radius: radiusMeters,
      color: '#1d4ed8',
      weight: 2,
      opacity: 0.9,
      fillColor: '#3b82f6',
      fillOpacity: 0.16,
    }).addTo(map);

    const marker = L.circleMarker([latitude, longitude], {
      radius: 8,
      color: '#1e3a8a',
      weight: 2,
      fillColor: '#1d4ed8',
      fillOpacity: 1,
    }).addTo(map);

    if (!readOnly) {
      map.on('click', (ev: L.LeafletMouseEvent) => {
        onChangeRef.current?.({
          latitude: Number(ev.latlng.lat.toFixed(6)),
          longitude: Number(ev.latlng.lng.toFixed(6)),
        });
      });
    }

    mapRef.current = map;
    circleRef.current = circle;
    eventMarkerRef.current = marker;

    return () => {
      map.remove();
      mapRef.current = null;
      circleRef.current = null;
      eventMarkerRef.current = null;
      studentMarkerRef.current = null;
    };
  }, [readOnly]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const latLng: [number, number] = [latitude, longitude];
    map.panTo(latLng);
    eventMarkerRef.current?.setLatLng(latLng);
    circleRef.current?.setLatLng(latLng);
    circleRef.current?.setRadius(radiusMeters);
  }, [latitude, longitude, radiusMeters]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (studentLocation) {
      const sLatLng: [number, number] = [studentLocation.latitude, studentLocation.longitude];
      if (!studentMarkerRef.current) {
        studentMarkerRef.current = L.circleMarker(sLatLng, {
          radius: 7,
          color: '#14532d',
          weight: 2,
          fillColor: '#15803d',
          fillOpacity: 1,
        }).addTo(map);
      } else {
        studentMarkerRef.current.setLatLng(sLatLng);
      }
    } else if (studentMarkerRef.current) {
      studentMarkerRef.current.remove();
      studentMarkerRef.current = null;
    }
  }, [studentLocation]);

  const handleOsmSearch = async () => {
    const q = osmQuery.trim();
    if (q.length < 2) return;
    setOsmBusy(true);
    setOsmError(null);
    try {
      const resp = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(q)}`,
        { headers: { Accept: 'application/json' } },
      );
      if (!resp.ok) throw new Error('Location search failed');
      const items = (await resp.json()) as Array<{ display_name: string; lat: string; lon: string }>;
      setOsmResults(items);
      if (items.length === 0) setOsmError('No matching places found. Click the map to drop a pin manually.');
    } catch {
      setOsmError('Place lookup unavailable offline. Click anywhere on the map or use Manual Coordinates.');
    } finally {
      setOsmBusy(false);
    }
  };

  return (
    <div className="space-y-2.5">
      {!readOnly && (
        <div className="relative">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="Search college or address on OpenStreetMap"
                value={osmQuery}
                onChange={(e) => setOsmQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleOsmSearch();
                  }
                }}
                placeholder="Search campus building or address (OpenStreetMap)..."
                className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
            <button
              type="button"
              disabled={osmBusy}
              onClick={() => void handleOsmSearch()}
              className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap disabled:opacity-60"
            >
              {osmBusy ? 'Searching...' : 'Find Place'}
            </button>
          </div>

          {osmError && <p className="text-xs text-amber-700 mt-1">{osmError}</p>}

          {osmResults.length > 0 && (
            <ul className="absolute z-[500] mt-1 w-full bg-white border border-slate-200 rounded-lg shadow-lg max-h-48 overflow-y-auto divide-y divide-slate-100">
              {osmResults.map((item, idx) => (
                <li key={`${item.lat}-${item.lon}-${idx}`}>
                  <button
                    type="button"
                    onClick={() => {
                      const lat = Number(Number(item.lat).toFixed(6));
                      const lng = Number(Number(item.lon).toFixed(6));
                      onLocationChange?.({
                        latitude: lat,
                        longitude: lng,
                        locationName: item.display_name.split(',')[0]?.trim(),
                      });
                      setOsmQuery(item.display_name);
                      setOsmResults([]);
                    }}
                    className="w-full text-left px-3 py-2 text-xs text-slate-700 hover:bg-blue-50 flex items-center gap-2"
                  >
                    <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                    <span className="truncate">{item.display_name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div
        ref={containerRef}
        className={`w-full ${heightClass} rounded-xl overflow-hidden border border-slate-200 bg-slate-100 z-0`}
        aria-label="Interactive geofence map"
      />
      {!readOnly && (
        <p className="text-[11px] text-slate-500">
          Click anywhere on the map to move the permitted attendance pin and circular boundary.
        </p>
      )}
    </div>
  );
}

export interface GeofenceMapPickerProps {
  latitude: number;
  longitude: number;
  radiusMeters: number;
  locationName?: string;
  readOnly?: boolean;
  studentLocation?: { latitude: number; longitude: number } | null;
  heightClass?: string;
  onLocationChange?: (coords: { latitude: number; longitude: number; locationName?: string }) => void;
  onRadiusChange?: (radius: number) => void;
}

export function GeofenceMapPicker({
  latitude,
  longitude,
  radiusMeters,
  locationName,
  readOnly = false,
  studentLocation = null,
  heightClass = 'h-72',
  onLocationChange,
  onRadiusChange,
}: GeofenceMapPickerProps) {
  const [mode, setMode] = useState<'map' | 'current' | 'manual'>('map');
  const [geoBusy, setGeoBusy] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [latInput, setLatInput] = useState(String(latitude));
  const [lngInput, setLngInput] = useState(String(longitude));

  useEffect(() => {
    setLatInput(String(latitude));
    setLngInput(String(longitude));
  }, [latitude, longitude]);

  const handleDetectCurrentLocation = () => {
    setGeoError(null);
    if (!navigator.geolocation) {
      setGeoError('Geolocation is not supported by this browser. Enter coordinates manually.');
      return;
    }
    setGeoBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeoBusy(false);
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        onLocationChange?.({ latitude: lat, longitude: lng });
      },
      (err) => {
        setGeoBusy(false);
        if (err.code === err.PERMISSION_DENIED) {
          setGeoError(
            'Location permission denied. Enable location access in your browser address bar or pick from the map.',
          );
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setGeoError('Device GPS position is unavailable. Select a pin on the map or enter manual coordinates.');
        } else {
          setGeoError('Location request timed out. Please try again or pick a location on the map.');
        }
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
    );
  };

  const handleApplyManual = () => {
    const parsedLat = Number(latInput);
    const parsedLng = Number(lngInput);
    if (
      !Number.isFinite(parsedLat) ||
      !Number.isFinite(parsedLng) ||
      parsedLat < -90 ||
      parsedLat > 90 ||
      parsedLng < -180 ||
      parsedLng > 180
    ) {
      setGeoError('Enter valid coordinates: latitude between -90 and 90, longitude between -180 and 180.');
      return;
    }
    setGeoError(null);
    onLocationChange?.({ latitude: parsedLat, longitude: parsedLng });
  };

  const center = { lat: latitude, lng: longitude };

  return (
    <div className="space-y-3">
      {!readOnly && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setMode('map')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'map'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Select from Map
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('current');
                  handleDetectCurrentLocation();
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'current'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Use Current Location
              </button>
              <button
                type="button"
                onClick={() => setMode('manual')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'manual'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Manual Coordinates
              </button>
            </div>

            <div className="text-xs font-mono tabular-nums text-slate-600">
              {latitude.toFixed(5)}, {longitude.toFixed(5)} · Radius {radiusMeters}m
            </div>
          </div>

          {mode === 'current' && (
            <div className="flex items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
              <div className="text-xs text-slate-600">
                Uses your device GPS to center the permitted geofence at your current physical room or hall.
              </div>
              <button
                type="button"
                onClick={handleDetectCurrentLocation}
                disabled={geoBusy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
              >
                <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
                {geoBusy ? 'Detecting GPS...' : 'Detect My Location'}
              </button>
            </div>
          )}

          {mode === 'manual' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 bg-slate-50 border border-slate-200 rounded-lg p-3">
              <div>
                <label htmlFor="manual-lat" className="block text-xs font-medium text-slate-700 mb-1">
                  Latitude
                </label>
                <input
                  id="manual-lat"
                  type="number"
                  step="0.000001"
                  value={latInput}
                  onChange={(e) => setLatInput(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label htmlFor="manual-lng" className="block text-xs font-medium text-slate-700 mb-1">
                  Longitude
                </label>
                <input
                  id="manual-lng"
                  type="number"
                  step="0.000001"
                  value={lngInput}
                  onChange={(e) => setLngInput(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  onClick={handleApplyManual}
                  className="w-full px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap"
                >
                  Apply Coordinates
                </button>
              </div>
            </div>
          )}

          {geoError && (
            <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {geoError}
            </div>
          )}
        </div>
      )}

      {MAPS_API_KEY ? (
        <APIProvider apiKey={MAPS_API_KEY} language="en" region="IN">
          {!readOnly && mode === 'map' && (
            <PlaceSearchBar
              onSelectPlace={({ lat, lng, name }) => {
                onLocationChange?.({
                  latitude: lat,
                  longitude: lng,
                  locationName: name,
                });
              }}
            />
          )}

          <div
            className={`w-full ${heightClass} rounded-xl overflow-hidden border border-slate-200 bg-slate-100 relative`}
          >
            <GoogleMap
              mapId="DEMO_MAP_ID"
              defaultCenter={center}
              defaultZoom={17}
              gestureHandling="greedy"
              streetViewControl={false}
              mapTypeControl={true}
              internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
              onClick={(ev) => {
                if (readOnly || !ev.detail.latLng) return;
                onLocationChange?.({
                  latitude: Number(ev.detail.latLng.lat.toFixed(6)),
                  longitude: Number(ev.detail.latLng.lng.toFixed(6)),
                });
              }}
            >
              <MapCameraSync center={center} />
              <GeofenceCircleOverlay center={center} radiusMeters={radiusMeters} />

              <AdvancedMarker
                position={center}
                title={locationName || 'Event Attendance Location'}
                draggable={!readOnly}
                onDragEnd={(ev) => {
                  if (readOnly || !ev.latLng) return;
                  onLocationChange?.({
                    latitude: Number(ev.latLng.lat().toFixed(6)),
                    longitude: Number(ev.latLng.lng().toFixed(6)),
                  });
                }}
              >
                <Pin background="#1d4ed8" glyphColor="#ffffff" borderColor="#1e3a8a" />
              </AdvancedMarker>

              {studentLocation && (
                <AdvancedMarker
                  position={{
                    lat: studentLocation.latitude,
                    lng: studentLocation.longitude,
                  }}
                  title="Your Current Location"
                >
                  <Pin background="#15803d" glyphColor="#ffffff" borderColor="#14532d" />
                </AdvancedMarker>
              )}
            </GoogleMap>
          </div>
        </APIProvider>
      ) : (
        <OsmLeafletFallbackMap
          latitude={latitude}
          longitude={longitude}
          radiusMeters={radiusMeters}
          readOnly={readOnly}
          studentLocation={studentLocation}
          heightClass={heightClass}
          onLocationChange={onLocationChange}
        />
      )}

      {!readOnly && onRadiusChange && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
          <label htmlFor="geofence-radius" className="text-xs font-medium text-slate-700 whitespace-nowrap">
            Allowed Attendance Radius (meters)
          </label>
          <input
            id="geofence-radius"
            type="range"
            min={15}
            max={500}
            step={5}
            value={Math.min(500, Math.max(15, radiusMeters))}
            onChange={(e) => onRadiusChange(Number(e.target.value))}
            className="flex-1 accent-blue-700"
          />
          <input
            aria-label="Radius in meters"
            type="number"
            min={10}
            max={5000}
            value={radiusMeters}
            onChange={(e) => {
              const val = Number(e.target.value);
              if (Number.isFinite(val)) onRadiusChange(val);
            }}
            className="w-24 px-2.5 py-1.5 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md"
          />
        </div>
      )}
    </div>
  );
}
