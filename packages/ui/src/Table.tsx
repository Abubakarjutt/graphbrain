import { memo, useImperativeHandle, useMemo, useRef, type CSSProperties, type ReactNode, type Ref } from 'react'
import { Icon } from './Icon'
import { useTip } from './Tip'
import { useRovingItems, type OpenProps } from './useRovingItems'

export type Column<Row> = {
  key: string
  header: string
  cell: (row: Row) => ReactNode
  /**
   * Any CSS width, or one per width of the table: `{ base: '20%', 980: '23%' }` is 23% in a table
   * of at most 980 pixels. Columns without one share what is left.
   */
  width?: string | ({ base: string } & { [step in Step]?: string })
  className?: string
  sortable?: boolean
  /** Hidden while the table is narrower. For a part of a cell, use the class `ui-hide-980`. */
  hideBelow?: Step
}

/** Pixels, the mockup's steps. */
type Step = 480 | 640 | 800 | 980

export type Sort = { key: string; direction: 'ascending' | 'descending' }

export type TableHandle = {
  /**
   * Without an id: the row the Tab key would reach. A row that is not here yet, such as one just
   * written, gets focus when it arrives, unless the person presses something first.
   */
  focusRow: (id?: string) => void
}

export type TableProps<Row> = OpenProps & {
  ref?: Ref<TableHandle>
  label: string
  /** Keep this array the same between renders: rows are only drawn again when it or they change. */
  columns: Column<Row>[]
  /** In the order to show. Sorting is the caller's. Keep unchanged rows the same objects. */
  rows: Row[]
  rowKey: (row: Row) => string
  sort?: Sort
  onSort?: (next: Sort) => void
  /**
   * An EmptyState for when there are no rows. Give it here and not in place of the table, so
   * that focus is not lost when the last row goes.
   */
  empty?: ReactNode
}

/** A scrolling table of rows that open. Fills its flex parent. */
export function Table<Row>({ ref, label, columns, rows, rowKey, sort, onSort, empty, ...open }: TableProps<Row>) {
  const body = useRef<HTMLTableSectionElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const ids = useMemo(() => rows.map(rowKey), [rows, rowKey])
  const roving = useRovingItems(ids, open, body, scroller)
  useImperativeHandle(ref, () => ({ focusRow: (id) => roving.focusItem(id) }))
  const opens = Boolean(open.onOpen)

  if (rows.length === 0 && empty !== undefined) {
    return (
      <div ref={scroller} className="ui-table-scroll" role="group" aria-label={label} tabIndex={-1}>
        {roving.watcher}
        {empty}
      </div>
    )
  }
  return (
    <div ref={scroller} className="ui-table-scroll" tabIndex={rows.length === 0 ? -1 : undefined}>
      {roving.watcher}
      <table role="grid" aria-label={label} className="ui-table">
        <thead>
          <tr>
            {columns.map((c) => {
              const sorted = sort?.key === c.key ? sort.direction : undefined
              return (
                <th
                  key={c.key}
                  scope="col"
                  aria-label={c.header} // without the tip
                  className={cellClass(c)}
                  style={widths(c)}
                  aria-sort={sorted}
                >
                  {c.sortable ? (
                    <SortButton
                      header={c.header}
                      sorted={sorted}
                      onClick={() =>
                        onSort?.({ key: c.key, direction: sorted === 'ascending' ? 'descending' : 'ascending' })
                      }
                    />
                  ) : (
                    c.header
                  )}
                </th>
              )
            })}
            {opens && (
              <th scope="col" className="ui-table-go">
                <span className="ui-sr">Open</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody
          ref={body}
          {...roving.props}
          onKeyDown={(e) => {
            if (roving.handleKey(e)) e.preventDefault()
          }}
        >
          {rows.map((row, i) => {
            const id = ids[i]!
            return (
              <TableRow
                key={id}
                id={id}
                row={row}
                columns={columns as Column<unknown>[]}
                current={id === roving.current}
                selected={opens ? id === open.openId : undefined}
              />
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function SortButton({ header, sorted, onClick }: { header: string; sorted?: Sort['direction']; onClick: () => void }) {
  const { tipId, hide, handlers, node } = useTip(`Sort by ${header.toLowerCase()}`)
  return (
    <>
      <button
        type="button"
        {...handlers}
        aria-describedby={tipId}
        onClick={() => {
          hide()
          onClick()
        }}
      >
        {header}
        {sorted && <Icon name={sorted === 'ascending' ? 'up' : 'down'} />}
      </button>
      {node}
    </>
  )
}

type RowProps = {
  id: string
  row: unknown
  columns: Column<unknown>[]
  current: boolean
  /** Undefined when rows do not open. */
  selected: boolean | undefined
}

const TableRow = memo(function TableRow({ id, row, columns, current, selected }: RowProps) {
  return (
    <tr data-id={id} tabIndex={current ? 0 : -1} aria-selected={selected}>
      {columns.map((c) => (
        <td key={c.key} className={cellClass(c)}>
          {c.cell(row)}
        </td>
      ))}
      {selected !== undefined && (
        <td className="ui-table-go">
          <Icon name="right" />
        </td>
      )}
    </tr>
  )
})

/** Read by `.ui-table th` in ui.css. */
function widths({ width }: Column<never>) {
  if (width === undefined) return undefined
  if (typeof width === 'string') return { '--w': width } as CSSProperties
  return Object.fromEntries(
    Object.entries(width).map(([step, value]) => [step === 'base' ? '--w' : `--w-${step}`, value]),
  ) as CSSProperties
}

function cellClass({ className, hideBelow }: Column<never>) {
  return [className, hideBelow && `ui-hide-${hideBelow}`].filter(Boolean).join(' ') || undefined
}
