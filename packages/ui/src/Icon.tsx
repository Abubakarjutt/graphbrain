import type { ReactNode } from 'react'

const PATHS = {
  home: (
    <><path d="M2.5 7 8 2.5 13.5 7v6.5h-4v-4h-3v4h-4z" /></>
  ),
  people: (
    <><circle cx="6" cy="5.2" r="2.4" /><path d="M1.8 13c.2-2.6 1.9-4 4.2-4s4 1.4 4.2 4M10.4 3.1a2.3 2.3 0 0 1 0 4.2M11.8 9.4c1.5.5 2.3 1.8 2.4 3.6" /></>
  ),
  tree: (
    <><rect x="5.7" y="2" width="4.6" height="3.4" rx="1" /><rect x="1.8" y="10.6" width="4.6" height="3.4" rx="1" /><rect x="9.6" y="10.6" width="4.6" height="3.4" rx="1" /><path d="M8 5.4V8M4.1 10.6V8h7.8v2.6" /></>
  ),
  gear: (
    <><path d="M2 4.8h6.2M12 4.8h2M2 11.2h2M7.8 11.2H14" /><circle cx="10.1" cy="4.8" r="1.8" /><circle cx="5.9" cy="11.2" r="1.8" /></>
  ),
  search: (
    <><circle cx="7" cy="7" r="4.4" /><path d="m10.4 10.4 3.1 3.1" /></>
  ),
  filter: (
    <><path d="M2.2 4h11.6M4.4 8h7.2M6.6 12h2.8" /></>
  ),
  plus: (
    <><path d="M8 3.2v9.6M3.2 8h9.6" /></>
  ),
  x: (
    <><path d="m4 4 8 8M12 4l-8 8" /></>
  ),
  up: (
    <><path d="m4 10 4-4 4 4" /></>
  ),
  down: (
    <><path d="m4 6 4 4 4-4" /></>
  ),
  right: (
    <><path d="m6 4 4 4-4 4" /></>
  ),
  updown: (
    <><path d="m5 6 3-3 3 3M5 10l3 3 3-3" /></>
  ),
  check: (
    <><path d="m3.4 8.4 3 3 6.2-6.6" /></>
  ),
  synced: (
    <><circle cx="8" cy="8" r="5.8" /><path d="m5.5 8.2 1.8 1.8 3.3-3.7" /></>
  ),
  syncing: (
    <><path d="M13.4 6.2A5.7 5.7 0 0 0 3 5.2M2.6 9.8A5.7 5.7 0 0 0 13 10.8M3 2.4v2.8h2.8M13 13.6v-2.8h-2.8" /></>
  ),
  offline: (
    <><path d="M2 2l12 12M5.4 9.3A4.3 4.3 0 0 1 8 8.4c1 0 1.900.3 2.600.9M2.900 6.800A8 8 0 0 1 4.800 5.500M7.500 4.700a8 8 0 0 1 5.600 2.100M8 12h.01" /></>
  ),
  alert: (
    <><path d="M8 2.400 14.200 13.200H1.800zM8 6.500v3M8 11.300h.01" /></>
  ),
  upload: (
    <><path d="M8 10.500V3M5 5.800 8 2.800l3 3M2.800 10.500v2.700h10.400v-2.700" /></>
  ),
  download: (
    <path d="M8 2.5v7.3M5 7l3 3 3-3M2.8 11v2.2h10.4V11" />
  ),
  moon: (
    <><path d="M13.300 9.600A5.700 5.700 0 0 1 6.400 2.700a5.700 5.700 0 1 0 6.900 6.900z" /></>
  ),
  sun: (
    <><circle cx="8" cy="8" r="2.700" /><path d="M8 1.600v1.200M8 13.200v1.200M1.600 8h1.200M13.200 8h1.200M3.500 3.500l.8.8M11.700 11.700l.8.8M12.500 3.500l-.8.8M4.300 11.700l-.8.8" /></>
  ),
  help: (
    <><rect x="1.800" y="3.800" width="12.400" height="8.400" rx="1.600" /><path d="M4.500 6.500h.01M7 6.500h.01M9.500 6.500h.01M11.700 6.500h.01M5.200 9.500h5.600" /></>
  ),
  pencil: (
    <><path d="M3 13l.6-2.800 7-7 2.200 2.200-7 7z" /></>
  ),
  shield: (
    <><path d="M8 2 13 3.800v3.700c0 3.100-2 5.300-5 6.500-3-1.200-5-3.400-5-6.500V3.800z" /></>
  ),
  ban: (
    <><circle cx="8" cy="8" r="5.700" /><path d="m4 4 8 8" /></>
  ),
  archive: (
    <><path d="M2.300 3h11.400v3H2.300zM3.300 6v7h9.400V6M6.500 8.700h3" /></>
  ),
  copy: (
    <><rect x="5.500" y="5.500" width="8" height="8" rx="1.500" /><path d="M10.500 5.500V4A1.500 1.500 0 0 0 9 2.500H4A1.500 1.500 0 0 0 2.500 4v5A1.500 1.500 0 0 0 4 10.500h1.500" /></>
  ),
  menu: (
    <><path d="M2.500 4.500h11M2.500 8h11M2.500 11.500h11" /></>
  ),
  mail: (
    <><rect x="2" y="3.500" width="12" height="9" rx="1.500" /><path d="m2.500 4.500 5.500 4.300 5.500-4.300" /></>
  ),
  bold: (
    <path d="M5 3h3.6a2.4 2.4 0 0 1 0 4.8H5zM5 7.8h4.2a2.6 2.6 0 0 1 0 5.2H5z" />
  ),
  italic: (
    <path d="M7 3h4M5 13h4M9.2 3 6.8 13" />
  ),
  code: (
    <path d="m5.5 4.5-3.5 3.5 3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />
  ),
  link: (
    <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.1-2.1a2.6 2.6 0 0 0-3.7-3.7l-.8.8M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.4 8.9a2.6 2.6 0 0 0 3.7 3.7l.8-.8" />
  ),
  heading: (
    <path d="M4 3v10M12 3v10M4 8h8" />
  ),
  bullets: (
    <path d="M6.5 4h7M6.5 8h7M6.5 12h7M3 4h.01M3 8h.01M3 12h.01" />
  ),
  numbers: (
    <path d="M7 4h6.5M7 8h6.5M7 12h6.5M2.5 3l1-.5v4M2.3 10.2c.4-.9 1.9-.7 1.9.3 0 .9-1.9 1.5-1.9 2.5h2" />
  ),
  checks: (
    <path d="m2.3 4.3 1 1 1.9-2M8 4.3h5.7M8 11.5h5.7M2.3 9.8h3v3h-3z" />
  ),
  codeblock: (
    <path d="M2.3 3h11.4v10H2.3zM6.3 6 4.5 8l1.8 2M9.7 6l1.8 2-1.8 2" />
  ),
  indent: (
    <path d="M2.5 3.5h11M7.5 8h6M2.5 12.5h11M2.5 6.3 4.3 8l-1.8 1.7" />
  ),
  outdent: (
    <path d="M2.5 3.5h11M7.5 8h6M2.5 12.5h11M4.3 6.3 2.5 8l1.8 1.7" />
  ),
  undo: (
    <path d="M5.5 3 2.5 6l3 3M2.5 6h6.7a4 4 0 0 1 0 7H6" />
  ),
  redo: (
    <path d="m10.5 3 3 3-3 3M13.5 6H6.8a4 4 0 0 0 0 7H10" />
  ),
  board: (
    <><rect x="2.2" y="2.5" width="3.2" height="11" rx="1" /><rect x="6.5" y="2.5" width="3.2" height="7" rx="1" /><rect x="10.7" y="2.5" width="3.2" height="9" rx="1" /></>
  ),
  list: (
    <path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01" />
  ),
  inbox: (
    <path d="M2.3 9 4.2 3.2h7.6L13.7 9v3.8H2.3zM2.3 9h3.3c.2 1.3 1.1 2 2.4 2s2.2-.7 2.4-2h3.3" />
  ),
  mine: (
    <><rect x="2.5" y="2.5" width="11" height="11" rx="2.5" /><path d="m5.3 8.2 2 2 3.6-4" /></>
  ),
  cal: (
    <><rect x="2.3" y="3.2" width="11.4" height="10.3" rx="1.6" /><path d="M2.3 6.5h11.4M5.3 2v2.3M10.7 2v2.3" /></>
  ),
  talk: (
    <path d="M2.5 3.5h11v7.6H7.6L4.7 13.6v-2.5H2.5z" />
  ),
  clip: (
    <path d="m12.8 7.6-4.9 4.9a3 3 0 0 1-4.3-4.3l5.3-5.2a2 2 0 0 1 2.9 2.9l-5.2 5.2a1 1 0 0 1-1.5-1.5l4.6-4.5" />
  ),
  more: (
    <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2" />
  ),
  bell: (
    <path d="M3.2 11.5c1-1 1.2-2.2 1.2-4.2a3.6 3.6 0 0 1 7.2 0c0 2 .2 3.2 1.2 4.2zM6.7 13.7h2.6" />
  ),
  clock: (
    <><circle cx="8" cy="8" r="5.8" /><path d="M8 4.8V8l2.3 1.5" /></>
  ),
  wide: (
    <path d="M9.5 2.5h4v4M13.5 2.5l-4.3 4.3M6.5 13.5h-4v-4M2.5 13.5l4.3-4.3" />
  ),
  narrow: (
    <path d="M13.5 6.5h-4v-4M9.5 6.5l4-4M2.5 9.5h4v4M6.5 9.5l-4 4" />
  ),
  bin: (
    <path d="M2.8 4.3h10.4M6.3 4.3V2.7h3.4v1.6M4 4.3l.6 9.2h6.8l.6-9.2" />
  ),
  at: (
    <><circle cx="8" cy="8" r="2.5" /><path d="M10.5 5.5v3.3c0 2 3 1.7 3-.8a5.5 5.5 0 1 0-2.3 4.5" /></>
  ),
  send: (
    <path d="M8 13V3.3M4 7l4-4 4 4" />
  ),
  person: (
    <><circle cx="8" cy="5.3" r="2.7" /><path d="M3 13.5c.3-2.9 2.2-4.3 5-4.3s4.7 1.4 5 4.3" /></>
  ),
} satisfies Record<string, ReactNode>

export type IconName = keyof typeof PATHS

/** Decoration only: the control it sits in carries the name. */
export function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  return (
    <svg className={`ui-icon ${className}`} viewBox="0 0 16 16" aria-hidden="true">
      {PATHS[name]}
    </svg>
  )
}
