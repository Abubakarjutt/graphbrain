import { memo, useImperativeHandle, useMemo, type ReactNode, type Ref } from 'react'
import { Icon } from './Icon'
import { useRovingItems, type OpenProps } from './useRovingItems'

export type Column<Row> = {
  key: string
  header: string
  cell: (row: Row) => ReactNode
  /** Any CSS width. Columns without one share what is left. */
  width?: string
  className?: string
  sortable?: boolean
  /** Hidden while the table is narrower than this many pixels. */
  hideBelow?: 480 | 640 | 800
}

export type Sort = { key: string; direction: 'ascending' | 'descending' }

export type TableHandle = {
  /** Without an id: the row the Tab key would reach. */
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
}

/** A scrolling table of rows that open. Fills its flex parent. */
export function Table<Row>({ ref, label, columns, rows, rowKey, sort, onSort, ...open }: TableProps<Row>) {
  const ids = useMemo(() => rows.map(rowKey), [rows, rowKey])
  const roving = useRovingItems<HTMLTableSectionElement>(ids, open)
  useImperativeHandle(ref, () => ({ focusRow: (id) => roving.focusItem(id) }))
  const opens = Boolean(open.onOpen)

  return (
    <div className="ui-table-scroll">
      <table role="grid" aria-label={label} className="ui-table">
        <thead>
          <tr>
            {columns.map((c) => {
              const sorted = sort?.key === c.key ? sort.direction : undefined
              return (
                <th key={c.key} scope="col" className={cellClass(c)} style={{ width: c.width }} aria-sort={sorted}>
                  {c.sortable ? (
                    <button
                      type="button"
                      onClick={() =>
                        onSort?.({ key: c.key, direction: sorted === 'ascending' ? 'descending' : 'ascending' })
                      }
                    >
                      {c.header}
                      {sorted && <Icon name={sorted === 'ascending' ? 'up' : 'down'} />}
                    </button>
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

function cellClass({ className, hideBelow }: Column<never>) {
  return [className, hideBelow && `ui-hide-${hideBelow}`].filter(Boolean).join(' ') || undefined
}
