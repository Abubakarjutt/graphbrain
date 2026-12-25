export function Brand() {
  return (
    <span className="brand">
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
        <g stroke="var(--ok)" strokeWidth="1.1" opacity=".75" fill="none">
          <path d="M8.5 9.5 3.5 4M8.5 9.5 2.8 13M8.5 9.5l5.7-5M8.5 9.5l6 3.8M14.2 4.5l.3 8.8" />
        </g>
        <g fill="var(--ok)">
          <circle cx="3.5" cy="4" r="1.5" />
          <circle cx="2.8" cy="13" r="1.4" />
        </g>
        <g fill="var(--link)">
          <circle cx="8.5" cy="9.5" r="2.7" />
          <circle cx="14.2" cy="4.5" r="1.5" />
          <circle cx="14.5" cy="13.3" r="1.4" />
        </g>
      </svg>
      <span>
        graph<em>brain</em>
      </span>
    </span>
  )
}
