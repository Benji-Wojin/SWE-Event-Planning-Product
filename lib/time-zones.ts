/**
 * Human-friendly IANA time zone catalog, live UTC offset formatting, and city/abbreviation search.
 *
 * Keeps all persisted values strictly canonical IANA identifiers (e.g. `America/Los_Angeles`)
 * while presenting grouped, readable labels with live DST-aware offsets and common search aliases
 * (`PST`, `EST`, `San Francisco`, `London`, etc.).
 */

export type TimeZoneGroup = 'US & Canada' | 'International' | 'All time zones';

export type TimeZoneOption = {
  value: string;
  label: string;
  shortLabel: string;
  group: TimeZoneGroup;
  offsetMinutes: number;
  offsetLabel: string;
  searchText: string;
};

type CuratedZone = {
  value: string;
  name: string;
  cities: string;
  abbr: string;
  group: 'US & Canada' | 'International';
  aliases: string;
};

const CURATED_ZONES: readonly CuratedZone[] = [
  // US & Canada (shown first)
  {
    value: 'America/Los_Angeles',
    name: 'Pacific Time',
    cities: 'Los Angeles, San Francisco, Seattle',
    abbr: 'PT',
    group: 'US & Canada',
    aliases: 'pst pdt california bay area nueva silicon valley san mateo portland vancouver west coast',
  },
  {
    value: 'America/Denver',
    name: 'Mountain Time',
    cities: 'Denver, Salt Lake City',
    abbr: 'MT',
    group: 'US & Canada',
    aliases: 'mst mdt colorado utah albuquerque calgary',
  },
  {
    value: 'America/Phoenix',
    name: 'Mountain Time (no DST)',
    cities: 'Phoenix, Tucson',
    abbr: 'MST',
    group: 'US & Canada',
    aliases: 'arizona',
  },
  {
    value: 'America/Chicago',
    name: 'Central Time',
    cities: 'Chicago, Austin, Dallas',
    abbr: 'CT',
    group: 'US & Canada',
    aliases: 'cst cdt texas houston minneapolis nashville mexico city',
  },
  {
    value: 'America/New_York',
    name: 'Eastern Time',
    cities: 'New York, Boston, Toronto',
    abbr: 'ET',
    group: 'US & Canada',
    aliases: 'est edt nyc dc washington miami atlanta philadelphia east coast montreal',
  },
  {
    value: 'America/Anchorage',
    name: 'Alaska Time',
    cities: 'Anchorage',
    abbr: 'AKT',
    group: 'US & Canada',
    aliases: 'akst akdt alaska',
  },
  {
    value: 'Pacific/Honolulu',
    name: 'Hawaii Time',
    cities: 'Honolulu',
    abbr: 'HST',
    group: 'US & Canada',
    aliases: 'hawaii maui oahu',
  },
  {
    value: 'America/Halifax',
    name: 'Atlantic Time',
    cities: 'Halifax, Bermuda',
    abbr: 'AT',
    group: 'US & Canada',
    aliases: 'ast adt canada',
  },
  // Popular international hubs
  {
    value: 'Europe/London',
    name: 'London',
    cities: 'UK, Dublin, Lisbon',
    abbr: 'GMT/BST',
    group: 'International',
    aliases: 'uk united kingdom britain england',
  },
  {
    value: 'Europe/Paris',
    name: 'Central European Time',
    cities: 'Paris, Berlin, Madrid, Rome',
    abbr: 'CET',
    group: 'International',
    aliases: 'cest france germany spain italy amsterdam zurich',
  },
  {
    value: 'Europe/Athens',
    name: 'Eastern European Time',
    cities: 'Athens, Helsinki, Bucharest',
    abbr: 'EET',
    group: 'International',
    aliases: 'eest greece finland',
  },
  {
    value: 'Asia/Dubai',
    name: 'Gulf Time',
    cities: 'Dubai, Abu Dhabi',
    abbr: 'GST',
    group: 'International',
    aliases: 'uae',
  },
  {
    value: 'Asia/Kolkata',
    name: 'India Standard Time',
    cities: 'Mumbai, Bengaluru, Delhi',
    abbr: 'IST',
    group: 'International',
    aliases: 'india calcutta',
  },
  {
    value: 'Asia/Singapore',
    name: 'Singapore & Hong Kong',
    cities: 'Singapore, Hong Kong, Taipei',
    abbr: 'SGT',
    group: 'International',
    aliases: 'hkt china shanghai beijing',
  },
  {
    value: 'Asia/Tokyo',
    name: 'Japan Standard Time',
    cities: 'Tokyo, Osaka',
    abbr: 'JST',
    group: 'International',
    aliases: 'japan',
  },
  {
    value: 'Asia/Seoul',
    name: 'Korea Standard Time',
    cities: 'Seoul',
    abbr: 'KST',
    group: 'International',
    aliases: 'south korea',
  },
  {
    value: 'Australia/Sydney',
    name: 'Australian Eastern Time',
    cities: 'Sydney, Melbourne',
    abbr: 'AET',
    group: 'International',
    aliases: 'aest aedt australia',
  },
  {
    value: 'Pacific/Auckland',
    name: 'New Zealand Time',
    cities: 'Auckland, Wellington',
    abbr: 'NZT',
    group: 'International',
    aliases: 'nzst nzdt new zealand',
  },
  {
    value: 'UTC',
    name: 'UTC',
    cities: 'Coordinated Universal Time',
    abbr: 'UTC',
    group: 'International',
    aliases: 'gmt zulu universal',
  },
];

const CURATED_BY_VALUE = new Map(CURATED_ZONES.map(zone => [zone.value, zone]));

function parseOffsetMinutes(gmtText: string): number {
  if (gmtText === 'GMT' || gmtText === 'UTC') return 0;
  const match = gmtText.match(/^(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/);
  if (!match) return 0;
  const sign = match[1] === '-' ? -1 : 1;
  const hours = Number(match[2]);
  const minutes = Number(match[3] || 0);
  return sign * (hours * 60 + minutes);
}

function formatOffsetLabel(gmtText: string): string {
  if (gmtText === 'GMT' || gmtText === 'UTC') return 'UTC+0';
  return gmtText.replace(/^GMT/, 'UTC');
}

function zoneOffsetInfo(zone: string, referenceDate: Date): { offsetMinutes: number; offsetLabel: string } {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      timeZoneName: 'shortOffset',
    }).formatToParts(referenceDate);
    const raw = parts.find(part => part.type === 'timeZoneName')?.value || 'GMT';
    return {
      offsetMinutes: parseOffsetMinutes(raw),
      offsetLabel: formatOffsetLabel(raw),
    };
  } catch {
    return { offsetMinutes: 0, offsetLabel: 'UTC' };
  }
}

function formatFallbackCity(zone: string): { city: string; region: string } {
  const clean = zone.replace(/_/g, ' ');
  const slash = clean.indexOf('/');
  if (slash === -1) return { city: clean, region: '' };
  const region = clean.slice(0, slash);
  const rest = clean.slice(slash + 1).split('/').reverse().join(', ');
  return { city: rest, region };
}

/** Returns the browser's detected IANA time zone if valid, or `''` if unavailable. */
export function detectLocalTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone.trim() ? zone.trim() : '';
  } catch {
    return '';
  }
}

/** Formats a single IANA zone into a clean human-readable short label (e.g. `Pacific Time`). */
export function friendlyTimeZoneName(zone: string): string {
  if (!zone) return '';
  const curated = CURATED_BY_VALUE.get(zone);
  if (curated) return curated.name;
  const { city, region } = formatFallbackCity(zone);
  return region ? `${city} (${region})` : city;
}

/**
 * Builds grouped, readable time zone options sorted cleanly by group and UTC offset.
 * Always preserves `selectedZone` even if it is an uncommon or legacy IANA alias.
 */
export function buildTimeZoneOptions(
  selectedZone = '',
  referenceDate: Date = new Date(),
): TimeZoneOption[] {
  const supported =
    typeof Intl.supportedValuesOf === 'function'
      ? Intl.supportedValuesOf('timeZone')
      : [];
  const supportedSet = new Set(['UTC', ...supported]);

  const curatedOptions: TimeZoneOption[] = [];
  const seen = new Set<string>();

  for (const item of CURATED_ZONES) {
    if (!supportedSet.has(item.value)) continue;
    seen.add(item.value);
    const { offsetMinutes, offsetLabel } = zoneOffsetInfo(item.value, referenceDate);
    const label =
      item.value === 'UTC'
        ? 'UTC — Coordinated Universal Time (UTC+0)'
        : `${item.name} — ${item.cities} (${offsetLabel})`;
    curatedOptions.push({
      value: item.value,
      label,
      shortLabel: `${item.name} (${offsetLabel})`,
      group: item.group,
      offsetMinutes,
      offsetLabel,
      searchText: `${item.value} ${item.name} ${item.cities} ${item.abbr} ${item.aliases} ${offsetLabel}`.toLowerCase(),
    });
  }

  const remaining: TimeZoneOption[] = [];
  for (const zone of supportedSet) {
    if (seen.has(zone)) continue;
    seen.add(zone);
    const { offsetMinutes, offsetLabel } = zoneOffsetInfo(zone, referenceDate);
    const { city, region } = formatFallbackCity(zone);
    const label = region ? `${city} (${region}) · ${offsetLabel}` : `${city} · ${offsetLabel}`;
    remaining.push({
      value: zone,
      label,
      shortLabel: label,
      group: 'All time zones',
      offsetMinutes,
      offsetLabel,
      searchText: `${zone} ${city} ${region} ${offsetLabel}`.toLowerCase(),
    });
  }

  remaining.sort(
    (a, b) => a.offsetMinutes - b.offsetMinutes || a.label.localeCompare(b.label),
  );

  // Preserve an already-saved legacy alias or custom zone without resetting the form.
  if (selectedZone && !seen.has(selectedZone)) {
    const { offsetMinutes, offsetLabel } = zoneOffsetInfo(selectedZone, referenceDate);
    const { city, region } = formatFallbackCity(selectedZone);
    const label = region ? `${city} (${region}) · ${offsetLabel}` : `${selectedZone} · ${offsetLabel}`;
    remaining.unshift({
      value: selectedZone,
      label,
      shortLabel: label,
      group: 'All time zones',
      offsetMinutes,
      offsetLabel,
      searchText: `${selectedZone} ${city} ${region} ${offsetLabel}`.toLowerCase(),
    });
  }

  return [...curatedOptions, ...remaining];
}

/** Filters and ranks time zone options by exact code/word match first, then prefix, then substring. */
export function filterTimeZoneOptions(
  options: readonly TimeZoneOption[],
  query: string,
): TimeZoneOption[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [...options];
  const scored: { option: TimeZoneOption; score: number; index: number }[] = [];
  for (let index = 0; index < options.length; index++) {
    const option = options[index];
    const words = option.searchText.split(/[^a-z0-9+-]+/).filter(Boolean);
    let score = 0;
    let matched = true;
    for (const term of terms) {
      if (words.includes(term)) {
        score += 100;
      } else if (words.some(word => word.startsWith(term))) {
        score += 40;
      } else if (option.searchText.includes(term)) {
        score += 10;
      } else {
        matched = false;
        break;
      }
    }
    if (matched) scored.push({ option, score, index });
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map(entry => entry.option);
}
