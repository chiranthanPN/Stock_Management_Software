import { useId, useMemo, useState } from 'react';
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export function SortableTable({ caption, rows, rowKey, columns, emptyMessage = 'No records match the current filter.', }) {
    const captionId = useId();
    const [sortCol, setSortCol] = useState(null);
    const [sortDir, setSortDir] = useState('ascending');
    const [statusMsg, setStatusMsg] = useState('');
    const sortedRows = useMemo(() => {
        if (!sortCol)
            return rows;
        const col = columns.find((c) => c.key === sortCol);
        if (!col?.sortValue)
            return rows;
        const factor = sortDir === 'ascending' ? 1 : -1;
        const getter = col.sortValue;
        return [...rows].sort((a, b) => {
            const va = getter(a);
            const vb = getter(b);
            if (va === null || va === undefined)
                return 1;
            if (vb === null || vb === undefined)
                return -1;
            if (col.type === 'number') {
                return factor * (Number(va) - Number(vb));
            }
            return factor * collator.compare(String(va), String(vb));
        });
    }, [rows, columns, sortCol, sortDir]);
    const sortable = columns.filter((col) => col.sortValue);
    const handleSort = (col) => {
        if (!col.sortValue)
            return;
        const nextDir = sortCol === col.key && sortDir === 'ascending' ? 'descending' : 'ascending';
        setSortCol(col.key);
        setSortDir(nextDir);
        setStatusMsg(`Sorted by ${col.label}, ${nextDir}, ${rows.length} rows`);
    };
    return (<>
      <div className="visually-hidden" role="status">
        {statusMsg}
      </div>
      <div className="table-wrapper" role="region" aria-labelledby={captionId} tabIndex={0}>
        {sortable.length > 0 && rows.length > 0 && (
          <div className="card-sort field">
            <label htmlFor={captionId + '-sort'}>Sort by</label>
            <select id={captionId + '-sort'} value={sortCol ?? ''}
              onChange={(event) => handleSort(sortable.find((col) => col.key === event.target.value))}>
              <option disabled value="">Choose column</option>
              {sortable.map((col) => <option key={col.key} value={col.key}>{col.label}</option>)}
            </select>
            <button type="button" className="btn" disabled={!sortCol}
              aria-label="Reverse sort order" onClick={() => handleSort(sortable.find((col) => col.key === sortCol))}>
              {sortDir === 'ascending' ? '↑ Asc' : '↓ Desc'}
            </button>
          </div>
        )}
        <table className="data-table">
          <caption id={captionId}>{caption}</caption>
          <thead>
            <tr>
              {columns.map((col) => {
            const isSortable = Boolean(col.sortValue);
            const isSorted = sortCol === col.key;
            return (<th key={col.key} scope="col" className={col.align === 'end' ? 'num' : undefined} aria-sort={isSorted ? sortDir : undefined}>
                    {isSortable ? (<button type="button" className="sort-btn" aria-description="Sortable" onClick={() => handleSort(col)}>
                        <span>{col.label}</span>
                        <span className="sort-indicator" aria-hidden="true"/>
                      </button>) : (col.label)}
                  </th>);
        })}
            </tr>
          </thead>
          <tbody>
            {sortedRows.length === 0 ? (<tr>
                <td colSpan={columns.length}>{emptyMessage}</td>
              </tr>) : (sortedRows.map((row) => (<tr key={rowKey(row)}>
                  {columns.map((col) => (<td key={col.key} className={col.align === 'end' ? 'num' : undefined}>
                      <span className="cell-label" aria-hidden="true">{col.label}</span>
                      <div className="cell-value">{col.render(row)}</div>
                    </td>))}
                </tr>)))}
          </tbody>
        </table>
      </div>
    </>);
}
