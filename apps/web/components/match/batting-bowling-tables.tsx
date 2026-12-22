import type { MockBatterStat, MockBowlerStat } from '@/data/mock/types';
import { Card, CardHeader } from '@/components/ui';

export function BattingTable({ batters }: { readonly batters: readonly MockBatterStat[] }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Batting"
        description="Current crease partnership and recent dismissals (demo data)"
      />

      {/* Desktop table */}
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line bg-canvas/45 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            <tr>
              <th scope="col" className="px-5 py-3">
                Batter
              </th>
              <th scope="col" className="px-3 py-3 text-right">
                R
              </th>
              <th scope="col" className="px-3 py-3 text-right">
                B
              </th>
              <th scope="col" className="px-3 py-3 text-right">
                4s
              </th>
              <th scope="col" className="px-3 py-3 text-right">
                6s
              </th>
              <th scope="col" className="px-5 py-3 text-right">
                SR
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {batters.map((batter) => (
              <tr
                key={batter.id}
                className={batter.status === 'batting' ? 'bg-accent-soft/[0.25]' : undefined}
              >
                <td className="px-5 py-3.5">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-ink-primary">
                      {batter.name}
                      {batter.roleTag ? (
                        <span className="ml-1 text-xs font-normal text-ink-muted">
                          ({batter.roleTag})
                        </span>
                      ) : null}
                      {batter.isOnStrike ? (
                        <span className="ml-1 font-mono text-accent" title="On strike">
                          *
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-ink-muted">
                    {batter.status === 'batting' ? 'Not out' : batter.dismissal}
                  </p>
                </td>
                <td className="px-3 py-3.5 text-right font-mono font-bold text-ink-primary tabular-nums">
                  {batter.runs}
                </td>
                <td className="px-3 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                  {batter.balls}
                </td>
                <td className="px-3 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                  {batter.fours}
                </td>
                <td className="px-3 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                  {batter.sixes}
                </td>
                <td className="px-5 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                  {batter.strikeRate}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile stacked layout */}
      <ul className="divide-y divide-line sm:hidden">
        {batters.map((batter) => (
          <li
            key={batter.id}
            className={
              batter.status === 'batting' ? 'bg-accent-soft/[0.25] px-4 py-3.5' : 'px-4 py-3.5'
            }
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-ink-primary">
                  {batter.name}
                  {batter.roleTag ? (
                    <span className="ml-1 text-xs font-normal text-ink-muted">
                      ({batter.roleTag})
                    </span>
                  ) : null}
                  {batter.isOnStrike ? <span className="ml-1 font-mono text-accent">*</span> : null}
                </p>
                <p className="mt-0.5 text-xs text-ink-muted">
                  {batter.status === 'batting' ? 'Not out' : batter.dismissal}
                </p>
              </div>
              <p className="font-mono text-sm font-bold text-ink-primary tabular-nums">
                {batter.runs} <span className="font-normal text-ink-muted">({batter.balls})</span>
              </p>
            </div>
            <div className="mt-2 flex items-center gap-4 font-mono text-[11px] text-ink-secondary tabular-nums">
              <span>4s: {batter.fours}</span>
              <span>6s: {batter.sixes}</span>
              <span>SR: {batter.strikeRate}</span>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function BowlingTable({ bowlers }: { readonly bowlers: readonly MockBowlerStat[] }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader title="Bowling" description="Spell figures and economy rates (demo data)" />

      {/* Desktop table */}
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line bg-canvas/45 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            <tr>
              <th scope="col" className="px-5 py-3">
                Bowler
              </th>
              <th scope="col" className="px-3 py-3 text-right">
                O
              </th>
              <th scope="col" className="px-3 py-3 text-right">
                M
              </th>
              <th scope="col" className="px-3 py-3 text-right">
                R
              </th>
              <th scope="col" className="px-3 py-3 text-right">
                W
              </th>
              <th scope="col" className="px-5 py-3 text-right">
                ECON
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {bowlers.map((bowler) => (
              <tr
                key={bowler.id}
                className={bowler.isCurrent ? 'bg-accent-soft/[0.25]' : undefined}
              >
                <td className="px-5 py-3.5 font-medium text-ink-primary">
                  {bowler.name}
                  {bowler.isCurrent ? (
                    <span className="ml-2 font-mono text-[10px] font-semibold text-accent uppercase">
                      Bowling
                    </span>
                  ) : null}
                </td>
                <td className="px-3 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                  {bowler.overs}
                </td>
                <td className="px-3 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                  {bowler.maidens}
                </td>
                <td className="px-3 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                  {bowler.runs}
                </td>
                <td className="px-3 py-3.5 text-right font-mono font-bold text-ink-primary tabular-nums">
                  {bowler.wickets}
                </td>
                <td className="px-5 py-3.5 text-right font-mono text-ink-secondary tabular-nums">
                  {bowler.economy}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile stacked layout */}
      <ul className="divide-y divide-line sm:hidden">
        {bowlers.map((bowler) => (
          <li
            key={bowler.id}
            className={bowler.isCurrent ? 'bg-accent-soft/[0.25] px-4 py-3.5' : 'px-4 py-3.5'}
          >
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-medium text-ink-primary">
                {bowler.name}
                {bowler.isCurrent ? (
                  <span className="ml-2 font-mono text-[10px] font-semibold text-accent uppercase">
                    Bowling
                  </span>
                ) : null}
              </p>
              <p className="font-mono text-sm font-bold text-ink-primary tabular-nums">
                {bowler.wickets}/{bowler.runs}
              </p>
            </div>
            <div className="mt-1.5 flex items-center gap-4 font-mono text-[11px] text-ink-secondary tabular-nums">
              <span>O: {bowler.overs}</span>
              <span>M: {bowler.maidens}</span>
              <span>Econ: {bowler.economy}</span>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
