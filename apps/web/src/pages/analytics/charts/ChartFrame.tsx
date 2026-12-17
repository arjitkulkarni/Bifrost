import { useState, type ReactNode } from 'react';
import { Panel, SegmentedControl, Table, TBody, TD, TH, THead, TR } from '@/components/ui';
import { cn } from '@/lib/cn';

export interface ChartTable {
  columns: ReadonlyArray<{ label: string; numeric?: boolean }>;
  rows: ReadonlyArray<readonly ReactNode[]>;
}

interface ChartFrameProps {
  title: string;
  description?: ReactNode;
  /** The same numbers as the drawing. Every chart has one. */
  table: ChartTable;
  legend?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** A chart in a panel, with the switch to its table. */
export function ChartFrame({
  title,
  description,
  table,
  legend,
  className,
  children,
}: ChartFrameProps) {
  const [view, setView] = useChartView();
  return (
    <Panel
      title={title}
      description={description}
      padded={false}
      // Tooltips may reach past the edge of the panel.
      className={cn('flex flex-col overflow-visible', className)}
      bodyClassName="flex flex-1 flex-col"
      actions={<ViewSwitch of={title} view={view} onViewChange={setView} />}
    >
      {view === 'table' ? (
        <DataTable label={title} table={table} />
      ) : (
        <div className="flex flex-1 flex-col p-4 sm:p-5">
          {legend && <div className="mb-4">{legend}</div>}
          {children}
        </div>
      )}
    </Panel>
  );
}

type View = 'chart' | 'table';
export const useChartView = () => useState<View>('chart');

export function ViewSwitch({
  of,
  view,
  onViewChange,
}: {
  of: string;
  view: View;
  onViewChange: (view: View) => void;
}) {
  return (
    <SegmentedControl
      label={`Show "${of}" as`}
      options={[
        { value: 'chart', label: 'Chart' },
        { value: 'table', label: 'Table' },
      ]}
      value={view}
      onValueChange={onViewChange}
    />
  );
}

export function DataTable({ label, table }: { label: string; table: ChartTable }) {
  return (
    <Table label={label} wrapperClassName="max-h-96 overflow-auto rounded-b-lg">
      <THead className="sticky top-0">
        <tr>
          {table.columns.map((c) => (
            <TH key={c.label} align={c.numeric ? 'right' : 'left'}>
              {c.label}
            </TH>
          ))}
        </tr>
      </THead>
      <TBody>
        {table.rows.map((row, i) => (
          <TR key={i}>
            {row.map((cell, j) => (
              <TD key={j} numeric={table.columns[j]!.numeric} className="py-2 whitespace-nowrap">
                {cell}
              </TD>
            ))}
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

export interface LegendItem {
  label: string;
  /** Classes of the swatch, matching the mark. */
  swatch: string;
}

export const Legend = ({ items }: { items: readonly LegendItem[] }) => (
  <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem] text-ink-3">
    {items.map((item) => (
      <li key={item.label} className="flex items-center gap-1.5">
        <span aria-hidden className={cn('size-2.5 rounded-[2px]', item.swatch)} />
        {item.label}
      </li>
    ))}
  </ul>
);
