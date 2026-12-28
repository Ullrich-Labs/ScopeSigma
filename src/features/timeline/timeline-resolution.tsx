"use client";

import { useCallback, useSyncExternalStore } from "react";
import { timelineResolutions, type TimelineResolution } from "@/domain/workspace/timeline-axis";

const changed = "scopesigma:timeline-resolution-changed";
const volatile = new Map<string, TimelineResolution>();
const labels: Record<TimelineResolution, string> = { weeks: "Weeks", months: "Months", quarters: "Quarters", years: "Years" };

function isResolution(value: string | null): value is TimelineResolution {
  return timelineResolutions.some(resolution => resolution === value);
}

export function useTimelineResolution(projectId: string) {
  const key = `scopesigma.timeline-resolution.v1.${projectId}`;
  const subscribe = useCallback((onChange: () => void) => {
    const storage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) {
        volatile.delete(key);
        onChange();
      }
    };
    window.addEventListener("storage", storage);
    window.addEventListener(changed, onChange);
    return () => {
      window.removeEventListener("storage", storage);
      window.removeEventListener(changed, onChange);
    };
  }, [key]);
  const read = () => {
    const fallback = volatile.get(key);
    if (fallback) return fallback;
    try {
      const value = window.localStorage.getItem(key);
      return isResolution(value) ? value : null;
    } catch {
      return null;
    }
  };
  const value = useSyncExternalStore(subscribe, read, () => null);
  const set = (resolution: TimelineResolution) => {
    try {
      window.localStorage.setItem(key, resolution);
      volatile.delete(key);
    } catch {
      volatile.set(key, resolution);
    }
    window.dispatchEvent(new Event(changed));
  };
  return [value, set] as const;
}

export function TimelineResolutionSelect({ value, onChange }: {
  value: TimelineResolution;
  onChange: (resolution: TimelineResolution) => void;
}) {
  return <label className="timeline-resolution">
    Timeline
    <select value={value} onChange={event => {
      const next = event.target.value;
      if (isResolution(next)) onChange(next);
    }}>
      {timelineResolutions.map(resolution => <option key={resolution} value={resolution}>{labels[resolution]}</option>)}
    </select>
  </label>;
}
